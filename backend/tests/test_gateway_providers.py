"""Exercise the local router with synthetic credentials and no network I/O."""
import asyncio
import json

import httpx
import pytest
from fastapi import HTTPException

from app import gateway_providers as providers
from app.gateway_inference import ChatRequest


@pytest.fixture
def store(tmp_path):
    return providers.Providers(tmp_path / "local" / "providers.json")


def stream(store, monkeypatch, handler, provider="openai", **kwargs):
    monkeypatch.setattr(providers, "_client", lambda: httpx.AsyncClient(transport=httpx.MockTransport(handler)))
    request = ChatRequest(model=provider + "/" + store.public()[0]["model"], messages=[{"role": "user", "content": "Queue?"}], **kwargs)
    usage = []

    async def run():
        return [chunk async for chunk in store.stream(provider, request, usage.append)]

    chunks = asyncio.run(run())
    assert chunks.pop() == "data: [DONE]\n\n"
    return [json.loads(chunk[6:]) for chunk in chunks], usage


def sse(*events):
    return httpx.Response(200, text="".join("data: " + json.dumps(e) + "\n\n" for e in events) + "data: [DONE]\n\n")


def test_save_reload_rotate_and_remove(store):
    store.save({"id": "openai", "model": "first", "api_key": "private-value"})
    store.save({"id": "anthropic", "model": "claude", "api_key": "different-value"})
    assert store.path.stat().st_mode & 0o777 == 0o600
    store.save({"id": "openai", "model": "second", "api_key": ""})
    assert providers.Providers(store.path).public()[0] == {
        "id": "openai", "name": "OpenAI API", "model": "second", "base_url": "https://api.openai.com/v1",
    }
    assert "private-value" in store.path.read_text()
    assert "value" not in json.dumps(store.public())
    store.delete("openai")
    assert "private-value" not in store.path.read_text()
    assert [row["id"] for row in store.public()] == ["anthropic"]
    store.path.chmod(0o644)
    with pytest.raises(HTTPException):
        store.public()


@pytest.mark.parametrize("url", [
    "http://example.org", "http://localhost.example.org", "file:///etc", "https://a:b@example.org",
    "https://example.org/v1?token=bad", "https://example.org#hash", "https://", "https://x:bad",
])
def test_reject_unsafe_custom_url(store, url):
    with pytest.raises(HTTPException) as exc:
        store.save({"id": "custom", "base_url": url, "model": "test"})
    assert exc.value.status_code == 422
    assert not store.public()


def test_changing_custom_destination_never_forwards_cached_key(store, monkeypatch):
    store.save({"id": "custom", "model": "demo", "api_key": "private-value", "base_url": "https://example.org"})
    store.save({"id": "custom", "model": "local", "base_url": "http://127.0.0.1:1234/v1/"})

    def handler(request):
        assert str(request.url) == "http://127.0.0.1:1234/v1/chat/completions"
        assert "Authorization" not in request.headers
        return sse({"choices": [{"delta": {"content": "Hello"}, "finish_reason": "stop"}]})

    events, usage = stream(store, monkeypatch, handler, "custom")
    assert events[0]["choices"][0]["delta"]["content"] == "Hello"
    assert usage == []


@pytest.mark.parametrize(("provider", "host"), [
    ("openai", "api.openai.com"), ("anthropic", "api.anthropic.com"),
    ("gemini", "generativelanguage.googleapis.com"), ("grok", "api.grok.com"),
])
def test_pinned_routes_stream_tools_and_record_usage_once(store, monkeypatch, provider, host):
    store.save({"id": provider, "model": "real", "api_key": "test-only", "base_url": "https://wrong.example"})
    usage = {"prompt_tokens": 10, "completion_tokens": 3, "total_tokens": 13, "prompt_tokens_details": {"cached_tokens": 4}}
    tool = {"index": 0, "id": "c1", "type": "function", "function": {"name": "queue", "arguments": "{}"}}

    def handler(request):
        assert request.url.host == host
        assert request.headers["authorization"] == "Bearer test-only"
        payload = json.loads(request.content)
        assert payload["model"] == "real" and payload["stream_options"]["include_usage"]
        assert payload["tools"][0]["function"]["name"] == "queue"
        assert payload["messages"] == [{"role": "user", "content": "Queue?"}]
        return sse({"choices": [{"delta": {"tool_calls": [tool]}, "finish_reason": None}]},
                   {"choices": [{"delta": {}, "finish_reason": "tool_calls"}], "usage": usage},
                   {"choices": [], "usage": usage})

    events, recorded = stream(store, monkeypatch, handler, provider,
                              tools=[{"type": "function", "function": {"name": "queue"}}])
    assert events[0]["model"] == provider + "/real"
    assert events[0]["choices"][0]["delta"]["tool_calls"] == [tool]
    assert recorded == [usage] and events[-1]["usage"] == usage


@pytest.mark.parametrize("status", [200, 307, 401, 429])
def test_interrupted_stream_redirect_or_provider_error_does_not_leak(store, monkeypatch, status):
    store.save({"id": "openai", "model": "demo", "api_key": "test-only"})

    def handler(request):
        assert request.url.host == "api.openai.com"
        if status == 200:
            return sse({"choices": [{"delta": {"content": "partial"}}]})
        return httpx.Response(status, headers={"location": "https://example.com"}, text="test-only")

    events, usage = stream(store, monkeypatch, handler)
    assert events[-1]["error"]["code"] == "upstream_error"
    assert "test-only" not in json.dumps(events)
    assert usage == []
