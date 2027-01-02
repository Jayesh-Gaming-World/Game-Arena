"""Exercise enforcement independently of profile widgets, including live revocation."""
import asyncio
from types import SimpleNamespace

from fastapi import HTTPException
import pytest

from app import gateway_policy
from app.gateway_agent import AgentTurn
from app.gateway_inference import ChatRequest, ToolCall
from app.gateway_router import Router
from app.gateway_store import AgentConfig
from app.tool_ceiling import rule


def test_central_item_and_group_modes():
    policy = {"arena": "ask", "arena.who_am_i": "ask", "files": "read",
              "files.files_search": "disabled", "terminal": "disabled"}
    assert rule(policy, "arena", "arena__who_am_i", False) == "ask"
    assert rule(policy, "arena", "list_feedback", False) == "allow"
    assert rule(policy, "arena", "create_feedback", True) == "ask"
    assert rule(policy, "files", "files_write", True) == "disabled"
    assert rule(policy, "files", "files_read", False) == "allow"
    assert rule(policy, "files", "files_search", False) == "disabled"
    assert rule(policy, "terminal", "terminal_run", True) == "disabled"


def test_live_restrictions_and_approval_fencing(tmp_path, monkeypatch):
    runtime = Router(tmp_path / "auth.json").agents
    state = {"revision": 1, "role": "contributor",
             "policies": {"contributor": {"github.git_status": "ask"}}}

    async def current(_):
        return dict(state)

    monkeypatch.setattr(gateway_policy, "current", current)
    calls = []

    async def invoke(name, args):
        calls.append(name)
        return "ok"

    async def run():
        body = ChatRequest(model="test", messages=[{"role": "user", "content": "check"}])
        cfg = AgentConfig(actor="worker", permissions={"github": "auto"}, budget=2000)
        turn = AgentTurn(runtime, body, cfg, False)
        turn.central = await current(None)
        tool = SimpleNamespace(function=SimpleNamespace(name="git_status"))
        turn.add("github", False, tool, invoke)
        call = ToolCall(id="read", function={"name": "git_status", "arguments": "{}"})
        frames = turn.dispatch(call)
        assert "approval" in await anext(frames)
        state["revision"] += 1
        state["policies"] = {"contributor": {"github": "disabled"}}
        next(iter(runtime.pending.values())).set_result(True)
        with pytest.raises(HTTPException) as error:
            [event async for event in frames]
        assert error.value.status_code == 409
        with pytest.raises(HTTPException) as error:
            [event async for event in turn.dispatch(call)]
        assert error.value.status_code == 403 and not calls
        state["policies"] = {"contributor": {"github.git_status": "ask"}}
        turn.scheduled = True
        with pytest.raises(HTTPException):
            [event async for event in turn.dispatch(call)]
        assert not runtime.pending and not calls
        turn.scheduled = False
        state["policies"] = {"contributor": {"github": "auto"}}
        turn.add("github", True, SimpleNamespace(function=SimpleNamespace(name="git_push")), invoke)
        assert turn.bindings["git_push"][2] is True
        assert [event async for event in turn.dispatch(call)]
        assert calls == ["git_status"]

    asyncio.run(run())
