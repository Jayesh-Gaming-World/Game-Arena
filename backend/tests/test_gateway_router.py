"""Exercise the real loopback routes, clock, storage and inference boundaries offline."""
import asyncio
import json
from datetime import date, datetime
import time

from fastapi.testclient import TestClient
import pytest

from app import model_gateway
from app.gateway_inference import _DONE, _sse
from app.gateway_providers import Providers
from app.gateway_store import RouterStore
from app.gateway_tools import ToolServers
from test_model_gateway import ORIGIN

USAGE = {"prompt_tokens": 10, "completion_tokens": 4, "prompt_tokens_details": {"cached_tokens": 6}}
MODEL = "custom/local"
PROMPT = {"model": MODEL, "messages": [{"role": "user", "content": "sample"}]}


def run_reports(response):
    return [json.loads(line[6:])["run_usage"] for line in response.text.splitlines()
            if line.startswith("data: ") and '"run_usage"' in line]


def connect(client):
    return {"Origin": ORIGIN, "X-Gateway-CSRF": client.get("/local/session").json()["csrf"]}


@pytest.fixture
def router(tmp_path, monkeypatch):
    async def stream(self, provider, body, on_usage):
        assert provider == "custom"
        on_usage(USAGE)
        if body.tools and body.messages[-1].role == "user":
            for i, piece in enumerate(['{"id":', '2}']):
                part = {"index": 0, "function": {"arguments": piece}}
                if not i:
                    part.update(id="call-a")
                    part["function"]["name"] = "arena__list_feedback"
                yield _sse({"choices": [{"delta": {"tool_calls": [part]}}]})
            yield _sse({"choices": [{"delta": {}, "finish_reason": "tool_calls"}]})
        else:
            if body.tools:
                assert body.messages[-1].tool_call_id == "call-a"
                assert body.messages[-1].content == "queue empty"
            yield _sse({"choices": [{"delta": {"content": "done"}, "finish_reason": "stop"}]})
        yield _DONE

    monkeypatch.setattr(Providers, "stream", stream)
    path = tmp_path / "chatgpt.json"
    Providers(path.with_suffix(".providers.json")).save({
        "id": "custom", "model": "local", "base_url": "http://localhost:8766/v1", "api_key": "private-test-key"})
    return path


def test_client_scope_rotation_usage_and_restart(router):
    with TestClient(model_gateway.create_gateway(8765, router), base_url=ORIGIN) as client:
        headers = connect(client)
        for endpoint in ("apps", "tools", "schedules", "providers", "router"):
            assert client.post("/local/" + endpoint, json={}).status_code == 403
        app = {"name": "OpenClaw", "models": [MODEL]}
        created = client.post("/local/apps", json=app, headers=headers).json()
        bearer = {"Authorization": "Bearer " + created["key"]}
        assert client.get("/v1/models", headers=bearer).json()["data"][0]["id"] == MODEL
        assert "done" in client.post("/v1/chat/completions", headers=bearer, json=PROMPT).text
        denied = {**PROMPT, "model": "web-only"}
        assert client.post("/v1/chat/completions", headers=bearer, json=denied).status_code == 403
        with client.websocket_connect("ws://127.0.0.1:8765/ws", headers=bearer) as ws:
            assert ws.receive_json()["type"] == "ready"
            ws.send_json(denied)
            assert ws.receive_json()["error"]["code"] == "http_403"
            assert ws.receive_text() == "[DONE]"
        app["id"] = created["id"]
        assert "key" not in client.post("/local/apps", json=app, headers=headers).json()
        snapshot = client.post("/local/router", headers=headers)
        assert "private-test-key" not in snapshot.text and created["key"] not in snapshot.text
        assert snapshot.json()["usage"]["custom"]["session"]["requests"] == 1
    with TestClient(model_gateway.create_gateway(8765, router), base_url=ORIGIN) as client:
        headers = connect(client)
        assert client.get("/v1/models", headers=bearer).is_success
        usage = client.post("/local/router", headers=headers).json()["usage"]["custom"]
        assert usage["lifetime"]["input_tokens"] == 10 and usage["session"]["requests"] == 0
        rotated = client.post("/local/apps", json={**app, "rotate": True}, headers=headers).json()
        assert rotated["key"] != created["key"]
        assert client.get("/v1/models", headers=bearer).status_code == 401
        client.post("/local/apps", json={"id": app["id"], "delete": True}, headers=headers).raise_for_status()
        assert not client.post("/local/router", headers=headers).json()["apps"]


def test_agent_tool_loop_and_unattended_schedule(router, monkeypatch):
    from app.gateway_inference import ToolDefinition
    calls = []

    async def discover(self, ids, scheduled):
        assert ids == ["arena"]

        async def call(name, arguments):
            assert name == "arena__list_feedback" and arguments == {"id": 2}
            calls.append(scheduled)
            return "queue empty"
        return [ToolDefinition(type="function", function={"name": "arena__list_feedback"})], call

    monkeypatch.setattr(ToolServers, "discover", discover)
    class Clock(datetime):
        @classmethod
        def now(cls, tz=None):
            return cls(2027, 1, 2, 11, 17, tzinfo=tz)

    with TestClient(model_gateway.create_gateway(8765, router), base_url=ORIGIN) as client:
        headers = connect(client)
        reply = client.post("/local/chat", headers=headers, json={**PROMPT, "tool_ids": ["arena"]})
        assert reply.text.count("[DONE]") == 1 and "tool_activity" in reply.text and "done" in reply.text
        assert run_reports(reply) == [
            {"custom": {"requests": count, "input_tokens": 10 * count,
                        "output_tokens": 4 * count, "cached_input_tokens": 6 * count}}
            for count in (1, 2)
        ]
        assert reply.text.index('"tool_activity"') < reply.text.index('"tool_completed"')
        plan = dict(prompt="Read queue", model=MODEL, frequency="hourly", at=17)
        assert client.post("/local/schedules", headers=headers,
                           json={**plan, "tool_ids": ["third-party"]}).status_code == 422
        client.post("/local/schedules", headers=headers, json={**plan, "tool_ids": ["arena"]}).raise_for_status()
    monkeypatch.setattr("app.gateway_store.datetime", Clock)
    # Restart with no browser requests. The lifespan alone must start a due prompt.
    with TestClient(model_gateway.create_gateway(8765, router), base_url=ORIGIN) as client:
        storage = RouterStore(router.with_suffix(".router.sqlite3"))
        for _ in range(100):
            if storage.schedules()[0]["result"] == "done":
                break
            time.sleep(.02)
        assert calls == [False, True]
        state = client.post("/local/router", headers=connect(client)).json()
        assert state["schedules"][0]["result"] == "done"
        assert state["usage"]["custom"]["today"]["requests"] == 4
        # Prior requests and the just-completed scheduled prompt cannot carry over.
        result = client.post("/local/chat", headers=connect(client), json=PROMPT)
        assert run_reports(result) == run_reports(reply)[:1]


def test_agent_run_meter_counts_model_calls_not_tools(router, monkeypatch):
    from app.gateway_workspace import Workspace

    async def identity(self):
        return {"login": "owner"}

    async def call(self, name, args):
        assert name == "files_read"
        return "ok"

    async def stream(self, provider, body, on_usage):
        if body.messages[-1].role == "user":
            calls = [{"index": i, "id": f"call{i}", "function": {"name": "files_read", "arguments": "{}"}}
                     for i in range(2)]
            yield _sse({"choices": [{"delta": {"tool_calls": calls}, "finish_reason": "tool_calls"}]})
        else:
            assert len([m for m in body.messages if m.role == "tool"]) == 2
            yield _sse({"choices": [{"delta": {"content": "done"}, "finish_reason": "stop"}]})
        on_usage(USAGE)
        yield _sse({"choices": [], "usage": USAGE})
        yield _DONE

    monkeypatch.setattr(Workspace, "identity", identity)
    monkeypatch.setattr(Workspace, "call", call)
    monkeypatch.setattr(Providers, "stream", stream)
    with TestClient(model_gateway.create_gateway(8765, router), base_url=ORIGIN) as client:
        headers = connect(client)
        client.post("/local/mcp/config", headers=headers, json={"enabled": True, "selected": ["files_read"]}).raise_for_status()
        agent = dict(actor="worker", permissions={"files": "read"}, local_tools=["files_read"], budget=2000)
        response = client.post("/local/chat", headers=headers, json={**PROMPT, "agent": agent})
        assert "done" in response.text and '"error"' not in response.text
        assert [entry["custom"]["requests"] for entry in run_reports(response)] == [1, 2]
        client.post("/local/usage/tracking", headers=headers, json={"enabled": False}).raise_for_status()
        paused = client.post("/local/chat", headers=headers, json={**PROMPT, "agent": agent})
        assert "Completed" in paused.text and "28 tokens" not in paused.text and not run_reports(paused)


def test_tracking_pause_preserves_history_and_survives_restart(router):
    endpoint = "/local/usage/tracking"
    with TestClient(model_gateway.create_gateway(8765, router), base_url=ORIGIN) as client:
        headers = connect(client)
        assert client.post(endpoint, json={"enabled": False}).status_code == 403
        assert client.post(endpoint, headers=headers, json={"enabled": 0}).status_code == 422
        assert "done" in client.post("/local/chat", headers=headers, json=PROMPT).text
        snapshot = client.post("/local/router", headers=headers).json()
        assert snapshot["track_usage"] is True
        before = client.get("/local/session").json()["usage"]
        assert before[MODEL]["requests"] == 1
        assert not client.post(endpoint, headers=headers, json={"enabled": False}).json()["track_usage"]
        paused = client.post("/local/chat", headers=headers, json=PROMPT)
        assert "done" in paused.text and not run_reports(paused)
        assert client.get("/local/session").json()["usage"] == before
        assert client.post("/local/router", headers=headers).json()["usage"] == snapshot["usage"]
    with TestClient(model_gateway.create_gateway(8765, router), base_url=ORIGIN) as client:
        headers = connect(client)
        assert not client.post("/local/router", headers=headers).json()["track_usage"]
        assert "done" in client.post("/local/chat", headers=headers, json=PROMPT).text
        assert client.get("/local/session").json()["usage"] == {}
        assert client.post(endpoint, headers=headers, json={"enabled": True}).json()["track_usage"]
        assert "done" in client.post("/local/chat", headers=headers, json=PROMPT).text
        totals = client.post("/local/router", headers=headers).json()["usage"]["custom"]
        assert totals["lifetime"]["requests"] == 2 and totals["session"]["requests"] == 1


def test_local_calendar_and_single_dispatch(tmp_path):
    path = tmp_path / "clock.db"
    store = RouterStore(path)
    assert not path.stat().st_mode & 0o077
    for day in (date(2026, 12, 27), date(2026, 12, 28), date(2027, 1, 1)):
        store.record("web", USAGE, day)
    totals = store.usage(date(2027, 1, 1))["web"]
    assert [totals[p]["requests"] for p in ("today", "week", "lifetime")] == [1, 2, 3]
    assert totals["week"]["cached_input_tokens"] == 12
    job = store.schedule(dict(model=MODEL, prompt="Daily", frequency="daily", at=8))
    calls = []

    async def run(item):
        calls.append(item["prompt"])
        return "ok"

    async def clocks():
        now = datetime(2027, 1, 1, 8)
        await asyncio.gather(store.tick(now, run), RouterStore(path).tick(now, run))
        await store.tick(now.replace(minute=1), run)
        store.schedule({**job, "enabled": False})
        await store.tick(now.replace(day=2), run)
        store.schedule({**job, "enabled": True})
        await store.tick(now.replace(day=3), run)
    asyncio.run(clocks())
    assert calls == ["Daily", "Daily"]


def test_docker_sample_is_local_and_session_protected(router, monkeypatch):
    calls = []
    def snapshot(instance):
        calls.append(instance)
        return {"status": "healthy", "running": 3}
    monkeypatch.setattr(model_gateway.DockerHealth, "snapshot", snapshot)
    with TestClient(model_gateway.create_gateway(8765, router), base_url=ORIGIN) as client:
        path = "/local/docker-health"
        assert client.post(path).status_code == 403
        headers = connect(client)
        assert client.post(path, headers={**headers, "Origin": "https://example.org"}).status_code == 403
        assert not calls
        for _ in range(2):
            result = client.post(path, headers=headers)
            assert result.json() == {"status": "healthy", "running": 3}
            assert result.headers["cache-control"] == "no-store"
        assert calls[0] is calls[1]
