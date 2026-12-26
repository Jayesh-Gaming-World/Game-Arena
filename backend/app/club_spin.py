"""Shared Spin Clash table. Seat 0 defends depth 0, seat 1 defends depth 1.

Advance to serve, contact and miss boundaries analytically so the same inputs
produce the same rally regardless of how often either client polls.
"""

import math

SERVE_SECONDS = 7.0
LATE_SECONDS = 0.09
REACH = 45
WIN = 5
EPSILON = 1e-10  # Treat sub-nanosecond rounding differences as a boundary hit.


def initial() -> dict:
    return {
        "phase": "ready",
        "turn": 0,
        "score": [0, 0],
        "winner": None,
        "paddles": [180, 180],
        "x": 180,
        "depth": 0,
        "dir": 1,
        "pace": 0,
        "from": 180,
        "targetX": 180,
        "shotSpin": 0,
        "rally": 0,
        "best": 0,
        "message": "",
        "seconds": SERVE_SECONDS,
        "_spins": [0, 0],
        "_smash": False,
        "_late": 0,
    }


def _strike(state: dict, seat: int) -> None:
    paddle = state["paddles"][seat]
    spin = state["_spins"][seat]
    smash = state["_smash"]
    if state["phase"] == "ready":
        # Alternate service angles so two stationary paddles cannot rally forever.
        angle = 22 if sum(state["score"]) % 2 == 0 else -22
        offset = angle if seat == 0 else -angle
        state["rally"] = 0
    else:
        state["rally"] += 1
        state["best"] = max(state["best"], state["rally"])
        offset = (state["x"] - paddle) * (3.2 if smash else 2.6)
    target = 180 + (180 - paddle) * 0.78 + offset + spin * 18
    state.update(
        {
            "phase": "flight",
            "depth": seat,
            "dir": 1 if seat == 0 else -1,
            "pace": 2.55 if smash else min(1.85, 1.10 + state["rally"] * 0.07),
            "from": state["x"],
            "targetX": min(310, max(50, target)),
            "shotSpin": spin,
            "seconds": 0,
            "message": "Smash!" if smash else "",
            "_smash": False,
            "_late": 0,
        }
    )


def _point(state: dict, scorer: int) -> None:
    state["score"][scorer] += 1
    if state["score"][scorer] == WIN:
        state.update(phase="end", winner=scorer, message="Game!", _late=0)
        return
    server = (sum(state["score"]) // 2) % 2
    x = state["paddles"][server]
    state.update(
        {
            "phase": "ready",
            "turn": server,
            "x": x,
            "depth": server,
            "dir": 1 if server == 0 else -1,
            "from": x,
            "targetX": x,
            "shotSpin": 0,
            "pace": 0,
            "message": "Point!",
            "seconds": SERVE_SECONDS,
            "_late": 0,
            "_smash": False,
        }
    )


def control(state: dict, seat: int, action: str, data: dict) -> None:
    if state["phase"] == "end" or action not in ("move", "serve", "smash"):
        return
    ready = state["phase"] == "ready"
    receiver = int(state["dir"] > 0)
    if action == "serve" and (not ready or seat != state["turn"]):
        return
    if action == "smash" and (
        ready or seat != receiver or abs(state["depth"] - seat) > 0.32
    ):
        return
    # Inputs are expressed from each player's own side of the table.
    paddle = data["paddle"] if seat == 0 else 360 - data["paddle"]
    state["paddles"][seat] = paddle
    state["_spins"][seat] = data["spin"] if seat == 0 else -data["spin"]
    if ready and seat == state["turn"]:
        state["x"] = paddle
        if action == "serve":
            _strike(state, seat)
    elif seat == receiver and abs(paddle - state["x"]) <= REACH:
        if action == "smash":
            state["_smash"] = True
        if state["_late"]:
            _strike(state, seat)


def advance(state: dict, dt: float) -> None:
    while dt > 0 and state["phase"] != "end":
        if state["phase"] == "ready":
            if dt + EPSILON < state["seconds"]:
                state["seconds"] -= dt
                return
            dt -= state["seconds"]
            _strike(state, state["turn"])
            continue

        receiver = int(state["dir"] > 0)
        if state["_late"]:
            if dt + EPSILON < state["_late"]:
                state["_late"] -= dt
                return
            dt -= state["_late"]
            _point(state, 1 - receiver)
            continue

        remaining = abs(receiver - state["depth"]) / state["pace"]
        if dt + EPSILON < remaining:
            state["depth"] += state["dir"] * dt * state["pace"]
            k = state["depth"] if receiver else 1 - state["depth"]
            state["x"] = (
                state["from"]
                + (state["targetX"] - state["from"]) * k
                + state["shotSpin"] * 30 * math.sin(math.pi * k)
            )
            return
        dt -= remaining
        state["depth"] = receiver
        state["x"] = state["targetX"]
        if abs(state["paddles"][receiver] - state["x"]) <= REACH:
            _strike(state, receiver)
        else:
            # Allow a slightly late move without accepting client timestamps.
            state["_late"] = LATE_SECONDS


def snapshot(state: dict) -> dict:
    return {
        key: value.copy()
        if isinstance(value, list)
        else round(value, 4)
        if isinstance(value, float)
        else value
        for key, value in state.items()
        if not key.startswith("_")
    }
