"""Exercise shared table rules without database or timing dependencies."""

import json
import math

import pytest
from app import club_pool as pool


def _side_pocket(number: int, seat=0):
    """Put a chosen ball directly between the cue and the left side pocket."""
    s = pool.initial()
    s["turn"] = seat
    s["balls"][0].update(x=210, y=250)
    next(b for b in s["balls"] if b["n"] == number).update(x=100, y=250)
    return s


def _shoot(s):
    pool.control(s, s["turn"], "shoot", {"angle": math.pi, "power": 55, "spin": 0})
    pool.advance(s, 8)


def test_only_current_player_can_aim_or_shoot():
    s = pool.initial()
    before = pool.snapshot(s)
    for action in ("aim", "shoot"):
        pool.control(s, 1, action, {"angle": 2, "power": 40})
    assert pool.snapshot(s) == before
    pool.control(s, 0, "aim", {"angle": 1, "power": 55, "spin": 1})
    assert pool.snapshot(s)["spin"] == 1
    assert s["phase"] == "ready"
    pool.control(s, 0, "shoot", {})
    pool.control(s, 0, "aim", {"angle": 0})
    pool.control(s, 0, "shoot", {"power": 100})
    assert s["shots"] == 1
    assert s["angle"] == 1
    assert s["power"] == 55
    assert s["phase"] == "flight"
    assert before["balls"][0]["vx"] == 0


def test_break_is_independent_of_input_frequency_and_state_reload():
    s = pool.initial()
    pool.control(s, 0, "shoot", {})
    other = json.loads(json.dumps(s))
    for _ in range(137):
        pool.advance(s, 1 / 60)
    pool.advance(other, 137 / 60)
    assert pool.snapshot(s) == pool.snapshot(other)
    assert s["first"] == 1
    assert s["turn"] == 0
    pool.advance(s, 4)
    assert s["phase"] == "ready" and s["turn"] == 1
    assert all(b["vx"] == b["vy"] == 0 for b in s["balls"])
    assert any(b["n"] and b["y"] > 200 for b in s["balls"])


@pytest.mark.parametrize(("seat", "target"), [(0, 1), (1, 9)])
def test_pot_credits_group_and_keeps_turn(seat, target):
    s = _side_pocket(target, seat)
    _shoot(s)
    assert s["phase"] == "ready"
    assert s["turn"] == seat
    assert s["score"][seat] == 1


def test_wrong_first_contact_passes_turn():
    s = _side_pocket(9)
    _shoot(s)
    assert s["score"] == [0, 1]
    assert s["turn"] == 1
    assert s["message"] == "Wrong ball first"


def test_scratch_respots_away_from_other_balls():
    s = pool.initial()
    s["balls"][0].update(x=150, y=250)
    s["balls"][1].update(x=180, y=380)
    _shoot(s)
    cue = s["balls"][0]
    assert not cue["out"] and s["turn"] == 1
    assert s["message"] == "Scratch"
    assert all(
        math.hypot(cue["x"] - b["x"], cue["y"] - b["y"]) >= 20 for b in s["balls"][1:]
    )


@pytest.mark.parametrize("cleared", [True, False])
def test_eight_decides_rack_and_final_result_is_immutable(cleared):
    s = _side_pocket(8, 1)
    if cleared:
        for b in s["balls"]:
            if b["n"] > 8:
                b["out"] = True
        s["score"][1] = 7
    _shoot(s)
    assert s["phase"] == "end"
    assert s["winner"] == (1 if cleared else 0)
    end = pool.snapshot(s)
    pool.control(s, 1, "shoot", {})
    pool.advance(s, 10)
    assert pool.snapshot(s) == end


def test_scratch_after_eight_still_loses():
    s = _side_pocket(8)
    for b in s["balls"]:
        if 0 < b["n"] < 8:
            b["out"] = True
    s["score"][0] = 7
    pool.control(s, 0, "shoot", {"angle": math.pi})
    # Resume just after the eight falls, with the cue still headed to the side pocket.
    s["first"] = 8
    next(b for b in s["balls"] if b["n"] == 8)["out"] = True
    pool.advance(s, 2)
    assert s["phase"] == "end"
    assert s["winner"] == 1


def test_aim_updates_do_not_extend_shot_clock():
    s = pool.initial()
    for _ in range(4):
        pool.control(s, 0, "aim", {"angle": 1})
        pool.advance(s, 10)
    assert s["turn"] == 1
    assert s["shots"] == 0
    assert pool.snapshot(s)["seconds"] == 40


def test_cushion_uses_shooter_spin_and_rejects_changes_in_flight():
    flat, left = pool.initial(), pool.initial()
    for s, spin in [(flat, 0), (left, -1)]:
        pool.control(s, 0, "shoot", {"angle": 0, "power": 65, "spin": spin})
        pool.control(s, 1, "aim", {"spin": 1})
        pool.advance(s, 0.30)
        assert s["balls"][0]["vx"] < 0
    assert flat["balls"][0]["vy"] == 0
    assert left["balls"][0]["vy"] < 0
