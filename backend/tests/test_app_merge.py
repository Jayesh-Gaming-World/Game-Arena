"""App workflow signed identity and server-side merge fencing."""
from datetime import timedelta
from types import SimpleNamespace

import pytest

from app import agent_management, app_merge as app, db, pr_workflow as flow
from app.pr_lifecycle import LifecycleError, MERGE, REVIEW
from test_pr_workflow import (AUTHOR, HEAD, OWNER, PR, action, claim, claim_db, clock, finish,
                              live, state)  # noqa: F401


def test_only_merge_role_can_drive_same_account_after_independent_review(live, monkeypatch, clock):
    monkeypatch.setattr(flow, "MERGE_APP_OWNER_LOGIN", AUTHOR.login)
    monkeypatch.setattr(flow, "is_mcp_owner", lambda who, **kw: who in (AUTHOR, OWNER))
    monkeypatch.setattr(flow.jobs, "is_mcp_owner", flow.is_mcp_owner)
    live.update(state="ready", verdict="approved")
    with pytest.raises(LifecycleError, match="independent"):
        claim(live, REVIEW, AUTHOR, actor="other-agent")
    finish(claim(live, REVIEW, OWNER), OWNER, outcome="approved")
    with pytest.raises(LifecycleError, match="Merge role"):
        claim(live, MERGE, AUTHOR, actor="other-agent")

    def role(conn, identity, actor, environment, required):
        assert identity == AUTHOR and environment == "local" and required == "merge"
    monkeypatch.setattr(agent_management, "require_role", role)
    with pytest.raises(LifecycleError, match="own fix"):
        claim(live, MERGE, AUTHOR)
    current = claim(live, MERGE, AUTHOR, actor="other-agent")
    gen = current["generation"]
    assert state()["state"] == "merge_in_progress"

    with db.get_connection() as conn:
        conn.execute("""INSERT INTO agent_work_agents
            (github_user_id,login,login_lower,actor,environment,repo_access,workspace_write,docker_access,
             created_at,last_active_at,preflight_checked_at)
            VALUES (%s,%s,%s,'other-agent','local',true,true,true,now(),now(),now())""",
                     (AUTHOR.user_id, AUTHOR.login, AUTHOR.login))
    roles = []
    monkeypatch.setattr(agent_management, "config_for_agent", lambda *_: {"effective_roles": roles})

    def check(actor="other-agent", uid=AUTHOR.user_id, generation=gen, execute=True):
        with db.get_connection() as conn:
            return app._reservation(conn, PR, HEAD, generation, AUTHOR.login, uid, actor, execute)

    with pytest.raises(LifecycleError, match="Merge role"):
        check(execute=False)
    roles.append("merge")
    assert check(execute=False)["actor"] == "other-agent"
    with pytest.raises(LifecycleError, match="reservation"):
        check()
    action(current, "merge", AUTHOR)
    assert check()["actor"] == "other-agent"
    for wrong in (dict(actor="chatgpt"), dict(uid="999"), dict(generation=gen+1)):
        with pytest.raises(LifecycleError):
            check(**wrong)
    # Exercise the complete dispatch authorization with real database rows.
    live.update(base_sha=HEAD, ci_run_id=42)
    monkeypatch.setattr(app, "_principal", lambda *args: (AUTHOR.login, AUTHOR.user_id, HEAD))
    request = SimpleNamespace(headers={"authorization": "Bearer fixture"}, client=SimpleNamespace(host="test"))
    response = app.authorize(request, PR, HEAD, gen, "other-agent", "execute")
    assert response.status_code == 200 and b'"ci_run_id":42' in response.body
    for key, bad in (("main_green", False), ("verdict", None), ("head_sha", "c"*40),
                     ("base_sha", "d"*40), ("approvals", False), ("ci", "pending")):
        with monkeypatch.context() as patch:
            patch.setitem(live, key, bad)
            with pytest.raises(app.HTTPException) as blocked:
                app.authorize(request, PR, HEAD, gen, "other-agent", "execute")
            assert blocked.value.status_code == 403
    roles.clear()
    with pytest.raises(LifecycleError):
        check()
    roles.append("merge")
    clock[0] += timedelta(minutes=6)
    with pytest.raises(LifecycleError):
        check()
    with db.get_connection() as conn:
        conn.execute("DELETE FROM agent_work_agents WHERE github_user_id=%s AND actor='other-agent'", (AUTHOR.user_id,))


def test_workflow_identity_rejects_fork_branch_or_rerun(monkeypatch):
    monkeypatch.setattr(app.KEYS, "get_signing_key_from_jwt", lambda _: SimpleNamespace(key="fixture"))
    claims = dict(repository=app.jobs.REPOSITORY, repository_id="1507896320", ref="refs/heads/main",
                  workflow_ref=app.WORKFLOW, workflow_sha=HEAD, event_name="workflow_dispatch",
                  run_attempt="1", runner_environment="github-hosted", actor="Builder", actor_id="891", sha=HEAD)

    def decoded(token, key, **kwargs):
        assert kwargs["issuer"] == app.ISSUER and kwargs["audience"] == "exact"
        assert kwargs["algorithms"] == ["RS256"]
        return claims
    monkeypatch.setattr(app.jwt, "decode", decoded)
    assert app._principal("fixture", "exact") == ("builder", "891", HEAD)
    for field in ("repository_id", "ref", "workflow_ref", "workflow_sha", "event_name", "run_attempt"):
        with monkeypatch.context() as patch:
            patch.setitem(claims, field, "wrong")
            with pytest.raises(LifecycleError):
                app._principal("fixture", "exact")
