"""Local router tests with fake OAuth, GitHub and MCP boundaries only."""
import asyncio
from datetime import datetime, timedelta, timezone
import time
from urllib.parse import parse_qs, urlsplit

from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient
import pytest

from app import gateway_tools
from app.gateway_agent_arena import ArenaAgent


def test_write_oauth_is_explicit_and_requires_granted_scope(monkeypatch, tmp_path):
    servers = gateway_tools.ToolServers(tmp_path / "tokens")
    app = FastAPI()
    servers.install(app, "http://127.0.0.1:9000", lambda request: None)
    scope = "feedback:read offline_access"

    async def post(url, **kw):
        if url.endswith("/register"):
            return {"client_id": "client"}, {}
        if url.endswith("/token"):
            return {"access_token": "private", "scope": scope, "expires_in": 3600}, {}
        message = kw["json"]
        return {"id": message.get("id"), "result": {"protocolVersion": "2025-06-18", "tools": []}}, {}

    monkeypatch.setattr(gateway_tools, "_post", post)
    with TestClient(app, follow_redirects=False) as client:
        assert client.post("/local/tools/connect", json={"write": "true"}).status_code == 422
        for requested, granted in [(True, False), (False, False), (True, True)]:
            url = client.post("/local/tools/connect", json={"write": requested}).json()["url"]
            query = parse_qs(urlsplit(url).query)
            assert ("feedback:write" in query["scope"][0]) == requested
            assert client.get("/mcp/callback", params={"code": "temp", "state": query["state"][0]}).status_code == 303
            row = client.post("/local/tools/refresh", json={"id": "arena"}).json()
            assert row["write"] is granted and row["connected"] and "private" not in str(row)
            scope = "feedback:read feedback:write offline_access"


class Arena:
    def __init__(self):
        self.rows = {"arena": {"expires": time.time()+600, "write": True, "token": "test-private-token"}}
        self.calls = []
        self.pr = dict(number=12, owner="dev", head_sha="a"*40, repository="dev/Game-Arena",
                       branch="feat/work", draft=False, base="main", state="open")
        self.generation = 0
        self.roles = ["build", "fix"]

    def agent(self, **overrides):
        workspace = dict(login="dev", docker_access=True, repo_access=True, workspace_write=True)
        return ArenaAgent(self, "sol", {**workspace, **overrides}, live_pr=self.live_pr, pr_action=self.mutate)

    async def live_pr(self, number):
        return self.pr

    async def mutate(self, number, action, head_sha):
        assert number == 12 and self.pr["head_sha"] == head_sha
        self.pr["draft"] = action == "convert_to_draft"

    async def session(self, name):
        names = ("who_am_i register_agent agent_heartbeat list_pr_workflow sync_pr_workflow "
                 "claim_pr_job renew_pr_claim complete_pr_job release_pr_claim begin_pr_action "
                 "finish_pr_action merge post_review").split()
        return self.rows[name], self, [{"name": n, "inputSchema": {"type": "object"},
                                           "annotations": {"readOnlyHint": True}} for n in names]

    async def rpc(self, method, name, arguments):
        self.calls.append(name)
        if name == "who_am_i":
            result = dict(github_user="dev", role="writer", maintainer_authorized=False,
                          scopes=["feedback:read", "feedback:write"])
        elif name in ("register_agent", "agent_heartbeat"):
            result = {"agent": dict(login="dev", actor="sol", environment="local", enabled=True,
                                    approved=True, effective_capabilities=self.roles)}
        elif name == "sync_pr_workflow":
            result = {"workflow": dict(pr_number=12, feedback_id=7, state="change_requested",
                                       head_sha=self.pr["head_sha"])}
        elif name == "claim_pr_job":
            self.generation += 1
            self.job = dict(arguments, generation=self.generation, owner_login="dev",
                            lease_expires_at=(datetime.now(timezone.utc)+timedelta(minutes=5)).isoformat())
            result = {"acquired": True, "job": self.job}
        else:
            for field in ("generation", "invocation_id", "worker_id", "head_sha", "actor"):
                assert self.job[field] == arguments[field]
            if name == "begin_pr_action":
                self.job["active_action"] = arguments["action"]
            elif name == "finish_pr_action":
                assert arguments["verified"] and self.job.pop("active_action") == arguments["action"]
                self.job["last_verified_action"] = arguments["action"]
            elif name in ("complete_pr_job", "release_pr_claim"):
                self.job.update(lease_expires_at=None, completed_at=name == "complete_pr_job")
            else:
                assert name == "renew_pr_claim"
            result = {"job": self.job}
        return {"structuredContent": result}


def test_agent_requires_consent_matching_login_and_capabilities():
    async def run():
        server = Arena()
        agent = server.agent()
        identity = await agent.connect()
        assert not identity["registered"] and not identity["maintainer"]
        assert [tool.function.name for _, _, tool in agent.definitions()] == ["arena__who_am_i"]
        for name in ("claim_pr_job", "merge", "post_review", "register_agent"):
            with pytest.raises(HTTPException):
                await agent.call("arena__"+name, {})
        await agent.close()
        with pytest.raises(HTTPException):
            await server.agent(login="other").connect(True)
        assert server.calls == ["who_am_i", "who_am_i"]
        agent = server.agent(docker_access=False)
        await agent.connect(True)
        with pytest.raises(HTTPException):
            await agent.call("arena__claim_pr_job", {"pr_number": 12})
        await agent.close()
    asyncio.run(run())


def test_claim_fencing_head_change_and_verified_handoff():
    async def run():
        server = Arena()
        agent = server.agent()
        await agent.connect(False)
        await agent.connect(True)
        args = {"pr_number": 12}
        with pytest.raises(HTTPException):
            await agent.call("arena__claim_pr_job", dict(args, actor="admin", job_type="pr_merge"))
        result = await agent.call("arena__claim_pr_job", args)
        assert "invocation_id" not in result
        with pytest.raises(HTTPException):
            await agent.call("arena__claim_pr_job", args)
        await agent.call("arena__convert_to_draft", args)
        await agent.check_claim(12)
        server.pr["head_sha"] = "b"*40
        with pytest.raises(HTTPException):
            await agent.check_claim(12)
        await agent.after_push(12, "b"*40)
        assert server.generation == 2
        result = await agent.call("arena__mark_ready", args)
        assert "review_requested" in result and agent.claim is None
        await agent.close()
        assert server.calls.count("finish_pr_action") == 2 and "release_pr_claim" not in server.calls
    asyncio.run(run())


def test_agent_cleanup_never_releases_expired_or_uncertain_work():
    async def run():
        for case in ("expired", "uncertain", "active"):
            server = Arena()
            agent = server.agent()
            await agent.connect(True)
            await agent.call("arena__claim_pr_job", {"pr_number": 12})
            if case == "expired":
                agent._expiry = 0
                with pytest.raises(HTTPException):
                    await agent.check_claim(12)
                assert "renew_pr_claim" not in server.calls
            elif case == "uncertain":
                async def interrupted(*args):
                    raise HTTPException(502, "Delivery uncertain")
                agent.pr_action = interrupted
                with pytest.raises(HTTPException):
                    await agent.call("arena__convert_to_draft", {"pr_number": 12})
                assert "begin_pr_action" in server.calls and "finish_pr_action" not in server.calls
            await agent.close()
            assert ("release_pr_claim" in server.calls) == (case == "active")
            assert "complete_pr_job" not in server.calls
    asyncio.run(run())


@pytest.mark.parametrize("case", ["propagated", "stale", "hung", "other_head", "branch", "ready", "expired"])
def test_after_push_retries_only_stale_reads(monkeypatch, case):
    from app import gateway_agent_arena as arena

    monkeypatch.setattr(arena, "HEAD_POLL_SECONDS", 0.001)
    if case in {"hung", "stale"}:
        monkeypatch.setattr(arena, "HEAD_VERIFY_SECONDS", 0.03)

    async def run():
        server = Arena()
        server.pr["draft"] = True
        agent = server.agent()
        await agent.connect(True)
        await agent.call("arena__claim_pr_job", {"pr_number": 12})
        original = server.job.copy()
        expected = "b"*40
        reads = []

        async def observe(number):
            assert number == 12
            reads.append(number)
            # Never replace the claim while GitHub still shows the old head.
            assert server.generation == 1
            if case == "hung":
                await asyncio.Event().wait()
            if case == "stale" or len(reads) == 1:
                return dict(server.pr)
            if case == "expired":
                agent._expiry = 0
            changes = {"other_head": {"head_sha": "c"*40}, "branch": {"branch": "feat/other"},
                       "ready": {"draft": False}}
            return {**server.pr, "head_sha": expected, **changes.get(case, {})}

        agent.live_pr = observe
        try:
            verification = asyncio.wait_for(agent.after_push(12, expected), timeout=1)
            if case == "propagated":
                result = await verification
                assert len(reads) == 2 and result["head_sha"] == expected
                assert server.generation == 2
                assert server.job["invocation_id"] == original["invocation_id"]
            else:
                with pytest.raises(HTTPException) as error:
                    await verification
                if case in {"stale", "hung"}:
                    assert error.value.status_code == 504
                    assert "Do not push again" in error.value.detail
                if case == "stale":
                    assert len(reads) >= 2
                else:
                    assert len(reads) == (1 if case == "hung" else 2)
                assert server.job == original
            assert server.calls.count("claim_pr_job") == (2 if case == "propagated" else 1)
            assert "begin_pr_action" not in server.calls
        finally:
            await agent.close()

    asyncio.run(run())


def test_gateway_uses_shared_build_and_test_capability():
    from app.agent_capabilities import BUILD, CAPABILITY_LABELS, FIX, PREFLIGHT, detected_capabilities
    from app.agent_work import capabilities_for

    checks = dict.fromkeys(PREFLIGHT, True)
    assert CAPABILITY_LABELS[BUILD] == "Build & Test"
    assert capabilities_for(checks) == detected_capabilities(checks) == [BUILD, FIX]
    agent = Arena().agent()
    agent.identity = {"registered": True, "roles": [BUILD, FIX]}
    agent.tools = dict.fromkeys(("claim_pr_job", "renew_pr_claim", "release_pr_claim", "complete_pr_job"))
    assert agent._can_build()
    agent.identity["roles"] = [FIX]
    assert not agent._can_build()
    agent.identity["roles"] = [BUILD]
    assert agent._can_build()
    for check in PREFLIGHT:
        agent.workspace[check] = False
        assert BUILD not in capabilities_for(agent.workspace)
        assert not agent._can_build()
        agent.workspace[check] = True
        assert agent._can_build()
