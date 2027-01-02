from concurrent.futures import ThreadPoolExecutor
from threading import Barrier

from app import db, feedback_mcp
from app.mcp_oauth import Identity, READ, WRITE
from test_feedback_mcp import call, client, github, sign_in  # noqa: F401

IDEA = "Add a live clock to the dashboard"
SIMILAR = "Please add the dashboard live clock"


def test_competing_creates_and_owner_lookup(client, github):
    gate = Barrier(2)

    def submit(actor, message):
        who = Identity("jayeshvenkat", "101", frozenset({READ, WRITE}))
        gate.wait(timeout=10)
        return feedback_mcp._call("create_feedback", dict(message=message, reporter_actor=actor), who)

    with ThreadPoolExecutor(2) as pool:
        results = list(pool.map(submit, ("ryan", "sam"), (IDEA, SIMILAR)))
    created, = [row for row in results if "id" in row]
    duplicate, = [row for row in results if row.get("created") is False]
    assert duplicate["matches"][0]["id"] == created["id"]
    assert duplicate["matches"][0]["active_claim"] is None
    with db.get_connection() as conn:
        assert conn.execute("SELECT count(*) AS n FROM private_feedback").fetchone()["n"] == 1

    token = sign_in(client, github)[1]["access_token"]
    changed = call(client, token, "triage_feedback", id=created["id"], status="in_progress", fixer_actor="ryan")
    assert not changed["isError"], changed
    search = call(client, token, "list_feedback", similar_to=IDEA, status="in_progress")
    item, = search["structuredContent"]["feedback"]
    assert item["fixer_actor"] == "ryan" and item["active_claim"] is None
    repeated = call(client, token, "create_feedback", message=IDEA.upper()+"!", reporter_actor="sam")
    assert repeated["structuredContent"]["matches"] == [item]
    assert call(client, token, "list_feedback", similar_to="  ")["isError"]
    reader = sign_in(client, github, "readerdev")[1]["access_token"]
    limited = call(client, reader, "list_feedback", similar_to=IDEA)
    assert "active_claim" not in limited["structuredContent"]["feedback"][0]
    assert call(client, reader, "create_feedback", message=IDEA, reporter_actor="sam")["isError"]


def test_history_distinct_targets_and_write_only_privacy(client, github):
    token = sign_in(client, github)[1]["access_token"]
    message = "Repair stale preview on PR 100"
    def create(text):
        return call(client, token, "create_feedback", message=text, reporter_actor="ryan")["structuredContent"]

    first = create(message)
    assert create(message.replace("100", "101"))["id"] != first["id"]
    writer = Identity("jayeshvenkat", "101", frozenset({WRITE}))
    denied = feedback_mcp._call("create_feedback", dict(message=message, reporter_actor="sam"), writer)
    assert denied["created"] is False and denied["matches"] == []
    with db.get_connection() as conn:
        conn.execute("UPDATE private_feedback SET status='closed' WHERE id=%s", (first["id"],))
    assert create(message)["id"] != first["id"]
    result = call(client, token, "list_feedback", similar_to=message, status="closed")
    assert result["structuredContent"]["feedback"][0]["id"] == first["id"]
