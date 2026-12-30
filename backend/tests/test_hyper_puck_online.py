"""Hyper Puck online 1v1: matchmaking queue, authoritative physics, and disconnects."""

import json
import math
import time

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


PLAYER_NAMES = [
    ("Ada\x00", "Ada"),
    ("A\x07da\x7f", "A da"),
    ("\x00", "Guest"),
    ("Zo\u00eb \u674e\u96f7", "Zo\u00eb \u674e\u96f7"),
    ("Jose\u0301", "Jose\u0301"),
    ("Ace \U0001f3d2", "Ace \U0001f3d2"),
    ("\U0001f469\u200d\U0001f680 \u2764\ufe0f", "\U0001f469\u200d\U0001f680 \u2764\ufe0f"),
]


@pytest.mark.parametrize("raw, shown", PLAYER_NAMES)
def test_player_names_are_cleaned_before_queueing(client, raw, shown):
    assert join(client, "player-aaaa", raw)["status"] == "queued"
    assert join(client, "player-bbbb", "Bob")["state"]["opponent"] == shown


@pytest.mark.parametrize("raw, shown", [*PLAYER_NAMES, ("Ada\ud83d", "Ada")])
def test_socket_player_names_are_cleaned_before_queueing(client, raw, shown):
    with client.websocket_connect("/ws/hyper-puck") as socket:
        # Escaped JSON, as a browser sends it.
        socket.send_text(json.dumps({"type": "queue", "player_id": "player-aaaa", "name": raw}))
        assert socket.receive_json()["status"] == "queued"
        assert join(client, "player-bbbb", "Bob")["state"]["opponent"] == shown


def test_a_changed_player_name_is_cleaned_while_waiting(client):
    join(client, "player-aaaa", "Ada")
    join(client, "player-aaaa", "Zo\u00eb\x00")
    assert join(client, "player-bbbb", "Bob")["state"]["opponent"] == "Zo\u00eb"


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


@pytest.mark.parametrize("memory_path", [True, False])
def test_invalid_control_vectors_cannot_corrupt_either_players_state(client, monkeypatch, memory_path):
    a, b, mid = _match(client)
    if not memory_path:
        monkeypatch.setattr(hp.hub, "_memory_match", lambda *args: None)
    advance(hp.COUNTDOWN_SECONDS + 0.1)
    url = f"/api/hyper-puck/match/{mid}"
    alice = {"player_id": "player-aaaa", "token": a["token"]}
    bob = {"player_id": "player-bbbb", "token": b["token"]}
    valid = client.post(url + "/input", json={**bob, "keys": {"x": 1, "z": 0}})
    assert valid.status_code == 200
    # Both transport paths must retain the prior finite vector for invalid updates.
    for bad in ("NaN", "Infinity", "-Infinity"):
        invalid = client.post(url + "/input", json={**bob, "keys": {"x": bad, "z": 0}})
        assert invalid.status_code == 200
        assert hp.hub.matches[mid].controls[1].keys == (1.0, 0.0)
        advance(0.1)
        for player in (alice, bob):
            response = client.post(url + "/state", json=player)
            assert response.status_code == 200
            state = response.json()
            assert all(math.isfinite(v) for body in [state["puck"], *state["mallets"]] for v in body.values())
    assert state["mallets"][1]["x"] > 0


def test_control_validation_preserves_valid_values_and_clamps_finite_vectors():
    control = hp.Control()
    hp._apply_controls(control, {"x": 20, "z": -20}, {"x": 5, "z": -5})
    assert control.target == (10.0, -10.0)
    assert control.keys == (1.0, -1.0)
    for bad in (float("nan"), float("inf"), float("-inf"), "invalid", 10**1000):
        hp._apply_controls(control, {"x": bad, "z": 0}, {"x": bad, "z": 0})
        assert control.target == (10.0, -10.0)
        assert control.keys == (1.0, -1.0)
    hp._apply_controls(control, None, {})
    assert control.keys == (0.0, 0.0)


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


def test_shared_pause_freezes_play_and_requires_both_players_ready(client):
    a, b, match_id = _match(client)
    url = f"/api/hyper-puck/match/{match_id}"
    alice = {"player_id": "player-aaaa", "token": a["token"]}
    bob = {"player_id": "player-bbbb", "token": b["token"]}

    def pause(auth, action, **revision):
        response = client.post(url + "/pause", json={**auth, "action": action, **revision})
        assert response.status_code == 200, response.text
        return response.json()

    def state(auth):
        response = client.post(url + "/state", json=auth)
        assert response.status_code == 200, response.text
        return response.json()

    def frame(snapshot):
        return {key: snapshot[key] for key in ("tick", "timer", "phase", "goals", "puck", "mallets", "event_seq")}

    advance(hp.COUNTDOWN_SECONDS + 0.1)
    with hp.hub.lock:
        hp.hub.matches[match_id].puck.vx = 5
    advance(0.1)
    assert client.post(url + "/pause", json={**alice, "token": "bad-token", "action": "pause"}).status_code == 403
    assert client.post(url + "/pause", json={**alice, "action": "unknown"}).status_code == 422
    initial = pause(alice, "pause")
    cycle = initial["pause_state"]["id"]
    assert initial["pause_state"] == {"id": cycle, "by": 0, "ready": [False, False]}
    assert client.post(url + "/pause", json={**bob, "action": "ready"}).status_code == 422
    assert pause(alice, "pause", pause_version=0) == initial  # retrying an already-paused player's command is safe
    frozen = state(alice)
    assert frozen["phase"] == "play" and frozen["puck"]["vx"] > 0
    assert state(bob)["pause_state"] == frozen["pause_state"]
    client.post(url + "/input", json={**bob, "target": {"x": -1, "z": -2}, "keys": {"x": -1, "z": 0}})
    advance(1)
    assert frame(state(bob)) == frame(frozen)

    # The other player can signal Wait on the current screen, then pause too to leave it.
    assert pause(bob, "ready", pause_id=cycle)["pause_state"] == {"id": cycle, "by": 0, "ready": [False, True]}
    assert pause(bob, "pause")["pause_state"] == {"id": cycle, "by": 0, "ready": [False, False]}
    assert pause(alice, "ready", pause_id=cycle)["pause_state"] == {"id": cycle, "by": 0, "ready": [True, False]}
    advance(1)
    assert frame(state(alice)) == frame(frozen)
    resumed = pause(bob, "ready", pause_id=cycle)
    assert resumed["pause_state"] is None
    assert frame(state(alice)) == frame(frozen)
    # An in-flight movement request from before the pause cannot move either mallet.
    client.post(url + "/input", json={**bob, "keys": {"x": -1, "z": 0}, "pause_version": initial["pause_version"]})
    advance(0.1)
    continued = state(bob)
    assert continued["tick"] > frozen["tick"]
    assert continued["puck"]["x"] > frozen["puck"]["x"]
    assert continued["mallets"] == frozen["mallets"]
    assert pause(alice, "pause", pause_version=0)["pause_state"] is None
    next_pause = pause(bob, "pause", pause_version=resumed["pause_version"])
    assert next_pause["pause_state"]["id"] != cycle
    assert pause(alice, "ready", pause_id=cycle) == next_pause


def test_quitting_a_paused_match_notifies_the_other_player(client):
    a, b, match_id = _match(client)
    url = f"/api/hyper-puck/match/{match_id}"
    alice = {"player_id": "player-aaaa", "token": a["token"]}
    bob = {"player_id": "player-bbbb", "token": b["token"]}
    paused = client.post(url + "/pause", json={**bob, "action": "pause"})
    assert paused.status_code == 200
    pause_id = paused.json()["pause_state"]["id"]
    assert client.post(url + "/leave", json=alice).status_code == 200
    opponent = client.post(url + "/state", json=bob).json()
    assert opponent["phase"] == "over" and opponent["winner"] == 2
    assert opponent["reason"] == "forfeit" and opponent["pause_state"] is None
    assert client.post(url + "/pause", json={**bob, "action": "ready", "pause_id": pause_id}).status_code == 409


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


def test_websocket_receives_pause_readiness_even_when_the_tick_does_not_change(client):
    a, b, match_id = _match(client)
    url = f"/api/hyper-puck/match/{match_id}/pause"
    alice = {"player_id": "player-aaaa", "token": a["token"]}
    bob = {"player_id": "player-bbbb", "token": b["token"]}

    def receive_revision(socket, version):
        # Pings bound how long the test waits if the frozen tick suppresses a state frame.
        for ping in range(10):
            time.sleep(0.04)
            socket.send_json({"type": "ping", "t": ping})
            while True:
                message = socket.receive_json()
                if message.get("type") == "state" and message["pause_version"] == version:
                    return message
                if message.get("type") == "pong" and message["t"] == ping:
                    break
        pytest.fail(f"WebSocket did not deliver pause revision {version}")

    with client.websocket_connect("/ws/hyper-puck") as socket:
        socket.send_json({"type": "queue", "player_id": "player-bbbb", "name": "Bob"})
        assert socket.receive_json()["status"] == "matched"
        stopped = client.post(url, json={**alice, "action": "pause"}).json()
        held = receive_revision(socket, stopped["pause_version"])
        assert held["pause_state"]["by"] == 0
        ready = client.post(url, json={**bob, "action": "ready", "pause_id": held["pause_state"]["id"]}).json()
        updated = receive_revision(socket, ready["pause_version"])
        assert updated["pause_state"]["ready"] == [False, True]
        assert updated["tick"] == held["tick"]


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
