"""Exercise real turn dispatch with isolated, in-memory tool implementations."""
import asyncio
import json

import pytest

from app.gateway_agent import AgentTurn
from app.gateway_inference import ChatRequest, ToolCall
from app.gateway_router import Router
from app.gateway_store import AgentConfig


@pytest.fixture
def turn(tmp_path, monkeypatch):
    async def inherited(_):
        return {"revision": 0, "role": "contributor", "policies": {"contributor": {}}}

    monkeypatch.setattr("app.gateway_policy.current", inherited)
    runtime = Router(tmp_path / "auth.json").agents
    selected = ["files_read", "files_write", "docker_build"]
    runtime.local.configure(dict(enabled=True, selected=selected))
    body = ChatRequest(model="test", messages=[{"role": "user", "content": "inspect"}])
    cfg = AgentConfig(actor="worker", permissions={"files": "auto", "github": "read",
                      "arena": "read", "docker": "auto"}, budget=2000, local_tools=selected)
    return AgentTurn(runtime, body, cfg, False)


def reads(turn, invoke):
    turn.bindings.update({
        "github_list_prs": ("github", False, False, invoke),
        "files_read": ("files", False, False, invoke),
        "arena__list_feedback": ("arena", False, False, invoke),
    })
    return ["github_list_prs", "files_read", "arena__list_feedback"]


async def dispatch(turn, names, approve=None):
    calls = [ToolCall(id=f"call{i}", function={"name": name, "arguments": json.dumps({"i": i})})
             for i, name in enumerate(names)]
    async for frame in turn.dispatch_calls(calls):
        packet = json.loads(frame.removeprefix("data: "))
        if "approval" in packet:
            assert approve is not None
            approve(packet["approval"])


def test_reads_overlap_in_threes_and_keep_model_order(turn):
    async def run():
        active = peak = 0
        finished = []
        third = asyncio.Event()

        async def invoke(name, args):
            nonlocal active, peak
            i = args["i"]
            active += 1
            peak = max(active, peak)
            await asyncio.sleep(0)
            if i == 0:
                await third.wait()
            finished.append(i)
            if i == 2:
                third.set()
            active -= 1
            return f"result{i}"

        names = reads(turn, invoke) * 2
        await asyncio.wait_for(dispatch(turn, names), 5)
        assert peak == 3
        assert finished.index(2) < finished.index(0)
        assert turn.remaining == 32 - len(names)
        assert [(m.tool_call_id, m.content) for m in turn.body.messages[1:]] == [
            (f"call{i}", f"result{i}") for i in range(len(names))
        ]

    asyncio.run(run())


@pytest.mark.parametrize("name,group,mutating,ask", [
    ("files_write", "files", True, False),
    ("files_write", "files", True, True),
    ("files_read", "files", False, True),
    ("docker_build", "docker", True, False),
    ("browser_snapshot", "browser", False, False),
    ("external_lookup", "custom", False, False),
])
def test_barriers_finish_before_later_reads(turn, name, group, mutating, ask):
    events = []

    async def invoke(tool, args):
        events.append(("start", tool))
        await asyncio.sleep(0)
        events.append(("finish", tool))
        return tool

    def approve(request):
        events.append(("approval", request["tool"]))
        turn.runtime.pending[request["id"]].set_result(True)

    before, _, after = reads(turn, invoke)
    turn.bindings[name] = (group, mutating, ask, invoke)
    asyncio.run(asyncio.wait_for(dispatch(turn, [before, name, after], approve), 5))
    assert events == [
        ("start", before), ("finish", before),
        *([("approval", name)] if ask else []),
        ("start", name), ("finish", name),
        ("start", after), ("finish", after),
    ]
    assert not turn.runtime.pending


def test_cancelling_turn_drains_readers_and_skips_later_write(turn):
    async def run():
        started, stopped = [], []
        ready, block = asyncio.Event(), asyncio.Event()

        async def invoke(name, args):
            started.append(name)
            if len(started) == 3:
                ready.set()
            try:
                await block.wait()
            finally:
                stopped.append(name)

        names = reads(turn, invoke)
        turn.bindings["files_write"] = ("files", True, False, invoke)
        task = asyncio.create_task(dispatch(turn, [*names, "files_write"]))
        await asyncio.wait_for(ready.wait(), 5)
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task
        assert sorted(started) == sorted(stopped) == sorted(names)
        assert len(turn.body.messages) == 1

    asyncio.run(run())


def test_read_failure_preserves_batch_order_and_defers_following_write(turn):
    from fastapi import HTTPException

    async def invoke(name, args):
        assert name != "files_write"
        if name == "files_read":
            raise HTTPException(404, "Missing file")
        await asyncio.sleep(0)
        return name

    names = reads(turn, invoke)
    turn.bindings["files_write"] = ("files", True, False, invoke)
    asyncio.run(dispatch(turn, [*names, "files_write"]))
    replies = turn.body.messages[1:]
    assert [m.tool_call_id for m in replies] == ["call0", "call1", "call2", "call3"]
    assert replies[0].content == names[0] and replies[2].content == names[2]
    assert json.loads(replies[1].content)["recoverable"]
    assert json.loads(replies[3].content)["code"] == "deferred"
