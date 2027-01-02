import asyncio
import json
from types import SimpleNamespace
from unittest.mock import patch

from app.gateway_agent import AgentTurn
from app.gateway_batching import sandbox_read
from app.gateway_workspace import Workspace
from test_gateway_agent_arena import Arena


def test_sandbox_required_for_terminal_overlap(tmp_path):
    turn = object.__new__(AgentTurn)
    turn.workspace = Workspace(tmp_path)
    turn.bindings = {"terminal_run": ("terminal", True, False, None)}
    call = SimpleNamespace(function=SimpleNamespace(name="terminal_run", arguments='{"command":"pwd"}'))
    with patch.dict("sys.modules", {"app.agent_sandbox.commands": None}):
        assert not turn.parallel_read(call)
    with patch("app.gateway_batching.sandbox_read", return_value=True):
        assert turn.parallel_read(call)
        turn.bindings["terminal_run"] = ("terminal", True, True, None)
        assert not turn.parallel_read(call)
        turn.bindings["terminal_run"] = ("terminal", True, False, None)
        turn.workspace = object()
        assert not turn.parallel_read(call)
    for data in ["not JSON", "[]", "{}", '{"command":"pwd","actor":"other"}',
                 *[json.dumps({"command": c}) for c in ("npm test", "pytest", "cat ../x", "ls && pwd", "pwd; ls")]]:
        assert not sandbox_read(data)


def test_arena_reads_do_not_hold_claim_lock():
    async def test():
        agent = Arena().agent()
        await agent.connect()
        both = asyncio.Event()
        active = 0

        async def rpc(tool, **args):
            nonlocal active
            active += 1
            if active == 2:
                both.set()
            await asyncio.wait_for(both.wait(), 2)
            return {"ok": True}

        agent._rpc = rpc
        try:
            await asyncio.gather(*(agent.call("arena__who_am_i", {}) for _ in range(2)))
        finally:
            await agent.close()
    asyncio.run(test())


def test_installed_sandbox_classifies_only_parsed_workspace_commands(tmp_path):
    turn = object.__new__(AgentTurn)
    turn.workspace = Workspace(tmp_path)
    turn.bindings = {"terminal_run": ("terminal", True, False, None)}
    for cmd in ("pwd", "ls docs/agents", "cat README.md", "head -n 1 README.md",
                "wc -l AGENTS.md", "grep -n fastapi backend/requirements.txt"):
        call = SimpleNamespace(function=SimpleNamespace(name="terminal_run", arguments=json.dumps({"command": cmd})))
        assert turn.parallel_read(call)
