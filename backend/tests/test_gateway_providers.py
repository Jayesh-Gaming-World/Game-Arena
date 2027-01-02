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


@pytest.mark.parametrize("ip,port", [
    ("localhost", 11434), ("127.0.0.1/path", 11434), ("user@10.0.0.1", 80),
    ("169.254.169.254", 80), ("0.0.0.0", 80), ("::1%zone", 80), ("8.8.8.8", 80),
    ("127.0.0.1", 0), ("127.0.0.1", 65536), ("::1", True), ("::1", "11434"),
])
def test_ollama_validates_local_endpoint(store, ip, port):
    with pytest.raises(HTTPException) as exc:
        store.save(dict(id="ollama", ip=ip, port=port))
    assert exc.value.status_code == 422
    assert store.public() == []


def test_ollama_discovery_refresh_and_tool_stream(store, monkeypatch):
    endpoint = dict(ip="192.168.1.45", port=11435)
    models = ["qwen3-coder:30b", "other:latest", "other:latest"]
    call = {"index": 0, "id": "c1", "type": "function", "function": {"name": "ping", "arguments": "{}"}}

    def handler(request):
        assert "authorization" not in request.headers
        assert request.url.host == endpoint["ip"] and request.url.port == endpoint["port"]
        if request.method == "GET":
            assert request.url.path == "/v1/models"
            return httpx.Response(200, json={"data": [{"id": m} for m in models]})
        assert request.url.path == "/v1/chat/completions"
        data = json.loads(request.content)
        assert data["model"] == "qwen3-coder:30b" and data["stream_options"]["include_usage"]
        assert data["tools"][0]["function"]["name"] == "ping"
        return sse({"choices": [{"delta": {"tool_calls": [call]}, "finish_reason": None}]},
                   {"choices": [{"delta": {}, "finish_reason": "tool_calls"}]},
                   {"choices": [], "usage": {"prompt_tokens": 5, "completion_tokens": 3}})

    monkeypatch.setattr(providers, "_client", lambda: httpx.AsyncClient(transport=httpx.MockTransport(handler)))
    assert asyncio.run(store.test_ollama(endpoint))["models"] == models[:2]
    assert not store.public()
    store.save(dict(id="ollama", **endpoint, api_key="never-forward", base_url="https://wrong.example", model="fake"))
    assert "never-forward" not in store.path.read_text()
    store = providers.Providers(store.path)
    assert not store.routes()
    assert asyncio.run(store.online()) == [dict(id="ollama", name="Ollama", models=models[:2])]
    assert set(store.routes()) == {"ollama/qwen3-coder:30b", "ollama/other:latest"}
    body = ChatRequest(model="ollama/qwen3-coder:30b", messages=[{"role":"user", "content":"ping"}],
                       tools=[dict(type="function", function={"name":"ping"})])
    usage = []

    async def receive():
        return [frame async for frame in store.stream("ollama", body, usage.append)]

    frames = asyncio.run(receive())
    assert json.loads(frames[0][6:])["choices"][0]["delta"]["tool_calls"] == [call]
    assert len(usage) == 1 and usage[0]["total_tokens"] == 8
    models[:] = ["new:latest"]
    assert asyncio.run(store.test_ollama(endpoint))["models"] == models
    assert store.routes() == {"ollama/new:latest": "ollama"}
    store.save(dict(id="ollama", ip="::1", port=11434))
    assert store.public()[0]["base_url"] == "http://[::1]:11434/v1"
    assert not store.routes()


def test_ollama_test_route_is_browser_only_and_does_not_save(tmp_path, monkeypatch):
    from fastapi.testclient import TestClient
    from app.model_gateway import create_gateway
    from test_model_gateway import ORIGIN

    def handler(request):
        if request.url.port == 11435:
            return httpx.Response(302, headers={"Location": "http://example.invalid/"})
        return httpx.Response(200, json={"data": []})

    monkeypatch.setattr(providers, "_client", lambda: httpx.AsyncClient(transport=httpx.MockTransport(handler)))
    with TestClient(create_gateway(8765, tmp_path / "state.json"), base_url=ORIGIN) as client:
        route = "/local/ollama/test"
        ip = "127.0.0.1"
        assert client.post(route, json={}).status_code == 403
        headers = {"Origin": ORIGIN, "X-Gateway-CSRF": client.get("/local/session").json()["csrf"]}
        assert client.post(route, headers=headers, json=dict(ip=ip, port=11434)).json() == {"models": []}
        assert client.post(route, headers=headers, json=dict(ip=ip, port=11435)).status_code == 502
        assert client.post("/local/router", headers=headers, json={}).json()["providers"] == []


def test_named_ollama_connections_are_isolated(store, monkeypatch):
    from fastapi.testclient import TestClient
    from app.model_gateway import create_gateway
    from test_model_gateway import ORIGIN

    first = dict(id="ollama", ip="127.0.0.1", port=11434)
    other = dict(id="ollama-new", ip="192.168.1.8", port=11435, name="Home GPU")
    store.save(first)
    calls = []
    probes = []
    offline = set()

    def handler(req):
        assert "authorization" not in req.headers
        port = req.url.port
        probes.append(port)
        assert (req.url.host, port) in [(p["ip"], p["port"]) for p in (first, other)]
        if port in offline:
            return httpx.Response(503)
        if req.method == "GET":
            return httpx.Response(200, json={"data": [{"id": "shared:7b"}]})
        calls.append(port)
        assert json.loads(req.content)["model"] == "shared:7b"
        return sse({"choices": [{"delta": {"content": str(port)}, "finish_reason": "stop"}]},
                   {"choices": [], "usage": {"prompt_tokens": port, "completion_tokens": 1}})

    monkeypatch.setattr(providers, "_client", lambda: httpx.AsyncClient(transport=httpx.MockTransport(handler)))
    path = store.path.with_name("state.json")
    store.path.rename(path.with_suffix(".providers.json"))
    with TestClient(create_gateway(8765, path), base_url=ORIGIN) as client:
        headers = {"Origin": ORIGIN, "X-Gateway-CSRF": client.get("/local/session").json()["csrf"]}

        def post(route, **data):
            return client.post("/local/" + route, headers=headers, json=data)

        assert post("router").json()["providers"][0]["id"] == "ollama"
        key = post("providers", **other).raise_for_status().json()["id"]
        assert key.startswith("ollama-") and key != "ollama-new"
        assert post("providers", **dict(other, name="home gpu", port=11436)).status_code == 409
        assert post("providers", **dict(other, name="duplicate")).status_code == 409
        assert post("providers", **dict(other, id="ollama-123456789abc")).status_code == 404
        local, remote = "ollama/shared:7b", key + "/shared:7b"
        chat = dict(messages=[{"role":"user", "content":"test"}])
        for model in [local, remote, remote]:
            result = post("chat", model=model, **chat)
            assert "error" not in result.raise_for_status().text
        assert calls == [11434, 11435, 11435]
        app = post("apps", name="Scoped", models=[local]).raise_for_status().json()
        bearer = {"Authorization": "Bearer " + app["key"]}
        assert client.post("/v1/chat/completions", headers=bearer, json=dict(chat, model=remote)).status_code == 403
        assert post("providers", **dict(other, id=key, name="Lab")).json()["id"] == key
        state = post("router").json()
        assert state["usage_names"][key] == "Lab"
        assert state["usage"]["ollama"]["session"]["input_tokens"] == 11434
        assert state["usage"][key]["session"]["input_tokens"] == 22870
        assert post("providers", id=key, enabled="false").status_code == 422
        assert post("providers", id=key, enabled=False).is_success
        probes.clear()
        reloaded = providers.Providers(path.with_suffix(".providers.json"))
        assert reloaded.disabled(remote) and not reloaded.disabled(local)
        assert [p["id"] for p in asyncio.run(reloaded.online())] == ["ollama"]
        assert post("ollama/test", **dict(other, id=key)).status_code == 409
        assert post("chat", model=remote, **chat).status_code == 403
        assert post("router").json()["usage"][key] == state["usage"][key]
        assert 11435 not in probes
        assert post("providers", id=key, enabled=True).is_success
        assert post("chat", model=remote, **chat).is_success
        assert calls[-1] == 11435
        offline.add(11435)
        assert post("ollama/test", **dict(other, id=key)).status_code == 502
        assert post("chat", model=remote, **chat).status_code == 403
        assert post("chat", model=local, **chat).is_success
        assert calls[-1] == 11434
        post("providers", id=key, delete=True).raise_for_status()
        assert post("chat", model=remote, **chat).status_code == 403
        assert post("router").json()["usage_names"][key] == "Lab (removed)"
        assert post("providers", **other).json()["id"] != key
    with TestClient(create_gateway(8765, path), base_url=ORIGIN) as client:
        headers = {"Origin": ORIGIN, "X-Gateway-CSRF": client.get("/local/session").json()["csrf"]}
        state = client.post("/local/router", headers=headers, json={}).json()
        assert len(state["providers"]) == 2
        assert state["usage"][key]["lifetime"]["input_tokens"] == 3 * 11435
        assert state["usage_names"][key] == "Lab (removed)"
