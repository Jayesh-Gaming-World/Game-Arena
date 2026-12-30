"""Authenticated account-specific actor enforcement through the MCP HTTP endpoint."""
import pytest

from app import db, pr_lifecycle
from tools.feedback import FeedbackMcpCreate, FeedbackUpdate, apply_triage, create_report
from test_feedback_mcp import call, client, github, sign_in  # noqa: F401 - shared OAuth fixtures
from test_pr_lifecycle import HEAD, args, proof

PR_TOOLS = ["list_pr_jobs", "get_pr_job", "claim_pr_job", "renew_pr_claim", "release_pr_claim",
            "complete_pr_job", "begin_pr_action", "finish_pr_action", "retry_pr_action"]
CASES = [("create_feedback", "reporter_actor"), ("triage_feedback", "reporter_actor"),
         ("triage_feedback", "fixer_actor"), ("close_feedback", "fixer_actor")] + [
    (name, "actor") for name in PR_TOOLS]


@pytest.fixture(autouse=True)
def github_not_draft(monkeypatch):
    monkeypatch.setattr(pr_lifecycle, "_github_pr_is_draft", lambda pr_number, head_sha: False)


def token_for(client, github, login):
    return sign_in(client, github, login=login)[1]["access_token"]


def ok(result):
    assert result["isError"] is False, result
    return result["structuredContent"]


def expected(field):
    return f"{field} must be grok-bot when signed in as jayeshVenkat. Use grok-bot."


def snapshot():
    with db.get_connection() as connection:
        return {
            table: connection.execute(f"SELECT * FROM {table} ORDER BY 1, 2").fetchall()
            for table in ("feedback", "private_feedback", "pr_lifecycle_jobs")
        }


def prepare(client, token, login, tool, actor):
    """Create a valid starting state for one tool and return its arguments."""
    item = create_report(FeedbackMcpCreate(message="Actor enforcement", reporter_actor=actor), login)
    apply_triage(item.id, FeedbackUpdate(status="in_progress", fixer_actor=actor), f"{login} (GitHub)")
    if tool == "create_feedback":
        return {"message": "New actor report"}
    if tool == "triage_feedback":
        return {"id": item.id}
    if tool == "close_feedback":
        return {"id": item.id, "status": "fixed", "pr_details": "Resolved without a pull request"}
    with db.get_connection() as connection:
        pr = 2000 + item.id
    claim = args(pr, item.id, actor=actor)
    if tool == "claim_pr_job":
        return claim
    if tool == "list_pr_jobs":
        ok(call(client, token, "claim_pr_job", **claim))
        return {}
    if tool == "get_pr_job":
        ok(call(client, token, "claim_pr_job", **claim))
        return {"pr_number": pr, "job_type": "address_ci_failures"}
    current = proof(claim, ok(call(client, token, "claim_pr_job", **claim)))
    if tool == "begin_pr_action":
        return current | {"action": "mark_ready"}
    if tool == "finish_pr_action":
        ok(call(client, token, "begin_pr_action", **current, action="mark_ready"))
        return current | {"action": "mark_ready", "verified": True}
    if tool == "retry_pr_action":
        ok(call(client, token, "begin_pr_action", **current, action="mark_ready"))
        with db.get_connection() as connection:
            connection.execute("""
                UPDATE pr_lifecycle_jobs
                SET lease_expires_at = clock_timestamp() - interval '1 hour',
                    action_started_at = clock_timestamp() - interval '1 hour'
                WHERE pr_number = %s
            """, (pr,))
        recovery = args(pr, item.id, actor=actor, worker="cloud-standby", invocation="recovery")
        recovered = ok(call(client, token, "claim_pr_job", **recovery))
        assert recovered["reason"] == "reconcile_action", recovered
        return proof(recovery, recovered) | {"action": "mark_ready", "verified_not_applied": True}
    if tool == "complete_pr_job":
        ok(call(client, token, "begin_pr_action", **current, action="mark_ready"))
        ok(call(client, token, "finish_pr_action", **current, action="mark_ready", verified=True))
    return current


@pytest.mark.parametrize("tool", ["create_feedback", "triage_feedback", "close_feedback", *PR_TOOLS])
def test_owner_rejects_other_actors_on_every_tool(client, github, tool):
    login = "JAYESHVENKAT"
    token = token_for(client, github, login)
    fields = [field for name, field in CASES if name == tool]
    parameters = prepare(client, token, login, tool, "grok-bot")
    before = snapshot()
    for field in fields:
        for actor in ("review", "ci", "code-review", "build", "chatgpt", "human"):
            result = call(client, token, tool, **(parameters | {field: actor}))
            assert result["isError"] is True, (tool, field, actor, result)
            assert result["content"][0]["text"] == expected(field)
    assert snapshot() == before


@pytest.mark.parametrize("login, actor", [
    ("jayeshVenkat", "grok-bot"),
    ("second-writer", "review"),
    ("second-writer", "chatgpt-qe"),
    ("second-writer", "grok-bot"),
])
def test_allowed_actors_succeed_on_every_tool(client, github, login, actor):
    token = token_for(client, github, login)
    for tool, field in CASES:
        parameters = prepare(client, token, login, tool, actor)
        result = ok(call(client, token, tool, **(parameters | {field: actor})))
        if tool == "create_feedback":
            assert result["reporter_actor"] == actor
        elif tool in ("triage_feedback", "close_feedback"):
            assert result[field] == actor
        elif tool == "list_pr_jobs":
            assert result["jobs"] and all(job["actor"] == actor for job in result["jobs"])
        elif tool == "claim_pr_job":
            assert result["acquired"] is True
            assert result["job"]["actor"] == actor
        else:
            assert result["job"]["actor"] == actor


def test_exact_error_and_authenticated_identity(client, github):
    owner = token_for(client, github, "JAYESHVENKAT")
    result = call(client, owner, "create_feedback", message="Wrong actor", reporter_actor="review",
                  reporter="second-writer (GitHub)")
    assert result["isError"] is True
    assert result["content"] == [{
        "type": "text",
        "text": "reporter_actor must be grok-bot when signed in as jayeshVenkat. Use grok-bot.",
    }]
    for spoof in ("login", "github_user", "identity"):
        spoofed = call(client, owner, "create_feedback", message="Spoofed", reporter_actor="review",
                       **{spoof: "second-writer"})
        assert spoofed["isError"] is True
    contributor = token_for(client, github, "second-writer")
    created = ok(call(client, contributor, "create_feedback", message="Contributor",
                      reporter_actor="review", reporter="jayeshVenkat (GitHub)"))
    assert created["reporter_actor"] == "review"


def test_omitted_actors_filters_and_clearing_keep_existing_behavior(client, github):
    token = token_for(client, github, "jayeshVenkat")
    item = create_report(FeedbackMcpCreate(message="Historical report", reporter_actor="review"), "jayeshvenkat")
    apply_triage(item.id, FeedbackUpdate(status="in_progress", fixer_actor="claude"), "second-writer (GitHub)")
    updated = ok(call(client, token, "triage_feedback", id=item.id, priority="P1"))
    assert (updated["reporter_actor"], updated["fixer_actor"]) == ("review", "claude")
    listed = ok(call(client, token, "list_feedback", reporter_actor="review", fixer_actor="claude"))
    assert [row["id"] for row in listed["feedback"]] == [item.id]
    closed = ok(call(client, token, "close_feedback", id=item.id, status="fixed",
                     pr_details="Resolved without a pull request"))
    assert closed["fixer_actor"] == "claude"
    cleared = ok(call(client, token, "triage_feedback", id=item.id, fixer_actor=None))
    assert cleared["fixer_actor"] is None


def test_invalid_actor_values_tell_owner_to_use_required_actor(client, github):
    token = token_for(client, github, "jayeshVenkat")
    for value in (None, "", 7, "GROK-BOT"):
        result = call(client, token, "create_feedback", message="Invalid actor", reporter_actor=value)
        assert result["isError"] is True
        assert result["content"][0]["text"] == expected("reporter_actor")
    result = call(client, token, "create_feedback", message="Missing actor")
    assert result["content"][0]["text"] == expected("reporter_actor")


def test_every_pr_lifecycle_tool_is_covered():
    assert set(PR_TOOLS) == {item["name"] for item in pr_lifecycle.TOOL_DEFINITIONS}


@pytest.mark.parametrize("login", ["jayeshVenkat", "jayeshvenkat", "JAYESHVENKAT", "jayeshvenkat-other"])
def test_login_matching_is_case_insensitive(client, github, monkeypatch, login):
    if login.endswith("-other"):
        monkeypatch.setenv("FEEDBACK_MCP_WRITERS", "jayeshvenkat,jayeshvenkat-other")
        with db.get_connection() as connection:
            connection.execute(
                "INSERT INTO approved_contributors (github_login, github_login_lower, role, status, added_by) "
                "VALUES (%s, %s, 'contributor', 'active', 'test') "
                "ON CONFLICT (github_login_lower) DO UPDATE SET status = 'active', revoked_at = NULL",
                (login, login),
            )
    try:
        token = token_for(client, github, login)
        result = call(client, token, "create_feedback", message="Case comparison", reporter_actor="review")
        if login.endswith("-other"):
            assert ok(result)["reporter_actor"] == "review"
        else:
            assert result["isError"] is True
            assert result["content"][0]["text"] == expected("reporter_actor")
    finally:
        with db.get_connection() as connection:
            connection.execute("DELETE FROM approved_contributors WHERE github_login_lower = 'jayeshvenkat-other'")


def test_owner_record_review_learning_requires_grok_bot(client, github, monkeypatch):
    from app import review_knowledge
    owner = token_for(client, github, "jayeshvenkat")
    seen = []

    def capture(name, arguments, identity):
        seen.append(arguments.get("reviewer_actor"))
        return {"recorded": arguments.get("reviewer_actor")}

    monkeypatch.setattr(review_knowledge, "dispatch", capture)
    for actor in ("review", "ci-agent", "code-review", "build"):
        result = call(client, owner, "record_review_learning", pr_number=1234, review_id=901,
                      reviewed_sha="1" * 40, reviewer_actor=actor)
        assert result["isError"] is True, result
        assert result["content"][0]["text"] == expected("reviewer_actor")
    assert seen == []
    accepted = ok(call(client, owner, "record_review_learning", pr_number=1234, review_id=901,
                       reviewed_sha="1" * 40, reviewer_actor="grok-bot"))
    assert accepted["recorded"] == "grok-bot"
    contributor = token_for(client, github, "second-writer")
    kept = ok(call(client, contributor, "record_review_learning", pr_number=1234, review_id=901,
                   reviewed_sha="1" * 40, reviewer_actor="review"))
    assert kept["recorded"] == "review"


def test_owner_ask_maintainer_requires_grok_bot(client, github, monkeypatch):
    from app import bot_collaboration
    owner = token_for(client, github, "jayeshvenkat")
    seen = []

    def capture(name, arguments, identity):
        seen.append(arguments.get("actor"))
        return {"actor": arguments.get("actor")}

    monkeypatch.setattr(bot_collaboration, "dispatch", capture)
    for actor in ("review", "build", "ci-agent"):
        result = call(client, owner, "ask_maintainer", pr_number=1234, actor=actor,
                      topic="pr_status", question="Is this waiting?", idempotency_key="ask-owner")
        assert result["isError"] is True, result
        assert result["content"][0]["text"] == expected("actor")
    assert seen == []
    accepted = ok(call(client, owner, "ask_maintainer", pr_number=1234, actor="grok-bot",
                       topic="pr_status", question="Is this waiting?", idempotency_key="ask-owner"))
    assert accepted["actor"] == "grok-bot"
    contributor = token_for(client, github, "second-writer")
    kept = ok(call(client, contributor, "ask_maintainer", pr_number=1234, actor="chatgpt",
                   topic="pr_status", question="Is this waiting?", idempotency_key="ask-contributor"))
    assert kept["actor"] == "chatgpt"
