"""Fixer tracking: who marked a report in progress, and when. Feedback #97."""
import pytest

from app import db
from test_feedback_mcp import (  # noqa: F401
    ORIGIN, add_report, call, client, github, record_post_merge_job, rpc, sign_in,
)
from tools.feedback import actor_label, init_feedback


def writer(client, github, login="jayeshvenkat"):
    return sign_in(client, github, login)[1]["access_token"]


def ok(result):
    assert result.get("isError") is not True, result
    return result["structuredContent"]


def triage(client, token, report, **changes):
    return ok(call(client, token, "triage_feedback", id=report, **changes))


def listed(client, token, **filters):
    return ok(call(client, token, "list_feedback", **filters))


def row_of(client, token, report):
    return next(row for row in listed(client, token, limit=200)["feedback"] if row["id"] == report)


def test_new_reports_have_no_fixer(client, github):
    report = add_report(client)
    row = row_of(client, writer(client, github), report)
    assert row["fixer"] is None and row["in_progress_at"] is None


def test_in_progress_records_the_signed_in_writer_as_fixer(client, github):
    report = add_report(client)
    token = writer(client, github)
    row = triage(client, token, report, status="in_progress", fixer_actor="grok-bot")
    assert row["status"] == "in_progress"
    assert row["fixer"] == "jayeshvenkat (GitHub)"
    assert row["in_progress_at"] is not None
    created = ok(call(client, token, "create_feedback", message="Filed from MCP", reporter_actor="grok-bot"))
    assert created["fixer"] is None and created["in_progress_at"] is None


def test_another_developer_needs_explicit_handoff_and_the_clock_keeps_running(client, github):
    report = add_report(client)
    first = triage(client, writer(client, github), report, status="in_progress", fixer_actor="grok-bot")
    again = triage(client, writer(client, github), report, status="in_progress", priority="P1")
    assert again["in_progress_at"] == first["in_progress_at"]
    other = writer(client, github, "second-writer")
    blocked = call(client, other, "triage_feedback", id=report, status="in_progress")
    assert blocked["isError"] and "already in progress" in blocked["content"][0]["text"]
    triage(client, writer(client, github), report, fixer="second-writer (GitHub)", fixer_actor="grok-bot")
    second = triage(client, other, report, status="in_progress")
    assert second["fixer"] == "second-writer (GitHub)"
    assert second["in_progress_at"] == first["in_progress_at"]


def test_fixed_and_closed_keep_the_fixer_and_fill_it_only_when_missing(client, github):
    token = writer(client, github)
    taken = add_report(client)
    triage(client, token, taken, status="in_progress", fixer_actor="grok-bot")
    other = writer(client, github, "second-writer")
    fixed = ok(call(client, other, "close_feedback", id=taken, status="fixed", pr_details="PR #1"))
    assert fixed["fixer"] == "jayeshvenkat (GitHub)"
    record_post_merge_job(taken, 1, owner="second-writer", actor="grok-bot", state="completed")
    closed = ok(call(client, other, "close_feedback", id=taken, status="closed", pr_details="PR #1"))
    assert closed["fixer"] == "jayeshvenkat (GitHub)" and closed["in_progress_at"] is not None

    direct = add_report(client)
    fixed = ok(call(client, other, "close_feedback", id=direct, status="fixed", pr_details="PR #2", fixer_actor="claude"))
    assert fixed["fixer"] == "second-writer (GitHub)"
    assert fixed["in_progress_at"] is None


def test_explicit_fixer_overrides_and_clears_for_backfill(client, github):
    token = writer(client, github)
    report = add_report(client)
    record_post_merge_job(report, 3, actor="grok-bot", state="completed")
    ok(call(client, token, "close_feedback", id=report, status="closed", pr_details="PR #3", fixer_actor="grok-bot"))
    # Backfill a historical report without recording the caller.
    row = triage(client, token, report, fixer="vsundramurthy (GitHub)")
    assert row["fixer"] == "vsundramurthy (GitHub)" and row["status"] == "closed"
    row = triage(client, token, report, status="in_progress", fixer="  y3shw8nth  ")
    assert row["fixer"] == "y3shw8nth"
    row = triage(client, token, report, fixer=None)
    assert row["fixer"] is None and row["fixer_actor"] is None
    row = ok(call(client, token, "close_feedback", id=report, status="closed", pr_details="PR #3",
                  fixer="Ada (Google)", fixer_actor="grok-bot"))
    assert row["fixer"] == "Ada (Google)" and row["fixer_actor"] == "grok-bot"
    bad = call(client, token, "triage_feedback", id=report, fixer="<script>")
    assert bad["isError"] is True


def test_list_filters_by_fixer(client, github):
    token = writer(client, github)
    a, b, c = add_report(client), add_report(client), add_report(client)
    triage(client, token, a, status="in_progress", fixer_actor="grok-bot")
    triage(client, writer(client, github, "second-writer"), b, status="in_progress", fixer_actor="chatgpt")
    triage(client, token, c, fixer="JayeshVenkat (GitHub)")
    ids = lambda page: sorted(row["id"] for row in page["feedback"])
    assert ids(listed(client, token, fixer="jayeshvenkat")) == sorted([a, c])
    assert ids(listed(client, token, fixer="JAYESHVENKAT (github)")) == sorted([a, c])
    assert ids(listed(client, token, status="in_progress", fixer="second-writer")) == [b]
    assert ids(listed(client, token, fixer="nobody")) == []
    assert call(client, token, "list_feedback", fixer=5)["isError"] is True
    tools = {tool["name"]: tool for tool in rpc(client, token, "tools/list").json()["result"]["tools"]}
    assert "fixer" in tools["list_feedback"]["inputSchema"]["properties"]
    assert "fixer" in tools["triage_feedback"]["inputSchema"]["properties"]
    assert "fixer" in tools["close_feedback"]["inputSchema"]["properties"]


def test_reviewer_rest_endpoints_accept_explicit_fixer_and_filter(client, github, monkeypatch):
    monkeypatch.setenv("FEEDBACK_REVIEW_TOKEN", "reviewer-test-token-reviewer-test-token")
    reviewer = {"X-Feedback-Review-Token": "reviewer-test-token-reviewer-test-token"}
    report = add_report(client)
    moved = client.post(f"/api/feedback/{report}/triage", headers=reviewer, json={"status": "in_progress"})
    assert moved.status_code == 200, moved.text
    # The shared reviewer token names no person, so nothing is recorded automatically.
    assert moved.json()["fixer"] is None and moved.json()["in_progress_at"] is not None
    explicit = client.post(f"/api/feedback/{report}/triage", headers=reviewer,
                           json={"fixer": "y3shw8nth (GitHub)"})
    assert explicit.status_code == 200 and explicit.json()["fixer"] == "y3shw8nth (GitHub)"
    listed_rows = client.get("/api/feedback/private", headers=reviewer, params={"fixer": "y3shw8nth"}).json()
    assert [row["id"] for row in listed_rows] == [report]
    assert client.get("/api/feedback/private", headers=reviewer, params={"fixer": "other"}).json() == []
    cleared = client.post(f"/api/feedback/{report}/close", headers=reviewer,
                          json={"status": "closed", "pr_details": "PR #4", "fixer": ""})
    assert cleared.status_code == 200 and cleared.json()["fixer"] is None


def test_fixer_migration_is_idempotent_and_keeps_existing_rows(client, github):
    report = add_report(client)
    with db.get_connection() as connection:
        for table in ("feedback", "private_feedback"):
            connection.execute(f"ALTER TABLE {table} DROP COLUMN IF EXISTS fixer, DROP COLUMN IF EXISTS in_progress_at")
        connection.commit()
    init_feedback()
    init_feedback()
    with db.get_connection() as connection:
        for table in ("feedback", "private_feedback"):
            columns = {row["column_name"]: row for row in connection.execute(
                "SELECT column_name, data_type, is_nullable FROM information_schema.columns "
                "WHERE table_name = %s", (table,)).fetchall()}
            assert columns["fixer"]["is_nullable"] == "YES"
            assert columns["in_progress_at"]["data_type"] == "timestamp with time zone"
        kept = connection.execute("SELECT fixer, in_progress_at FROM private_feedback WHERE id = %s",
                                  (report,)).fetchone()
    assert kept == {"fixer": None, "in_progress_at": None}


@pytest.mark.parametrize("name,provider,expected", [
    ("jayeshVenkat", "github", "jayeshVenkat (GitHub)"),
    ("Ada Lovelace", "google", "Ada Lovelace (Google)"),
    ("Weird.Name!", "google", "WeirdName (Google)"),
    ("", "google", "Developer (Google)"),
    ("x" * 40, "github", "x" * 24 + " (GitHub)"),
])
def test_actor_label_matches_reporter_formatting(name, provider, expected):
    assert actor_label(name, provider) == expected
