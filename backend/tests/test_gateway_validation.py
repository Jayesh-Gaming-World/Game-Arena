import asyncio
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from fastapi import HTTPException

from app import gateway_validation as v
from app.gateway_agent_arena import ArenaAgent


def test_validation_fences_and_evidence(monkeypatch, tmp_path):
    workspace = v.Workspace(tmp_path)
    workspace._login = AsyncMock(return_value="dev")
    agent = ArenaAgent(None, "tester", dict(repo_access=True, docker_access=True, workspace_write=True),
                       live_pr=AsyncMock(), pr_action=AsyncMock())
    agent.identity = dict(registered=True, maintainer=True, login="dev", roles=["build", "test"])
    agent.tools = dict.fromkeys(v.STEPS)
    agent._presence = AsyncMock()
    turn = SimpleNamespace(agent=agent, scheduled=False, workspace=workspace,
                           bindings=dict.fromkeys(["github_get_pr", "docker_test", "arena__claim_pr_job"]))
    broker = v.Validation(turn)
    path = "backend/tests/test_example.py"
    (tmp_path / path).parent.mkdir(parents=True)
    (tmp_path / path).write_text("test")
    old = "backend/tests/test_old.py"
    removed = "backend/tests/test_removed.py"
    missing = "backend/tests/test_missing.py"
    pr = dict(number=12, merge_sha="a"*40, main_sha="b"*40,
              files=[path, old, removed, missing], current_files=[path, missing])
    clone = SimpleNamespace(validation_login="dev", root=tmp_path, call=AsyncMock())
    for name, result in dict(merged_pr=pr, prepare_validation=clone, verify_upstream=None).items():
        monkeypatch.setattr(v.git, name, AsyncMock(return_value=result))
    ticket = dict(id=7, status="in_progress", fixer="author", fixer_actor="other")
    row = dict(pr_number=12, feedback_id=7, state="validation_requested", head_sha="c"*40)
    job = {}
    actions = []

    async def rpc(name, **kw):
        if name == "sync_pr_workflow":
            return dict(workflow=row)
        if name == "claim_pr_job":
            job.update(**kw, generation=3, executor_login="dev", executor_actor="tester",
                       lease_expires_at=(datetime.now(timezone.utc)+timedelta(minutes=5)).isoformat())
            return dict(acquired=True, job=job)
        if name == "list_feedback":
            rows = [ticket.copy()] if kw["status"] == ticket["status"] else []
            return dict(feedback=rows, total_matching=len(rows))
        if name == "begin_pr_action":
            job["active_action"] = kw["action"]
            actions.append(kw["action"])
        elif name == "finish_pr_action":
            assert job.pop("active_action") == kw["action"]
            job["last_verified_action"] = kw["action"]
        elif name == "close_feedback":
            assert kw["validator_actor"] == "tester" and kw["claim_id"] == 3
            ticket.update(kw)
        elif name == "complete_pr_job":
            job.update(lease_expires_at=None, completed_at="now")
        else:
            assert name == "renew_pr_claim"
        return dict(job=job)

    agent._rpc = rpc

    async def run():
        args = dict(pr_number=12)
        with pytest.raises(HTTPException):
            await broker.call(v.CLAIM, args)
        assert not job
        row["head_sha"] = pr["merge_sha"]
        await broker.call(v.CLAIM, args)
        assert ticket["status"] == "fixed"
        assert broker.required == {path}
        assert set(broker.pr["files"]) == {path, old, removed, missing}
        with pytest.raises(HTTPException):
            broker.guard("git_push", True)
        with pytest.raises(HTTPException):
            broker.guard("arena__sync_validation_fork", True)
        for result in ("Exit 1\n1 passed", "Exit 0\n1 skipped"):
            clone.call.return_value = result
            await broker.test("docker_test", dict(path=path))
            with pytest.raises(HTTPException):
                await broker.call(v.FINISH, args)
        clone.call.return_value = "Exit 0\n2 passed"
        await broker.test("docker_test", dict(path=path))
        pr["files"].append("client/page.html")
        with pytest.raises(HTTPException):
            await broker.call(v.FINISH, args)
        pr["files"].pop()
        await broker.call(v.FINISH, args)
        assert actions == ["mark_fixed", "close_feedback"]
        assert ticket["status"] == "closed" and agent.claim is None
        with pytest.raises(HTTPException):
            await broker.call(v.FINISH, args)
    asyncio.run(run())


def test_validation_auto_preserves_ask_and_read_restrictions():
    cfg = SimpleNamespace(permissions={"arena": "auto"})
    server = SimpleNamespace(requires_prompt=lambda name: False)
    limits = SimpleNamespace(tool_mode=lambda *args: "auto")
    turn = SimpleNamespace(cfg=cfg, agent=SimpleNamespace(servers=server),
                           runtime=SimpleNamespace(store=SimpleNamespace(agent_permissions=lambda: limits)))
    broker = v.Validation(turn)
    assert not broker.needs_confirmation(v.CLAIM)
    assert not broker.needs_confirmation(v.FINISH)
    cfg.permissions["arena"] = "read"
    assert broker.needs_confirmation(v.CLAIM)
    cfg.permissions["arena"] = "auto"
    server.requires_prompt = lambda name: name == "close_feedback"
    assert broker.needs_confirmation(v.FINISH)
    server.requires_prompt = lambda name: False
    limits.tool_mode = lambda group, key, *_: "ask" if key == "arena__list_feedback" else "auto"
    assert broker.needs_confirmation(v.CLAIM)
    cfg.permissions["arena"] = "ask"
    assert broker.needs_confirmation(v.FINISH)
