"""Exercise the shared table API through the real queue and both transports."""

import math
from types import SimpleNamespace
from uuid import uuid4

import pytest
from app import club_live
from app.club import router
from app.db import get_connection, init_db
from fastapi import FastAPI
from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect


@pytest.fixture
def client(disposable_database):
    init_db()
    # Exercise the production queue and live routes without starting the unrelated
    # Hyper Puck worker or background service checks on every test.
    app = FastAPI()
    app.include_router(router)
    with TestClient(app) as c:
        yield c


@pytest.fixture
def pair(client):
    owners = []

    def create(game):
        seats = []
        for _ in range(2):
            guest = str(uuid4())
            owners.append("guest:" + guest)
            player = SimpleNamespace(
                guest=guest,
                headers={"X-Guest-Id": guest},
                path=f"/api/club/{game}/queue",
                cmd={},
            )
            player.cmd["ticket"] = queue(client, player, "join")["ticket"]
            seats.append(player)
        a, b = seats
        assert queue(client, a, "accept")["phase"] == "accepted"
        room = queue(client, b, "accept")["room"]
        assert queue(client, a, "poll")["room"] == room
        for seat in seats:
            seat.cmd["room"] = room
        return seats

    yield create
    with get_connection() as db:
        for owner in owners:
            db.execute(
                "DELETE FROM club_live WHERE room IN (SELECT room FROM club_queue WHERE owner=%s)",
                (owner,),
            )
            db.execute("DELETE FROM club_queue WHERE owner=%s", (owner,))


def queue(client, player, action, expected=200, **data):
    response = client.post(
        player.path,
        headers=player.headers,
        json={"ticket": player.cmd.get("ticket", ""), "action": action, **data},
    )
    assert response.status_code == expected
    return response.json()


def clock_at_countdown(monkeypatch, player):
    with get_connection() as db:
        row = db.execute(
            "SELECT start_at FROM club_queue WHERE ticket=%s", (player.cmd["ticket"],)
        ).fetchone()
    clock = SimpleNamespace(now=row["start_at"] - 1)
    monkeypatch.setattr(club_live, "time", SimpleNamespace(time=lambda: clock.now))
    return clock


def http(client, player, expected=200, **command):
    response = client.post(
        "/api/club/live", headers=player.headers, json={**player.cmd, **command}
    )
    assert response.status_code == expected
    return response.json()


def frame(socket, player, **command):
    socket.send_json({**player.cmd, **command})
    return socket.receive_json()


@pytest.mark.parametrize("game", ["pool_masters", "spin_clash"])
def test_seats_are_bound_to_owner_and_room_and_cannot_post_results(client, pair, game):
    a, b = pair(game)
    outsider, _ = pair(game)
    http(client, a, expected=403, ticket=b.cmd["ticket"])
    http(client, outsider, expected=403, **a.cmd)
    http(client, a, expected=403, room=outsider.cmd["room"])
    http(client, a, expected=422, winner=0)
    queue(client, a, "poll", expected=422, score=1)
    queue(client, a, "poll", expected=422, done=True)
    with client.websocket_connect("/ws/club") as sock:
        sock.send_json({"guest": a.guest})
        assert frame(sock, a)["seat"] == 0
        with pytest.raises(WebSocketDisconnect) as closed:
            frame(sock, b)
        assert closed.value.code == 4403
    with client.websocket_connect("/ws/club") as sock:
        sock.send_json({"guest": outsider.guest})
        with pytest.raises(WebSocketDisconnect) as closed:
            frame(sock, a)
        assert closed.value.code == 4403


def test_spin_both_sockets_serve_return_smash_and_miss(client, pair, monkeypatch):
    a, b = pair("spin_clash")
    clock = clock_at_countdown(monkeypatch, a)
    with (
        client.websocket_connect("/ws/club") as first,
        client.websocket_connect("/ws/club") as second,
    ):
        first.send_json({"guest": a.guest})
        second.send_json({"guest": b.guest})
        assert frame(first, a, action="serve", seq=1)["phase"] == "countdown"
        assert frame(second, b)["seat"] == 1
        clock.now += 1.01
        assert frame(second, b, action="serve", seq=1)["table"]["phase"] == "ready"
        frame(second, b, action="move", seq=2, paddle=158)
        assert frame(first, a)["table"]["paddles"] == [180, 202]
        serve = frame(first, a, action="serve", seq=2)
        assert serve["table"]["phase"] == "flight"
        assert frame(second, b)["table"] == serve["table"]
        clock.now += 0.77
        hit = frame(
            second, b, action="smash", paddle=158, spin=1, seq=3, epoch=serve["epoch"]
        )
        assert hit["ack"] == 3
        clock.now += 0.18
        returned = frame(first, a)
        assert returned["table"]["rally"] == 1
        assert returned["table"]["dir"] == -1
        assert returned["table"]["shotSpin"] == -1
        assert returned["table"]["pace"] > serve["table"]["pace"]
        assert frame(second, b)["table"] == returned["table"]
        frame(first, a, action="move", seq=3, paddle=330)
        clock.now += 0.6
        point = frame(second, b)
        assert point["table"]["score"] == [0, 1]
        assert frame(first, a)["table"] == point["table"]


def test_pool_mixed_transports_one_table_and_idempotent_shots(
    client, pair, monkeypatch
):
    a, b = pair("pool_masters")
    clock = clock_at_countdown(monkeypatch, a)
    with client.websocket_connect("/ws/club") as first:
        first.send_json({"guest": a.guest})
        assert frame(first, a)["paused"]
        http(client, b)
        clock.now += 1.1
        assert http(client, b, action="shoot", seq=1)["table"]["shots"] == 0
        aim = frame(first, a, action="aim", angle=math.pi, power=5, spin=1, seq=1)
        assert http(client, b)["table"] == aim["table"]
        # Same sequence after switching transports must not mutate the shot.
        assert http(client, a, action="aim", angle=0, seq=1)["table"] == aim["table"]
        shot = frame(first, a, action="shoot", angle=math.pi, power=5, seq=2)
        assert shot["table"]["shots"] == 1
        clock.now += 0.1
        peer = http(client, b)
        assert peer["table"]["balls"][0]["x"] < 180
        assert frame(first, a)["table"] == peer["table"]
        clock.now += 0.3
        passed = http(client, b)
        assert passed["table"]["turn"] == 1
        assert passed["table"]["phase"] == "ready"
        # A stale command with fresh seq cannot fire in a new turn.
        stale = http(client, b, action="shoot", seq=2, epoch=aim["epoch"])
        assert stale["table"]["shots"] == 1
        fresh = http(client, b, action="shoot", seq=3, epoch=passed["epoch"])
        assert fresh["table"]["shots"] == 2
        assert frame(first, a)["table"] == fresh["table"]


def test_table_pauses_resumes_and_forfeits_on_lost_heartbeat(client, pair, monkeypatch):
    a, b = pair("spin_clash")
    clock = clock_at_countdown(monkeypatch, a)
    http(client, a)
    http(client, b)
    clock.now += 1.1
    serve = http(client, a, action="serve", seq=1)
    clock.now += 3
    frozen = http(client, a)
    assert frozen["paused"]
    assert frozen["table"] == serve["table"]
    assert not http(client, b)["paused"]
    clock.now += 0.1
    assert http(client, a)["table"]["depth"] > 0
    for _ in range(4):
        clock.now += 4
        result = http(client, a)
    assert result["phase"] == "end" and result["reason"] == "forfeit"
    assert result["table"]["winner"] == 0
    assert http(client, b)["table"] == result["table"]


def test_pool_can_outlive_timed_duels_and_leave_awards_other_player(
    client, pair, monkeypatch
):
    a, b = pair("pool_masters")
    clock = clock_at_countdown(monkeypatch, a)
    http(client, a)
    http(client, b)
    for _ in range(66):
        clock.now += 1.9
        http(client, a)
        latest = http(client, b)
    assert latest["phase"] == "live"
    assert latest["table"]["winner"] is None
    assert latest["table"]["turn"] == 1
    queue(client, a, "leave")
    result = http(client, b)
    assert result["phase"] == "end" and result["reason"] == "forfeit"
    assert result["table"]["winner"] == 1


@pytest.mark.parametrize("first_back", [0, 1])
@pytest.mark.parametrize("explicit_leave", [False, True])
def test_forfeit_after_both_heartbeats_expire_is_independent_of_reconnect_order(
    client, pair, monkeypatch, first_back, explicit_leave
):
    players = pair("spin_clash")
    clock = clock_at_countdown(monkeypatch, players[0])
    for player in players:
        http(client, player)
    clock.now += 1.1
    http(client, players[1])
    # Seat 1 has the later heartbeat but forfeits if they explicitly quit.
    if explicit_leave:
        queue(client, players[1], "leave")
    clock.now += club_live.GRACE + 1
    result = http(client, players[first_back])
    assert result["reason"] == "forfeit"
    assert result["table"]["winner"] == (0 if explicit_leave else 1)
    assert http(client, players[1 - first_back])["table"] == result["table"]


@pytest.mark.parametrize(
    ("game", "action"), [("pool_masters", "shoot"), ("spin_clash", "serve")]
)
@pytest.mark.parametrize("outage", [0.03, 2.1], ids=["one-seat", "both-seats"])
def test_pause_preserves_last_frame_between_checkpoints(
    client, pair, monkeypatch, game, action, outage
):
    a, b = pair(game)
    clock = clock_at_countdown(monkeypatch, a)
    with client.websocket_connect("/ws/club") as sock:
        sock.send_json({"guest": a.guest})
        frame(sock, a)
        http(client, b)
        clock.now += 1.1
        frame(sock, a)
        http(client, b)
        # B disappears. A starts a shot just before B crosses the heartbeat limit.
        clock.now += club_live.STALE - 0.2
        shot = frame(sock, a, action=action, seq=1, angle=-math.pi / 2, power=100)
        clock.now += 0.18
        visible = frame(sock, a)
        assert visible["table"] != shot["table"]
        assert not visible["paused"]
        clock.now += outage
        frozen = frame(sock, a)
        assert frozen["paused"] and frozen["table"] == visible["table"]
        clock.now += 0.05
        resumed = http(client, b)
        assert not resumed["paused"] and resumed["table"] == visible["table"]
        clock.now += 0.05
        current = frame(sock, a)
        assert current["table"] != visible["table"]
        assert http(client, b)["table"] == current["table"]


def test_delayed_smash_updates_paddle_without_changing_the_return(
    client, pair, monkeypatch
):
    a, b = pair("spin_clash")
    clock = clock_at_countdown(monkeypatch, a)
    http(client, a)
    http(client, b)
    clock.now += 1.1
    serve = http(client, a, action="serve", seq=1)
    http(client, b)
    clock.now += 0.85
    incoming = http(client, b)
    assert incoming["table"]["depth"] > 0.68
    # B swipes just before contact. The server receives it 100ms later.
    clock.now += 0.1
    returned = http(client, a)
    late = http(client, b, action="smash", epoch=serve["epoch"], seq=1, paddle=120)
    assert late["ack"] == 1 and late["epoch"] == returned["epoch"]
    assert late["table"] == {**returned["table"], "paddles": [180, 240]}
    assert late["table"]["rally"] == 1 and late["table"]["pace"] < 2.5
    assert http(client, a)["table"] == late["table"]
    duplicate = http(client, b, action="smash", epoch=serve["epoch"], seq=1, paddle=130)
    assert duplicate["table"] == late["table"]


def test_turn_game_ticket_cannot_enter_a_live_table(client, pair):
    a, _ = pair("bullseye")
    http(client, a, expected=404)
