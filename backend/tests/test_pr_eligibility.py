"""Exercise the MCP boundary and compare durable records before and after inspection."""
from datetime import timedelta

from app import agent_work, db, feedback_mcp, pr_workflow as flow
from test_agent_management import OWNER, CONTRIBUTOR, management_db  # noqa: F401
from test_pr_lifecycle import HEAD, report, claim_db  # noqa: F401

TOOL = "list_eligible_pr_jobs"
SCOPE = dict(actor="ryan", environment="local")


def snapshot():
    with db.get_connection() as conn:
        return [conn.execute(f"SELECT * FROM {table} ORDER BY 1").fetchall() for table in
                ("pr_workflow", "pr_lifecycle_jobs", "pr_workflow_hints", "dev_lifecycle_log",
                 "agent_work_agents", "feedback", "private_feedback", "agent_work_requests")]


def test_ryan_preview(claim_db, management_db, monkeypatch):
    for identity in (OWNER, CONTRIBUTOR):
        agent_work.dispatch("register_agent", dict(SCOPE, repo_access=True, workspace_write=True,
                                                  docker_access=True, availability="available"), identity)
    fid = report(4701, login=OWNER.login, actor="ryan")
    live = dict(pr_number=4701, owner_login=OWNER.login, owner_actor="ryan", feedback_id=fid,
                state="draft", head_sha=HEAD, mergeable=True, can_push=True)
    with db.get_connection() as conn:
        now = agent_work._now(conn)
        for n in range(4701, 4706):
            flow._create(conn, dict(live, pr_number=n), "draft_requested", now)
        conn.execute("UPDATE pr_workflow SET reason='cooldown', next_check_at=%s WHERE pr_number=4702",
                     (now + timedelta(seconds=90),))
        conn.execute("UPDATE pr_workflow SET state='draft_in_progress',lease_expires_at=%s WHERE pr_number=4703",
                     (now - timedelta(seconds=30),))
        conn.execute("UPDATE pr_workflow SET state='draft_in_progress',lease_expires_at=%s WHERE pr_number=4704",
                     (now + timedelta(seconds=30),))
        conn.execute("UPDATE pr_workflow SET reason='hold' WHERE pr_number=4705")
        conn.execute("INSERT INTO pr_workflow_hints(pr_number) VALUES (4701)")
    monkeypatch.setattr(flow, "_observe", lambda n, stage, login: dict(live, pr_number=n))
    assert feedback_mcp.TOOLS_BY_NAME[TOOL]["annotations"]["readOnlyHint"]
    before = snapshot()

    def call(identity=OWNER, **extra):
        return feedback_mcp._tool_result(TOOL, SCOPE | extra, identity, "https://example.test")

    def jobs():
        return {item["pr_number"]: item for item in call()["structuredContent"]["jobs"]}

    found = jobs()
    assert found[4701]["status"] == "eligible"
    assert found[4702]["status"] == found[4703]["status"] == "cooldown"
    assert found[4703]["until"] == (now + timedelta(seconds=150)).isoformat()
    assert found[4704]["status"] == "claimed"
    assert found[4705]["status"] == "blocked"
    assert call(CONTRIBUTOR)["structuredContent"]["jobs"] == []
    assert call(actor="stranger")["isError"]
    assert call(login=OWNER.login)["isError"]
    live["can_push"] = False
    assert jobs()[4701]["status"] == "blocked"
    live.update(can_push=True, head_sha="b"*40)
    assert jobs()[4701]["status"] == "blocked"
    assert before == snapshot()
