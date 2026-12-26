import uuid

import pytest
from app.db import get_connection, init_db
from app.main import app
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


@pytest.mark.parametrize("game", ["pool_masters", "spin_clash", "arrow_legends"])
def test_rival_accepted_marks_the_invitation_that_starts_the_match(client, game):
    a, b = guest(), guest()
    tickets = {}

    def send(player, action):
        reply = client.post(
            f"/api/club/{game}/queue",
            headers=player,
            json={"action": action, "ticket": tickets.get(id(player), "")},
        )
        assert reply.status_code == 200, reply.text
        value = reply.json()
        if action == "join":
            tickets[id(player)] = value["ticket"]
        return value

    assert send(a, "join")["phase"] == "waiting"
    ready = send(b, "join")
    assert ready["phase"] == "ready"
    # Nobody has accepted yet: joining now only asks the opponent.
    assert ready["rivalAccepted"] is False
    assert send(a, "poll")["rivalAccepted"] is False

    first = send(a, "accept")
    assert first["phase"] == "accepted"
    assert first["rivalAccepted"] is False

    # The waiting player keeps waiting, and the opponent sees an invitation
    # whose Join will start the match.
    waiting = send(a, "poll")
    assert waiting["phase"] == "accepted"
    invitation = send(b, "poll")
    assert invitation["phase"] == "ready"
    assert invitation["rivalAccepted"] is True

    pair = send(b, "accept")
    assert pair["phase"] == "countdown"
    started = send(a, "poll")
    assert started["room"] == pair["room"]
    assert started["phase"] in ("countdown", "live")


def test_rival_accepted_clears_when_the_first_acceptance_lapses(client):
    a, b = guest(), guest()
    tickets = {}

    def send(player, action):
        reply = client.post(
            "/api/club/pool_masters/queue",
            headers=player,
            json={"action": action, "ticket": tickets.get(id(player), "")},
        )
        assert reply.status_code == 200, reply.text
        value = reply.json()
        if action == "join":
            tickets[id(player)] = value["ticket"]
        return value

    send(a, "join")
    send(b, "join")
    send(a, "accept")
    assert send(b, "poll")["rivalAccepted"] is True
    # The first player withdraws: the invitation is gone, so nothing starts.
    send(a, "leave")
    after = send(b, "poll")
    assert after["phase"] == "waiting"
    assert after["rivalAccepted"] is False
    send(b, "leave")
