"""Hyper Puck V2: ships archived, is switched on in Games Control, and records play."""

import uuid

import pytest
from fastapi.testclient import TestClient

from app import auth
from app.db import get_connection, init_db
from app.game_control import GAME_SLUGS


DEV_EMAIL = "puck-v2@example.test"
SLUG = "hyper-puck-v2"


def _reset():
    with get_connection() as db:
        db.execute("DELETE FROM game_control WHERE game='hyper_puck_v2'")
        db.execute("UPDATE game_control SET status='active'")
        db.execute("TRUNCATE login_limits, score_posts RESTART IDENTITY")
        db.execute("DELETE FROM scores WHERE game='hyper_puck_v2'")


@pytest.fixture
def client(disposable_database, monkeypatch):
    monkeypatch.setenv("DEV_MODE_EMAILS", DEV_EMAIL)
    monkeypatch.setattr(auth, "google_client_id", lambda: "google-test-id")
    init_db()
    _reset()
    init_db()
    with TestClient(app_under_test()) as client:
        yield client
    _reset()
    init_db()
    with get_connection() as db:
        db.execute("UPDATE game_control SET status='active'")


def app_under_test():
    from app.main import app

    return app


@pytest.fixture
def developer(client, monkeypatch):
    monkeypatch.setattr(auth, "verify_google", lambda _: {
        "provider_user_id": str(uuid.uuid4()), "display_name": "Puck dev",
        "email": DEV_EMAIL, "email_verified": True,
    })
    response = client.post("/api/auth/login", json={"provider": "google", "id_token": "test"})
    assert response.status_code == 200, response.text
    return {"Authorization": "Bearer " + response.json()["token"]}


def _statuses(client):
    return {game["slug"]: game["status"] for game in client.get("/api/games/status").json()["games"]}


def _set(client, developer, slug, status):
    response = client.patch(f"/api/dev/games/{slug}", json={"status": status}, headers=developer)
    assert response.status_code == 200, response.text


def _score(client, score=850):
    return client.post("/api/scores", json={
        "game": "hyper_puck_v2", "player_name": "Puck Tester", "score": score, "platform": "web",
        "shots_made": 7, "shots_taken": 9,
    })


def test_ships_archived_beside_an_untouched_v1(client):
    assert GAME_SLUGS["hyper_puck_v2"] == SLUG
    statuses = _statuses(client)
    assert statuses[SLUG] == "archived"
    assert statuses["hyper-puck"] == "active"


def test_developer_can_swap_it_in_and_a_restart_keeps_the_choice(client, developer):
    _set(client, developer, SLUG, "active")
    _set(client, developer, "hyper-puck", "archived")
    init_db()
    statuses = _statuses(client)
    assert statuses[SLUG] == "active"
    assert statuses["hyper-puck"] == "archived"


def test_scores_and_leaderboard_are_separate_from_v1(client):
    saved = _score(client)
    assert saved.status_code == 201, saved.text
    assert saved.json()["game"] == "hyper_puck_v2"
    board = client.get("/api/leaderboard?game=hyper_puck_v2").json()
    assert [row["score"] for row in board] == [850]
    assert all(row["player_name"] != "Puck Tester" for row in client.get("/api/leaderboard?game=hyper_puck").json())
    assert _score(client, 2701).status_code == 422


def test_daily_challenges_pay_once_and_suspension_stops_play(client, developer):
    guest = {"X-Guest-Id": str(uuid.uuid4())}
    report = {"event_id": str(uuid.uuid4()), "goals": 5, "matches_finished": 1, "matches_won": 1, "game_score": 850}
    first = client.post("/api/wallet/hyper_puck_v2", json=report, headers=guest)
    assert first.status_code == 200, first.text
    done = {item["id"] for item in first.json()["challenges"] if item["completed"]}
    assert done == {"hyper_puck_v2_finish_1", "hyper_puck_v2_goals_5", "hyper_puck_v2_win_1"}
    again = client.post("/api/wallet/hyper_puck_v2", json=report, headers=guest)
    assert again.json()["balance"] == first.json()["balance"]
    _set(client, developer, SLUG, "suspended")
    assert _score(client).status_code == 423
    assert client.get("/api/wallet/hyper_puck_v2", headers=guest).status_code == 423
