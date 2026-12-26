"""Spin Clash head-to-head simulation at arbitrary update intervals."""

import json

import pytest
from app.club_spin import (
    LATE_SECONDS,
    REACH,
    SERVE_SECONDS,
    advance,
    control,
    initial,
    snapshot,
)


def play(state, seat, action, paddle=180, spin=0):
    control(state, seat, action, {"paddle": paddle, "spin": spin})


def test_server_and_receiver_control_opposite_sides():
    match = initial()
    play(match, 1, "serve", 40)
    assert match == initial()
    play(match, 1, "move", 105, -1)
    assert match["paddles"] == [180, 255] and match["x"] == 180
    play(match, 0, "serve")
    assert match["phase"] == "flight"
    landing = match["targetX"]
    advance(match, 0.65)
    play(match, 1, "move", 360 - landing, -1)
    advance(match, 0.3)
    assert match["rally"] == 1 and match["dir"] == -1
    assert match["shotSpin"] == 1 and match["from"] == landing
    # Seat 1 chose the spin. It must remain fixed after the return.
    play(match, 1, "move", 30, 1)
    advance(match, (match["depth"] - 0.5) / match["pace"])
    assert match["x"] == pytest.approx((landing + match["targetX"]) / 2 + 30)
    play(match, 0, "move", match["targetX"])
    advance(match, 0.45)
    assert match["dir"] == 1 and match["rally"] == match["best"] == 2


def test_smash_requires_late_aligned_incoming_ball():
    match = initial()
    play(match, 0, "serve")
    play(match, 1, "smash")
    advance(match, 0.72)
    play(match, 0, "smash")
    play(match, 1, "smash", 30)
    play(match, 1, "move")
    advance(match, 0.25)
    assert match["dir"] == -1 and match["pace"] < 2.5
    advance(match, 0.65)
    play(match, 0, "smash", match["targetX"])
    assert match["dir"] == -1  # still approaching the baseline
    advance(match, 0.2)
    assert match["pace"] > 2.5 and match["dir"] == 1 and match["rally"] == 2


def test_missed_ball_can_be_saved_only_during_short_grace():
    match = initial()
    play(match, 1, "move", 30)
    play(match, 0, "serve")
    advance(match, 1 / match["pace"] + LATE_SECONDS / 2)
    assert match["score"] == [0, 0] and match["depth"] == 1
    restored = json.loads(json.dumps(match))
    play(restored, 1, "move", 180)
    assert restored["rally"] == 1 and restored["dir"] == -1
    advance(match, LATE_SECONDS)
    play(match, 1, "move", 180)
    assert match["score"] == [1, 0] and match["phase"] == "ready"


def test_scoring_rotates_serve_every_two_points_and_freezes_at_five():
    match = initial()
    for server in (0, 0, 1, 1, 0):
        assert match["turn"] == server
        play(match, server, "serve")
        # Seat 0 wins either by landing a serve or by returning the other serve.
        play(match, 1, "move", 30)
        if server:
            play(match, 0, "move", match["targetX"])
        advance(match, 2.5)
        play(match, 0, "move")
    assert match["score"] == [5, 0] and match["phase"] == "end"
    assert match["winner"] == 0
    saved = snapshot(match)
    play(match, 0, "serve", 60)
    advance(match, 15)
    assert snapshot(match) == saved


def test_idle_players_cannot_deadlock_and_ticks_are_independent_of_poll_rate():
    match = initial()
    for _ in range(int(SERVE_SECONDS * 60)):
        advance(match, 1 / 60)
    assert match["phase"] == "flight"
    assert abs(match["targetX"] - 180) < REACH
    other = json.loads(json.dumps(match))
    advance(match, 15)
    for _ in range(900):
        advance(other, 1 / 60)
    assert snapshot(other) == snapshot(match)
    assert sum(match["score"]) > 0
    for _ in range(6):
        advance(match, 15)
    assert match["phase"] == "end" and max(match["score"]) == 5
