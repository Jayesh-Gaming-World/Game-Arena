"""Private API profiles for the loopback gateway's OpenAI-compatible upstreams."""
from __future__ import annotations

from collections.abc import AsyncIterator, Callable
from contextlib import contextmanager
import asyncio
import time
import fcntl
import json
from ipaddress import ip_address, ip_network
import os
import re
import secrets
from pathlib import Path
import tempfile

from fastapi import HTTPException
import httpx

from app.gateway_auth import GatewayAuthError, _open_private
from app.gateway_inference import ChatRequest, GatewayInferenceError, _client, _events, _sse

# Never let a custom destination override the endpoint of a saved vendor key.
_ENDPOINTS = {
    "openai": ("OpenAI API", "https://api.openai.com/v1"),
    "anthropic": ("Anthropic", "https://api.anthropic.com/v1"),
    "gemini": ("Gemini", "https://generativelanguage.googleapis.com/v1beta/openai"),
    "grok": ("Grok", "https://api.grok.com/v1"),
    "custom": ("Custom API", None),
    "ollama": ("Ollama", None),
}


_LOCAL_NETWORKS = tuple(map(ip_network, (
    "127.0.0.0/8", "10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16", "::1/128", "fc00::/7",
)))


def is_ollama(provider):
    return isinstance(provider, str) and bool(re.fullmatch(r"ollama(?:-[0-9a-f]{12})?", provider))


def _ollama(data):
    identity = data.get("id", "ollama")
    name = data.get("name", "Ollama")
    if not is_ollama(identity):
        raise HTTPException(422, "Invalid Ollama connection.")
    if not isinstance(name, str) or not 1 <= len(name.strip()) <= 48 or not name.isprintable():
        raise HTTPException(422, "Enter a connection name of 1 to 48 characters.")
    enabled = data.get("enabled", True)
    if type(enabled) is not bool:
        raise HTTPException(422, "Choose whether this connection is active.")
    ip, port = data.get("ip"), data.get("port")
    try:
        if not isinstance(ip, str) or "%" in ip:
            raise ValueError
        address = ip_address(ip)
        if not any(address in network for network in _LOCAL_NETWORKS):
            raise ValueError
    except ValueError:
        raise HTTPException(422, "Use a loopback or private network IP address for Ollama.") from None
    if type(port) is not int or not 1 <= port <= 65535:
        raise HTTPException(422, "Enter an Ollama port from 1 to 65535.")
    host = f"[{address}]" if address.version == 6 else str(address)
    # Derive the URL on every load. No caller-supplied path, credentials or pinned model.
    return dict(id=identity, name=name.strip(), enabled=enabled, ip=str(address), port=port,
                base_url=f"http://{host}:{port}/v1", model="", api_key="")


def _profile(data: dict, previous: dict) -> dict:
    provider = data.get("id")
    if is_ollama(provider):
        return _ollama({"name": previous.get("name", "Ollama"),
                        "enabled": previous.get("enabled", True), **data})
    model = data.get("model")
    key = data.get("api_key") or ""
    if not isinstance(provider, str) or provider not in _ENDPOINTS:
        raise HTTPException(422, "Choose an API provider.")
    if not isinstance(model, str) or not model.strip() or len(model) + len(provider) + 1 > 256 or not model.isprintable():
        raise HTTPException(422, "Enter a model ID.")
    name, base = _ENDPOINTS[provider]
    if base is None:
        value = data.get("base_url")
        if (not isinstance(value, str) or len(value) > 2048 or not value.isprintable()
                or any(c in value for c in ("@", "?", "#", "\\", " "))):
            raise HTTPException(422, "Enter an API base URL without credentials, query or fragment.")
        try:
            url = httpx.URL(value)
        except (httpx.InvalidURL, ValueError):
            raise HTTPException(422, "Invalid API base URL.") from None
        local = url.scheme == "http" and url.host in ("127.0.0.1", "localhost", "::1")
        if not url.host or not (url.scheme == "https" or local) or url.userinfo:
            raise HTTPException(422, "Use HTTPS or an explicit local loopback address.")
        base = str(url).rstrip("/")
    if not key and previous.get("base_url") == base:
        key = previous["api_key"]
    if not isinstance(key, str) or len(key) > 8192 or any(not 33 <= ord(c) <= 126 for c in key):
        raise HTTPException(422, "Invalid API key.")
    if not key and provider != "custom":
        raise HTTPException(422, "Enter an API key for this provider.")
    return {"id": provider, "name": name, "model": model.strip(), "base_url": base, "api_key": key}


def _payload(body: ChatRequest, model: str) -> dict:
    # Omit empty tool fields, especially on user messages. Always request the
    # usage frame for local accounting, even if this client doesn't want it.
    data = body.model_dump(exclude_none=True, exclude_defaults=True)
    data.update(model=model, stream=True, stream_options={"include_usage": True})
    for message, source in zip(data["messages"], body.messages):
        if source.content is not None:
            message["content"] = source.text()
        if source.tool_calls:
            message["tool_calls"] = [tool.model_dump() for tool in source.tool_calls]
    return data


def _usage(data: dict) -> dict | None:
    if not isinstance(data, dict):
        return None
    fields = ("prompt_tokens", "completion_tokens")
    if any(type(data.get(k)) is not int or not 0 <= data[k] < 2**48 for k in fields):
        return None
    result = {key: data[key] for key in fields}
    result["total_tokens"] = sum(result.values())
    details = data.get("prompt_tokens_details")
    cached = details.get("cached_tokens") if isinstance(details, dict) else None
    if type(cached) is int and 0 <= cached <= result["prompt_tokens"]:
        result["prompt_tokens_details"] = {"cached_tokens": cached}
    return result


class Providers:
    """One editable model per API provider, with credentials private to the local account."""

    def __init__(self, path: Path):
        self.path = path
        self.catalog = {}
        self._check_lock = asyncio.Lock()

    async def _check(self, profile, *, testing=False):
        # A successful authenticated model listing, never a paid chat, sets online state.
        provider = profile["id"]
        headers = {}
        if profile["api_key"]:
            headers["Authorization"] = "Bearer " + profile["api_key"]
        if provider == "anthropic":
            headers = {"x-api-key": profile["api_key"], "anthropic-version": "2023-06-01"}
        try:
            async with asyncio.timeout(6), _client() as client:
                async with client.stream("GET", profile["base_url"] + "/models", headers=headers,
                                         follow_redirects=False) as response:
                    response.raise_for_status()
                    raw = bytearray()
                    async for chunk in response.aiter_bytes():
                        raw.extend(chunk)
                        if len(raw) > 2_000_000:
                            raise ValueError
                    data = json.loads(raw)
            if not isinstance(data, dict) or not isinstance(data.get("data"), list):
                raise ValueError
            entries = data["data"]
            ids = [e.get("id") for e in entries if isinstance(e, dict)]
            models = [m for m in ids if isinstance(m, str) and m.isprintable()
                      and 1 <= len(m) <= 255 - len(provider)]
            if profile["model"] in models:
                models.insert(0, profile["model"])
            return list(dict.fromkeys(models))[:500]
        except (ValueError, RecursionError, TypeError, TimeoutError, httpx.HTTPError):
            if testing:
                raise HTTPException(502, "Cannot list Ollama models. Check the IP, port and Ollama service.") from None
            return []

    async def test_ollama(self, data):
        identity = data.get("id", "ollama")
        # Testing unsaved settings must not replace another connection's model list.
        saved = self._read().get(identity) if is_ollama(identity) else None
        if saved and not saved["enabled"]:
            raise HTTPException(409, "Activate this Ollama connection first.")
        profile = _ollama({**data, "id": "ollama" if identity == "ollama-new" else identity,
                           "name": saved["name"] if saved else "Ollama"})
        async with self._check_lock:
            try:
                models = await self._check(profile, testing=True)
            except HTTPException:
                if saved == profile == self._read().get(identity):
                    self.catalog.pop(identity, None)
                raise
            if saved == profile == self._read().get(identity):
                self.catalog[identity] = (profile, time.monotonic() + 60, models)
            return {"models": models}

    def known(self, profile):
        cached = self.catalog.get(profile["id"])
        if cached and cached[0] == profile and cached[1] > time.monotonic():
            return cached[2]
        return None

    async def online(self, only=None):
        async with self._check_lock:
            async def lookup(profile):
                ids = self.known(profile)
                if ids is None:
                    ids = await self._check(profile)
                    self.catalog[profile["id"]] = (profile, time.monotonic() + 60, ids)
                return dict(id=profile["id"], name=profile["name"], models=ids)
            profiles = self._read()
            rows = await asyncio.gather(*(lookup(p) for p in profiles.values()
                                          if p.get("enabled", True) and (only is None or p["id"] in only)))
            current = self._read()
            return [row for row in rows if row["models"] and current.get(row["id"]) == profiles[row["id"]]]

    def disabled(self, model):
        key = model.partition("/")[0]
        return is_ollama(key) and not self._read().get(key, {}).get("enabled", True)

    def routes(self):
        result = {}
        for p in self._read().values():
            if not p.get("enabled", True):
                continue
            for model in [p["model"], *(self.known(p) or [])]:
                if model:
                    result[p["id"] + "/" + model] = p["id"]
        return result

    @staticmethod
    def reserved(model):
        prefix, separator, _ = model.partition("/")
        return bool(separator) and (prefix in _ENDPOINTS or is_ollama(prefix))

    def _read(self) -> dict:
        try:
            with os.fdopen(_open_private(self.path, os.O_RDONLY), "rb") as source:
                records = json.loads(source.read(128 * 1024))
            if not isinstance(records, dict):
                raise ValueError
            return {key: _profile({**record, "id": key}, {}) for key, record in records.items()}
        except FileNotFoundError:
            return {}
        except (ValueError, TypeError, OSError, GatewayAuthError, HTTPException):
            raise HTTPException(500, "Cannot read private API profiles.") from None

    @contextmanager
    def _edit(self):
        folder = self.path.parent
        try:
            folder.mkdir(parents=True, exist_ok=True, mode=0o700)
            info = folder.stat()
            if info.st_uid != os.getuid() or info.st_mode & 0o022:
                raise HTTPException(500, "The gateway directory must be private to this account.")
            with os.fdopen(_open_private(self.path.with_suffix(".lock"), os.O_RDWR | os.O_CREAT), "r+b") as lock:
                fcntl.flock(lock.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
                records = self._read()
                yield records
                with tempfile.NamedTemporaryFile(dir=folder, prefix=".profiles-", delete=False) as tmp:
                    path = Path(tmp.name)
                    try:
                        payload = json.dumps(records).encode()
                        if len(payload) > 128 * 1024:
                            raise HTTPException(422, "Provider settings are full. Remove unused connections.")
                        tmp.write(payload)
                        tmp.flush()
                        os.fsync(tmp.fileno())
                        path.replace(self.path)
                    finally:
                        path.unlink(missing_ok=True)
        except (OSError, GatewayAuthError):
            raise HTTPException(500, "Unable to save private API profiles. Retry shortly.") from None

    def public(self) -> list[dict]:
        return [{k: row[k] for k in ("id", "name", "base_url", "model", "ip", "port", "enabled") if k in row}
                for row in self._read().values()]

    def save(self, data: dict):
        if not isinstance(data, dict) or not isinstance(data.get("id"), str):
            raise HTTPException(422, "Invalid API profile.")
        identity = data["id"]
        with self._edit() as records:
            if identity == "ollama-new":
                if not data.get("name"):
                    raise HTTPException(422, "Name this Ollama connection.")
                identity = "ollama-" + secrets.token_hex(6)
                if identity in records:
                    raise HTTPException(409, "Retry creating this connection.")
            elif is_ollama(identity) and identity != "ollama" and identity not in records:
                raise HTTPException(404, "Ollama connection no longer exists.")
            if is_ollama(identity) and set(data) == {"id", "enabled"}:
                if identity not in records:
                    raise HTTPException(404, "Ollama connection no longer exists.")
                data = {**records[identity], **data}
            profile = _profile({**data, "id": identity}, records.get(identity, {}))
            if is_ollama(identity):
                other = [p for key, p in records.items() if key != identity]
                if any(p["name"].casefold() == profile["name"].casefold() for p in other):
                    raise HTTPException(409, "Choose a different connection name.")
                if any(is_ollama(p["id"]) and p["base_url"] == profile["base_url"] for p in other):
                    raise HTTPException(409, "An Ollama connection already uses this IP and port.")
            records[identity] = profile
        self.catalog.pop(identity, None)
        return identity

    def delete(self, provider: str):
        with self._edit() as records:
            if not isinstance(provider, str) or provider not in records:
                raise HTTPException(404, "API profile not found.")
            removed = records.pop(provider)
        self.catalog.pop(provider, None)
        return removed["name"]

    async def stream(self, provider: str, body: ChatRequest,
                     on_usage: Callable[[dict], None] | None = None) -> AsyncIterator[str]:
        """Keep provider errors and credentials out of local event streams."""
        profile = self._read().get(provider)
        target = body.model.removeprefix(provider + "/")
        if not profile or body.model not in self.routes() or not body.model.startswith(provider + "/"):
            raise GatewayInferenceError(400, "Configure the selected provider first.")
        headers = {"Accept": "text/event-stream"}
        if profile["api_key"]:
            headers["Authorization"] = "Bearer " + profile["api_key"]
        usage = None
        finished = False
        failure = "The API provider did not return a complete response."
        try:
            async with _client() as client:
                async with client.stream("POST", profile["base_url"] + "/chat/completions",
                                         json=_payload(body, target), headers=headers,
                                         follow_redirects=False) as response:
                    if not response.is_success:
                        failure = (f"Ollama request failed (HTTP {response.status_code}). Check model and tool support."
                                   if is_ollama(provider) else
                                   f"API request failed (HTTP {response.status_code}). Check your model and key.")
                        raise ValueError
                    async for event in _events(response):
                        if "error" in event:
                            raise ValueError
                        usage = _usage(event.get("usage")) or usage
                        choices = event.get("choices")
                        if not choices:
                            continue
                        if not isinstance(choices, list) or len(choices) != 1 or not isinstance(choices[0], dict):
                            raise ValueError
                        choice = choices[0]
                        if not isinstance(choice.get("delta"), dict) or finished:
                            raise ValueError
                        finished = bool(choice.get("finish_reason"))
                        yield _sse({**event, "model": body.model, "usage": None})
                    if not finished:
                        raise ValueError
                    if usage:
                        if on_usage:
                            on_usage(usage)
                        if body.stream_options.include_usage:
                            yield _sse({**event, "model": body.model, "choices": [], "usage": usage})
        except (httpx.HTTPError, httpx.InvalidURL, GatewayInferenceError, ValueError):
            yield _sse({"error": {"message": failure, "type": "gateway_error", "code": "upstream_error"}})
        yield "data: [DONE]\n\n"
