"""Feedback #96: the feedback reporter field, renamed from player_name, with legacy input support."""
import uuid

import pytest
from fastapi.testclient import TestClient

from app import db
from app.main import app
from tools.feedback import init_feedback


@pytest.fixture()
def client(disposable_database) -> TestClient:
    db.init_db()
    with db.get_connection() as connection:
        connection.execute("TRUNCATE feedback, private_feedback RESTART IDENTITY CASCADE")
        connection.commit()
    with TestClient(app) as test_client:
        test_client.headers["X-Feedback-Session"] = str(uuid.uuid4())
        yield test_client


def send(client, **names):
    response = client.post("/api/feedback/private", json={
        "kind": "bug", "message": "Reporter rename check", "platform": "web", **names})
    assert response.status_code == 201, response.text
    return response.json()


def columns(table):
    with db.get_connection() as connection:
        return {
            row["column_name"] for row in connection.execute(
                "SELECT column_name FROM information_schema.columns "
                "WHERE table_schema = current_schema() AND table_name = %s",
                (table,),
            ).fetchall()
        }


def test_reporter_is_the_output_field(client):
    saved = send(client, reporter="Ada")
    assert saved["reporter"] == "Ada"
    assert "player_name" not in saved
    mine = client.get("/api/feedback/mine").json()
    assert [row["reporter"] for row in mine] == ["Ada"]
    assert all("player_name" not in row for row in mine)


def test_legacy_player_name_input_is_still_accepted(client):
    saved = send(client, player_name="Legacy Lee")
    assert saved["reporter"] == "Legacy Lee"
    assert "player_name" not in saved


def test_reporter_wins_when_both_names_are_sent(client):
    saved = send(client, reporter="New Name", player_name="Old Name")
    assert saved["reporter"] == "New Name"


def test_missing_name_keeps_the_default(client):
    assert send(client)["reporter"] == "Player"


def test_legacy_player_name_is_validated_like_reporter(client):
    for bad in ("bad <name>", "n" * 25):
        response = client.post("/api/feedback/private", json={
            "kind": "bug", "message": "Invalid legacy name", "platform": "web", "player_name": bad})
        assert response.status_code == 422


def test_developer_edit_accepts_reporter_and_legacy_player_name(client, monkeypatch):
    token = "dev-review-" * 4
    monkeypatch.setenv("FEEDBACK_REVIEW_TOKEN", token)
    # Developer routes need a developer session; the reviewer token is not enough, so edit through
    # the shared update path used by the developer endpoint instead.
    from tools.feedback import _update

    saved = send(client, reporter="Before")
    from app.dev_feedback import DevFeedbackPatch

    legacy = DevFeedbackPatch.model_validate({"player_name": " Legacy Edit "})
    assert _update(saved["id"], legacy.model_dump(exclude_unset=True)).reporter == "Legacy Edit"
    current = DevFeedbackPatch.model_validate({"reporter": "Reporter Edit"})
    assert _update(saved["id"], current.model_dump(exclude_unset=True)).reporter == "Reporter Edit"


def test_migration_renames_player_name_and_keeps_every_row(client):
    with db.get_connection() as connection:
        for table in ("feedback", "private_feedback"):
            connection.execute(f"ALTER TABLE {table} RENAME COLUMN reporter TO player_name")
        connection.execute(
            "INSERT INTO feedback (id, kind, message, player_name, platform, client_key) "
            "VALUES (nextval(pg_get_serial_sequence('feedback', 'id')), 'bug', 'Legacy public', 'Old Vet', 'web', 'x')"
        )
        connection.execute(
            "INSERT INTO private_feedback (id, kind, message, player_name, platform, client_key, status, source, created_at, priority) "
            "VALUES (nextval(pg_get_serial_sequence('feedback', 'id')), 'ui', 'Legacy private', 'Old Ada (Google)', 'web', 'y', 'open', 'arena', NOW(), 'P2')"
        )
        connection.commit()
    init_feedback()
    init_feedback()  # idempotent
    for table in ("feedback", "private_feedback"):
        assert "reporter" in columns(table)
        assert "player_name" not in columns(table)
    with db.get_connection() as connection:
        assert connection.execute("SELECT reporter FROM feedback WHERE message = 'Legacy public'").fetchone()["reporter"] == "Old Vet"
        assert connection.execute(
            "SELECT reporter FROM private_feedback WHERE message = 'Legacy private'"
        ).fetchone()["reporter"] == "Old Ada (Google)"
    assert send(client, reporter="After Migration")["reporter"] == "After Migration"


def test_fresh_schema_uses_reporter(client):
    for table in ("feedback", "private_feedback"):
        assert "reporter" in columns(table)
        assert "player_name" not in columns(table)
