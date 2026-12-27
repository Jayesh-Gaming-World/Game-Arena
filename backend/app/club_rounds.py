"""Short, unranked matches for the original games.

Both clients replay the same ordered inputs. Never echo a keeper's hidden
choice to the kicker before the paired shot is committed. No leaderboard
or currency is awarded by this endpoint.
"""

from typing import Literal

from fastapi import HTTPException
from psycopg.types.json import Jsonb
from pydantic import BaseModel, ConfigDict, Field

from app import club_pause

Original = Literal[
    "basketball",
    "bullseye",
    "strike_zone",
    "penalty",
    "cricket",
    "galaxy_blitz",
    "turbo_rush",
]
# Max score and time in seconds. A match clock starts only once both stages loaded.
RULES = {
    "basketball": (10, 150),
    "bullseye": (250, 180),
    "strike_zone": (300, 900),
    "penalty": (5, 360),
    "cricket": (36, 480),
    "galaxy_blitz": (10_000_000, 90),
    "turbo_rush": (10_000_000, 90),
}
EVENTS = {"bullseye": 10, "cricket": 24, "penalty": 20}
# Both seats score on their own screens, so when time runs out the server holds
# the result briefly to collect the points earned since each seat's last poll.
SCORE_ATTACK = {"basketball", "galaxy_blitz", "turbo_rush"}
SETTLE = 5
# Both cars are on the road together: each poll carries this car and returns the rival's.
RACES = {"turbo_rush"}


class Move(BaseModel):
    model_config = ConfigDict(allow_inf_nan=False)
    index: int = Field(ge=0, lt=42)
    data: list[float] = Field(min_length=1, max_length=5)


class Car(BaseModel):
    """Where a car is on the road. Display only: it never affects the score."""

    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)
    s: float = Field(ge=0, le=20_000)
    x: float = Field(ge=-7, le=7)
    v: float = Field(ge=0, le=150)
    vx: float = Field(0, ge=-30, le=30)
    boost: bool = False
    wrecked: bool = False


def create(db, room, game, tickets, now):
    state = {
        "tickets": tickets,
        "ready": [False, False],
        "events": [],
        "start": None,
        "created": now,
    }
    db.execute("DELETE FROM club_live WHERE updated_at < %s", (now - 3600,))
    db.execute(
        "INSERT INTO club_live(room,game,state,updated_at) VALUES(%s,%s,%s,%s)",
        (room, game, Jsonb(state), now),
    )


def bowling_turn(events):
    # Ten frames per player. A strike resets the rack, including on bonus balls.
    frame, rolls, left = 0, [], 10
    for event in events:
        pins = int(event["data"][4])
        rolls.append(pins)
        left = left - pins or 10
        if (frame < 18 and (pins == 10 or len(rolls) == 2)) or (
            frame >= 18 and (len(rolls) == 3 or (len(rolls) == 2 and sum(rolls) < 10))
        ):
            frame += 1
            rolls, left = [], 10
    return (None if frame >= 20 else frame % 2), left


def legal(game, events, seat, data):
    i = len(events)
    if i >= EVENTS.get(game, 42):
        return False
    if game == "strike_zone":
        turn, left = bowling_turn(events)
        return (
            turn == seat
            and len(data) == 5
            and -1.5 <= data[0] <= 1.5
            and -2.6 <= data[1] <= 2.6
            and -2 <= data[2] <= 2
            and 22 <= data[3] <= 38
            and data[4].is_integer()
            and 0 <= data[4] <= left
        )
    if game == "bullseye":
        return seat == i % 2 and len(data) == 2 and all(-600 <= x <= 1200 for x in data)
    if not all(x.is_integer() for x in data):
        return False
    if game == "penalty":
        striker = (i // 2) % 2
        if i % 2 == 0:
            return seat != striker and len(data) == 1 and 0 <= data[0] <= 5
        return (
            seat == striker
            and len(data) == 4
            and -4100 <= data[0] <= 4100
            and 200 <= data[1] <= 2750
            and 50 <= data[2] <= 980
            and -2600 <= data[3] <= 2600
        )
    if game == "cricket" and len(data) == 3:
        bat = int(i >= 12)
        a, b, c = data
        if i % 2 == 0:
            return seat != bat and 0 <= a <= 2 and -1 <= b <= 1 and 0 <= c <= 850
        return (
            seat == bat
            and 0 <= a <= 2
            and 0 <= b <= 2400
            and (-3142 <= c <= 3142 or c == 4000)
        )
    return False


def lock_room(db, room, game):
    row = db.execute(
        "SELECT state,updated_at FROM club_live WHERE room=%s AND game=%s FOR UPDATE", (room, game)
    ).fetchone()
    if not row:
        raise HTTPException(404, "Room expired")
    return row


def update(db, game, me, other, payload, left, gone, now, row):
    room = me["room"]
    state = row["state"]
    seat = state["tickets"].index(me["ticket"])
    dirty = False
    loading = state["start"] is None
    # A matched stage can block browser polling until its first playable frame.
    # The load deadline bounds an unready seat, not the live heartbeat lease.
    # Once a seat announces readiness, keep the usual lease; explicit leave
    # and missing peers still end a room immediately.
    if loading:
        if not state["ready"][seat]:
            left = bool(me["left_game"])
        if other and not state["ready"][1 - seat]:
            gone = bool(other["left_game"])
    loading_ended = loading and bool(me["finished"] or (other and other["finished"]))
    if (
        loading
        and not (loading_ended or left or gone)
        and payload.ready
        and not state["ready"][seat]
        and now - state["created"] < 60
    ):
        state["ready"][seat] = True
        dirty = True
        if all(state["ready"]):
            state["start"] = now + 3
    events = state["events"]
    start = state["start"]
    waiting = start is None
    cancelled = waiting and now - state["created"] >= 60
    match_now = club_pause.clock(state, now)
    pause_changed, extension = club_pause.change(
        state,
        payload.action,
        seat,
        now,
        not waiting
        and start <= match_now < start + RULES[game][1]
        and not (left or gone or me["finished"]),
        payload.pause_cycle,
    )
    if extension:
        start += extension
        state["start"] = start
    dirty = dirty or pause_changed or (state.get("pause") and now - row["updated_at"] > 60)
    seconds = 0 if waiting else start - club_pause.clock(state, now)
    active = not waiting and seconds <= 0
    if active:
        seconds += RULES[game][1]
    playing = (
        payload.action == "poll"
        and active
        and seconds > 0
        and not (left or gone or me["finished"] or state.get("pause"))
    )
    settling = (
        game in SCORE_ATTACK
        and active
        and -SETTLE < seconds <= 0
        and not (left or gone)
    )
    move = payload.move
    if playing and move and move.index == len(events):
        if not legal(game, events, seat, move.data):
            raise HTTPException(422, "Invalid move")
        events.append({"seat": seat, "data": move.data})
        dirty = True
    closing = False
    if settling and not me["finished"]:
        # The first reply after time-up freezes the game on that screen (any
        # phase but "live" does). The poll after it carries the final score.
        frozen = state.setdefault("frozen", [False, False])
        closing = frozen[seat]
        if not closing:
            frozen[seat] = dirty = True
    if dirty:
        db.execute(
            "UPDATE club_live SET state=%s,updated_at=%s WHERE room=%s",
            (Jsonb(state), now, room),
        )
    score = me["score"]
    if playing:
        score = payload.score
    elif settling and not me["finished"]:
        score = max(score, payload.score)
    # Race time stops during a pause, so positions keep their age across it.
    race_time = 0 if waiting else club_pause.clock(state, now) - start
    car = me.get("car")
    if payload.car and playing:
        car = {**payload.car.model_dump(), "at": race_time}
    can_finish = len(events) >= EVENTS.get(game, 0)
    if game == "strike_zone":
        can_finish = bowling_turn(events)[0] is None
    done = me["finished"] or closing or (playing and payload.done and can_finish)
    ended = (
        cancelled
        or loading_ended
        or left
        or gone
        or (active and seconds <= 0 and not settling)
        or (done and other["finished"])
    )
    db.execute(
        "UPDATE club_queue SET seen=%s,score=%s,finished=%s,left_game=%s,car=%s WHERE ticket=%s",
        (now, score, done or ended, left, Jsonb(car) if car else None, me["ticket"]),
    )
    rival_car = other.get("car") if other and game in RACES and active and not ended else None
    if rival_car:
        rival_car = {**rival_car, "age": round(max(0, race_time - rival_car["at"]), 3)}
    if game == "penalty" and len(events) % 2 and events[-1]["seat"] != seat:
        events = [*events[:-1], {"seat": 1 - seat, "data": []}]
    return {
        "phase": "end"
        if ended
        else "settling"
        if settling
        else "live"
        if active
        else "countdown",
        "room": room,
        "ticket": me["ticket"],
        "seat": seat,
        "seconds": round(max(0, seconds), 2),
        "score": score,
        "rival": other["score"] if other else 0,
        "left": left,
        "gone": gone,
        "opponentLeft": bool(other and other["left_game"]),
        **club_pause.response(state, ended),
        "events": events,
        **({"rivalCar": rival_car} if game in RACES else {}),
        "cancelled": cancelled,
        "waitingForLoad": waiting,
        "finished": done,
        "rivalFinished": bool(other and other["finished"]),
    }
