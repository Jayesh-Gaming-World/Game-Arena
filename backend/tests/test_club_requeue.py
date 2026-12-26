"""Retrying a queue must not evict another tab or change a peer's result."""

import time
from types import SimpleNamespace
from uuid import uuid4

import pytest
from app import club
from app.db import get_connection, init_db
from fastapi import FastAPI
from fastapi.testclient import TestClient


@pytest.fixture
def pair(disposable_database, monkeypatch):
    init_db()
    app = FastAPI()
    app.include_router(club.router)
    clock = SimpleNamespace(now=time.time())
    monkeypatch.setattr(club, "time", SimpleNamespace(time=lambda: clock.now))
    owners = [str(uuid4()), str(uuid4())]
    tickets = {}
    rooms = set()

    def send(game, seat, action="poll", expected=200, **data):
        key = (game, seat)
        ticket = "" if action == "join" else tickets[key]
        response = client.post(
            f"/api/club/{game}/queue",
            headers={"X-Guest-Id": owners[seat]},
            json={"action": action, "ticket": ticket, **data},
        )
        assert response.status_code == expected
        result = response.json()
        if action == "join" and expected == 200:
            tickets[key] = result["ticket"]
            rooms.add("result:" + result["ticket"])
        if result.get("room"):
            rooms.add(result["room"])
        return result

    def start(game):
        assert send(game, 0, "join")["phase"] == "waiting"
        assert send(game, 1, "join")["phase"] == "ready"
        assert send(game, 0, "accept")["phase"] == "accepted"
        assert send(game, 1, "accept")["phase"] == "countdown"
        if game in club.club_rounds.RULES:
            send(game, 0, ready=True)
            send(game, 1, ready=True)
        clock.now += 3

    with TestClient(app) as client:
        yield start, send, clock
    with get_connection() as db:
        db.execute("DELETE FROM club_live WHERE room = ANY(%s)", (list(rooms),))
        db.execute(
            "DELETE FROM club_queue WHERE owner = ANY(%s)",
            (["guest:" + owner for owner in owners],),
        )


def test_other_tab_cannot_take_over_a_pending_or_accepted_invitation(pair):
    _, send, _ = pair
    game = "bullseye"
    first = send(game, 0, "join")
    assert send(game, 0, "join", 409)["detail"] == "Already queued"
    assert send(game, 1, "join")["phase"] == "ready"
    assert send(game, 0, "accept")["phase"] == "accepted"
    assert send(game, 0, "join", 409)["detail"] == "Already queued"
    assert send(game, 0)["ticket"] == first["ticket"]
    room = send(game, 1, "accept")["room"]
    assert send(game, 0, "join", 409)["detail"] == "Already playing"
    assert send(game, 0, ready=True)["room"] == room
    # The same owner can still join a different game and cancel it.
    old = send("penalty", 0, "join")
    assert send("penalty", 0, "leave")["phase"] == "left"
    assert send("penalty", 0, "join")["ticket"] != old["ticket"]
    assert send(game, 1, ready=True)["room"] == room


@pytest.mark.parametrize("game", ["arrow_legends", "mini_golf_paradise"])
def test_stale_seat_can_requeue_as_soon_as_the_peer_sees_a_forfeit(pair, game):
    start, send, clock = pair
    start(game)
    old = send(game, 0)["ticket"]
    assert send(game, 1)["phase"] == "live"
    clock.now += club.GRACE - 1
    assert send(game, 1)["phase"] == "live"
    send(game, 0, "join", 409)
    clock.now += 2
    result = send(game, 1)
    assert result["phase"] == "end" and result["gone"]
    fresh = send(game, 0, "join")
    assert fresh["phase"] == "waiting" and fresh["ticket"] != old
    send(game, 0, "leave", 404, ticket=old)
    assert send(game, 0)["ticket"] == fresh["ticket"]


@pytest.mark.parametrize("game", ["arrow_legends", "mini_golf_paradise", "basketball"])
def test_finished_player_can_requeue_without_cutting_short_the_other_round(pair, game):
    start, send, clock = pair
    start(game)
    assert send(game, 0, ready=True, score=7, done=True)["phase"] == "live"
    # A voluntary exit after completing the round isn't a forfeit.
    send(game, 0, "leave")
    assert send(game, 1, ready=True, score=1)["phase"] == "live"
    assert send(game, 0, "join")["phase"] == "waiting"
    for points in [2, 5]:
        clock.now += 10
        result = send(game, 1, ready=True, score=points)
        assert result["phase"] == "live" and not result["gone"]
        assert (result["score"], result["rival"]) == (points, 7)
    final = send(game, 1, ready=True, score=8, done=True)
    assert final["phase"] == "end" and not final["gone"]
    assert (final["score"], final["rival"]) == (8, 7)


@pytest.mark.parametrize("game", ["arrow_legends", "basketball", "bullseye"])
def test_fast_requeue_preserves_the_other_final_score_and_turn_history(pair, game):
    start, send, _ = pair
    start(game)
    if game == "bullseye":
        for i in range(10):
            send(game, i % 2, ready=True, move={"index": i, "data": [120, 100]})
    assert send(game, 0, ready=True, score=3, done=True)["phase"] == "live"
    first = send(game, 1, ready=True, score=4, done=True)
    assert first["phase"] == "end" and first["rival"] == 3
    assert send(game, 1, "join")["phase"] == "waiting"
    second = send(game, 0, ready=True, score=7, done=True)
    assert second["phase"] == "end" and not second["gone"]
    assert (second["score"], second["rival"]) == (3, 4)
    if game == "bullseye":
        assert second["events"] == first["events"]


@pytest.mark.parametrize("game", ["pool_masters", "spin_clash"])
def test_peer_leaves_before_live_handoff_and_survivor_can_requeue_immediately(
    pair, game
):
    _, send, _ = pair
    original = send(game, 0, "join")
    send(game, 1, "join")
    send(game, 0, "accept")
    assert send(game, 1, "accept")["phase"] == "countdown"
    send(game, 1, "leave")
    final = send(game, 0)
    assert final["phase"] == "end" and final["gone"]
    fresh = send(game, 0, "join")
    assert fresh["phase"] == "waiting" and fresh["ticket"] != original["ticket"]


@pytest.mark.parametrize(
    "game,points", [("mini_golf_paradise", 150), ("arrow_legends", 9)]
)
@pytest.mark.parametrize("requeue", [False, True])
def test_exit_between_polls_preserves_both_timed_scores(pair, game, points, requeue):
    start, send, _ = pair
    start(game)
    for seat in (0, 1):
        assert send(game, seat)["score"] == 0
    # Both players scored locally. The leaver may already have polled.
    if not requeue:
        assert send(game, 1, score=points)["score"] == points
    send(game, 1, "leave", score=points if requeue else 0)
    send(game, 1, "leave", score=points + 1)
    if requeue:
        assert send(game, 1, "join")["phase"] == "waiting"
    result = send(game, 0, score=points)
    assert result["phase"] == "end" and result["gone"]
    assert (result["score"], result["rival"]) == (points, points)
    assert send(game, 0, score=points + 1)["score"] == points


@pytest.mark.parametrize("end", ["early", "timeout", "stale", "finished"])
def test_exit_does_not_change_locked_timed_scores(pair, end):
    start, send, clock = pair
    game = "mini_golf_paradise"
    start(game)
    if end == "early":
        clock.now -= 1
    else:
        for seat in (0, 1):
            send(game, seat, score=150, done=end == "finished")
        if end == "timeout":
            for _ in range(1, club.DURATION // 10):
                clock.now += 10
                for seat in (0, 1):
                    send(game, seat, score=150)
            clock.now += 10
        elif end == "stale":
            clock.now += club.GRACE + 1
    send(game, 1, "leave", score=300)
    result = send(game, 0, score=300)
    expected = 0 if end == "early" else 150
    assert (result["score"], result["rival"]) == (expected, expected)
