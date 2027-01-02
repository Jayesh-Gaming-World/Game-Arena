"""Run CLI requests through the portal with an isolated workspace and SQLite store."""
import asyncio
from concurrent.futures import ThreadPoolExecutor
import time
from unittest.mock import AsyncMock

from fastapi.testclient import TestClient
import pytest

from app.gateway_store import AgentProfile, RouterStore
from app.gateway_workspace import Workspace
from app.model_gateway import create_gateway
from test_model_gateway import ORIGIN


def test_sandbox_http(tmp_path, monkeypatch):
    state = tmp_path / "state.json"
    app = create_gateway(8765, state)
    store = RouterStore(state.with_suffix(".router.sqlite3"))
    store.registered("ryan", "model", "login", save=True)
    with TestClient(app, base_url=ORIGIN) as client:
        headers = {"Origin": ORIGIN, "X-Gateway-CSRF": client.get("/local/session").json()["csrf"]}

        def post(**data):
            return client.post("/local/sandbox", headers=headers, json=data)

        assert client.post("/local/sandbox", json={"action":"status"}).status_code == 403
        assert "terminal_run" in post(action="status").json()["operations"]["terminal"]
        assert post(action="status", actor="../ryan").status_code == 422
        assert post(action="logs", actor="sam").status_code == 403
        args = dict(action="exec", actor="ryan", command="pwd")
        assert post(**args, allow=True).status_code == 422
        assert post(**args).status_code == 403
        assert client.post("/local/mcp/config", headers=headers,
                           json={"enabled":True, "selected":["terminal_run"]}).is_success
        assert post(**args).status_code == 403  # No saved profile yet.
        profile = AgentProfile(actor="ryan", revision=0, permissions={"terminal": "ask"},
                               budget=1000, local_tools=["terminal_run"], tool_ids=[])
        store.edit_profile("ryan", 0, profile)
        monkeypatch.setattr(Workspace, "_verify", AsyncMock())
        with ThreadPoolExecutor() as pool:
            future = pool.submit(post, **args)
            for _ in range(100):
                pending = client.post("/local/router", headers=headers, json={}).json()["local_mcp"]["requests"]
                if pending:
                    break
                time.sleep(.01)
            assert pending[0]["actor"] == "ryan"
            assert post(**args).status_code == 409
            assert client.post("/local/mcp/config", headers=headers,
                               json={"enabled":False, "selected":[]}).is_success
            assert future.result(timeout=5).status_code == 403
        logs = post(action="logs", actor="ryan").json()["activity"]
        assert logs and all(set(row) == {"at","tool","status"} for row in logs)


def test_local_read_and_docker_routing(tmp_path):
    ws = Workspace(tmp_path, actor="ryan")
    ws._verify = AsyncMock()
    ws._docker = AsyncMock(return_value="Exit 0\nok")
    async def check():
        assert await ws.call("terminal_run", {"command":"pwd"}) == "Exit 0\n/workspace"
        ws._docker.assert_not_awaited()
        for name, args in (("docker_test", {"path":"tools/foo.test.mjs"}), ("docker_build", {}),
                           ("terminal_run", {"command":"npm run dev"})):
            assert "Exit 0" in await ws.call(name, args)
            ws._docker.assert_awaited_with(name, args)
    asyncio.run(check())


def test_saved_profile_cannot_widen_global_or_local_permissions(tmp_path):
    from types import SimpleNamespace
    from fastapi import HTTPException
    from app.agent_sandbox.permissions import permissions

    store = RouterStore(tmp_path / "cli.sqlite3")
    store.registered("ryan", "model", "login", save=True)
    profile = SimpleNamespace(local_tools=["terminal_run"])
    limits = SimpleNamespace(tool_mode=lambda *args: "disabled")
    store.profiles = lambda: [dict(actor="ryan", revision=1)]
    store.profile = lambda actor, rev: profile
    store.agent_permissions = lambda: limits
    runtime = SimpleNamespace(store=store, local=SimpleNamespace(allowed=lambda: {"terminal_run", "docker_test"}))
    with pytest.raises(HTTPException):
        permissions(runtime, "ryan", "terminal", "terminal_run")
    limits.tool_mode = lambda *args: "ask"
    assert permissions(runtime, "ryan", "terminal", "terminal_run") == ("ask", 1)
    with pytest.raises(HTTPException):
        permissions(runtime, "ryan", "docker", "docker_test")
    runtime.local.allowed = lambda: set()
    with pytest.raises(HTTPException):
        permissions(runtime, "ryan", "terminal", "terminal_run")
