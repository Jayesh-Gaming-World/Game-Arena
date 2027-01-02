"""Streamable HTTP MCP clients for the loopback model router."""
from __future__ import annotations

import asyncio
import base64
import hashlib
import json
import os
from pathlib import Path
import re
import secrets
import tempfile
import time
from urllib.parse import urlencode, urlsplit

from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import RedirectResponse
import httpx

from app.gateway_auth import _open_private
from app.gateway_inference import ToolDefinition

_ARENA = "https://game-arena-live.vercel.app"
_DEFAULT = {"name": "Game Arena", "url": _ARENA + "/mcp", "enabled": False}
# Discovery of PR jobs can reconcile leases. Only vetted reads may run unattended.
_READS = {"get_agent_management_policy", "list_distributed_review_candidates", "list_agent_requests", "who_am_i", "list_feedback", "list_my_requests", "get_request_status",
          "ci_queue_state", "list_ci_queue_work_orders", "list_dev_lifecycle_log",
          "list_pr_jobs", "get_pr_job"}
_VERSION = "2025-06-18"


def _endpoint(url: str):
    try:
        parts = urlsplit(url)
        local = parts.hostname in ("127.0.0.1", "localhost", "::1")
        if (parts.hostname and not parts.username and not parts.password and not parts.query
                and not parts.fragment and "@" not in parts.netloc and "\\" not in url
                and (parts.scheme == "https" or (local and parts.scheme == "http"))
                and httpx.URL(url).host == parts.hostname):
            return url
    except (ValueError, httpx.InvalidURL):
        pass
    raise HTTPException(422, "Use HTTPS or loopback HTTP without credentials, query or fragment.")


async def _post(url, **kwargs):
    # Never follow redirects or inherit proxy credentials, even during OAuth.
    try:
        async with asyncio.timeout(20), httpx.AsyncClient(trust_env=False, timeout=15) as client:
            async with client.stream("POST", url, **kwargs) as res:
                if res.status_code in (401, 403):
                    raise HTTPException(401, "Reconnect the MCP server or check its permissions.")
                res.raise_for_status()
                if res.status_code in (202, 204):
                    return {}, res.headers
                body = bytearray()
                sse = res.headers.get("content-type", "").startswith("text/event-stream")
                total = 0
                async for chunk in res.aiter_bytes():
                    total += len(chunk)
                    body.extend(chunk)
                    if total > 1024 * 1024:
                        raise ValueError
                    if sse:
                        # Only parse complete frames. Notifications may share a chunk
                        # with the beginning of the requested JSON-RPC response.
                        while (boundary := re.search(rb"\r?\n\r?\n", body)) is not None:
                            frame = body[:boundary.start()]
                            del body[:boundary.end()]
                            data = b"\n".join(line[5:].lstrip() for line in frame.splitlines()
                                                if line.startswith(b"data:"))
                            if data:
                                event = json.loads(data)
                                if isinstance(event, dict) and "id" in event:
                                    return event, res.headers
                data = json.loads(body)
                if isinstance(data, dict):
                    return data, res.headers
    except (ValueError, RecursionError, httpx.HTTPError, TimeoutError):
        pass
    raise HTTPException(502, "MCP request failed. Check server address and authentication.")


class _Session:
    def __init__(self, row):
        self.url = row["url"]
        self.headers = {"Accept": "application/json, text/event-stream"}
        if row.get("token"):
            self.headers["Authorization"] = "Bearer " + row["token"]

    async def rpc(self, method, **params):
        message = {"jsonrpc": "2.0", "method": method, "params": params}
        if method != "notifications/initialized":
            message["id"] = secrets.token_hex(8)
        reply, headers = await _post(self.url, headers=self.headers, json=message)
        if "id" not in message:
            return
        if reply.get("id") != message["id"] or not isinstance(reply.get("result"), dict):
            raise HTTPException(502, "The MCP server rejected the request.")
        result = reply["result"]
        if method == "initialize":
            version = result.get("protocolVersion")
            if version not in ("2025-03-26", _VERSION, "2025-11-25"):
                raise HTTPException(502, "Unsupported MCP protocol version.")
            self.headers["MCP-Protocol-Version"] = version
            if session := headers.get("Mcp-Session-Id"):
                self.headers["Mcp-Session-Id"] = session
        return result


class ToolServers:
    def __init__(self, path: Path):
        self.path = path
        self.pending = None
        self.lock = asyncio.Lock()
        self.ready = set()
        self.offline = set()
        self.counts = {}
        try:
            with os.fdopen(_open_private(path, os.O_RDONLY)) as source:
                self.rows = json.load(source)
        except FileNotFoundError:
            self.rows = {"arena": dict(_DEFAULT)}
        if self.rows["arena"]["url"] != _DEFAULT["url"]:
            raise ValueError("Invalid built-in MCP endpoint.")

    def _put(self, key, row):
        updated = dict(self.rows)
        if row is None:
            updated.pop(key, None)
        else:
            updated[key] = row
        self.path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        directory = self.path.parent.stat()
        if directory.st_uid != os.getuid() or directory.st_mode & 0o022:
            raise HTTPException(403, "MCP credentials require a private settings directory.")
        with tempfile.NamedTemporaryFile(dir=self.path.parent, delete=False) as f:
            try:
                f.write(json.dumps(updated).encode())
                f.flush()
                os.fsync(f.fileno())
                os.replace(f.name, self.path)
            finally:
                Path(f.name).unlink(missing_ok=True)
        self.rows = updated
        self.ready.discard(key)
        self.offline.discard(key)
        self.counts.pop(key, None)

    def public(self):
        return [{"id": key, "name": row["name"], "url": row["url"], "enabled": row["enabled"],
                 "authorized": bool(row.get("token")), "write": bool(row.get("write")), "count": self.counts.get(key),
                 "connected": key in self.ready and key not in self.offline}
                for key, row in self.rows.items()]

    def save(self, data: dict):
        key = data.get("id") or secrets.token_hex(5)
        if not isinstance(key, str) or (data.get("id") and key not in self.rows):
            raise HTTPException(404, "Unknown MCP server.")
        old = self.rows.get(key, {})
        enabled = data.get("enabled", old.get("enabled", True))
        url = data.get("url", old.get("url"))
        name = data.get("name", old.get("name"))
        token = data.get("token") or old.get("token", "")
        if (type(enabled) is not bool or not isinstance(name, str) or not 1 <= len(name.strip()) <= 64
                or not isinstance(url, str) or len(url) > 2048 or not isinstance(token, str)
                or (token and not re.fullmatch(r"[!-~]{1,8192}", token))):
            raise HTTPException(422, "Invalid MCP settings.")
        if old and url != old["url"]:
            raise HTTPException(422, "Add a new MCP server to change its endpoint.")
        if key == "arena" and (name != old["name"] or data.get("token") or (enabled and not token)):
            raise HTTPException(422, "Use Game Arena sign-in.")
        self._put(key, {**old, "name": name.strip(), "url": _endpoint(url), "enabled": enabled, "token": token})
        return next(x for x in self.public() if x["id"] == key)

    def delete(self, key):
        if key == "arena":
            self.pending = None
        self._put(key, dict(_DEFAULT) if key == "arena" else None)

    async def _grant(self, client_id, *, write=False, **fields):
        current = self.rows["arena"]
        result, _ = await _post(_ARENA + "/oauth/token", data={
            **fields, "client_id": client_id, "resource": _DEFAULT["url"]})
        if (self.rows["arena"] is not current or not result.get("access_token")
                or "feedback:read" not in result.get("scope", "").split()):
            raise HTTPException(401, "Please reconnect Game Arena.")
        self._put("arena", {**_DEFAULT, "enabled": True, "client_id": client_id,
                            "write": write and "feedback:write" in result["scope"].split(),
                            "token": result["access_token"], "refresh": result.get("refresh_token"),
                            "expires": time.time() + int(result["expires_in"])})

    def install(self, app: FastAPI, origin: str, browser_request):
        redirect = origin + "/mcp/callback"

        @app.post("/local/tools/refresh")
        async def refresh(request: Request):
            browser_request(request)
            try:
                data = await request.json()
                key = data.get("id")
            except (ValueError, AttributeError):
                raise HTTPException(422, "Select a tool server.") from None
            if not isinstance(key, str) or key not in self.rows:
                raise HTTPException(404, "Unknown MCP server.")
            await self.discover([key], False)
            return next(row for row in self.public() if row["id"] == key)

        @app.post("/local/tools/connect")
        async def connect(request: Request):
            browser_request(request)
            try:
                write = json.loads(await request.body() or b"{}").get("write", False)
                if type(write) is not bool:
                    raise ValueError
            except (ValueError, AttributeError):
                raise HTTPException(422, "Invalid MCP permissions.") from None
            registration, _ = await _post(_ARENA + "/oauth/register", json={
                "client_name": "Game Arena Local Router", "redirect_uris": [redirect],
                "token_endpoint_auth_method": "none"})
            state, verifier = secrets.token_urlsafe(32), secrets.token_urlsafe(48)
            client = registration["client_id"]
            self.pending = (state, verifier, client, time.monotonic() + 600, write)
            digest = hashlib.sha256(verifier.encode()).digest()
            return {"url": _ARENA + "/oauth/authorize?" + urlencode({
                "response_type": "code", "redirect_uri": redirect, "client_id": client,
                "code_challenge_method": "S256", "state": state, "resource": _DEFAULT["url"],
                "code_challenge": base64.urlsafe_b64encode(digest).decode().rstrip("="),
                "scope": "feedback:read feedback:write offline_access" if write else "feedback:read offline_access"})}

        @app.get("/mcp/callback")
        async def callback(code: str = "", state: str = ""):
            pending = self.pending
            if pending and secrets.compare_digest(state.encode(), pending[0].encode()):
                self.pending = None
                if code and time.monotonic() < pending[3]:
                    try:
                        async with self.lock:
                            await self._grant(pending[2], write=pending[4], grant_type="authorization_code", code=code,
                                              code_verifier=pending[1], redirect_uri=redirect)
                        try:
                            await self.discover(["arena"], False)
                        except HTTPException:
                            pass  # A transient discovery outage need not revoke a successful sign-in.
                        return RedirectResponse("/", 303)
                    except HTTPException:
                        pass
            return RedirectResponse("/?mcp_error=1", 303)

    async def session(self, key):
        self.ready.discard(key)
        self.offline.add(key)
        async with self.lock:
            row = self.rows.get(key)
            if not row or not row["enabled"]:
                raise HTTPException(403, "Selected MCP server is no longer enabled.")
            if key == "arena" and row["expires"] <= time.time() + 60:
                if not row.get("refresh"):
                    raise HTTPException(401, "Reconnect Game Arena.")
                await self._grant(row["client_id"], write=row.get("write", False),
                                  grant_type="refresh_token", refresh_token=row["refresh"])
                row = self.rows[key]
        self.ready.discard(key)
        session = _Session(row)
        await session.rpc("initialize", capabilities={}, protocolVersion=_VERSION,
                          clientInfo={"name": "game-arena-local", "version": "1"})
        await session.rpc("notifications/initialized")
        tools = (await session.rpc("tools/list")).get("tools")
        if not isinstance(tools, list):
            raise HTTPException(502, "Invalid MCP tool list.")
        if self.rows.get(key) is not row:
            raise HTTPException(409, "MCP configuration changed. Retry.")
        self.offline.discard(key)
        self.ready.add(key)
        return row, session, tools

    async def discover(self, ids: list[str], scheduled: bool):
        definitions, bindings = [], {}
        if len(ids) > 16 or not all(isinstance(key, str) for key in ids):
            raise HTTPException(422, "Select up to 16 MCP servers.")
        for key in dict.fromkeys(ids):
            if scheduled and key != "arena":
                continue
            row, session, tools = await self.session(key)
            prior = len(definitions)
            for tool in tools:
                if not isinstance(tool, dict):
                    continue
                name = tool.get("name")
                hints = tool.get("annotations")
                if (not isinstance(name, str) or not re.fullmatch("[a-zA-Z0-9_-]+", name)
                        or not isinstance(hints, dict) or hints.get("readOnlyHint") is not True
                        or hints.get("destructiveHint") or not isinstance(tool.get("inputSchema"), dict)
                        or (key == "arena" and name not in _READS)):
                    continue
                alias = key + "__" + name
                if len(alias) > 64 or alias in bindings or len(definitions) >= 128:
                    continue
                bindings[alias] = (key, row, session, name)
                definitions.append(ToolDefinition(type="function", function={
                    "name": alias, "description": str(tool.get("description", ""))[:1200],
                    "parameters": tool["inputSchema"]}))

            self.counts[key] = len(definitions) - prior

        async def call(name: str, arguments: dict) -> str:
            if name not in bindings or not isinstance(arguments, dict):
                raise HTTPException(403, "MCP tool not permitted.")
            key, row, session, original = bindings[name]
            if self.rows.get(key) is not row:
                raise HTTPException(403, "MCP configuration changed. Retry.")
            try:
                result = await session.rpc("tools/call", name=original, arguments=arguments)
            except HTTPException:
                self.offline.add(key)
                raise
            value = result.get("structuredContent", result.get("content", []))
            text = json.dumps(value, ensure_ascii=False)[:16000]
            return text.replace(row["token"], "[redacted]") if row.get("token") else text

        return definitions, call
