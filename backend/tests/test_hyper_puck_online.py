"""Hyper Puck online 1v1: matchmaking queue, authoritative physics, and disconnects."""

import math

import pytest
from fastapi.testclient import TestClient

from app import hyper_puck_online as hp
from app.main import app


@pytest.fixture()
def client(disposable_database):
    hp.hub.reset_for_tests()
    with TestClient(app) as test_client:
        yield test_client
    hp.hub.reset_for_tests()


def join(client, pid, name):
    response = client.post("/api/hyper-puck/queue", json={"player_id": pid, "name": name})
    assert response.status_code == 200, response.text
    return response.json()


def status(client, pid, token):
    return client.post("/api/hyper-puck/queue/status", json={"player_id": pid, "token": token}).json()


def advance(seconds):
    steps = int(seconds * hp.TICK_HZ)
    for _ in range(steps):
        hp.hub.advance(hp.TICK)


def test_first_player_waits_and_second_is_paired(client):
    a = join(client, "player-aaaa", "Ada")
    assert a["status"] == "queued" and a["position"] == 1 and a["waiting"] == 1
    b = join(client, "player-bbbb", "Bob")
    assert b["status"] == "matched" and b["seat"] == 2
    a2 = status(client, "player-aaaa", a["token"])
    assert a2["status"] == "matched" and a2["seat"] == 1
    assert a2["match_id"] == b["match_id"]
    assert a2["state"]["opponent"] == "Bob"
    assert b["state"]["opponent"] == "Ada"
    assert a2["state"]["phase"] == "countdown"


def test_duplicate_join_does_not_pair_a_player_with_itself(client):
    a = join(client, "player-aaaa", "Ada")
    again = join(client, "player-aaaa", "Ada")
    assert again["status"] == "queued"
    assert again["token"] == a["token"]
    assert client.get("/api/hyper-puck/online").json()["waiting"] == 1
    b = join(client, "player-bbbb", "Bob")
    assert b["status"] == "matched"
    # Re-joining while matched returns the same match instead of queueing again.
    again = join(client, "player-aaaa", "Ada")
    assert again["status"] == "matched" and again["match_id"] == b["match_id"]


def test_cancel_leaves_the_queue(client):
    a = join(client, "player-aaaa", "Ada")
    cancelled = client.post("/api/hyper-puck/queue/cancel", json={"player_id": "player-aaaa", "token": a["token"]}).json()
    assert cancelled["status"] == "idle"
    assert client.get("/api/hyper-puck/online").json()["waiting"] == 0
    b = join(client, "player-bbbb", "Bob")
    assert b["status"] == "queued"
    assert client.post("/api/hyper-puck/queue/cancel", json={"player_id": "player-bbbb", "token": "wrong-token"}).status_code == 403


def test_stale_waiters_are_removed(client):
    a = join(client, "player-aaaa", "Ada")
    hp.hub.players["player-aaaa"].seen_at -= hp.QUEUE_STALE_SECONDS + 1
    b = join(client, "player-bbbb", "Bob")
    assert b["status"] == "queued" and b["waiting"] == 1
    assert client.post("/api/hyper-puck/queue/status", json={"player_id": "player-aaaa", "token": a["token"]}).status_code == 403


def test_fifo_pairing_order(client):
    a = join(client, "player-aaaa", "Ada")
    b = join(client, "player-bbbb", "Bob")
    c = join(client, "player-cccc", "Cy")
    assert c["status"] == "queued" and c["position"] == 1
    d = join(client, "player-dddd", "Dee")
    assert d["status"] == "matched"
    assert status(client, "player-cccc", c["token"])["match_id"] == d["match_id"]
    assert a["status"] == "queued" and b["status"] == "matched"


def _match(client):
    a = join(client, "player-aaaa", "Ada")
    b = join(client, "player-bbbb", "Bob")
    return a, b, b["match_id"]


def test_match_starts_after_countdown_and_input_moves_only_own_mallet(client):
    a, b, mid = _match(client)
    advance(3.4)
    state = client.post(f"/api/hyper-puck/match/{mid}/state", json={"player_id": "player-aaaa", "token": a["token"]}).json()
    assert state["phase"] == "play"
    moved = client.post(
        f"/api/hyper-puck/match/{mid}/input",
        json={"player_id": "player-bbbb", "token": b["token"], "target": {"x": 1.0, "z": -2.0}, "keys": {"x": 0, "z": 0}},
    ).json()
    advance(0.5)
    moved = client.post(f"/api/hyper-puck/match/{mid}/state", json={"player_id": "player-bbbb", "token": b["token"]}).json()
    assert moved["mallets"][1]["x"] == pytest.approx(1.0, abs=0.01)
    assert moved["mallets"][1]["z"] == pytest.approx(-2.0, abs=0.01)
    assert moved["mallets"][0]["x"] == pytest.approx(0.0, abs=0.01)
    # Seat 2 cannot push its mallet across the centre line.
    client.post(f"/api/hyper-puck/match/{mid}/input", json={"player_id": "player-bbbb", "token": b["token"], "target": {"x": 0, "z": 3}})
    advance(0.6)
    moved = client.post(f"/api/hyper-puck/match/{mid}/state", json={"player_id": "player-bbbb", "token": b["token"]}).json()
    assert moved["mallets"][1]["z"] == pytest.approx(-hp.MALLET_RADIUS, abs=0.01)
    # A stranger cannot read or steer the match.
    assert client.post(f"/api/hyper-puck/match/{mid}/state", json={"player_id": "player-aaaa", "token": "nope-nope"}).status_code == 403


def test_physics_matches_client_constants_and_goal_scores_for_the_other_seat(client):
    a, b, mid = _match(client)
    match = hp.hub.matches[mid]
    advance(3.4)
    assert match.phase == "play"
    # Send the puck straight into seat 2's goal (-z).
    match.puck = hp.Body(0.62, -2.0, 0.0, -9.0)
    advance(0.4)
    assert match.goals == [1, 0]
    assert match.phase == "goal"
    assert any(e["type"] == "goal" and e["by"] == 1 for e in match.events)
    # Side wall bounce keeps the puck on the table.
    advance(1.8)
    assert match.phase in ("faceoff", "countdown")
    advance(1.7)
    assert match.phase == "play"
    match.puck = hp.Body(1.5, 0.0, 9.0, 0.0)
    advance(0.1)
    assert match.puck.x <= hp.TABLE_HALF_X - hp.PUCK_RADIUS + 1e-6
    assert match.puck.vx < 0


def test_first_to_seven_ends_the_match(client):
    a, b, mid = _match(client)
    match = hp.hub.matches[mid]
    advance(3.4)
    for _ in range(7):
        if match.phase != "play":
            advance(2.0)
        match.phase = "play"
        match.puck = hp.Body(0.62, 2.0, 0.0, 9.0)
        advance(0.4)
        advance(1.8)
    advance(0.2)
    assert match.goals[1] == 7
    assert match.phase == "over"
    assert match.winner == 2 and match.reason == "score"
    state = client.post(f"/api/hyper-puck/match/{mid}/state", json={"player_id": "player-aaaa", "token": a["token"]}).json()
    assert state["phase"] == "over" and state["winner"] == 2


def test_leave_is_a_forfeit(client):
    a, b, mid = _match(client)
    left = client.post(f"/api/hyper-puck/match/{mid}/leave", json={"player_id": "player-aaaa", "token": a["token"]}).json()
    assert left["phase"] == "over" and left["winner"] == 2 and left["reason"] == "forfeit"
    state = client.post(f"/api/hyper-puck/match/{mid}/state", json={"player_id": "player-bbbb", "token": b["token"]}).json()
    assert state["winner"] == 2


def test_disconnect_forfeits_after_grace_period(client):
    a, b, mid = _match(client)
    hp.hub.players["player-bbbb"].seen_at -= hp.MATCH_GRACE_SECONDS + 0.5
    advance(0.1)
    match = hp.hub.matches[mid]
    assert match.phase == "over" and match.winner == 1 and match.reason == "disconnect"
    # Coming back within the grace keeps the match alive.
    hp.hub.matches.clear()
    hp.hub.players.clear()
    a, b, mid = _match(client)
    hp.hub.players["player-bbbb"].seen_at -= hp.MATCH_GRACE_SECONDS - 2
    advance(0.05)
    assert hp.hub.matches[mid].phase != "over"
    status(client, "player-bbbb", b["token"])
    hp.hub.players["player-bbbb"].seen_at -= hp.MATCH_GRACE_SECONDS - 2
    advance(0.05)
    assert hp.hub.matches[mid].phase != "over"


def test_websocket_queue_pair_input_and_leave(client):
    with client.websocket_connect("/ws/hyper-puck") as wa, client.websocket_connect("/ws/hyper-puck") as wb:
        wa.send_json({"type": "queue", "player_id": "socket-aaaa", "name": "Ada"})
        first = wa.receive_json()
        assert first["status"] == "queued"
        wa.send_json({"type": "ping", "t": 5})
        pong = wa.receive_json()
        while pong.get("type") != "pong":
            pong = wa.receive_json()
        assert pong["t"] == 5
        wb.send_json({"type": "queue", "player_id": "socket-bbbb", "name": "Bob"})
        matched_b = wb.receive_json()
        assert matched_b["status"] == "matched" and matched_b["seat"] == 2
        matched_a = None
        for _ in range(10):
            msg = wa.receive_json()
            if msg.get("status") == "matched" or msg.get("type") == "state":
                matched_a = msg
                break
        assert matched_a is not None
        mid = matched_b["match_id"]
        wb.send_json({"type": "leave", "match_id": mid})
        end = wb.receive_json()
        for _ in range(20):
            if end.get("phase") == "over":
                break
            end = wb.receive_json()
        assert end["phase"] == "over" and end["winner"] == 1 and end["reason"] == "forfeit"


def test_websocket_cancel(client):
    with client.websocket_connect("/ws/hyper-puck") as wa:
        wa.send_json({"type": "queue", "player_id": "socket-aaaa", "name": "Ada"})
        assert wa.receive_json()["status"] == "queued"
        wa.send_json({"type": "cancel"})
        msg = wa.receive_json()
        while msg.get("status") != "idle":
            msg = wa.receive_json()
        assert client.get("/api/hyper-puck/online").json()["waiting"] == 0



def test_accepted_rooms_do_not_mix_with_other_pairs(client):
    room = "arena-" + "a" * 24 + "_"
    first = join(client, room+"one", "One")
    outsider = join(client, "legacy-waiter", "Guest")
    assert first["status"] == outsider["status"] == "queued"
    assert join(client, room+"two", "Two")["status"] == "matched"
    assert join(client, "legacy-next", "Guest")["status"] == "matched"


def test_silent_opponent_shows_reconnecting_long_before_the_forfeit(client):
    a, b, mid = _match(client)
    advance(0.1)

    def view():
        return client.post(f"/api/hyper-puck/match/{mid}/state", json={"player_id": "player-aaaa", "token": a["token"]}).json()

    assert view()["opponent_connected"] is True
    hp.hub.players["player-bbbb"].seen_at -= hp.RECONNECT_NOTICE_SECONDS + 0.5
    state = view()
    assert state["opponent_connected"] is False
    assert state["phase"] != "over", "the notice must not forfeit the match"
    client.post(f"/api/hyper-puck/match/{mid}/state", json={"player_id": "player-bbbb", "token": b["token"]})
    assert view()["opponent_connected"] is True
