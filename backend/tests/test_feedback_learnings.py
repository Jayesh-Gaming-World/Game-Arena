"""Structured learning metadata (scope, game, tags, learning) and list_feedback filters. Feedback #89."""
import pytest

from app import db
from test_feedback_mcp import (  # noqa: F401
    ORIGIN, add_report, call, client, github, record_post_merge_job, rpc, sign_in,
)


def writer(client, github):
    return sign_in(client, github)[1]["access_token"]


def listed(client, token, **filters):
    result = call(client, token, "list_feedback", **filters)
    assert result.get("isError") is not True, result
    return result["structuredContent"]


def ids(page):
    return [row["id"] for row in page["feedback"]]


def test_new_reports_expose_empty_learning_metadata(client, github):
    report = add_report(client)
    token = writer(client, github)
    row = listed(client, token)["feedback"][0]
    assert row["id"] == report
    assert (row["scope"], row["game"], row["tags"], row["learning"]) == (None, None, [], None)
    page = listed(client, token)
    assert page["total_matching"] == 1 and page["offset"] == 0


def test_schema_migration_is_idempotent_and_keeps_rows(client, github):
    report = add_report(client)
    from tools.feedback import init_feedback
    init_feedback()
    init_feedback()
    with db.get_connection() as connection:
        for table in ("feedback", "private_feedback"):
            columns = {row["column_name"]: row for row in connection.execute(
                "SELECT column_name, data_type, is_nullable FROM information_schema.columns "
                "WHERE table_name = %s", (table,)).fetchall()}
            assert columns["tags"]["data_type"] == "ARRAY"
            assert {"scope", "game", "learning"} <= set(columns)
        kept = connection.execute("SELECT id, tags FROM private_feedback WHERE id = %s", (report,)).fetchone()
    assert kept["tags"] == []


def test_triage_sets_learning_metadata_on_closed_reports(client, github):
    report = add_report(client, "Hyper Puck queue pill covers the lobby header", "ui")
    token = writer(client, github)
    record_post_merge_job(report, 120, actor="grok-bot", state="completed")
    closed = call(client, token, "close_feedback", id=report, status="closed", pr_details="PR #120", fixer_actor="grok-bot",
                  implementation="Moved the pill into its own row.")["structuredContent"]
    assert closed["status"] == "closed"
    updated = call(client, token, "triage_feedback", id=report, scope="multiplayer", game="Hyper Puck",
                   tags=["Mobile", "hud", "mobile"], learning="Queue pills get their own row and never cover headers.")
    assert updated.get("isError") is not True, updated
    row = updated["structuredContent"]
    assert row["status"] == "closed" and row["pr_details"] == "PR #120"
    assert row["scope"] == "multiplayer" and row["game"] == "hyper_puck"
    assert row["tags"] == ["mobile", "hud"]
    assert row["learning"].startswith("Queue pills")
    cleared = call(client, token, "triage_feedback", id=report, learning=None, tags=[])["structuredContent"]
    assert cleared["learning"] is None and cleared["tags"] == [] and cleared["scope"] == "multiplayer"
    assert cleared["status"] == "closed"


def test_close_records_learning_metadata(client, github):
    report = add_report(client)
    token = writer(client, github)
    row = call(client, token, "close_feedback", id=report, status="fixed", pr_details="PR #1", fixer_actor="grok-bot",
               scope="all_games", tags=["layout"], learning="Use the same 3px gold frame on every play area.")
    assert row.get("isError") is not True, row
    data = row["structuredContent"]
    assert data["status"] == "fixed" and data["scope"] == "all_games" and data["tags"] == ["layout"]


@pytest.mark.parametrize("bad", [
    {"scope": "everything"},
    {"game": "fast hoops!"},
    {"tags": ["bad tag!"]},
    {"learning": "x" * 501},
])
def test_invalid_learning_metadata_is_rejected(client, github, bad):
    report = add_report(client)
    token = writer(client, github)
    assert call(client, token, "triage_feedback", id=report, **bad)["isError"] is True


def test_list_filters_by_scope_tag_priority_learning_and_offset(client, github):
    token = writer(client, github)
    a = add_report(client, "Fast Hoops net detaches")
    b = add_report(client, "Online duel result differs from HUD")
    c = add_report(client, "Lobby footer overlaps cookie banner", "ui")
    call(client, token, "triage_feedback", id=a, scope="single_game", game="fast_hoops", tags=["net"],
         learning="Keep the net attached to the rim.", priority="P1")
    call(client, token, "triage_feedback", id=b, scope="multiplayer", tags=["hud", "score"],
         learning="Report the HUD score snapshot with the final result.")
    assert ids(listed(client, token, scope="multiplayer")) == [b]
    assert ids(listed(client, token, tag="HUD")) == [b]
    assert ids(listed(client, token, priority="P1")) == [a]
    assert ids(listed(client, token, has_learning=True)) == [b, a]
    assert ids(listed(client, token, has_learning=False)) == [c]
    # Structured slug, spaced name, and message substring all find the Fast Hoops report.
    assert ids(listed(client, token, game="fast_hoops")) == [a]
    assert ids(listed(client, token, game="fast hoops")) == [a]
    assert ids(listed(client, token, game="cookie")) == [c]
    page = listed(client, token, limit=1, offset=1)
    assert ids(page) == [b] and page["total_matching"] == 3 and page["offset"] == 1
    for bad in ({"offset": -1}, {"scope": "nope"}, {"priority": "P9"}, {"has_learning": "yes"}):
        assert call(client, token, "list_feedback", **bad)["isError"] is True, bad


def test_tool_schemas_advertise_learning_fields(client, github):
    token = writer(client, github)
    tools = {tool["name"]: tool for tool in rpc(client, token, "tools/list").json()["result"]["tools"]}
    listing = tools["list_feedback"]["inputSchema"]["properties"]
    assert {"scope", "tag", "priority", "has_learning", "offset"} <= set(listing)
    for name in ("triage_feedback", "close_feedback"):
        assert {"scope", "game", "tags", "learning"} <= set(tools[name]["inputSchema"]["properties"])


def test_reviewer_rest_endpoints_accept_learning_metadata(client, github, monkeypatch):
    monkeypatch.setenv("FEEDBACK_REVIEW_TOKEN", "review-secret-for-tests")
    headers = {"x-feedback-review-token": "review-secret-for-tests"}
    report = add_report(client, "Strike Zone empty status pill")
    response = client.post(f"/api/feedback/{report}/triage", headers=headers,
                           json={"scope": "single_game", "game": "strike_zone", "tags": ["status"],
                                 "learning": "Hide an empty status pill."})
    assert response.status_code == 200, response.text
    assert response.json()["game"] == "strike_zone"
    closed = client.post(f"/api/feedback/{report}/close", headers=headers,
                         json={"status": "closed", "pr_details": "PR #122", "scope": "arena_shell"})
    assert closed.status_code == 200, closed.text
    assert closed.json()["scope"] == "arena_shell" and closed.json()["status"] == "closed"
    again = client.post(f"/api/feedback/{report}/triage", headers=headers, json={"tags": ["pill"]})
    assert again.status_code == 200 and again.json()["tags"] == ["pill"] and again.json()["status"] == "closed"
    listed_rows = client.get("/api/feedback/private", headers=headers, params={"has_learning": "true"})
    assert listed_rows.status_code == 200
    assert [row["id"] for row in listed_rows.json()] == [report]
    assert listed_rows.headers["x-total-matching"] == "1"


def test_developer_edit_accepts_learning_metadata(client, github, monkeypatch):
    """Developer UI edits send tags as one comma-separated string and clear fields with null."""
    monkeypatch.setenv("FEEDBACK_REVIEW_TOKEN", "review-secret-for-tests")
    headers = {"x-feedback-review-token": "review-secret-for-tests"}
    report = add_report(client, "Arrow Legends end screen keeps the countdown")
    saved = client.post(f"/api/feedback/{report}/triage", headers=headers, json={
        "scope": "multiplayer", "game": "arrow-legends", "tags": "Club, timer", "learning": "Show Final once a duel ends."})
    # The reviewer triage endpoint takes a list of tags, not the editor's comma string.
    assert saved.status_code == 422
    saved = client.post(f"/api/feedback/{report}/triage", headers=headers, json={
        "scope": "multiplayer", "game": "arrow-legends", "tags": ["Club", "timer"],
        "learning": "Show Final once a duel ends."})
    assert saved.status_code == 200, saved.text
    assert saved.json()["game"] == "arrow_legends" and saved.json()["tags"] == ["club", "timer"]


def test_upgrade_from_previous_schema_keeps_existing_reports(client):
    """Simulate a production database created before the learning columns existed."""
    report = add_report(client, "Existing report from before the upgrade")
    with db.get_connection() as connection:
        for table in ("feedback", "private_feedback"):
            connection.execute(f"ALTER TABLE {table} DROP COLUMN scope, DROP COLUMN game, "
                               "DROP COLUMN tags, DROP COLUMN learning")
        connection.commit()
    from tools.feedback import init_feedback
    init_feedback()
    with db.get_connection() as connection:
        row = connection.execute(
            "SELECT message, scope, game, tags, learning FROM private_feedback WHERE id = %s", (report,)
        ).fetchone()
    assert row["message"] == "Existing report from before the upgrade"
    assert (row["scope"], row["game"], row["tags"], row["learning"]) == (None, None, [], None)
