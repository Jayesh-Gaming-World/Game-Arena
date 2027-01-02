"""Local agent profile storage, consent and execution boundaries."""
import asyncio
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime

import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient

from app.gateway_agent import AgentTurn
from app.gateway_inference import ChatRequest, ToolCall, _DONE, _sse
from app.gateway_providers import Providers
from app.gateway_router import Router
from app.gateway_workspace import Workspace
from app.model_gateway import create_gateway
from test_model_gateway import ORIGIN

PATH = "/local/agent/profiles"
BASE = dict(actor="solver", revision=0, permissions={"github": "read"},
            budget=20000, local_tools=[], tool_ids=[])


def headers(client):
    return {"Origin": ORIGIN, "X-Gateway-CSRF": client.get("/local/session").json()["csrf"]}


def test_profile_crud_and_concurrent_edit(tmp_path):
    path = tmp_path / "router.json"
    with TestClient(create_gateway(8765, path), base_url=ORIGIN) as c:
        h = headers(c)
        assert c.post(PATH, json=BASE).status_code == 403
        first = c.post(PATH, json=BASE, headers=h).raise_for_status().json()
        assert first["actor"] == "solver" and first["revision"] > 0
        assert c.post(PATH, json=BASE, headers=h).status_code == 409
        assert c.post(PATH, json=first, headers=h).json() == first
        with ThreadPoolExecutor(max_workers=2) as pool:
            responses = list(pool.map(lambda b: c.post(PATH, json=dict(first, budget=b), headers=h), [3000, 5000]))
        assert sorted(r.status_code for r in responses) == [200, 409]
        changed = next(r.json() for r in responses if r.status_code == 200)
        assert changed["revision"] > first["revision"]
        assert changed["budget"] in [3000, 5000]
    with TestClient(create_gateway(8765, path), base_url=ORIGIN) as c:
        h = headers(c)
        assert c.post("/local/router", json={}, headers=h).json()["profiles"] == [changed]
        deletion = dict(actor="solver", delete=True, revision=first["revision"])
        assert c.post(PATH, json=deletion, headers=h).status_code == 409
        deletion["revision"] = changed["revision"]
        assert c.post(PATH, json=deletion, headers=h).json() == {"ok": True}
        assert not c.post("/local/router", json={}, headers=h).json()["profiles"]
        recreated = c.post(PATH, json=BASE, headers=h).json()
        assert recreated["revision"] > changed["revision"]


@pytest.mark.parametrize("extra", [
    dict(api_key="private"), dict(verified=True), dict(unattended_writes=True),
    dict(model="pinned"), dict(actor="../unsafe"), dict(actor="a--b"),
    dict(permissions={"root": "auto"}), dict(tool_ids=["unknown"]),
    dict(permissions={"arena": "read"}), dict(local_tools=["files_write"]),
    dict(budget=True), dict(revision=-1),
])
def test_profile_rejects_untrusted_fields(tmp_path, extra):
    with TestClient(create_gateway(8765, tmp_path / "router.json"), base_url=ORIGIN) as c:
        h = headers(c)
        assert c.post(PATH, json=dict(BASE, **extra), headers=h).status_code == 422
        assert not c.post("/local/router", json={}, headers=h).json()["profiles"]


def test_profile_switches_models_without_widening_access(tmp_path, monkeypatch):
    path = tmp_path / "test.json"
    providers = Providers(path.with_suffix(".providers.json"))
    providers.save(dict(id="custom", model="one", base_url="http://localhost:1111/v1"))
    providers.save(dict(id="openai", model="two", api_key="dummy"))
    seen, identities = [], []

    async def identity(self):
        identities.append(self.actor)
        return {}

    async def stream(self, provider, body, on_usage):
        seen.append((body.model, [t.function.name for t in body.tools]))
        yield _sse({"choices": [{"delta": {"content": "ok"}, "finish_reason": "stop"}]})
        yield _DONE

    monkeypatch.setattr(Workspace, "identity", identity)
    monkeypatch.setattr(Providers, "stream", stream)
    with TestClient(create_gateway(8765, path), base_url=ORIGIN) as c:
        h = headers(c)
        def post(route, **kw):
            return c.post("/local/" + route, headers=h, json=kw)

        post("mcp/config", enabled=True, selected=["files_read", "files_write"]).raise_for_status()
        saved = c.post(PATH, json=dict(BASE, permissions={"files":"ask"}, local_tools=["files_read"]),
                       headers=h).raise_for_status().json()
        ref = dict(actor="solver", profile_revision=saved["revision"])
        msg = dict(messages=[{"role":"user", "content":"hello"}], agent=ref)
        for model in ["custom/one", "openai/two"]:
            assert "ok" in post("chat", model=model, **msg).raise_for_status().text
        assert identities == ["solver", "solver"]
        assert seen == [("custom/one", ["files_read"]), ("openai/two", ["files_read"])]
        assert post("chat", model="custom/one", **msg, tool_ids=["arena"]).status_code == 422
        assert post("chat", model="custom/one", messages=msg["messages"],
                    agent=dict(ref, permissions={"files":"auto"})).status_code == 422
        post("mcp/config", enabled=False, selected=["files_read"]).raise_for_status()
        assert post("chat", model="custom/one", **msg).status_code == 422
        assert len(seen) == 2


def test_profile_revision_invalidates_approval_and_schedule(tmp_path):
    router = Router(tmp_path / "test.json")
    runtime = router.agents
    runtime.local.configure(dict(enabled=True, selected=["terminal_run"]))
    from app.gateway_store import AgentProfile
    profile = AgentProfile(**dict(BASE, permissions={"terminal":"ask"}, local_tools=["terminal_run"]))
    saved = router.store.edit_profile(profile.actor, 0, profile)
    revision = saved["revision"]
    ref = dict(actor="solver", profile_revision=revision)
    router.store.schedule(dict(agent=ref, frequency="daily", at=9, prompt="test", model="test"))

    async def run():
        cfg = runtime.resolve(ref, [])
        turn = AgentTurn(runtime, ChatRequest(model="test", messages=[{"role":"user","content":"test"}]),
                         cfg, False, revision)
        async def denied(*args):
            pytest.fail("A stale profile reached execution")
        for entry in turn.workspace.definitions():
            turn.add(*entry, denied)
        call = ToolCall(id="call", function={"name":"terminal_run", "arguments":'{"command":"pwd"}'})
        pending = turn.dispatch(call)
        assert "approval" in await anext(pending)
        router.store.edit_profile("solver", revision)
        next(iter(runtime.pending.values())).set_result(True)
        with pytest.raises(HTTPException, match="deleted"):
            await anext(pending)
        await router.store.tick(datetime(2031,1,1,9), lambda job: router.scheduled(job, denied))
        assert "Profile unavailable" in router.store.schedules()[0]["error"]

    asyncio.run(run())


def test_profile_checkout_rechecks_revision_and_write_permissions(tmp_path, monkeypatch):
    from types import SimpleNamespace
    from unittest.mock import AsyncMock
    from app.gateway_store import AgentProfile

    router = Router(tmp_path / "profile.json")
    profile = AgentProfile(**dict(BASE, permissions={"github": "auto", "arena": "auto"}, tool_ids=["arena"]))
    revision = router.store.edit_profile(profile.actor, 0, profile)["revision"]
    cfg = router.agents.resolve(dict(actor="solver", profile_revision=revision), ["arena"])
    turn = AgentTurn(router.agents, ChatRequest(model="test", messages=[{"role":"user", "content":"test"}]),
                     cfg, False, revision)
    turn.agent = SimpleNamespace(claim={"pr_number": 7, "head_sha": "a" * 40}, check_claim=AsyncMock())
    for entry in turn.workspace.definitions():
        turn.add(*entry, turn.workspace_call)

    async def checkout(workspace, number, head, verify):
        await verify()
        return workspace, "checked out"

    monkeypatch.setattr("app.agent_sandbox.turn.checkout_job", checkout)
    assert asyncio.run(turn.workspace_call("git_checkout_pr", {"number": 7})) == "checked out"
    turn.check_permission("github", "github_merge_pr", True, True)
    with pytest.raises(HTTPException, match="permission changed"):
        turn.check_permission("github", "github_merge_pr", True, False)
    cfg.permissions["github"] = "read"
    with pytest.raises(HTTPException, match="permission changed"):
        asyncio.run(turn.workspace_call("git_checkout_pr", {"number": 7}))
    cfg.permissions["github"] = "auto"
    router.store.edit_profile("solver", revision)
    with pytest.raises(HTTPException, match="deleted"):
        asyncio.run(turn.workspace_call("git_checkout_pr", {"number": 7}))
