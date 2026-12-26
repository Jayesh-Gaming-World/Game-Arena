"""Shared 8-ball table. Only the server advances balls and awards turns."""

import math
from itertools import combinations

# Same logical table, triangle, pocket radii and fixed steps as club/match.ts.
RACK = (1, 9, 2, 10, 8, 3, 4, 11, 5, 12, 13, 6, 14, 7, 15)
POCKETS = tuple((x, y) for x in (48, 312) for y in (22, 250, 478))
STEP = 1 / 120
TURN_SECONDS = 40


def _ball(x, y, n=0):
    return {"x": x, "y": y, "n": n, "vx": 0, "vy": 0, "out": False}


def initial() -> dict:
    order = iter(RACK)
    balls = [_ball(180, 374)] + [
        _ball(180 + (col - row / 2) * 20.3, 163 - row * 17.6, next(order))
        for row in range(5)
        for col in range(row + 1)
    ]
    return {
        "phase": "ready",
        "turn": 0,
        "balls": balls,
        "angle": -math.pi / 2,
        "power": 100,
        "spin": 0,
        "shots": 0,
        "score": [0, 0],
        "winner": None,
        "message": "Solids break",
        "seconds": TURN_SECONDS,
    }


def control(state: dict, seat: int, action: str, data: dict) -> None:
    if (
        state["phase"] != "ready"
        or seat != state["turn"]
        or action not in ("aim", "shoot")
    ):
        return
    angle = data.get("angle", state["angle"])
    power = data.get("power", state["power"])
    spin = data.get("spin", state["spin"])
    if not math.isfinite(angle) or not 5 <= power <= 100 or spin not in (-1, 0, 1):
        return
    state.update(angle=angle, power=power, spin=spin)
    if action == "shoot":
        cue = state["balls"][0]
        cue.update(vx=math.cos(angle) * power * 8, vy=math.sin(angle) * power * 8)
        state.update(
            phase="flight",
            shots=state["shots"] + 1,
            seconds=0,
            message="",
            first=None,
            steps=0,
            pending=0,
            before=state["score"][seat],
        )


def _move(b, state):
    x, y = b["x"] + b["vx"] * STEP, b["y"] + b["vy"] * STEP
    if (x < 64 or x > 296) and any(
        (x - px) ** 2 + (y - py) ** 2 < 16**2 for px, py in POCKETS
    ):
        b.update(x=x, y=y, out=True, vx=0, vy=0)
        if b["n"] not in (0, 8):
            state["score"][int(b["n"] > 8)] += 1
        return
    vx, vy = b["vx"], b["vy"]
    side = state["spin"] * 40 if not b["n"] else 0
    if x < 58 or x > 302:
        x, vx, vy = min(302, max(58, x)), -vx * 0.83, vy + side
    if y < 32 or y > 468:
        y, vy, vx = min(468, max(32, y)), -vy * 0.83, vx + side
    drag = max(0, 1 - 143 * STEP / (math.hypot(vx, vy) or 1))
    b.update(x=x, y=y, vx=vx * drag, vy=vy * drag)


def _step(state):
    for b in state["balls"]:
        if not b["out"]:
            _move(b, state)
    for a, b in combinations((b for b in state["balls"] if not b["out"]), 2):
        dx, dy = b["x"] - a["x"], b["y"] - a["y"]
        if dx * dx + dy * dy >= 400:
            continue
        distance = math.hypot(dx, dy)
        x, y = (dx / distance, dy / distance) if distance else (1, 0)
        push = (20 - distance) / 2
        a["x"] -= x * push
        a["y"] -= y * push
        b["x"] += x * push
        b["y"] += y * push
        impulse = ((a["vx"] - b["vx"]) * x + (a["vy"] - b["vy"]) * y) * 0.97
        if impulse <= 0:
            continue
        if not a["n"] and state["first"] is None:
            state["first"] = b["n"]
        a["vx"] -= impulse * x
        a["vy"] -= impulse * y
        b["vx"] += impulse * x
        b["vy"] += impulse * y


def _respot(balls):
    for x in (180, 130, 230):
        for y in range(380, 40, -22):
            if all(b["out"] or math.hypot(b["x"] - x, b["y"] - y) >= 21 for b in balls):
                balls[0] = _ball(x, y)
                return


def _face_next_ball(state):
    """Give the incoming player a fresh cue, not the opponent's leftover aim."""
    balls, seat = state["balls"], state["turn"]
    cue = balls[0]
    on_eight = state["score"][seat] == 7
    targets = [
        b
        for b in balls[1:]
        if not b["out"]
        and (b["n"] == 8 if on_eight else b["n"] != 8 and (b["n"] > 8) == seat)
    ]
    target = min(
        targets,
        key=lambda b: math.hypot(b["x"] - cue["x"], b["y"] - cue["y"]),
        default=None,
    )
    state["angle"] = (
        math.atan2(target["y"] - cue["y"], target["x"] - cue["x"])
        if target
        else -math.pi / 2
    )


def _settle(state):
    balls, seat, first = state["balls"], state["turn"], state["first"]
    for b in balls:
        b["vx"] = b["vy"] = 0
    scratch = balls[0]["out"]
    # Resolve after the entire shot. A late scratch still loses the rack, and
    # the last color and the eight cannot both be cleared on the same shot.
    on_eight = state["before"] == 7
    if any(b["out"] and b["n"] == 8 for b in balls):
        win = on_eight and first == 8 and not scratch
        state.update(
            phase="end",
            winner=seat if win else 1 - seat,
            message="Clean 8 ball" if win else "Foul on the 8 ball",
        )
        return
    legal = first == 8 if on_eight else first not in (None, 8) and (first > 8) == seat
    keep = legal and not scratch and state["score"][seat] > state["before"]
    if scratch:
        _respot(balls)
        message = "Scratch"
    elif not legal:
        message = "No contact" if first is None else "Wrong ball first"
    else:
        message = ("Solids continue", "Stripes continue")[seat] if keep else "Turn over"
    state.update(
        phase="ready",
        turn=seat if keep else 1 - seat,
        seconds=TURN_SECONDS,
        message=message,
        spin=0,
        power=65,
    )
    if not keep:
        _face_next_ball(state)


def advance(state: dict, dt: float) -> None:
    if dt <= 0 or state["phase"] == "end":
        return
    if state["phase"] == "flight":
        state["pending"] += dt
        while state["pending"] + 1e-10 >= STEP:
            state["pending"] -= STEP
            state["steps"] += 1
            _step(state)
            if state["steps"] >= 840 or all(
                b["vx"] ** 2 + b["vy"] ** 2 <= 1 for b in state["balls"]
            ):
                _settle(state)
                dt, state["pending"] = state["pending"], 0
                break
        else:
            return
    if state["phase"] == "ready":
        state["seconds"] -= dt
        if state["seconds"] <= 1e-9:
            state.update(
                turn=1 - state["turn"],
                seconds=TURN_SECONDS + state["seconds"],
                message="Time expired",
                spin=0,
                power=65,
            )
            _face_next_ball(state)


def snapshot(state: dict) -> dict:
    return {
        "phase": state["phase"],
        "turn": state["turn"],
        "winner": state["winner"],
        "shots": state["shots"],
        "score": state["score"].copy(),
        "message": state["message"],
        "angle": round(state["angle"], 5),
        "power": state["power"],
        "spin": state["spin"],
        "seconds": math.ceil(round(state["seconds"], 6)),
        "balls": [
            {
                "n": b["n"],
                "out": b["out"],
                "x": round(b["x"], 2),
                "y": round(b["y"], 2),
                "vx": round(b["vx"], 2),
                "vy": round(b["vy"], 2),
            }
            for b in state["balls"]
        ],
    }
