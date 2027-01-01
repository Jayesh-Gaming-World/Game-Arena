"""Private API profiles for the loopback gateway's OpenAI-compatible upstreams."""
from __future__ import annotations

from collections.abc import AsyncIterator, Callable
from contextlib import contextmanager
import fcntl
import json
import os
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
}


def _profile(data: dict, previous: dict) -> dict:
    provider = data.get("id")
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

    @staticmethod
    def reserved(model):
        prefix, separator, _ = model.partition("/")
        return bool(separator) and prefix in _ENDPOINTS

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
                        tmp.write(json.dumps(records).encode())
                        tmp.flush()
                        os.fsync(tmp.fileno())
                        path.replace(self.path)
                    finally:
                        path.unlink(missing_ok=True)
        except (OSError, GatewayAuthError):
            raise HTTPException(500, "Unable to save private API profiles. Retry shortly.") from None

    def public(self) -> list[dict]:
        return [{k: row[k] for k in ("id", "name", "base_url", "model")} for row in self._read().values()]

    def save(self, data: dict):
        if not isinstance(data, dict) or not isinstance(data.get("id"), str):
            raise HTTPException(422, "Invalid API profile.")
        with self._edit() as records:
            records[data["id"]] = _profile(data, records.get(data["id"], {}))

    def delete(self, provider: str):
        with self._edit() as records:
            if not isinstance(provider, str) or provider not in records:
                raise HTTPException(404, "API profile not found.")
            del records[provider]

    async def stream(self, provider: str, body: ChatRequest,
                     on_usage: Callable[[dict], None] | None = None) -> AsyncIterator[str]:
        """Keep provider errors and credentials out of local event streams."""
        profile = self._read().get(provider)
        if not profile or body.model != provider + "/" + profile["model"]:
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
                                         json=_payload(body, profile["model"]), headers=headers,
                                         follow_redirects=False) as response:
                    if not response.is_success:
                        failure = f"API request failed (HTTP {response.status_code}). Check your model and key."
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
