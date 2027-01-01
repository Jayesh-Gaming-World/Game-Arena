"""Mutual-acceptance queues for live tables, Hyper Puck and timed score duels."""

import secrets
import time
from typing import Literal

from fastapi import APIRouter, Header, HTTPException
from psycopg.types.json import Jsonb
from pydantic import BaseModel, Field, field_validator

from app import club_live, club_pause, club_rounds
from app.db import get_connection
from app.game_control import game_available, require_game_available
from app.safe_text import storable
from app.schemas import CLUB_LIMITS

router = APIRouter()
Club = Literal["pool_masters", "spin_clash", "arrow_legends", "mini_golf_paradise"]
router.include_router(club_live.router)
GRACE = club_live.GRACE
DURATION = 120
TIMED_GAMES = {"arrow_legends", "mini_golf_paradise"}


QueueGame = Literal[Club, "hyper_puck", club_rounds.Original]


class Update(BaseModel):
    action: Literal["join", "poll", "leave", "accept", "rematch", "decline", "pause", "resume"]
    pause_cycle: int | None = Field(None, ge=1, le=2**53 - 1)
    ticket: str = Field(default="", max_length=64)
    score: int = Field(default=0, ge=0)
    done: bool = False
    ready: bool = False
    move: club_rounds.Move | None = None
    car: club_rounds.Car | None = None

    @field_validator("ticket")
    @classmethod
    def storable_ticket(cls, value: str) -> str:
        if storable(value) != value:
            raise ValueError("ticket contains characters that are not allowed")
        return value


def _can_score(seat, now):
    # Golf and archery accumulate points locally between polls. On a forfeit
    # each seat may submit its pending progress once, within its own lease.
    return (
        seat["game"] in TIMED_GAMES
        and not seat["left_game"]
        and not seat["finished"]
        and now - seat["seen"] <= GRACE
        and seat["start_at"] <= now < seat["start_at"] + DURATION
    )


def _join(db, owner, game, now):
    # The advisory lock serializes joins. Lock the existing seat too, since
    # original-game polls can publish their last score without that lock.
    row = db.execute(
        "SELECT * FROM club_queue WHERE owner=%s AND game=%s FOR UPDATE",
        (owner, game),
    ).fetchone()
    if (
        row
        and not row["finished"]
        and not row["left_game"]
        and now - row["seen"] <= GRACE
    ):
        raise HTTPException(
            409, "Already playing" if row["rival"] else "Already queued"
        )
    if row:
        if (
            row["rival"]
            and (
                (row["finished"] and not row["left_game"])
                or (row["left_game"] and game in TIMED_GAMES)
            )
            and game not in club_live.ENGINES
            and game != "hyper_puck"
        ):
            # Each owner has one queue slot per game. Leave the committed
            # score available to the old peer after replacing that slot.
            # Result keys cannot be used as 24-hex live table room IDs.
            db.execute("DELETE FROM club_live WHERE updated_at < %s", (now - 3600,))
            db.execute(
                """INSERT INTO club_live(room, game, state, updated_at)
                   SELECT 'result:' || ticket, game,
                          jsonb_build_object('score', score, 'left_game', left_game), %s
                   FROM club_queue WHERE ticket=%s
                   AND EXISTS (SELECT 1 FROM club_queue WHERE ticket=%s)
                   ON CONFLICT (room) DO NOTHING""",
                (now, row["ticket"], row["rival"]),
            )
        db.execute("DELETE FROM club_queue WHERE ticket=%s", (row["ticket"],))
    ticket = secrets.token_hex(16)
    db.execute(
        "INSERT INTO club_queue(owner,game,ticket,seen) VALUES(%s,%s,%s,%s)",
        (owner, game, ticket, now),
    )
    return ticket


REMATCH_PRESENCE = 8


def _rematch(db, game, me, other, action, ticket, now):
    """Coordinate a direct rematch between the two seats of a finished table.

    Both clients keep polling the queue after the table ends, which renews
    seen. A seat that leaves the end screen is marked left_game; one that
    closes the tab simply stops polling and counts as gone after
    REMATCH_PRESENCE seconds. Once both seats ask, a fresh table is created
    for the same two tickets and both clients pick up the new room.
    """
    db.execute("UPDATE club_queue SET seen=%s WHERE ticket=%s", (now, ticket))
    rival_here = (
        bool(other)
        and not other["left_game"]
        and now - other["seen"] <= REMATCH_PRESENCE
    )
    mine = me["rematch"]
    theirs = other["rematch"] if other else ""
    if not me["left_game"] and action in ("rematch", "decline"):
        if action == "decline":
            mine = "no"
        elif rival_here and theirs != "no" and mine != "no":
            mine = "want"
        db.execute(
            "UPDATE club_queue SET rematch=%s WHERE ticket=%s", (mine, ticket)
        )
    if (
        rival_here
        and not me["left_game"]
        and mine == "want"
        and theirs == "want"
    ):
        room = secrets.token_hex(12)
        club_live.create_table(db, room, game, [ticket, me["rival"]], now)
        db.execute(
            """UPDATE club_queue SET room=%s, start_at=%s, finished=FALSE,
                      left_game=FALSE, score=0, rematch='', seen=%s
               WHERE ticket IN (%s, %s)""",
            (room, now + 3, now, ticket, me["rival"]),
        )
        return {
            "phase": "countdown",
            "ticket": ticket,
            "room": room,
            "seconds": 3,
            "gone": False,
            "left": False,
            "rematch": "",
        }
    if me["left_game"] or not rival_here:
        status = "unavailable"
    elif mine == "no" or theirs == "no":
        status = "declined"
    elif mine == "want":
        status = "waiting"
    elif theirs == "want":
        status = "offered"
    else:
        status = "idle"
    return {
        "phase": "end",
        "ticket": ticket,
        "room": me["room"],
        "seconds": 0,
        "gone": not rival_here,
        "left": me["left_game"],
        "rematch": status,
    }


@router.post("/api/club/{game}/queue")
def queue(
    game: QueueGame,
    payload: Update,
    authorization: str | None = Header(default=None),
    x_guest_id: str | None = Header(default=None, alias="X-Guest-Id"),
):
    owner = club_live.owner_id(authorization, x_guest_id)
    live = game in club_live.ENGINES
    if live and (payload.score or payload.done):
        raise HTTPException(422, "Only the table decides the result")
    original = game in club_rounds.RULES
    limit = club_rounds.RULES[game][0] if original else CLUB_LIMITS.get(game, 0)
    if payload.score > limit or (payload.move and not original):
        raise HTTPException(422, "Invalid score")
    if payload.car and game not in club_rounds.RACES:
        raise HTTPException(422, "Not a race")
    with get_connection() as db:
        if payload.action != "leave":
            require_game_available(db, game)
        if original and (payload.action in club_pause.ACTIONS or (payload.action == "poll" and payload.ready)):
            me = db.execute(
                """SELECT * FROM club_queue WHERE owner=%s AND game=%s
                       AND ticket=%s AND rival IS NOT NULL FOR UPDATE""",
                (owner, game, payload.ticket),
            ).fetchone()
            if not me:
                raise HTTPException(404, "Queue expired")
            now = time.time()
        else:
            db.execute("SELECT pg_advisory_xact_lock(1129076034)")
            now = time.time()
            db.execute(
                """DELETE FROM club_queue WHERE seen < %s
                   AND (start_at IS NULL OR start_at < %s)
                   AND (NOT finished OR seen < %s)""",
                (now - GRACE, now - DURATION - 60, now - 3600),
            )
            ticket = (
                _join(db, owner, game, now)
                if payload.action == "join"
                else payload.ticket
            )
            me = db.execute(
                "SELECT * FROM club_queue WHERE owner=%s AND game=%s AND ticket=%s",
                (owner, game, ticket),
            ).fetchone()
            if not me:
                raise HTTPException(404, "Queue expired")
            if payload.action == "leave":
                if me["rival"]:
                    db.execute(
                        """UPDATE club_queue SET left_game=TRUE, score=GREATEST(score,%s)
                           WHERE ticket=%s AND NOT finished AND NOT left_game""",
                        (payload.score if payload.score and _can_score(me, now) and game_available(db, game) else 0, ticket),
                    )
                    if live:
                        # Leaving the end screen also withdraws from a rematch,
                        # so a rival waiting for one learns about it promptly.
                        db.execute(
                            """UPDATE club_queue SET left_game=TRUE
                               WHERE ticket=%s AND finished""",
                            (ticket,),
                        )
                else:
                    db.execute("DELETE FROM club_queue WHERE ticket=%s", (ticket,))
                return {"phase": "left"}
        if not me["rival"]:
            if payload.action in club_pause.ACTIONS:
                raise HTTPException(409, "Match is no longer in play")
            db.execute("UPDATE club_queue SET seen=%s WHERE ticket=%s", (now, ticket))
            # Availability is only an invitation. Two players must explicitly accept.
            # A player can hold many queue positions but only one live acceptance.
            available = db.execute(
                """
                SELECT ticket, ready_until FROM club_queue AS q
                WHERE game=%s AND owner<>%s AND rival IS NULL
                AND NOT EXISTS (SELECT 1 FROM club_queue AS busy WHERE busy.owner=q.owner
                    AND busy.game<>q.game AND busy.ready_until>%s)
                ORDER BY (ready_until>%s) DESC, id LIMIT 1
            """,
                (game, owner, now, now),
            ).fetchone()
            if payload.action == "accept" and available:
                db.execute(
                    "UPDATE club_queue SET ready_until=0 WHERE owner=%s", (owner,)
                )
                if available["ready_until"] > now:
                    room = secrets.token_hex(12)
                    if live:
                        club_live.create_table(
                            db, room, game, [available["ticket"], ticket], now
                        )
                    if original:
                        club_rounds.create(
                            db, room, game, [available["ticket"], ticket], now
                        )
                    for first, second in [
                        (ticket, available["ticket"]),
                        (available["ticket"], ticket),
                    ]:
                        # Switch only once a new seat is secured. A stale invitation
                        # cannot forfeit the current match or remove another queue.
                        db.execute(
                            """UPDATE club_queue SET left_game=TRUE
                                   WHERE owner=(SELECT owner FROM club_queue WHERE ticket=%s)
                                   AND rival IS NOT NULL AND NOT finished""",
                            (first,),
                        )
                        db.execute(
                            """UPDATE club_queue SET rival=%s,start_at=%s,room=%s,ready_until=0
                                      WHERE ticket=%s""",
                            (second, now + 3, room, first),
                        )
                    return {
                        "phase": "countdown",
                        "ticket": ticket,
                        "seconds": 0 if original else 3,
                        **({"seat": 1, "waitingForLoad": True} if original else {}),
                        "room": room,
                    }
                db.execute(
                    "UPDATE club_queue SET ready_until=%s WHERE ticket=%s",
                    (now + 15, ticket),
                )
                return {"phase": "accepted", "ticket": ticket, "rivalAccepted": False}
            if not available:
                db.execute(
                    "UPDATE club_queue SET ready_until=0 WHERE ticket=%s", (ticket,)
                )
            phase = "accepted" if me["ready_until"] > now else "ready"
            return {
                "phase": phase if available else "waiting",
                "ticket": ticket,
                # Tells a player who has not accepted yet that the opponent has, so
                # their Join is the one that starts the match.
                "rivalAccepted": bool(available and available["ready_until"] > now),
            }
        if live and payload.action in club_pause.ACTIONS:
            return club_live.exchange(
                db, owner, club_live.Command(
                    ticket=me["ticket"], room=me["room"], action=payload.action,
                    pause_cycle=payload.pause_cycle,
                )
            )
        if game == "hyper_puck" and payload.action in club_pause.ACTIONS:
            raise HTTPException(409, "Use the Hyper Puck match")
        if game == "hyper_puck" and not me["left_game"]:
            # Each seat consumes its own handoff independently. The first caller
            # can reach the live engine before the second polls.
            return {
                "phase": "countdown",
                "room": me["room"],
                "ticket": ticket,
                "seconds": 3,
            }
        # Original-game readiness and the peer's heartbeat must be observed
        # in the same order. A slow peer can publish its first ready heartbeat
        # while this poll waits for the room lock; reading the peer before that
        # lock can incorrectly forfeit a newly started match.
        room_state = club_rounds.lock_room(db, me["room"], game) if original else None
        other = db.execute(
            "SELECT * FROM club_queue WHERE ticket=%s", (me["rival"],)
        ).fetchone()
        if not other and not live:
            other = db.execute(
                """SELECT (state->>'score')::int AS score, updated_at AS seen,
                          TRUE AS finished, COALESCE((state->>'left_game')::boolean, FALSE) AS left_game
                   FROM club_live
                   WHERE room=%s AND game=%s""",
                ("result:" + me["rival"], game),
            ).fetchone()
        start = me["start_at"]
        left = me["left_game"] or (not me["finished"] and now - me["seen"] > GRACE)
        gone = (
            not other
            or other["left_game"]
            or (not other["finished"] and now - other["seen"] > GRACE)
        )
        if original:
            return club_rounds.update(db, game, me, other, payload, left, gone, now, room_state)
        if live and me["finished"]:
            return _rematch(db, game, me, other, payload.action, ticket, now)
        if live:
            # A peer can leave before the handoff. The surviving client sees
            # an end result and never opens the table to finish its seat.
            if gone and not me["finished"]:
                db.execute(
                    "UPDATE club_queue SET finished=TRUE WHERE ticket=%s", (ticket,)
                )
            return {
                "phase": "end" if left or gone else "countdown",
                "ticket": ticket,
                "room": me["room"],
                "seconds": max(0, start - now),
                "gone": gone,
                "left": left,
            }
        # These two games simulate locally and share one authoritative clock.
        row = db.execute(
            "SELECT state,updated_at FROM club_live WHERE room=%s AND game=%s FOR UPDATE",
            (me["room"], game),
        ).fetchone()
        state = row["state"] if row else {}
        seat = int(me["ticket"] > me["rival"])
        match_now = club_pause.clock(state, now)
        pause_changed, extension = club_pause.change(
            state, payload.action, seat, now,
            start <= match_now < start + DURATION and not (left or gone or me["finished"]),
            payload.pause_cycle,
        )
        if extension:
            start += extension
            db.execute("UPDATE club_queue SET start_at=%s WHERE room=%s", (start, me["room"]))
        if pause_changed or (row and state.get("pause") and now - row["updated_at"] > 60):
            db.execute(
                """INSERT INTO club_live(room,game,state,updated_at) VALUES(%s,%s,%s,%s)
                   ON CONFLICT(room) DO UPDATE SET state=EXCLUDED.state,updated_at=EXCLUDED.updated_at""",
                (me["room"], game, Jsonb(state), now),
            )
        match_now = club_pause.clock(state, now)
        active = payload.action == "poll" and not state.get("pause") and _can_score(me, now)
        score = max(me["score"], payload.score) if active else me["score"]
        done = me["finished"] or (active and payload.done)
        db.execute(
            "UPDATE club_queue SET seen=%s,score=%s,finished=%s,left_game=%s WHERE ticket=%s",
            (now, score, done, left, ticket),
        )
        ended = left or gone or match_now >= start + DURATION or (done and other["finished"])
        if ended:
            db.execute("UPDATE club_queue SET finished=TRUE WHERE ticket=%s", (ticket,))
        return {
            "phase": "end" if ended else "countdown" if match_now < start else "live",
            "ticket": ticket,
            "room": me["room"],
            "seconds": round(start - match_now + (0 if match_now < start else DURATION), 2),
            "seat": seat,
            "opponentLeft": bool(other and other["left_game"]),
            **club_pause.response(state, ended),
            "rival": other["score"] if other else 0,
            "score": score,
            "left": left,
            "gone": gone,
        }
