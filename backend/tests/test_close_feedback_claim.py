"""close_feedback requires a valid post_merge_verification claim before closing PR-backed reports."""
import pytest

from app import db, pr_lifecycle
from test_feedback_mcp import (  # noqa: F401
    add_report, call, client, github, record_post_merge_job, rpc, sign_in,
)
from test_pr_lifecycle import args, attempt, proof

pytestmark = pytest.mark.reuse_schema

POST = "post_merge_verification"


def writer(client, github, login="jayeshvenkat"):
    return sign_in(client, github, login)[1]["access_token"]


def ok(result):
    assert result.get("isError") is not True, result
    return result["structuredContent"]


def error_text(result):
    assert result.get("isError") is True, result
    return result["content"][0]["text"]


def status_of(feedback_id):
    with db.get_connection() as connection:
        for table in ("private_feedback", "feedback"):
            row = connection.execute(f"SELECT status FROM {table} WHERE id = %s", (feedback_id,)).fetchone()
            if row:
                return row["status"]
    return None


def fixed_report(client, token, pr, actor="grok-bot"):
    report = add_report(client)
    ok(call(client, token, "triage_feedback", id=report, status="in_progress", fixer_actor=actor))
    fixed = ok(call(client, token, "close_feedback", id=report, status="fixed",
                    pr_details=f"PR #{pr} https://github.com/Jayesh-Gaming-World/Game-Arena/pull/{pr}"))
    assert fixed["status"] == "fixed"
    return report


def close(client, token, report, pr, **extra):
    return call(client, token, "close_feedback", id=report, status="closed",
                pr_details=f"PR #{pr} merged and verified", **extra)


def claim_post_merge(report, pr, actor="grok-bot", login="jayeshvenkat"):
    params = args(pr, report, job_type=POST, actor=actor)
    result = attempt(params, login)
    assert result["acquired"] is True, result
    return proof(params, result)


def test_schema_documents_optional_claim_id(client, github):
    token = writer(client, github)
    tools = {tool["name"]: tool for tool in rpc(client, token, "tools/list").json()["result"]["tools"]}
    schema = tools["close_feedback"]["inputSchema"]
    assert schema["properties"]["claim_id"]["type"] == "integer"
    assert "claim_id" not in schema["required"]
    assert "post_merge_verification" in tools["close_feedback"]["description"]


def test_rejects_closing_pr_backed_fixed_report_without_post_merge_job(client, github):
    token = writer(client, github)
    report = fixed_report(client, token, 301)
    message = error_text(close(client, token, report, 301))
    assert "claim_pr_job" in message and "post_merge_verification" in message
    assert "no post_merge_verification job exists for PR #301" in message
    assert status_of(report) == "fixed"


def test_rejects_expired_lease(client, github):
    token = writer(client, github)
    report = fixed_report(client, token, 302)
    record_post_merge_job(report, 302, state="expired")
    message = error_text(close(client, token, report, 302))
    assert "lease has expired" in message and "claim_pr_job" in message
    assert error_text(close(client, token, report, 302, claim_id=1)).count("expired") == 1
    assert status_of(report) == "fixed"


def test_rejects_released_unclaimed_job(client, github):
    token = writer(client, github)
    report = fixed_report(client, token, 303)
    record_post_merge_job(report, 303, state="released")
    assert "not currently claimed" in error_text(close(client, token, report, 303))
    assert status_of(report) == "fixed"


def test_rejects_mismatched_claim_id_on_active_claim(client, github):
    token = writer(client, github)
    report = fixed_report(client, token, 304)
    record_post_merge_job(report, 304, state="active", generation=2)
    message = error_text(close(client, token, report, 304, claim_id=1))
    assert "claim_id is stale" in message
    assert status_of(report) == "fixed"


def test_rejects_fenced_claim_after_takeover(client, github):
    token = writer(client, github)
    report = fixed_report(client, token, 305)
    first = claim_post_merge(report, 305)
    with db.get_connection() as connection:
        connection.execute(
            "UPDATE pr_lifecycle_jobs SET lease_expires_at = clock_timestamp() - interval '1 minute' "
            "WHERE pr_number = %s AND job_type = %s", (305, POST))
    second = claim_post_merge(report, 305)
    assert second["generation"] > first["generation"]
    assert "claim_id is stale" in error_text(close(client, token, report, 305, claim_id=first["generation"]))
    assert status_of(report) == "fixed"
    closed = ok(close(client, token, report, 305, claim_id=second["generation"]))
    assert closed["status"] == "closed"


def test_rejects_real_expired_claim_from_claim_protocol(client, github):
    token = writer(client, github)
    report = fixed_report(client, token, 306)
    held = claim_post_merge(report, 306)
    with db.get_connection() as connection:
        connection.execute(
            "UPDATE pr_lifecycle_jobs SET lease_expires_at = clock_timestamp() - interval '1 second' "
            "WHERE pr_number = %s AND job_type = %s", (306, POST))
    assert "expired" in error_text(close(client, token, report, 306, claim_id=held["generation"]))
    assert status_of(report) == "fixed"


def test_rejects_job_of_another_fixer_actor(client, github):
    token = writer(client, github)
    report = fixed_report(client, token, 307, actor="grok-bot")
    record_post_merge_job(report, 307, actor="claude", state="active")
    assert "different fixer actor" in error_text(close(client, token, report, 307))
    assert status_of(report) == "fixed"


def test_rejects_job_linked_to_different_feedback(client, github):
    token = writer(client, github)
    other = fixed_report(client, token, 308)
    record_post_merge_job(other, 308, state="completed")
    report = fixed_report(client, token, 308)
    assert "different feedback item" in error_text(close(client, token, report, 308))
    assert status_of(report) == "fixed"


@pytest.mark.parametrize("bad", [0, -1, "1", 1.5, True])
def test_rejects_invalid_claim_id(client, github, bad):
    token = writer(client, github)
    report = fixed_report(client, token, 309)
    record_post_merge_job(report, 309, state="active")
    assert "claim_id" in error_text(close(client, token, report, 309, claim_id=bad))
    assert status_of(report) == "fixed"


def test_allows_active_claim_with_and_without_claim_id(client, github):
    token = writer(client, github)
    without = fixed_report(client, token, 310)
    held = claim_post_merge(without, 310)
    assert ok(close(client, token, without, 310))["status"] == "closed"

    with_id = fixed_report(client, token, 311)
    held = claim_post_merge(with_id, 311)
    closed = ok(close(client, token, with_id, 311, claim_id=held["generation"]))
    assert closed["status"] == "closed"


def test_active_claim_can_lock_close_action_then_close_and_complete(client, github):
    token = writer(client, github)
    report = fixed_report(client, token, 312)
    held = claim_post_merge(report, 312)
    pr_lifecycle.dispatch("begin_pr_action", held | {"action": "close_feedback"}, "jayeshvenkat")
    assert ok(close(client, token, report, 312, claim_id=held["generation"]))["status"] == "closed"
    pr_lifecycle.dispatch("finish_pr_action", held | {"action": "close_feedback", "verified": True}, "jayeshvenkat")
    pr_lifecycle.dispatch("complete_pr_job", held, "jayeshvenkat")


def test_allows_completed_post_merge_job(client, github):
    token = writer(client, github)
    report = fixed_report(client, token, 313)
    record_post_merge_job(report, 313, state="completed", generation=3)
    assert ok(close(client, token, report, 313))["status"] == "closed"
    again = fixed_report(client, token, 314)
    record_post_merge_job(again, 314, state="completed", generation=3)
    assert "claim_id is stale" in error_text(close(client, token, again, 314, claim_id=2))
    assert ok(close(client, token, again, 314, claim_id=3))["status"] == "closed"


def test_allows_fixed_without_post_merge_claim(client, github):
    token = writer(client, github)
    report = add_report(client)
    ok(call(client, token, "triage_feedback", id=report, status="in_progress", fixer_actor="grok-bot"))
    fixed = ok(call(client, token, "close_feedback", id=report, status="fixed", pr_details="PR #315"))
    assert fixed["status"] == "fixed"
    fixed = ok(call(client, token, "close_feedback", id=report, status="fixed", pr_details="PR #315", claim_id=9))
    assert fixed["status"] == "fixed"


@pytest.mark.parametrize("details", [
    "No PR needed (duplicate of #12)",
    "Duplicate; closed without a pull request",
    "Won't fix",
    "main (61be5ec)",
])
def test_allows_closing_report_without_linked_pr(client, github, details):
    token = writer(client, github)
    report = add_report(client)
    closed = ok(call(client, token, "close_feedback", id=report, status="closed",
                     pr_details=details, fixer_actor="grok-bot"))
    assert closed["status"] == "closed"


def test_stored_pr_link_still_requires_claim_when_closing_text_omits_it(client, github):
    token = writer(client, github)
    report = fixed_report(client, token, 316)
    message = error_text(call(client, token, "close_feedback", id=report, status="closed",
                              pr_details="Verified on merged main"))
    assert "PR #316" in message
    assert status_of(report) == "fixed"
    record_post_merge_job(report, 316, state="active")
    assert ok(call(client, token, "close_feedback", id=report, status="closed",
                   pr_details="Verified on merged main"))["status"] == "closed"


def test_developer_rest_close_is_not_gated(client, github, monkeypatch):
    monkeypatch.setenv("FEEDBACK_REVIEW_TOKEN", "reviewer-test-token-reviewer-test-token")
    reviewer = {"X-Feedback-Review-Token": "reviewer-test-token-reviewer-test-token"}
    token = writer(client, github)
    report = fixed_report(client, token, 317)
    response = client.post(f"/api/feedback/{report}/close", headers=reviewer,
                           json={"status": "closed", "pr_details": "PR #317"})
    assert response.status_code == 200 and response.json()["status"] == "closed"


@pytest.mark.parametrize("text,expected", [
    ("PR #231 https://github.com/Jayesh-Gaming-World/Game-Arena/pull/231 merged", {231}),
    ("https://github.com/Jayesh-Gaming-World/Game-Arena/pull/193 merged; follow-up #169", {193}),
    ("PR #36 / #39", {36, 39}),
    ("Fixed in PR 6", {6}),
    ("pull request #12", {12}),
    ("No PR needed (closed per owner decision)", set()),
    ("main (61be5ec)", set()),
    ("duplicate of #146", set()),
    (None, set()),
])
def test_linked_pr_numbers(text, expected):
    assert pr_lifecycle.linked_pr_numbers(text) == expected

