import os

import pytest
from fastapi.testclient import TestClient

from app import db
from app.main import app


@pytest.fixture()
def client() -> TestClient:
    if not os.environ.get("DATABASE_URL", "").strip():
        raise RuntimeError("DATABASE_URL is required")
    db.init_db()
    with db.get_connection() as connection:
        connection.execute("TRUNCATE scores, score_posts, feedback RESTART IDENTITY")
        connection.commit()
    with TestClient(app) as test_client:
        yield test_client


def test_health(client: TestClient) -> None:
    response = client.get("/health")
    assert response.status_code == 200
    assert response.json() == {"status": "ok"}


def test_create_score_and_leaderboard(client: TestClient) -> None:
    created = client.post(
        "/api/scores",
        json={
            "player_name": "Jayesh",
            "score": 8,
            "platform": "web",
            "shots_made": 8,
            "shots_taken": 10,
        },
    )
    assert created.status_code == 201
    body = created.json()
    assert body["player_name"] == "Jayesh"
    assert body["score"] == 8
    assert isinstance(body["created_at"], str)

    with db.get_connection() as connection:
        stored = connection.execute(
            "SELECT player_name, score FROM scores WHERE id = %s",
            (body["id"],),
        ).fetchone()
    assert stored["player_name"] == "Jayesh"
    assert stored["score"] == 8

    fetched = client.get(f"/api/scores/{body['id']}")
    assert fetched.status_code == 200
    assert fetched.json()["id"] == body["id"]

    board = client.get("/api/leaderboard")
    assert board.status_code == 200
    entries = board.json()
    assert entries[0]["rank"] == 1
    assert entries[0]["player_name"] == "Jayesh"
    assert entries[0]["score"] == 8

    stats = client.get("/api/stats")
    assert stats.status_code == 200
    assert stats.json()["games_played"] == 1
    assert stats.json()["best_score"] == 8
    assert stats.json()["average_score"] == 8


def test_accepts_android_and_ios(client: TestClient) -> None:
    for platform, name in (("android", "Casey"), ("ios", "Riley")):
        created = client.post(
            "/api/scores",
            json={
                "player_name": name,
                "score": 5,
                "platform": platform,
                "shots_made": 5,
                "shots_taken": 10,
            },
        )
        assert created.status_code == 201
        assert created.json()["platform"] == platform


def test_rejects_invalid_name(client: TestClient) -> None:
    response = client.post(
        "/api/scores",
        json={
            "player_name": "<script>",
            "score": 4,
            "platform": "android",
            "shots_made": 2,
            "shots_taken": 2,
        },
    )
    assert response.status_code == 422


def test_rejects_made_over_taken(client: TestClient) -> None:
    response = client.post(
        "/api/scores",
        json={
            "player_name": "Hooper",
            "score": 6,
            "platform": "web",
            "shots_made": 5,
            "shots_taken": 3,
        },
    )
    assert response.status_code == 422


def test_feedback_is_stored_in_postgres(client: TestClient) -> None:
    bug = client.post(
        "/api/feedback",
        json={
            "kind": "bug",
            "message": "The shot meter froze after the third free throw.",
            "player_name": "Jayesh",
            "platform": "web",
        },
    )
    assert bug.status_code == 201
    assert bug.json()["kind"] == "bug"

    feature = client.post(
        "/api/feedback",
        json={
            "kind": "feature",
            "message": "Add a streak counter for made free throws.",
            "player_name": "Riley",
            "platform": "ios",
        },
    )
    assert feature.status_code == 201
    assert feature.json()["platform"] == "ios"

    with db.get_connection() as connection:
        rows = connection.execute(
            "SELECT kind, platform FROM feedback ORDER BY id"
        ).fetchall()
    assert [row["kind"] for row in rows] == ["bug", "feature"]
    assert rows[1]["platform"] == "ios"


def test_rejects_empty_feedback(client: TestClient) -> None:
    response = client.post(
        "/api/feedback",
        json={
            "kind": "bug",
            "message": "   ",
            "player_name": "Jayesh",
            "platform": "android",
        },
    )
    assert response.status_code == 422


def test_missing_score(client: TestClient) -> None:
    response = client.get("/api/scores/999")
    assert response.status_code == 404
    assert response.json()["detail"] == "Score not found"
