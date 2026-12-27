import uuid

import pytest
from app.db import get_connection, init_db
from app.main import app
from app.schemas import CLUB_LIMITS
from fastapi.testclient import TestClient


@pytest.fixture
def client(disposable_database):
    init_db()
    with get_connection() as conn:
        conn.execute("TRUNCATE club_queue")
    with TestClient(app) as c:
        yield c


def guest():
    return {"X-Guest-Id": str(uuid.uuid4())}


def test_mutual_acceptance_and_late_join(client):
    a, b, c, d = [guest() for _ in range(4)]
    tickets = {}

    def send(player, action, game="pool_masters"):
        key = (id(player), game)
        reply = client.post(
            f"/api/club/{game}/queue",
            headers=player,
            json={"action": action, "ticket": tickets.get(key, "")},
        )
        assert reply.status_code == 200, reply.status_code
        value = reply.json()
        if action == "join":
            tickets[key] = value["ticket"]
        return value

    assert send(a, "join")["phase"] == "waiting"
    assert send(a, "join", "hyper_puck")["phase"] == "waiting"
    assert send(d, "join", "hyper_puck")["phase"] == "ready"
    assert send(b, "join")["phase"] == "ready"
    assert send(c, "join")["phase"] == "ready"
    assert send(a, "accept")["phase"] == "accepted"
    assert send(d, "poll", "hyper_puck")["phase"] == "waiting"
    pair = send(b, "accept")
    assert pair["phase"] == "countdown"
    assert send(a, "poll")["room"] == pair["room"]
    assert send(c, "accept")["phase"] == "waiting"
    assert send(d, "join")["phase"] == "ready"
    assert send(c, "poll")["phase"] == "ready"
    send(a, "leave")
    assert send(b, "poll")["gone"]
    send(c, "leave")
    send(d, "leave")
    send(a, "leave", "hyper_puck")
    send(d, "leave", "hyper_puck")


@pytest.mark.parametrize("game", CLUB_LIMITS)
def test_club_score_and_daily_award(client, game):
    h = guest()
    path = "/api/wallet/club/" + game
    body = {"event_id": str(uuid.uuid4()), "score": 30}
    result = client.post(path, json=body, headers=h)
    assert result.status_code == 200
    assert len(result.json()["challenges"]) == 4
    assert len(result.json()["newly_completed"]) == 1
    assert (
        client.post(path, json=body, headers=h).json()["balance"]
        == result.json()["balance"]
    )
    assert (
        client.post(
            path, json={**body, "score": CLUB_LIMITS[game] + 1}, headers=h
        ).status_code
        == 422
    )
    assert (
        client.post(
            "/api/scores",
            json={"player_name": "Guest", "game": game, "score": 30, "platform": "web"},
        ).status_code
        == 201
    )
    assert client.get("/api/leaderboard", params={"game": game}).status_code == 200


def test_switch_requires_new_seat_and_both_puck_players_get_same_room(client):
    first, second, third = guest(), guest(), guest()

    def request(player, game, action="join", ticket=""):
        response = client.post(
            "/api/club/" + game + "/queue",
            headers=player,
            json={"action": action, "ticket": ticket},
        )
        assert response.status_code == 200
        return response.json()

    pool, puck = "pool_masters", "hyper_puck"
    a = request(first, pool)["ticket"]
    b = request(second, pool)["ticket"]
    request(first, pool, "accept", a)
    request(second, pool, "accept", b)
    x = request(first, puck)["ticket"]
    y = request(third, puck)["ticket"]
    request(first, puck, "accept", x)
    assert not request(second, pool, "poll", b)["gone"]
    response = request(third, puck, "accept", y)
    request(third, puck, "leave", y)
    assert request(first, puck, "poll", x)["room"] == response["room"]
    assert request(second, pool, "poll", b)["gone"]


@pytest.mark.parametrize("game", CLUB_LIMITS)
def test_club_reward_retry_stays_with_original_guest(client, game):
    original, other = guest(), guest()
    path = "/api/wallet/club/" + game
    body = {
        "event_id": str(uuid.uuid4()),
        "score": 30,
        "expected_scope": "guest:" + original["X-Guest-Id"],
    }

    def state(headers):
        reply = client.get(path, headers=headers)
        assert reply.status_code == 200
        wallet = reply.json()
        return wallet["balance"], [c["progress"] for c in wallet["challenges"]]

    before = state(other)
    assert client.post(path, json=body, headers=other).status_code == 409
    assert state(other) == before

    accepted = client.post(path, json=body, headers=original)
    assert accepted.status_code == 200
    assert len(accepted.json()["newly_completed"]) == 1
    after = state(original)
    retry = client.post(path, json=body, headers=original)
    assert retry.status_code == 200
    assert retry.json()["newly_completed"] == []
    assert state(original) == after
    assert state(other) == before


def test_club_reward_retry_rejects_changed_cookie_account(client, monkeypatch):
    from app import auth

    monkeypatch.setattr(auth, "verify_google", lambda token: {
        "provider_user_id": token, "display_name": "Club QE",
    })
    origin = {"Origin": "https://testserver"}
    original_id, other_id = str(uuid.uuid4()), str(uuid.uuid4())

    def login(identity):
        client.cookies.clear()
        reply = client.post("/api/auth/login", headers=origin, json={
            "provider": "google", "id_token": identity,
        })
        assert reply.status_code == 200
        assert reply.json()["token"] == "cookie-session"
        return reply.json()["player"]["progress_scope"]

    original = login(original_id)
    other = login(other_id)
    assert original != other
    reports = {}
    # The web sender bears an opaque cookie session which another tab can change.
    for game in CLUB_LIMITS:
        path = "/api/wallet/club/" + game
        body = {
            "event_id": str(uuid.uuid4()), "score": 30, "expected_scope": original,
        }
        reports[path] = body
        before = client.get(path).json()
        assert client.post(path, json=body, headers=origin).status_code == 409
        after = client.get(path).json()
        assert after["balance"] == before["balance"]
        assert after["challenges"] == before["challenges"]

    assert login(original_id) == original
    for path, body in reports.items():
        assert client.post(path, json=body, headers=origin).status_code == 200
