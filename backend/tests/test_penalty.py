"""Penalty Kings leaderboard and daily challenges stay separate from the other games."""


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


def test_penalty_kings_has_its_own_leaderboard(client: TestClient) -> None:
    headers = {"X-Guest-Id": "penalty-kicker-0001"}
    entry = {"player_name": "Striker", "score": 1850, "platform": "web", "game": "penalty", "shots_made": 8, "shots_taken": 10}
    created = client.post("/api/scores", json=entry, headers=headers)
    assert created.status_code == 201
    assert created.json()["game"] == "penalty"
    assert client.post("/api/scores", json={**entry, "score": 4500}, headers=headers).status_code == 201
    # A distinct competitor with the lower score must still occupy the next rank;
    # the first player's earlier attempt is retained but not ranked twice.
    assert client.post(
        "/api/scores", json={**entry, "player_name": "KeeperRival"},
        headers={"X-Guest-Id": "penalty-rival-0001"},
    ).status_code == 201
    assert client.post("/api/scores", json={**entry, "score": 4501}, headers=headers).status_code == 422
    assert client.post("/api/scores", json={"player_name": "", "score": 10, "platform": "web", "game": "penalty"}).status_code == 422
    assert [row["score"] for row in client.get("/api/leaderboard?game=penalty&limit=10").json()] == [4500, 1850]
    assert [
        (row["rank"], row["player_name"], row["score"])
        for row in client.get("/api/leaderboard?game=penalty&limit=10").json()
    ] == [(1, "Striker", 4500), (2, "KeeperRival", 1850)]
    assert client.get(f"/api/scores/{created.json()['id']}").json()["score"] == 1850
    assert client.get("/api/stats?game=penalty").json()["games_played"] == 3
    assert client.get("/api/leaderboard").json() == []
    assert client.get("/api/leaderboard?game=strike_zone").json() == []
    assert client.get("/api/cricket/leaderboard").json() == []
    assert client.get("/api/stats").json()["games_played"] == 0
    # Other games keep their own limits.
    assert client.post("/api/scores", json={**entry, "game": "strike_zone", "score": 301}).status_code == 422
    assert client.post(
        "/api/scores", json={"player_name": "Hoops", "score": 301, "platform": "web", "shots_made": 1, "shots_taken": 5}
    ).status_code == 422


def test_penalty_challenges_award_once_and_stay_separate(client: TestClient) -> None:
    headers = {"X-Guest-Id": "penalty-kicker-0002"}
    start = client.get("/api/wallet/penalty", headers=headers).json()
    assert [item["id"] for item in start["challenges"]] == [
        "penalty_kicks_10",
        "penalty_game_1",
        "penalty_crown_2",
        "penalty_score_1200",
    ]
    body = start
    for index in range(10):
        report = {
            "event_id": f"penalty-kick-{index:02d}",
            "kicks": 1,
            "goals": 1 if index < 7 else 0,
            "crowns": 1 if index < 2 else 0,
            "game_score": 140 * (index + 1),
            "game_finished": index == 9,
        }
        body = client.post("/api/wallet/penalty", json=report, headers=headers).json()
        if index == 8:
            repeat = client.post("/api/wallet/penalty", json=report, headers=headers).json()
    progress = {item["id"]: item for item in body["challenges"]}
    assert all(item["claimed"] for item in progress.values())
    assert progress["penalty_kicks_10"]["progress"] == 10
    assert body["balance"] == start["balance"] + 50
    again = client.post("/api/wallet/penalty", json=report, headers=headers).json()
    assert again["balance"] == body["balance"]
    assert again["newly_completed"] == []
    for path in ("/api/wallet/bowling", "/api/wallet/cricket"):
        other = client.get(path, headers=headers).json()
        assert all(item["progress"] == 0 for item in other["challenges"])
    assert client.get("/api/wallet/penalty").status_code == 401
    assert client.post("/api/wallet/penalty", json={"event_id": "penalty-bad-1", "game_score": 4501}, headers=headers).status_code == 422
