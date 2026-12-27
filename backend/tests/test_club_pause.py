"""Exercise bilateral online pause with real authenticated routes and storage."""

import time
from types import SimpleNamespace
from uuid import uuid4

import pytest
from app import club, club_live, club_rounds
from app.db import get_connection, init_db
from fastapi import FastAPI
from fastapi.testclient import TestClient


@pytest.fixture
def match(disposable_database, monkeypatch):
    init_db()
    app = FastAPI()
    app.include_router(club.router)
    clock = SimpleNamespace(now=time.time())
    source = SimpleNamespace(time=lambda: clock.now)
    monkeypatch.setattr(club, "time", source)
    monkeypatch.setattr(club_live, "time", source)
    guests = [str(uuid4()), str(uuid4())]
    tickets = ["", ""]

    def start(game):
        path = f"/api/club/{game}/queue"

        def post(seat, action="poll", expected=200, *, guest=None, **payload):
            result = client.post(
                path,
                headers={"X-Guest-Id": guest or guests[seat]},
                json={"ticket": tickets[seat], "action": action, **payload},
            )
            assert result.status_code == expected, result.text
            return result.json()

        for seat in range(2):
            tickets[seat] = post(seat, "join")["ticket"]
        assert post(0, "accept")["phase"] == "accepted"
        room = post(1, "accept")["room"]
        post(0, "pause", expected=409)
        if game in club_rounds.RULES:
            post(0, ready=True)
            post(1, ready=True)
        clock.now += 3.1
        return post, room

    with TestClient(app) as client:
        yield client, start, clock, guests, tickets
    with get_connection() as db:
        db.execute(
            "DELETE FROM club_live WHERE room IN (SELECT room FROM club_queue WHERE ticket=ANY(%s))",
            (tickets,),
        )
        db.execute("DELETE FROM club_queue WHERE ticket=ANY(%s)", (tickets,))


@pytest.mark.parametrize("game", [*club_rounds.RULES, *sorted(club.TIMED_GAMES)])
def test_clock_and_inputs_wait_for_both_ready(match, game):
    _, start, clock, _, _ = match
    post, _ = start(game)
    first = post(0, score=1)
    second = post(1)
    assert first["phase"] == second["phase"] == "live"
    move = {"move": {"index": 0, "data": [300, 280]}} if game == "bullseye" else {}
    if move:
        assert len(post(0, score=1, **move)["events"]) == 1
        move["move"]["index"] = 1

    post(0, "pause", expected=404, guest=str(uuid4()))
    held = post(0, "pause")
    pause = {"by": first["seat"], "ready": [False, False]}
    assert held["pauseState"] == pause
    assert held["seconds"] == first["seconds"] and held["score"] == 1
    assert post(1)["pauseState"] == pause
    for _ in range(5):
        clock.now += 4
        # Both leases stay fresh while the game clock and scores stay put.
        assert post(0, score=2)["seconds"] == held["seconds"]
        reply = post(1, **move)
        assert reply["seconds"] == held["seconds"]
        assert reply["phase"] == "live"
        if move:
            assert len(reply["events"]) == 1

    cycle = held["pauseCycle"]
    assert post(1, "pause", pause_cycle=cycle)["pauseState"] == pause
    ready = post(0, "resume", pause_cycle=cycle)
    expected = [False, False]
    expected[first["seat"]] = True
    assert ready["pauseState"] == {"by": first["seat"], "ready": expected}
    assert post(1, "resume", pause_cycle=cycle + 1)["pauseState"] == ready["pauseState"]
    resumed = post(1, "resume", pause_cycle=cycle)
    assert resumed["pauseState"] is None and resumed["seconds"] == held["seconds"]
    assert resumed["pauseRevision"] > ready["pauseRevision"]
    if move:
        assert len(post(1, **move)["events"]) == 2

    clock.now += 1
    assert post(0, score=2)["seconds"] == round(held["seconds"] - 1, 2)
    again = post(0, "pause")
    assert again["pauseCycle"] != cycle
    assert post(0, "resume", pause_cycle=cycle)["pauseState"] == again["pauseState"]
    post(1, "leave")
    result = post(0)
    assert result["phase"] == "end" and result["opponentLeft"]
    assert result["pauseState"] is None and result["score"] == 2


@pytest.mark.parametrize("game,action", [("pool_masters", "shoot"), ("spin_clash", "serve")])
def test_authoritative_table_freezes_one_shared_frame(match, game, action):
    client, start, clock, guests, tickets = match
    post, room = start(game)

    def request(seat, **command):
        result = client.post(
            "/api/club/live",
            headers={"X-Guest-Id": guests[seat]},
            json={"room": room, "ticket": tickets[seat], **command},
        )
        assert result.status_code == 200, result.text
        return result.json()

    with client.websocket_connect("/ws/club") as rival:
        rival.send_json({"guest": guests[1]})

        def poll_rival():
            rival.send_json({"room": room, "ticket": tickets[1]})
            return rival.receive_json()

        request(0)
        poll_rival()
        before = request(0, action=action, seq=1)
        assert before["table"]["phase"] == "flight"
        clock.now += 0.1
        held = post(0, "pause")
        assert held["phase"] == "live" and held["paused"]
        assert held["pauseState"] == {"by": 0, "ready": [False, False]}
        assert poll_rival()["table"] == held["table"]
        cycle = held["pauseCycle"]

        for _ in range(5):
            clock.now += 4
            assert poll_rival()["pauseState"] == held["pauseState"]
            assert request(0, action=action, seq=2, epoch=before["epoch"])["table"] == held["table"]
        assert post(1, "resume", pause_cycle=cycle)["pauseState"]["ready"] == [False, True]
        assert poll_rival()["table"] == held["table"]
        resumed = post(0, "resume", pause_cycle=cycle)
        assert resumed["pauseState"] is None and resumed["table"] == held["table"]

        clock.now += 0.15
        assert poll_rival()["table"] != held["table"]
        post(1, "pause")
        post(0, "leave")
        result = poll_rival()
        assert result["phase"] == "end" and result["opponentLeft"]
        assert result["pauseState"] is None and result["reason"] == "forfeit"
        assert result["table"]["winner"] == 1
