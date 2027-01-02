"""Loopback agent integration and local calendar boundaries, without live credentials."""
import asyncio
from datetime import datetime, timedelta
import json

from fastapi import HTTPException
import pytest

from app.gateway_inference import ChatRequest, _DONE, _sse
from app.gateway_router import Router
from app.gateway_store import RouterStore


def test_scheduler_slots(tmp_path, monkeypatch):
    class Clock(datetime):
        @classmethod
        def now(cls):
            return cls(2031, 1, 6, 8, 55, 45)

    monkeypatch.setattr("app.gateway_store.datetime", Clock)
    store = RouterStore(tmp_path / "router.db")
    start = Clock.now().replace(second=0)
    seen = []

    async def run(job):
        seen.append(job["frequency"])
        return "ok"

    def add(freq, at, **extra):
        return store.schedule(dict(model="local", prompt="report", frequency=freq, at=at, **extra))

    for freq, at in [("minutely", 5), ("hourly", 0), ("daily", 9)]:
        add(freq, at)
    add("weekly", 9, weekday=start.weekday())
    for freq, at in [("minutely", 0), ("hourly", 60), ("daily", 24), ("weekly", 0)]:
        with pytest.raises(HTTPException):
            add(freq, at)
    with pytest.raises(HTTPException):
        add("weekly", 5, weekday=7)
    asyncio.run(store.tick(start + timedelta(minutes=4), run))
    assert not seen
    due = start + timedelta(minutes=5)
    for _ in range(2):
        asyncio.run(RouterStore(store.path).tick(due, run))
    assert sorted(seen) == ["daily", "hourly", "minutely", "weekly"]
    seen.clear()
    asyncio.run(store.tick(due + timedelta(days=1), run))
    assert sorted(seen) == ["daily", "hourly", "minutely"]


@pytest.mark.parametrize("mode,scheduled,allow,cost,expected", [
    ("ask", False, True, 10, True), ("ask", False, False, 10, False),
    ("auto", True, False, 10, False), ("auto", True, True, 10, True),
    ("read", False, True, 10, False), ("auto", False, True, 1000, False),
    ("auto", False, True, None, False),
])
def test_agent_dispatch(tmp_path, monkeypatch, mode, scheduled, allow, cost, expected):
    runtime = Router(tmp_path / "auth.json").agents
    selected = ["files_read", "files_write"]
    runtime.local.configure(dict(enabled=True, selected=selected))
    workspace = runtime.workspace("worker")
    calls = []

    async def identity():
        return {"login": "owner"}

    async def invoke(name, args):
        calls.append((name, args))
        return "ok"

    monkeypatch.setattr(workspace, "identity", identity)
    monkeypatch.setattr(workspace, "call", invoke)
    monkeypatch.setattr(runtime, "workspace", lambda actor: workspace)

    async def prepare(body):
        names = {t.function.name for t in body.tools}
        assert "files_search" not in names and "files_list" not in names
        assert "files_read" in names and "git_push" not in names
        assert ("files_write" in names) == (mode != "read" and (not scheduled or allow))

        async def frames():
            if len(calls):
                assert body.messages[-1].role == "tool"
                yield _sse({"choices": [{"delta": {"content": "complete"}, "finish_reason": "stop"}]})
            else:
                fn = {"name": "files_write", "arguments": '{"path":'}
                for part in [fn, {"arguments": '"test.py","content":"hello"}'}]:
                    delta = {"tool_calls": [{"index": 0, "id": "call1", "function": part}]}
                    yield _sse({"choices": [{"delta": delta, "finish_reason": "tool_calls"}]})
            if cost:
                yield _sse({"usage": {"prompt_tokens": cost - 1, "completion_tokens": 1}})
            yield _DONE
        return frames()

    async def run():
        body = ChatRequest(model="test", messages=[{"role": "user", "content": "edit"}])
        cfg = dict(actor="worker", local_tools=selected, permissions={"files": mode}, budget=1000, unattended_writes=allow)
        frames = await runtime.stream(body, [], prepare, cfg, scheduled)
        results = []
        async for frame in frames:
            if frame != _DONE:
                packet = json.loads(frame.removeprefix("data: "))
                if "approval" in packet:
                    assert not scheduled and mode == "ask"
                    runtime.pending[packet["approval"]["id"]].set_result(allow)
                results.append(packet)
        assert any("error" in packet for packet in results) != expected

    asyncio.run(run())
    assert len(calls) == int(expected)
    assert not runtime.pending and not runtime.active
    assert "hello" not in str(runtime.store.recent())


def test_scheduled_local_tools_never_expand_and_revocation_blocks_dispatch(tmp_path, monkeypatch):
    from app.gateway_agent import AgentTurn
    from app.gateway_inference import ToolCall
    from app.gateway_store import AgentConfig

    runtime = Router(tmp_path / "state.json").agents
    runtime.local.configure(dict(enabled=True, selected=["files_read", "files_write", "files_search"]))
    workspace = runtime.workspace("worker")

    async def identity():
        return {}

    async def forbidden(*args):
        pytest.fail("Disabled function reached workspace")

    monkeypatch.setattr(workspace, "identity", identity)
    monkeypatch.setattr(workspace, "call", forbidden)
    monkeypatch.setattr(runtime, "workspace", lambda actor: workspace)

    async def run():
        cfg = AgentConfig(actor="worker", permissions={"files": "auto"}, budget=2000,
                          local_tools=["files_read", "files_list"], unattended_writes=True)
        body = ChatRequest(model="test", messages=[{"role": "user", "content": "read"}])
        turn = AgentTurn(runtime, body, cfg, True)
        await turn.setup([])
        assert set(turn.bindings) == {"files_read"}
        legacy = AgentTurn(runtime, body, cfg.model_copy(update={"local_tools": None}), True)
        with pytest.raises(HTTPException, match="No permitted tools"):
            await legacy.setup([])
        runtime.local.configure(dict(enabled=False, selected=["files_read"]))
        call = ToolCall(id="r", function={"name": "files_read", "arguments": '{"path":"README.md"}'})
        with pytest.raises(HTTPException, match="disabled"):
            async for _ in turn.dispatch(call):
                pass

    asyncio.run(run())


def test_close_releases_actor_when_validation_cleanup_raises(monkeypatch):
    import asyncio
    from types import SimpleNamespace
    from unittest.mock import AsyncMock, Mock
    import pytest
    from app.gateway_agent import AgentTurn, validation

    turn = object.__new__(AgentTurn)
    turn.cfg = SimpleNamespace(actor="worker")
    turn.runtime = SimpleNamespace(active={"worker": turn})
    turn.validation = SimpleNamespace(job=object())
    turn.agent = SimpleNamespace(close=AsyncMock())
    cleanup = Mock(side_effect=OSError("cleanup failed"))
    monkeypatch.setattr(validation.git, "cleanup_validation", cleanup)
    with pytest.raises(OSError, match="cleanup failed"):
        asyncio.run(turn.close())
    assert not turn.runtime.active
    turn.agent.close.assert_awaited_once()
    cleanup.assert_called_once_with(turn.validation.job)
