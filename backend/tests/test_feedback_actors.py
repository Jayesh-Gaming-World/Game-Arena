"""Feedback #186: reporter_actor and fixer_actor on feedback items."""
import pytest

from app import db
from test_feedback_mcp import (  # noqa: F401
    ORIGIN, add_report, call, client, github, record_post_merge_job, rpc, sign_in,
)
from tools.feedback import normalize_actor_slug


def writer(client, github):
    return sign_in(client, github, "jayeshvenkat")[1]["access_token"]


def ok(result):
    assert result.get("isError") is not True, result
    return result["structuredContent"]


def error_text(result):
    assert result.get("isError") is True, result
    return result["content"][0]["text"]


def row_of(client, token, report):
    rows = ok(call(client, token, "list_feedback", limit=200))["feedback"]
    return next(row for row in rows if row["id"] == report)


def test_actor_slug_normalization():
    assert normalize_actor_slug("  Grok Bot ") == "grok-bot"
    assert normalize_actor_slug("chatgpt_qe") == "chatgpt-qe"
    assert normalize_actor_slug("ChatGPT--QE") == "chatgpt-qe"
    assert normalize_actor_slug("human") == "human"
    for bad in ("", "   ", "-chatgpt", "chatgpt-", "bad!", "a" * 33, None, 5):
        with pytest.raises(ValueError, match="grok-bot"):
            normalize_actor_slug(bad)


def test_columns_are_nullable_and_idempotent(client):
    from tools.feedback import init_feedback
    init_feedback()
    init_feedback()
    with db.get_connection() as connection:
        for table in ("feedback", "private_feedback"):
            columns = {
                row["column_name"]: row
                for row in connection.execute(
                    "SELECT column_name, is_nullable FROM information_schema.columns "
                    "WHERE table_schema = current_schema() AND table_name = %s",
                    (table,),
                ).fetchall()
            }
            assert columns["reporter_actor"]["is_nullable"] == "YES"
            assert columns["fixer_actor"]["is_nullable"] == "YES"


def test_create_feedback_requires_and_normalizes_reporter_actor(client, github):
    token = writer(client, github)
    tools = {tool["name"]: tool for tool in rpc(client, token, "tools/list").json()["result"]["tools"]}
    assert tools["create_feedback"]["inputSchema"]["required"] == ["message", "reporter_actor"]

    missing = error_text(call(client, token, "create_feedback", message="No actor"))
    assert "reporter_actor is required" in missing
    for example in ("grok-bot", "chatgpt", "claude", "gemini", "human"):
        assert example in missing

    for bad in ("", "   ", "not valid!", "-lead", "x" * 33, 4):
        text = error_text(call(client, token, "create_feedback", message="Bad actor", reporter_actor=bad))
        assert "reporter_actor" in text
        assert "grok-bot" in text

    created = ok(call(client, token, "create_feedback", message="Filed by Grok", reporter_actor="  Grok Bot "))
    assert created["reporter_actor"] == "grok-bot"
    assert created["fixer_actor"] is None
    spaced = ok(call(client, token, "create_feedback", message="QE bot", reporter_actor="chatgpt_qe"))
    assert spaced["reporter_actor"] == "chatgpt-qe"


def test_browser_feedback_records_human_reporter_actor(client, github):
    response = client.post("/api/feedback", headers={"Origin": ORIGIN}, json={
        "kind": "bug", "message": "Player report from the arena", "platform": "web", "reporter": "Sam",
    })
    assert response.status_code == 201, response.text
    body = response.json()
    assert body["reporter_actor"] == "human"
    assert body["fixer_actor"] is None
    private = client.post("/api/feedback/private", headers={"Origin": ORIGIN}, json={
        "kind": "ui", "message": "Player report from a game", "platform": "web", "player_name": "Sam",
    })
    assert private.status_code == 201, private.text
    assert private.json()["reporter_actor"] == "human"

    token = writer(client, github)
    listed = ok(call(client, token, "list_feedback"))["feedback"]
    assert {row["reporter_actor"] for row in listed} == {"human"}


def test_triage_in_progress_requires_fixer_actor_unless_already_set(client, github):
    token = writer(client, github)
    report = add_report(client)
    assert row_of(client, token, report)["reporter_actor"] == "human"
    assert row_of(client, token, report)["fixer_actor"] is None

    missing = error_text(call(client, token, "triage_feedback", id=report, status="in_progress"))
    assert "fixer_actor is required" in missing
    assert "grok-bot" in missing and "human" in missing
    assert row_of(client, token, report)["status"] == "open"

    claimed = ok(call(client, token, "triage_feedback", id=report, status="in_progress", fixer_actor="Claude"))
    assert claimed["status"] == "in_progress"
    assert claimed["fixer_actor"] == "claude"
    assert claimed["reporter_actor"] == "human"

    # Already stored: omitting fixer_actor preserves it, including a later in_progress update.
    again = ok(call(client, token, "triage_feedback", id=report, status="in_progress", priority="P1"))
    assert again["fixer_actor"] == "claude" and again["priority"] == "P1"

    # A different bot may fix a report filed by someone else, and can replace the fixer actor.
    switched = ok(call(client, token, "triage_feedback", id=report, fixer_actor="chatgpt-qe"))
    assert switched["fixer_actor"] == "chatgpt-qe"
    assert switched["reporter_actor"] == "human"


def test_triage_can_backfill_reporter_actor(client, github):
    token = writer(client, github)
    created = ok(call(client, token, "create_feedback", message="MCP report", reporter_actor="chatgpt"))
    assert created["reporter_actor"] == "chatgpt"
    updated = ok(call(client, token, "triage_feedback", id=created["id"], reporter_actor="Gemini"))
    assert updated["reporter_actor"] == "gemini"
    assert updated["fixer_actor"] is None
    bad = error_text(call(client, token, "triage_feedback", id=created["id"], reporter_actor="nope!"))
    assert "reporter_actor" in bad
    assert row_of(client, token, created["id"])["reporter_actor"] == "gemini"


def test_close_preserves_existing_fixer_actor_or_requires_it(client, github):
    token = writer(client, github)
    claimed = add_report(client)
    ok(call(client, token, "triage_feedback", id=claimed, status="in_progress", fixer_actor="chatgpt"))
    fixed = ok(call(client, token, "close_feedback", id=claimed, status="fixed", pr_details="PR #1"))
    assert fixed["status"] == "fixed" and fixed["fixer_actor"] == "chatgpt"
    record_post_merge_job(claimed, 1, actor="chatgpt", state="completed")
    closed = ok(call(client, token, "close_feedback", id=claimed, status="closed", pr_details="PR #1"))
    assert closed["status"] == "closed" and closed["fixer_actor"] == "chatgpt"

    direct = add_report(client)
    missing = error_text(call(client, token, "close_feedback", id=direct, status="fixed", pr_details="PR #2"))
    assert "fixer_actor is required" in missing
    assert row_of(client, token, direct)["status"] == "open"
    record_post_merge_job(direct, 2, actor="grok-bot", state="completed")
    fixed = ok(call(client, token, "close_feedback", id=direct, status="closed", pr_details="PR #2",
                    fixer_actor="grok bot"))
    assert fixed["fixer_actor"] == "grok-bot"


def test_list_feedback_filters_by_actor_slugs(client, github):
    token = writer(client, github)
    grok = ok(call(client, token, "create_feedback", message="From grok", reporter_actor="grok-bot"))["id"]
    chat = ok(call(client, token, "create_feedback", message="From chatgpt", reporter_actor="chatgpt"))["id"]
    human = add_report(client)
    ok(call(client, token, "triage_feedback", id=grok, status="in_progress", fixer_actor="claude"))
    ok(call(client, token, "triage_feedback", id=chat, status="in_progress", fixer_actor="grok-bot"))

    def ids(**filters):
        return sorted(row["id"] for row in ok(call(client, token, "list_feedback", **filters))["feedback"])

    assert ids(reporter_actor="GROK-BOT") == [grok]
    assert ids(reporter_actor="Grok Bot") == [grok]
    assert ids(reporter_actor="chatgpt") == [chat]
    assert ids(reporter_actor="human") == [human]
    assert ids(fixer_actor="claude") == [grok]
    assert ids(fixer_actor="Grok Bot") == [chat]
    assert ids(reporter_actor="grok-bot", fixer_actor="claude") == [grok]
    assert ids(fixer_actor="gemini") == []
    assert call(client, token, "list_feedback", reporter_actor="bad!")["isError"] is True
    listed = ok(call(client, token, "list_feedback"))["feedback"]
    assert all("reporter_actor" in row and "fixer_actor" in row for row in listed)


def test_historical_rows_stay_null(client, github):
    report = add_report(client)
    with db.get_connection() as connection:
        connection.execute(
            "UPDATE private_feedback SET reporter_actor = NULL, fixer_actor = NULL WHERE id = %s",
            (report,),
        )
        connection.commit()
    token = writer(client, github)
    row = row_of(client, token, report)
    assert row["reporter_actor"] is None and row["fixer_actor"] is None
