"""Play both seats through the original games' queue endpoint."""

import time
from types import SimpleNamespace
from uuid import uuid4

import pytest
from app import club, club_rounds
from app.db import get_connection, init_db
from fastapi import FastAPI
from fastapi.testclient import TestClient


def move(index, *data):
    return {"index": index, "data": data}


@pytest.fixture
def start(disposable_database, monkeypatch):
    init_db()
    app = FastAPI()
    app.include_router(club.router)
    now = time.time()
    monkeypatch.setattr(club, "time", SimpleNamespace(time=lambda: now))
    guests = [str(uuid4()), str(uuid4())]
    tickets = ["", ""]

    def match(game, expire=False):
        nonlocal now

        def send(seat, action="poll", expected=200, **payload):
            reply = client.post(
                f"/api/club/{game}/queue",
                headers={"X-Guest-Id": guests[seat]},
                json={"ticket": tickets[seat], "action": action, **payload},
            )
            assert reply.status_code == expected, reply.text
            return reply.json()

        for seat, phase in enumerate(["waiting", "ready"]):
            joined = send(seat, "join")
            assert joined["phase"] == phase
            tickets[seat] = joined["ticket"]
        assert send(0, "accept")["phase"] == "accepted"
        pair = send(1, "accept")
        assert pair["seat"] == 1 and pair["waitingForLoad"]
        first = send(0, ready=True)
        assert first["seat"] == 0 and first["room"] == pair["room"]
        now += 5  # The first client can't start the clock alone.
        assert send(0, ready=True)["waitingForLoad"]
        if expire:
            for _ in range(6):
                send(0, ready=True)
                send(1)
                now += 10
            return send
        countdown = send(1, ready=True)
        assert countdown["phase"] == "countdown" and countdown["seconds"] == 3
        now += 2
        early = send(0, ready=True, score=1, done=True, move=move(0, 1))
        assert early["seconds"] == 1 and early["events"] == []
        assert early["score"] == 0 and not early["finished"]
        now += 1
        assert send(1)["phase"] == "live"
        return send

    def advance(seconds):
        nonlocal now
        # Keep both seats' heartbeats fresh while the match clock runs down.
        with get_connection() as db:
            db.execute(
                "UPDATE club_queue SET seen=seen+%s WHERE ticket=ANY(%s)",
                (seconds, tickets),
            )
        now += seconds

    match.advance = advance
    with TestClient(app) as client:
        yield match
    with get_connection() as db:
        for ticket in tickets:
            db.execute(
                "DELETE FROM club_live WHERE room IN (SELECT room FROM club_queue WHERE ticket=%s)",
                (ticket,),
            )
            db.execute("DELETE FROM club_queue WHERE ticket=%s", (ticket,))


def finish(send, first, second):
    waiting = send(0, score=first, done=True)
    assert waiting["finished"] and waiting["phase"] == "live"
    result = send(1, score=second, done=True)
    assert result["phase"] == "end" and result["rival"] == first
    peer = send(0)
    assert peer["phase"] == "end" and peer["rival"] == second
    assert peer["score"] == first and peer["events"] == result["events"]


def test_keeper_only_revealed_after_each_strike(start):
    send = start("penalty")
    send(0, move=move(0, 5), expected=422)
    send(1, move=move(0, 6), expected=422)
    for i in range(10):
        striker = i % 2
        keeper = 1 - striker
        target = i % 6
        pick = send(keeper, move=move(2 * i, target))
        assert pick["events"][-1] == {"seat": keeper, "data": [target]}
        hidden = send(striker, done=True)
        assert not hidden["finished"]
        assert hidden["events"][-1] == {"seat": keeper, "data": []}
        shot = send(striker, move=move(2 * i + 1, 1000, 900, 780, 0))
        assert shot["events"][-2] == pick["events"][-1]
    finish(send, 4, 3)


def test_cricket_bowler_then_batter_swap_after_six_balls(start):
    send = start("cricket")
    send(1, move=move(0, 1, 0, 851), expected=422)
    for ball in range(12):
        batter = int(ball >= 6)
        release = move(2 * ball, 1, -1, 425)
        if ball in (0, 6):
            send(batter, move=release, expected=422)
        send(1 - batter, move=release)
        if ball == 0:
            send(batter, move=move(1, 2, 700, 3143), expected=422)
        result = send(batter, move=move(2 * ball + 1, 2, 700, 4000))
        assert len(result["events"]) == 2 * (ball + 1)
        if ball == 5:
            assert not send(0, score=36, done=True)["finished"]
    send(0, move=move(24, 0, 0, 0), expected=422)
    finish(send, 36, 12)


def test_bowling_ten_frames_each_including_bonus_rolls(start):
    send = start("strike_zone")

    def roll(seat, index, pins, expected=200):
        return send(seat, move=move(index, 0, 1, 0, 30, pins), expected=expected)

    # Nine open frames per player, then a spare and three strikes.
    for frame in range(18):
        seat = frame % 2
        roll(seat, frame * 2, 7)
        if frame == 0:
            roll(1, 1, 3, expected=422)
            roll(0, 1, 4, expected=422)
        roll(seat, frame * 2 + 1, 2)
    roll(0, 36, 7)
    roll(0, 37, 3)
    roll(1, 38, 10, expected=422)
    roll(0, 38, 6)
    roll(1, 39, 10)
    roll(1, 40, 10)
    assert not send(1, done=True)["finished"]
    assert len(roll(1, 41, 10)["events"]) == 42
    finish(send, 97, 111)


def test_darts_alternate_retries_cannot_duplicate_or_replace_an_event(start):
    send = start("bullseye")
    send(1, move=move(0, 120, 100), expected=422)
    send(0, move=move(0, 1201, 100), expected=422)
    first = send(0, move=move(0, 120.5, 100))["events"]
    assert first == [{"seat": 0, "data": [120.5, 100]}]
    assert send(0, move=move(0, 20, 90))["events"] == first
    assert send(1, move=move(2, 50, 40))["events"] == first
    for i in range(1, 10):
        send(i % 2, move=move(i, 180, 220))
    send(0, move=move(10, 180, 220), expected=422)
    finish(send, 90, 150)


@pytest.mark.parametrize(
    ("game", "limit"),
    [("basketball", 10), ("galaxy_blitz", 10_000_000), ("turbo_rush", 10_000_000)],
)
def test_arcade_score_updates_reject_turn_inputs_and_overflow(start, game, limit):
    send = start(game)
    send(0, move=move(0, 1, 0), expected=422)
    send(0, score=limit + 1, expected=422)
    send(0, score=2)
    assert send(1, score=4)["rival"] == 2
    finish(send, limit, 5)


def test_late_second_load_cannot_restart_expired_match(start):
    send = start("basketball", expire=True)
    for seat in [1, 0]:
        end = send(seat, ready=True)
        assert end["cancelled"] and end["phase"] == "end"


@pytest.mark.parametrize("game", ["basketball", "galaxy_blitz", "turbo_rush"])
def test_points_scored_since_the_last_poll_count_when_time_runs_out(start, game):
    send = start(game)
    assert send(0, score=5)["phase"] == "live"
    send(1, score=3)
    start.advance(club_rounds.RULES[game][1])
    # Time is up: each screen is told to freeze before the result is decided.
    for seat, score in ((0, 8), (1, 6)):
        held = send(seat, score=score)
        assert held["phase"] == "settling" and held["seconds"] == 0
        assert held["score"] == score and not held["finished"]
    closed = send(0, score=9)
    assert closed["finished"] and closed["score"] == 9
    assert closed["phase"] == "settling"
    last = send(1, score=7)
    assert (last["phase"], last["score"], last["rival"]) == ("end", 7, 9)
    result = send(0, score=10)
    assert (result["phase"], result["score"], result["rival"]) == ("end", 9, 7)


def test_a_silent_rival_cannot_hold_the_result_open(start):
    send = start("turbo_rush")
    send(0, score=5)
    send(1, score=3)
    start.advance(club_rounds.RULES["turbo_rush"][1])
    assert send(0, score=6)["phase"] == "settling"
    start.advance(club_rounds.SETTLE)
    late = send(0, score=10)
    assert (late["phase"], late["score"], late["rival"]) == ("end", 6, 3)
    late = send(1, score=10)
    assert (late["phase"], late["score"], late["rival"]) == ("end", 3, 6)


def car(s, **changes):
    return {"s": s, "x": 1.8, "v": 50, "vx": 0, "boost": False, "wrecked": False, **changes}


def test_racers_see_each_others_car_with_its_age(start):
    send = start("turbo_rush")
    assert send(0, score=10, car=car(100, boost=True))["rivalCar"] is None
    start.advance(0.4)
    seen = send(1, score=12, car=car(120))["rivalCar"]
    assert seen["s"] == 100 and seen["boost"] and seen["age"] == pytest.approx(0.4, abs=0.01)
    assert seen["at"] == pytest.approx(0, abs=0.01)
    # A poll without a position keeps the last one, which gets older.
    start.advance(0.6)
    send(0, score=20)
    seen = send(1, score=20, car=car(170))["rivalCar"]
    assert seen["s"] == 100 and seen["age"] == pytest.approx(1, abs=0.01)
    mine = send(0, score=21)["rivalCar"]
    assert mine["s"] == 170 and mine["at"] == pytest.approx(1, abs=0.01)


def test_a_pause_does_not_age_or_move_the_cars(start):
    send = start("turbo_rush")
    start.advance(2)
    send(0, score=10, car=car(100))
    send(1, score=10, car=car(90))
    send(0, "pause")
    start.advance(10)
    held = send(1, score=99, car=car(900))
    assert held["pauseState"] and held["rivalCar"]["age"] == pytest.approx(0, abs=0.01)
    assert send(0)["rivalCar"]["s"] == 90, "a paused car cannot move"
    send(0, "resume")
    send(1, "resume")
    start.advance(0.5)
    assert send(1, score=11, car=car(110))["rivalCar"]["age"] == pytest.approx(0.5, abs=0.02)


def test_car_positions_are_validated_and_only_for_races(start):
    send = start("turbo_rush")
    for bad in (car(-1), car(1, x=50), car(1, v=9999), car(1, extra=1), {"x": 1}):
        send(0, car=bad, expected=422)
    send(0, score=500, car=car(50))
    assert send(1)["rival"] == 500, "a position never changes the score"


def test_other_games_reject_cars_and_do_not_return_them(start):
    send = start("galaxy_blitz")
    send(0, car=car(1), expected=422)
    assert "rivalCar" not in send(0, score=1)


def test_the_car_disappears_when_the_race_ends(start):
    send = start("turbo_rush")
    send(0, score=5, car=car(100))
    send(0, "leave")
    ended = send(1)
    assert ended["phase"] == "end" and ended["rivalCar"] is None
