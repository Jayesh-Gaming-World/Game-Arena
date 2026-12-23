from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app import db
from app.main import app
from tools import feedback as feedback_tool


@pytest.fixture()
def client(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> TestClient:
    monkeypatch.setattr(db, "DATA_DIR", tmp_path)
    monkeypatch.setattr(db, "DB_PATH", tmp_path / "scores.db")
    db.init_db()
    with TestClient(app) as test_client:
        yield test_client


def test_health(client: TestClient) -> None:
    response = client.get("/health")
    assert response.status_code == 200
    assert response.json() == {"status": "ok"}


def test_ios_capacitor_origin_is_allowed(client: TestClient) -> None:
    response = client.options(
        "/api/scores",
        headers={
            "Origin": "capacitor://localhost",
            "Access-Control-Request-Method": "POST",
        },
    )
    assert response.status_code == 200
    assert response.headers.get("access-control-allow-origin") == "capacitor://localhost"


def test_create_score_and_leaderboard(client: TestClient) -> None:
    created = client.post(
        "/api/scores",
        json={
            "player_name": "Jayesh",
            "score": 18,
            "platform": "web",
            "shots_made": 7,
            "shots_taken": 11,
        },
    )
    assert created.status_code == 201
    body = created.json()
    assert body["player_name"] == "Jayesh"
    assert body["score"] == 18

    fetched = client.get(f"/api/scores/{body['id']}")
    assert fetched.status_code == 200
    assert fetched.json()["id"] == body["id"]

    board = client.get("/api/leaderboard")
    assert board.status_code == 200
    entries = board.json()
    assert entries[0]["rank"] == 1
    assert entries[0]["player_name"] == "Jayesh"
    assert entries[0]["score"] == 18

    stats = client.get("/api/stats")
    assert stats.status_code == 200
    assert stats.json()["games_played"] == 1
    assert stats.json()["best_score"] == 18


def test_create_ios_score(client: TestClient) -> None:
    created = client.post(
        "/api/scores",
        json={
            "player_name": "Jayesh",
            "score": 12,
            "platform": "ios",
            "shots_made": 5,
            "shots_taken": 8,
        },
    )
    assert created.status_code == 201
    assert created.json()["platform"] == "ios"

    board = client.get("/api/leaderboard")
    assert board.status_code == 200
    assert board.json()[0]["platform"] == "ios"


def test_rejects_unknown_platform(client: TestClient) -> None:
    response = client.post(
        "/api/scores",
        json={
            "player_name": "Jayesh",
            "score": 4,
            "platform": "desktop",
            "shots_made": 2,
            "shots_taken": 2,
        },
    )
    assert response.status_code == 422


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


def test_missing_score(client: TestClient) -> None:
    response = client.get("/api/scores/999")
    assert response.status_code == 404


def test_submit_ios_bug_and_feature_feedback(client: TestClient) -> None:
    feedback_tool.init_feedback_db()
    bug = client.post(
        "/api/feedback",
        json={
            "player_name": "Jayesh",
            "kind": "bug",
            "message": "Shot meter jumps on iPhone",
            "platform": "ios",
        },
    )
    assert bug.status_code == 201
    assert bug.json()["kind"] == "bug"
    assert bug.json()["platform"] == "ios"

    feature = client.post(
        "/api/feedback",
        json={
            "player_name": "Jayesh",
            "kind": "feature",
            "message": "Add a make streak counter",
            "platform": "ios",
        },
    )
    assert feature.status_code == 201

    listed = client.get("/api/feedback")
    assert listed.status_code == 200
    kinds = {row["kind"] for row in listed.json()}
    assert "bug" in kinds
    assert "feature" in kinds


def test_rejects_invalid_feedback_kind(client: TestClient) -> None:
    response = client.post(
        "/api/feedback",
        json={
            "player_name": "Jayesh",
            "kind": "question",
            "message": "How do I shoot?",
            "platform": "ios",
        },
    )
    assert response.status_code == 422
