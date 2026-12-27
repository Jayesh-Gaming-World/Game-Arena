"""Loading a matched original game must not consume its live heartbeat lease."""

import time
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from threading import Event
from types import SimpleNamespace
from uuid import uuid4

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app import club
from app.db import get_connection, init_db


@pytest.fixture(params=["turbo_rush", "cricket"])
def loading_match(disposable_database, monkeypatch, request):
    init_db()
    app = FastAPI()
    app.include_router(club.router)
    now = time.time()
    monkeypatch.setattr(club, "time", SimpleNamespace(time=lambda: now))
    guests = [str(uuid4()), str(uuid4())]
    tickets = ["", ""]

    def advance(seconds):
        nonlocal now
        now += seconds

    with TestClient(app) as client:
        def send(seat, action="poll", **payload):
            response = client.post(
                f"/api/club/{request.param}/queue",
                headers={"X-Guest-Id": guests[seat]},
                json={"action": action, "ticket": tickets[seat], **payload},
            )
            assert response.status_code == 200, response.text
            return response.json()

        for seat in range(2):
            tickets[seat] = send(seat, "join")["ticket"]
        assert send(0, "accept")["phase"] == "accepted"
        assert send(1, "accept")["waitingForLoad"]
        send.guests = guests
        yield send, advance

    with get_connection() as db:
        db.execute(
            "DELETE FROM club_live WHERE room IN (SELECT room FROM club_queue WHERE ticket=ANY(%s))",
            (tickets,),
        )
        db.execute("DELETE FROM club_queue WHERE ticket=ANY(%s)", (tickets,))


def test_unready_peer_can_take_18_seconds_to_load(loading_match):
    send, advance = loading_match
    assert send(0, ready=True)["waitingForLoad"]
    # The ready seat keeps polling while the peer's browser is blocked loading.
    for _ in range(3):
        advance(6)
        held = send(0, ready=True, score=5)
        assert held["phase"] == "countdown" and held["waitingForLoad"]
        assert not (held["gone"] or held["left"] or held["cancelled"])
        assert held["score"] == 0
    countdown = send(1, ready=True)
    assert countdown["phase"] == "countdown" and countdown["seconds"] == 3
    assert not countdown["waitingForLoad"] and not countdown["left"]
    advance(3)
    assert send(0, ready=True)["phase"] == "live"
    assert send(1, ready=True)["phase"] == "live"


def test_both_unready_seats_can_load_slowly(loading_match):
    send, advance = loading_match
    advance(18)
    held = send(0, ready=True)
    assert held["phase"] == "countdown" and held["waitingForLoad"]
    assert not (held["left"] or held["gone"])
    countdown = send(1, ready=True)
    assert countdown["seconds"] == 3 and not countdown["waitingForLoad"]
    advance(3)
    assert send(0, ready=True)["phase"] == "live"
    assert send(1, ready=True)["phase"] == "live"


def test_ready_seat_keeps_15_second_lease_during_loading(loading_match):
    send, advance = loading_match
    assert send(0, ready=True)["waitingForLoad"]
    # Seat 0 announced readiness but stopped polling. Seat 1 is still loading.
    for _ in range(3):
        advance(6)
        response = send(1)
    assert response["phase"] == "end" and response["gone"]
    assert send(0, ready=True)["phase"] == "end"
    # A late readiness announcement must never revive the forfeited room.
    assert send(1, ready=True)["phase"] == "end"


def test_explicit_leave_while_loading_is_immediate(loading_match):
    send, advance = loading_match
    assert send(0, ready=True)["waitingForLoad"]
    advance(5)
    assert send(1, "leave")["phase"] == "left"
    ended = send(0, ready=True)
    assert ended["phase"] == "end" and ended["gone"]
    assert send(1, ready=True)["phase"] == "end"


def test_load_deadline_cancels_even_without_unready_heartbeat(loading_match):
    send, advance = loading_match
    assert send(0, ready=True)["waitingForLoad"]
    for _ in range(5):
        advance(10)
        held = send(0, ready=True)
        assert held["phase"] == "countdown" and held["waitingForLoad"]
    advance(10)
    ended = send(0, ready=True)
    assert ended["phase"] == "end" and ended["cancelled"]
    late = send(1, ready=True)
    assert late["phase"] == "end" and late["cancelled"]


def test_active_match_keeps_15_second_lease(loading_match):
    send, advance = loading_match
    send(0, ready=True)
    assert send(1, ready=True)["seconds"] == 3
    advance(3)
    assert send(0, ready=True)["phase"] == "live"
    assert send(1, ready=True)["phase"] == "live"
    for _ in range(3):
        advance(6)
        response = send(0, ready=True)
    assert response["phase"] == "end" and response["gone"]



def test_readiness_handoff_reads_peer_after_room_lock(loading_match, monkeypatch):
    send, advance = loading_match
    assert send(0, ready=True)["waitingForLoad"]
    for _ in range(2):
        advance(6)
        assert send(0, ready=True)["phase"] == "countdown"
    advance(6)

    # A ready poll arrives just as the slow peer announces readiness. Pause
    # only the first request immediately before its room-row lock, then let
    # the peer commit. Both still use the actual HTTP route and PostgreSQL.
    before_lock, resume = Event(), Event()
    target = "guest:" + send.guests[0]

    class GateConnection:
        def __init__(self, connection):
            self.connection = connection
            self.target = False

        def execute(self, query, params=None, *args, **kwargs):
            if "SELECT * FROM club_queue WHERE owner=%s AND game=%s" in query and params:
                self.target = params[0] == target
            if self.target and "FROM club_live WHERE room=%s AND game=%s FOR UPDATE" in query:
                before_lock.set()
                assert resume.wait(15), "The second readiness request did not finish"
            return self.connection.execute(query, params, *args, **kwargs)

        def __getattr__(self, name):
            return getattr(self.connection, name)

    @contextmanager
    def gated_connection():
        with get_connection() as connection:
            yield GateConnection(connection)

    monkeypatch.setattr(club, "get_connection", gated_connection)
    with ThreadPoolExecutor(max_workers=1) as pool:
        pending = pool.submit(send, 0, ready=True)
        try:
            assert before_lock.wait(15), "The first readiness poll never reached the room lock"
            second = send(1, ready=True)
            assert second["phase"] == "countdown" and second["seconds"] == 3
        finally:
            resume.set()
        first = pending.result(timeout=15)
    assert first["phase"] == "countdown" and not (first["gone"] or first["left"])
    advance(3)
    assert send(0, ready=True)["phase"] == "live"
    assert send(1, ready=True)["phase"] == "live"
