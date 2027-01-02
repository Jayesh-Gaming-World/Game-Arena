"""Feedback #100: MCP triage_feedback can update the reporter, e.g. to add an account tag."""
import pytest

from test_feedback_mcp import (  # noqa: F401
    ORIGIN, add_report, call, client, github, record_post_merge_job, rpc, sign_in,
)


pytestmark = pytest.mark.reuse_schema

def writer(client, github):
    return sign_in(client, github, "jayeshvenkat")[1]["access_token"]


def ok(result):
    assert result.get("isError") is not True, result
    return result["structuredContent"]


def row_of(client, token, report):
    rows = ok(call(client, token, "list_feedback", limit=200))["feedback"]
    return next(row for row in rows if row["id"] == report)


def test_triage_schema_exposes_optional_reporter(client, github):
    token = writer(client, github)
    tools = {tool["name"]: tool for tool in rpc(client, token, "tools/list").json()["result"]["tools"]}
    schema = tools["triage_feedback"]["inputSchema"]
    reporter = schema["properties"]["reporter"]
    assert reporter["type"] == "string" and reporter["maxLength"] == 35
    assert "reporter" not in schema["required"]


@pytest.mark.parametrize("reporter", [
    "jayeshVenkat (GitHub)", "vsundramurthy (GitHub)", "Venkat Sundramurthy (Google)",
])
def test_triage_updates_reporter_on_open_reports(client, github, reporter):
    token = writer(client, github)
    report = add_report(client)
    before = row_of(client, token, report)
    assert before["reporter"] == "Sam"
    row = ok(call(client, token, "triage_feedback", id=report, reporter=reporter))
    assert row["reporter"] == reporter
    assert row["status"] == before["status"] == "open"
    for key in ("priority", "kind", "message", "fixer", "scope", "game", "tags", "learning"):
        assert row[key] == before[key], key


def test_triage_updates_reporter_on_fixed_and_closed_reports_without_reopening(client, github):
    token = writer(client, github)
    report = add_report(client)
    ok(call(client, token, "triage_feedback", id=report, status="in_progress", fixer_actor="grok-bot", scope="arena_shell",
            tags=["feedback"], learning="Keep names tagged."))
    ok(call(client, token, "close_feedback", id=report, status="fixed", pr_details="PR #1",
            implementation="Done."))
    fixed_before = row_of(client, token, report)
    fixed = ok(call(client, token, "triage_feedback", id=report, reporter="  jayeshVenkat   (github) "))
    assert fixed["reporter"] == "jayeshVenkat (GitHub)" and fixed["status"] == "fixed"
    for key in ("priority", "fixer", "in_progress_at", "pr_details", "implementation",
                "scope", "game", "tags", "learning"):
        assert fixed[key] == fixed_before[key], key

    record_post_merge_job(report, 1, actor="grok-bot", state="completed")
    ok(call(client, token, "close_feedback", id=report, status="closed", pr_details="PR #1"))
    closed = ok(call(client, token, "triage_feedback", id=report, reporter="Venkat Sundramurthy (Google)"))
    assert closed["reporter"] == "Venkat Sundramurthy (Google)" and closed["status"] == "closed"
    assert closed["fixer"] == fixed["fixer"] and closed["learning"] == "Keep names tagged."


def test_omitting_reporter_keeps_the_stored_reporter(client, github):
    token = writer(client, github)
    report = add_report(client)
    ok(call(client, token, "triage_feedback", id=report, reporter="vsundramurthy (GitHub)"))
    row = ok(call(client, token, "triage_feedback", id=report, priority="P1"))
    assert row["reporter"] == "vsundramurthy (GitHub)" and row["priority"] == "P1"
    row = ok(call(client, token, "triage_feedback", id=report, status="in_progress", fixer_actor="grok-bot"))
    assert row["reporter"] == "vsundramurthy (GitHub)"
    record_post_merge_job(report, 2, actor="grok-bot", state="completed")
    row = ok(call(client, token, "close_feedback", id=report, status="closed", pr_details="PR #2"))
    assert row["reporter"] == "vsundramurthy (GitHub)"


@pytest.mark.parametrize("bad", ["", "   ", None, "<script>", "bad@name", "n" * 25,
                                 "n" * 25 + " (GitHub)", 5, ["Ada"]])
def test_triage_rejects_blank_null_or_invalid_reporter(client, github, bad):
    token = writer(client, github)
    report = add_report(client)
    result = call(client, token, "triage_feedback", id=report, reporter=bad)
    assert result["isError"] is True, result
    assert row_of(client, token, report)["reporter"] == "Sam"


def test_reviewer_triage_endpoint_accepts_reporter_with_the_same_rules(client, github, monkeypatch):
    monkeypatch.setenv("FEEDBACK_REVIEW_TOKEN", "reviewer-test-token-reviewer-test-token")
    reviewer = {"X-Feedback-Review-Token": "reviewer-test-token-reviewer-test-token"}
    report = add_report(client)
    updated = client.post(f"/api/feedback/{report}/triage", headers=reviewer,
                          json={"reporter": "Venkat Sundramurthy (Google)"})
    assert updated.status_code == 200, updated.text
    assert updated.json()["reporter"] == "Venkat Sundramurthy (Google)"
    for bad in ("", None):
        rejected = client.post(f"/api/feedback/{report}/triage", headers=reviewer, json={"reporter": bad})
        assert rejected.status_code == 422, rejected.text
