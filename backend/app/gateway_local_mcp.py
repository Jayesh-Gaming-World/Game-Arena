"""Stateless loopback MCP transport and browser-managed local tool policy."""
import asyncio
from contextlib import closing
import json
import re
import secrets

from fastapi import HTTPException, Request, Response

from app import gateway_policy
from app.gateway_store import digest
from app.gateway_workspace import Workspace


VERSIONS = ("2025-03-26", "2025-06-18", "2025-11-25")
GROUPS = {"files", "terminal", "docker"}
TOOLS = {tool.function.name: (group, mutation, tool.function)
         for group, mutation, tool in Workspace.definitions() if group in GROUPS}


def error(identity, code, message):
    return {"jsonrpc": "2.0", "id": identity, "error": {"code": code, "message": message}}


def content(text, failed=False):
    return {"content": [{"type": "text", "text": text}], "isError": failed}


class LocalMCP:
    def __init__(self, runtime):
        self.runtime = runtime
        self.store = runtime.store
        self.pending = {}
        self.endpoint = None
        with closing(self.store.connect()) as db:
            db.executescript("""
                CREATE TABLE IF NOT EXISTS local_mcp (
                    id INTEGER PRIMARY KEY CHECK(id=1), enabled INTEGER NOT NULL,
                    selected TEXT NOT NULL, actor TEXT, key_hash TEXT, revision INTEGER NOT NULL);
                INSERT OR IGNORE INTO local_mcp VALUES(1,0,'[]',NULL,NULL,0);
            """)

    def state(self):
        with closing(self.store.connect()) as db:
            enabled, selected, actor, key_hash, revision = db.execute(
                "SELECT enabled,selected,actor,key_hash,revision FROM local_mcp WHERE id=1").fetchone()
        return bool(enabled), set(json.loads(selected)) & TOOLS.keys(), actor, key_hash, revision

    def allowed(self):
        enabled, selected, *_ = self.state()
        return selected if enabled else set()

    def snapshot(self):
        enabled, selected, actor, key_hash, _ = self.state()
        tools = [dict(name=name, group=group, description=fn.description, mutating=mutation)
                 for name, (group, mutation, fn) in TOOLS.items()]
        return dict(enabled=enabled, selected=sorted(selected), tools=tools, endpoint=self.endpoint,
                    key_set=bool(key_hash), actor=actor or "",
                    requests=[info for info, future in self.pending.values() if not future.done()])

    def invalidate(self):
        for _, future in self.pending.values():
            if not future.done():
                future.set_result(False)

    def configure(self, data):
        selected = data.get("selected")
        if (set(data) != {"enabled", "selected"} or type(data["enabled"]) is not bool
                or not isinstance(selected, list) or len(selected) > len(TOOLS)
                or any(not isinstance(n, str) or n not in TOOLS for n in selected)):
            raise HTTPException(422, "Choose only advertised local tools.")
        with closing(self.store.connect()) as db:
            db.execute("UPDATE local_mcp SET enabled=?,selected=?,revision=revision+1 WHERE id=1",
                       (data["enabled"], json.dumps(sorted(set(selected)))))
        self.invalidate()
        return self.snapshot()

    async def key(self, data):
        actor = data.get("actor")
        if set(data) == {"revoke"} and data["revoke"] is True:
            actor, key = None, None
        elif (set(data) == {"actor"} and isinstance(actor, str) and len(actor) <= 32
              and re.fullmatch("[a-z][a-z0-9]*(-[a-z0-9]+)*", actor)):
            await self.runtime.workspace(actor)._verify()
            key = secrets.token_urlsafe(32)
        else:
            raise HTTPException(422, "Choose a valid workspace actor.")
        with closing(self.store.connect()) as db:
            db.execute("UPDATE local_mcp SET actor=?,key_hash=?,revision=revision+1 WHERE id=1",
                       (actor, digest(key) if key else None))
        self.invalidate()
        return {"key": key} if key else {"ok": True}

    def decision(self, data):
        if not isinstance(data.get("id"), str) or type(data.get("allow")) is not bool:
            raise HTTPException(422, "Invalid confirmation.")
        pending = self.pending.get(data["id"])
        if not pending or pending[1].done():
            raise HTTPException(409, "Confirmation expired.")
        pending[1].set_result(data["allow"])
        return {"ok": True}

    def authenticate(self, request):
        headers = request.headers.getlist("authorization")
        enabled, selected, actor, key_hash, revision = self.state()
        if (len(headers) != 1 or not key_hash or not headers[0].startswith("Bearer ")
                or not secrets.compare_digest(digest(headers[0][7:]), key_hash)):
            raise HTTPException(401, "Use the separate local MCP key.", headers={"WWW-Authenticate": "Bearer"})
        if not enabled:
            raise HTTPException(403, "Local MCP disabled.")
        return selected, actor, revision

    async def confirm(self, actor, name, args):
        key = secrets.token_urlsafe(24)
        future = asyncio.get_running_loop().create_future()
        self.pending[key] = (dict(id=key, actor=actor, tool=name, arguments=args), future)
        try:
            if not await asyncio.wait_for(future, 120):
                raise HTTPException(403, "Request declined or configuration changed.")
        finally:
            self.pending.pop(key, None)

    async def call(self, auth, name, args):
        selected, actor, revision = auth
        workspace = self.runtime.workspace(actor)
        try:
            with self.runtime.exclusive(actor):
                if self.state()[-1] != revision or name not in selected:
                    raise HTTPException(403, "Tool permissions changed.")
                group, write, _ = TOOLS[name]
                policy = await gateway_policy.current(self.runtime.tools)
                ask = gateway_policy.decision(policy, group, name, write) == "ask"
                if name == "files_write" and workspace.binding().get("number"):
                    raise HTTPException(403, "Use the claimed development agent to edit an existing PR.")
                if write or ask:
                    await self.confirm(actor, name, args)
                await gateway_policy.recheck(self.runtime.tools, policy, group, name, write, write or ask)
                if self.state()[-1] != revision:
                    raise HTTPException(403, "Tool permissions changed.")
                self.store.log("localhost/mcp", actor, name, "running", "External client")
                output = await workspace.call(name, args)
                self.store.log("localhost/mcp", actor, name, "done", "External client")
                return content(output)
        except (HTTPException, TimeoutError, OSError, TypeError, ValueError, KeyError) as exc:
            self.store.log("localhost/mcp", actor, name, "stopped", "External client")
            return content(exc.detail if isinstance(exc, HTTPException) else "Tool failed or timed out.", True)

    async def rpc(self, request, read_body):
        auth = self.authenticate(request)
        if request.headers.get("mcp-protocol-version", VERSIONS[0]) not in VERSIONS:
            raise HTTPException(400, "Unsupported MCP protocol version.")
        try:
            data = json.loads(await read_body(request))
        except (ValueError, RecursionError):
            return error(None, -32700, "Parse error")
        if (not isinstance(data, dict) or data.get("jsonrpc") != "2.0"
                or not isinstance(data.get("method"), str)):
            return error(None, -32600, "Invalid request")
        identity, method, params = data.get("id"), data["method"], data.get("params", {})
        if "id" not in data:
            return Response(status_code=202)
        if type(identity) not in (str, int):
            return error(None, -32600, "Invalid request id")
        if not isinstance(params, dict):
            return error(identity, -32602, "Invalid parameters")
        if method == "initialize":
            version = params.get("protocolVersion")
            result = dict(protocolVersion=version if version in VERSIONS else VERSIONS[-1],
                          capabilities={"tools": {"listChanged": False}},
                          serverInfo={"name": "localhost/mcp", "version": "1.0.0"})
        elif method == "ping":
            result = {}
        elif method == "tools/list":
            policy = await gateway_policy.current(self.runtime.tools)
            result = {"tools": [dict(name=name, description=fn.description, inputSchema=fn.parameters,
                                    annotations={"readOnlyHint": not mutation, "destructiveHint": mutation})
                                for name, (group, mutation, fn) in TOOLS.items() if name in auth[0]
                                and gateway_policy.allowed(policy, group, name, mutation)]}
        elif method == "tools/call":
            name, args = params.get("name"), params.get("arguments", {})
            if not isinstance(name, str) or name not in auth[0] or not isinstance(args, dict):
                return error(identity, -32602, "Tool unavailable or invalid arguments")
            result = await self.call(auth, name, args)
        else:
            return error(identity, -32601, "Method not found")
        return {"jsonrpc": "2.0", "id": identity, "result": result}

    def install(self, app, origin, browser_request, read_body):
        self.endpoint = origin + "/mcp"

        @app.post("/mcp")
        async def mcp(request: Request):
            return await self.rpc(request, read_body)

        @app.post("/local/mcp/{action}")
        async def controls(action: str, request: Request):
            browser_request(request)
            try:
                data = json.loads(await read_body(request))
                if not isinstance(data, dict):
                    raise ValueError
            except (ValueError, RecursionError):
                raise HTTPException(422, "Invalid local MCP request.") from None
            if action == "config":
                return self.configure(data)
            if action == "key":
                return await self.key(data)
            if action == "decision":
                return self.decision(data)
            raise HTTPException(404)
