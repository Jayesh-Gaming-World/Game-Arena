"""Cricket Smash and Strike Zone leaderboards and daily challenges stay separate from Fast Hoops."""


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


def basketball(client: TestClient, name: str, score: int, game: str | None = None):
    body = {"player_name": name, "score": score, "platform": "web", "shots_made": score, "shots_taken": 10}
    if game is not None:
        body["game"] = game
    return client.post("/api/scores", json=body)


def strike(client: TestClient, name: str, score: int, game: str = "strike_zone"):
    return client.post(
        "/api/scores",
        json={
            "game": game,
            "player_name": name,
            "score": score,
            "platform": "web",
            "shots_made": 3,
            "shots_taken": 12,
            "max_streak": 2,
        },
    )


def cricket(client: TestClient, name: str, score: int, **extra):
    body = {
        "player_name": name,
        "score": score,
        "platform": "web",
        "runs": score,
        "sixes": 0,
        "fours": 2,
        "wickets": 1,
        "overs": 2,
        "result": "lost",
        "batted_first": True,
    }
    body.update(extra)
    return client.post("/api/cricket/scores", json=body)


def names(entries):
    return [(e["player_name"], e["score"]) for e in entries]


def test_scores_without_game_or_basketball_stay_in_fast_hoops(client: TestClient) -> None:
    assert basketball(client, "Jayesh", 7).json()["game"] == "basketball"
    assert basketball(client, "Hoops", 5, game="basketball").json()["game"] == "basketball"
    assert names(client.get("/api/leaderboard").json()) == [("Jayesh", 7), ("Hoops", 5)]


def test_basketball_still_requires_consistent_shots(client: TestClient) -> None:
    assert client.post("/api/scores", json={"player_name": "A", "score": 5, "platform": "web"}).status_code == 422
    bad = client.post(
        "/api/scores",
        json={"player_name": "A", "score": 5, "platform": "web", "shots_made": 6, "shots_taken": 5},
    )
    assert bad.status_code == 422
    assert basketball(client, "A", 10).status_code == 201
    over = client.post(
        "/api/scores",
        json={"player_name": "A", "score": 301, "platform": "web", "shots_made": 1, "shots_taken": 5},
    )
    assert over.status_code == 422


def test_strike_zone_scores_do_not_reach_fast_hoops(client: TestClient) -> None:
    assert basketball(client, "Hoops", 9).status_code == 201
    created = strike(client, "Bowler", 187)
    assert created.status_code == 201
    assert created.json()["game"] == "strike_zone"
    assert strike(client, "Spare", 120, game="strike").status_code == 201

    assert names(client.get("/api/leaderboard").json()) == [("Hoops", 9)]
    board = client.get("/api/leaderboard", params={"game": "strike_zone"}).json()
    assert [(e["rank"], e["player_name"], e["score"]) for e in board] == [(1, "Bowler", 187), (2, "Spare", 120)]
    assert client.get("/api/stats").json()["games_played"] == 1
    assert client.get("/api/stats", params={"game": "strike_zone"}).json()["games_played"] == 2
    assert client.get("/api/leaderboard", params={"game": "tennis"}).status_code == 422
    assert strike(client, "Bowler", 301).status_code == 422


def test_cricket_leaderboard_is_separate(client: TestClient) -> None:
    assert basketball(client, "Hoops", 9).status_code == 201
    assert strike(client, "Bowler", 150).status_code == 201
    first = cricket(client, "Batter", 28)
    assert first.status_code == 201
    assert first.json()["game"] == "cricket"
    assert cricket(client, "Opener", 64, overs=6, result="won").status_code == 201

    board = client.get("/api/cricket/leaderboard", params={"limit": 10}).json()
    assert [(e["rank"], e["player_name"], e["score"], e["overs"], e["result"]) for e in board] == [
        (1, "Opener", 64, 6, "won"),
        (2, "Batter", 28, 2, "lost"),
    ]
    assert names(client.get("/api/leaderboard", params={"game": "cricket"}).json()) == [("Opener", 64), ("Batter", 28)]
    assert names(client.get("/api/leaderboard").json()) == [("Hoops", 9)]
    assert names(client.get("/api/leaderboard", params={"game": "strike_zone"}).json()) == [("Bowler", 150)]
    assert cricket(client, "Bad", 10, result="draw").status_code == 422
    assert cricket(client, "Bad", 10, overs=3).status_code == 422


def test_signed_in_side_game_scores_use_account_name(client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    from app import auth

    monkeypatch.setattr(
        auth,
        "verify_google",
        lambda _token: {"provider_user_id": "google-side", "display_name": "Jayesh"},
    )
    token = client.post("/api/auth/login", json={"provider": "google", "id_token": "token-side"}).json()["token"]
    headers = {"Authorization": f"Bearer {token}"}
    renamed = client.post("/api/me/name", headers=headers, json={"display_name": "Jayesh"})
    assert renamed.status_code == 200
    created = client.post("/api/cricket/scores", headers=headers, json={"player_name": "Someone", "score": 42, "platform": "web"})
    assert created.status_code == 201
    assert created.json()["player_name"] == "Jayesh"
    strike_created = client.post(
        "/api/scores",
        headers=headers,
        json={"game": "strike_zone", "player_name": "Someone", "score": 90, "platform": "web"},
    )
    assert strike_created.json()["player_name"] == "Jayesh"
    basketball_created = client.post(
        "/api/scores",
        headers=headers,
        json={"player_name": "Someone", "score": 4, "platform": "web", "shots_made": 4, "shots_taken": 10},
    )
    assert basketball_created.status_code == 201
    profile = client.get("/api/me", headers=headers).json()
    assert profile["games_played"] == 1
    assert profile["best_score"] == 4


def progress(body):
    return {item["id"]: item["progress"] for item in body["challenges"]}


def test_cricket_challenges_follow_match_reports_and_award_once(client: TestClient) -> None:
    headers = {"X-Guest-Id": "cricket-batter-0001"}
    start = client.get("/api/wallet/cricket", headers=headers)
    assert start.status_code == 200
    assert [item["id"] for item in start.json()["challenges"]] == [
        "cricket_runs_30",
        "cricket_sixes_3",
        "cricket_wickets_3",
        "cricket_win_1",
    ]
    report = {
        "event_id": "cricket-match-1",
        "runs": 28,
        "sixes": 1,
        "fours": 6,
        "wickets": 0,
        "won": False,
        "tied": False,
        "overs": 2,
        "batted_first": True,
        "score": 30,
    }
    first = client.post("/api/wallet/cricket", json=report, headers=headers).json()
    assert first["newly_completed"] == []
    assert progress(first)["cricket_runs_30"] == 28
    again = client.post("/api/wallet/cricket", json=report, headers=headers).json()
    assert progress(again)["cricket_runs_30"] == 28

    second = dict(report, event_id="cricket-match-2", runs=12, sixes=2, wickets=3, won=True, score=28)
    done = client.post("/api/wallet/cricket", json=second, headers=headers).json()
    assert sorted(item["id"] for item in done["newly_completed"]) == [
        "cricket_runs_30",
        "cricket_sixes_3",
        "cricket_wickets_3",
        "cricket_win_1",
    ]
    assert done["balance"] == start.json()["balance"] + 50
    repeat = client.post("/api/wallet/cricket", json=second, headers=headers).json()
    assert repeat["balance"] == done["balance"]
    assert repeat["newly_completed"] == []

    bowling = client.get("/api/wallet/bowling", headers=headers).json()
    assert all(item["progress"] == 0 for item in bowling["challenges"])
    assert client.get("/api/wallet", headers=headers).json()["balance"] == done["balance"]


def roll(event_id: str, pins: int, strikes: int = 0, spares: int = 0, finished: bool = False, score: int = 0):
    return {
        "event_id": event_id,
        "pins": pins,
        "strikes": strikes,
        "spares": spares,
        "game_finished": finished,
        "game_score": score,
    }


def test_bowling_challenges_follow_rolls_and_award_once(client: TestClient) -> None:
    headers = {"X-Guest-Id": "strike-bowler-0001"}
    start = client.get("/api/wallet/bowling", headers=headers)
    assert start.status_code == 200
    assert [item["id"] for item in start.json()["challenges"]] == [
        "bowling_game_1",
        "bowling_strikes_3",
        "bowling_spares_2",
        "bowling_score_100",
    ]
    rolls = [
        roll("strike-roll-01", 10, strikes=1, score=0),
        roll("strike-roll-02", 10, strikes=1, score=0),
        roll("strike-roll-03", 7, score=30),
        roll("strike-roll-04", 3, spares=1, score=50),
        roll("strike-roll-05", 4, spares=1, score=60),
    ]
    body = start.json()
    for item in rolls:
        body = client.post("/api/wallet/bowling", json=item, headers=headers).json()
    assert progress(body)["bowling_strikes_3"] == 2
    assert progress(body)["bowling_spares_2"] == 2
    assert [item["id"] for item in body["newly_completed"]] == ["bowling_spares_2"]

    final = roll("strike-roll-06", 10, strikes=1, finished=True, score=140)
    done = client.post("/api/wallet/bowling", json=final, headers=headers).json()
    assert sorted(item["id"] for item in done["newly_completed"]) == [
        "bowling_game_1",
        "bowling_score_100",
        "bowling_strikes_3",
    ]
    assert done["balance"] == body["balance"] + 45
    again = client.post("/api/wallet/bowling", json=final, headers=headers).json()
    assert again["balance"] == done["balance"]
    assert again["newly_completed"] == []
    # Two-player closing report sent when Player 2 throws the last ball.
    closing = client.post("/api/wallet/bowling", json=roll("strike-roll-07", 0, finished=True, score=140), headers=headers).json()
    assert progress(closing)["bowling_game_1"] == 1

    cricket = client.get("/api/wallet/cricket", headers=headers).json()
    assert all(item["progress"] == 0 for item in cricket["challenges"])


def test_side_game_challenges_require_identity_and_valid_reports(client: TestClient) -> None:
    assert client.get("/api/wallet/cricket").status_code == 401
    assert client.get("/api/wallet/bowling").status_code == 401
    headers = {"X-Guest-Id": "strike-bowler-0002"}
    assert client.post("/api/wallet/bowling", json=roll("strike-bad-1", 3, score=301), headers=headers).status_code == 422
    assert client.post("/api/wallet/bowling", json=roll("strike-bad-2", 11), headers=headers).status_code == 422
    assert client.post("/api/wallet/cricket", json={"event_id": "bad id!", "runs": 1}, headers=headers).status_code == 422


def side(client: TestClient, game: str, name: str, score: int):
    return client.post("/api/scores", json={"game": game, "player_name": name, "score": score, "platform": "web"})


@pytest.mark.parametrize(("game", "best"), [("bullseye", 250), ("galaxy_blitz", 48_210), ("turbo_rush", 73_905)])
def test_new_side_leaderboards_are_separate(client: TestClient, game: str, best: int) -> None:
    saved = side(client, game, "Ace", best)
    assert saved.status_code == 201, saved.text
    assert saved.json()["game"] == game

    board = client.get("/api/leaderboard", params={"game": game})
    assert board.status_code == 200
    assert [(row["player_name"], row["score"]) for row in board.json()] == [("Ace", best)]
    assert client.get("/api/stats", params={"game": game}).json()["best_score"] == best

    for other in ("basketball", "strike_zone", "penalty", "bullseye", "galaxy_blitz", "turbo_rush"):
        if other != game:
            assert client.get("/api/leaderboard", params={"game": other}).json() == []


def test_bullseye_score_cannot_exceed_five_bullseyes(client: TestClient) -> None:
    assert side(client, "bullseye", "Ace", 251).status_code == 422


@pytest.mark.parametrize("path", ["bullseye", "galaxy", "turbo"])
def test_new_side_games_serve_daily_challenges(client: TestClient, path: str) -> None:
    response = client.get(f"/api/wallet/{path}", headers={"X-Guest-Id": "0f8fad5b-d9cb-469f-a165-70867728950e"})
    assert response.status_code == 200, response.text
    assert response.json()["challenges"]


def test_replay_requires_original_wallet_and_deduplicates(client):
    url = "/api/wallet/galaxy"
    body = {"event_id": "delayed-123", "kills": 1, "expected_scope": "guest:guest-one"}
    headers = {"X-Guest-Id": "guest-one"}
    assert client.post(url, json=body, headers={"X-Guest-Id": "guest-two"}).status_code == 409
    first = client.post(url, json=body, headers=headers)
    replay = client.post(url, json=body, headers=headers)
    assert first.status_code == replay.status_code == 200
    assert first.json()["balance"] == replay.json()["balance"]
    assert first.json()["challenges"] == replay.json()["challenges"]
    assert not replay.json()["newly_completed"]


    # The three additional queued routes must apply the same owner check and
    # event-id deduplication, with no credit to a different active session.
    for path, data in (
        ("penalty", {"kicks": 1, "goals": 1, "game_score": 100}),
        ("cricket", {"runs": 35, "sixes": 3, "wickets": 3, "won": True, "score": 51}),
        ("hyper_puck", {"goals": 5, "bank_shots": 2, "power_smashes": 3, "game_score": 100}),
    ):
        url = f"/api/wallet/{path}"
        body = {"event_id": f"delayed-{path.replace('_', '-')}", "expected_scope": "guest:guest-one", **data}
        other = {"X-Guest-Id": "guest-two"}
        start_other = client.get(url, headers=other).json()
        assert client.post(url, json=body, headers=other).status_code == 409
        assert client.get(url, headers=other).json()["challenges"] == start_other["challenges"]
        assert client.get(url, headers=other).json()["balance"] == start_other["balance"]
        first = client.post(url, json=body, headers=headers)
        replay = client.post(url, json=body, headers=headers)
        assert first.status_code == replay.status_code == 200
        assert any(challenge["progress"] > 0 for challenge in first.json()["challenges"])
        assert first.json()["balance"] == replay.json()["balance"]
        assert first.json()["challenges"] == replay.json()["challenges"]
        assert not replay.json()["newly_completed"]
