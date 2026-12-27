"""Hyper Puck leaderboard and daily challenges stay separate from the other games."""

import pytest
from fastapi.testclient import TestClient

from app import db
from app.main import app


@pytest.fixture()
def client(disposable_database) -> TestClient:
    db.init_db()
    with db.get_connection() as connection:
        connection.execute(
            "TRUNCATE scores, score_posts, feedback, private_feedback, wallet_badges, wallets, sessions, user_identities, users RESTART IDENTITY CASCADE"
        )
        connection.commit()
    with TestClient(app) as test_client:
        yield test_client


def test_hyper_puck_has_its_own_leaderboard(client: TestClient) -> None:
    headers = {"X-Guest-Id": "hyper-puck-player-01"}
    entry = {"player_name": "Smasher", "score": 5200, "platform": "web", "game": "hyper_puck", "shots_made": 7, "shots_taken": 11}
    created = client.post("/api/scores", json=entry, headers=headers)
    assert created.status_code == 201
    assert created.json()["game"] == "hyper_puck"
    assert client.post("/api/scores", json={**entry, "score": 10000}, headers=headers).status_code == 201
    # A distinct competitor with the lower score must still occupy the next rank;
    # the first player's earlier attempt is retained but not ranked twice.
    assert client.post(
        "/api/scores", json={**entry, "player_name": "PuckRival"},
        headers={"X-Guest-Id": "hyper-puck-rival-01"},
    ).status_code == 201
    assert client.post("/api/scores", json={**entry, "score": 10001}, headers=headers).status_code == 422
    assert [row["score"] for row in client.get("/api/leaderboard?game=hyper_puck").json()] == [10000, 5200]
    assert [
        (row["rank"], row["player_name"], row["score"])
        for row in client.get("/api/leaderboard?game=hyper_puck").json()
    ] == [(1, "Smasher", 10000), (2, "PuckRival", 5200)]
    assert client.get(f"/api/scores/{created.json()['id']}").json()["score"] == 5200
    assert client.get("/api/stats?game=hyper_puck").json()["games_played"] == 3
    assert client.get("/api/leaderboard").json() == []
    assert client.get("/api/leaderboard?game=penalty").json() == []
    assert client.get("/api/stats").json()["games_played"] == 0
    # The higher limit does not leak into other games.
    assert client.post("/api/scores", json={**entry, "game": "penalty", "score": 4501}, headers=headers).status_code == 422


def test_hyper_puck_challenges_award_once_and_stay_separate(client: TestClient) -> None:
    headers = {"X-Guest-Id": "hyper-puck-player-02"}
    start = client.get("/api/wallet/hyper_puck", headers=headers).json()
    assert [item["id"] for item in start["challenges"]] == [
        "hyper_puck_goals_5",
        "hyper_puck_bank_2",
        "hyper_puck_smash_3",
        "hyper_puck_win_1",
    ]
    for index in range(5):
        report = {
            "event_id": f"puck-goal-{index:02d}",
            "goals": 1,
            "bank_shots": 1 if index < 2 else 0,
            "power_smashes": 1 if index < 3 else 0,
            "game_score": 300 * (index + 1),
        }
        client.post("/api/wallet/hyper_puck", json=report, headers=headers)
    won = {"event_id": "puck-match-01", "matches_finished": 1, "matches_won": 1, "game_score": 3000}
    body = client.post("/api/wallet/hyper_puck", json=won, headers=headers).json()
    assert all(item["claimed"] for item in body["challenges"])
    assert body["balance"] == start["balance"] + 60
    again = client.post("/api/wallet/hyper_puck", json=won, headers=headers).json()
    assert again["balance"] == body["balance"]
    assert again["newly_completed"] == []
    for path in ("/api/wallet/penalty", "/api/wallet/cricket", "/api/wallet/bowling"):
        other = client.get(path, headers=headers).json()
        assert all(item["progress"] == 0 for item in other["challenges"])
    assert client.get("/api/wallet/hyper_puck").status_code == 401
    assert client.post("/api/wallet/hyper_puck", json={"event_id": "puck-bad-01", "goals": 8}, headers=headers).status_code == 422
