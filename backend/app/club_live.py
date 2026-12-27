"""One authoritative table per mutually accepted match.

Both transports run the same transaction. Advance to the current time on demand
rather than needing a resident game loop on a specific Vercel worker. A sync can
reconstruct frames between checkpoints without writing a new table every frame.
"""

import asyncio
import time
from typing import Literal

from fastapi import APIRouter, Header, HTTPException, WebSocket, WebSocketDisconnect
from psycopg.types.json import Jsonb
from pydantic import BaseModel, ConfigDict, Field, ValidationError

from app import club_pause, club_pool, club_spin
from app.api_security import permitted_write
from app.auth import session_cookie_token
from app.db import get_connection
from app.game_control import require_game_available
from app.wallet import require_wallet_owner

router = APIRouter()
ENGINES = {"spin_clash": club_spin, "pool_masters": club_pool}
GRACE = 15
STALE = 2


class Command(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)
    ticket: str = Field(pattern="^[a-f0-9]{32}$")
    room: str = Field(pattern="^[a-f0-9]{24}$")
    action: Literal["sync", "move", "aim", "shoot", "serve", "smash", "pause", "resume"] = "sync"
    pause_cycle: int | None = Field(None, ge=1, le=2**53 - 1)
    seq: int = Field(0, ge=0, le=2**53 - 1)
    epoch: int = Field(0, ge=0, le=2**53 - 1)
    angle: float = Field(0, ge=-7, le=7)
    power: float = Field(65, ge=5, le=100)
    spin: Literal[-1, 0, 1] = 0
    paddle: float = Field(180, ge=30, le=330)


def owner_id(authorization, guest_id):
    user, guest = require_wallet_owner(authorization, guest_id)
    return f"user:{user}" if user else f"guest:{guest}"


def create_table(db, room, game, tickets, now):
    state = {
        "table": ENGINES[game].initial(),
        "seq": [0, 0],
        "epoch": 0,
        "tickets": tickets,
        "reason": "",
        "connected": [False, False],
    }
    db.execute("DELETE FROM club_live WHERE updated_at < %s", (now - 3600,))
    db.execute(
        "INSERT INTO club_live (room, game, state, updated_at) VALUES (%s,%s,%s,%s)",
        (room, game, Jsonb(state), now + 3),
    )


def _period(table):
    # Bind one-shot inputs to this particular visit / rally, including clock turnovers.
    return (
        table["turn"],
        table["phase"],
        tuple(table["score"]),
        table.get("rally"),
        table.get("shots"),
    )


def exchange(db, owner: str, cmd: Command):
    with db.transaction():
        row = db.execute(
            "SELECT * FROM club_live WHERE room=%s FOR UPDATE", (cmd.room,)
        ).fetchone()
        if not row or row["game"] not in ENGINES:
            raise HTTPException(404, "Table expired")
        state = row["state"]
        seats = {
            p["ticket"]: p
            for p in db.execute(
                "SELECT ticket,owner,seen,start_at,left_game FROM club_queue WHERE room=%s",
                (cmd.room,),
            )
        }
        me = seats.get(cmd.ticket)
        if not me or me["owner"] != owner or cmd.ticket not in state["tickets"]:
            raise HTTPException(403, "Not a player at this table")
        require_game_available(db, row["game"])
        seat = state["tickets"].index(cmd.ticket)
        table = state["table"]
        engine = ENGINES[row["game"]]
        other = seats.get(state["tickets"][1 - seat])
        now = time.time()
        start = me["start_at"]
        age = now - row["updated_at"]
        lost = now - me["seen"] > GRACE or me["left_game"]
        gone = not other or other["left_game"] or now - other["seen"] > GRACE
        stalled = not other or now - other["seen"] > STALE
        changed = not state["connected"][seat]
        state["connected"][seat] = True
        connected = all(state["connected"])
        previous = _period(table)
        was_over = table["winner"] is not None
        user_paused = bool(state.get("pause"))
        pause_action = cmd.action in club_pause.ACTIONS
        if pause_action and (was_over or lost or gone or now < start or not connected):
            raise HTTPException(409, "Match is no longer in play")
        if not was_over:
            if lost or gone:
                # Both heartbeats may be stale after an outage. Resolve against
                # the stored seats, never the order in which clients reconnect.
                if not other:
                    winner = seat
                elif me["left_game"] != other["left_game"]:
                    winner = 1 - seat if me["left_game"] else seat
                elif me["seen"] == other["seen"]:
                    winner = 0
                else:
                    winner = seat if me["seen"] > other["seen"] else 1 - seat
                table.update(winner=winner, phase="end", message="Forfeit")
                state["reason"] = "forfeit"
            elif now >= start and connected:
                # A client may already have seen motion since the last checkpoint.
                # Recover up to the last delivered frame only, skipping the outage.
                elapsed = age
                paused = stalled or now - me["seen"] > STALE
                if paused:
                    elapsed = max(me["seen"], other["seen"]) - row["updated_at"]
                if elapsed > 0 and not changed and not user_paused:
                    engine.advance(table, min(elapsed, STALE))
                if paused:
                    changed = True
                if _period(table) != previous:
                    state["epoch"] += 1
                if (
                    not stalled
                    and not user_paused
                    and not pause_action
                    and cmd.action != "sync"
                    and cmd.epoch >= state.get("pause_epoch", 0)
                    and cmd.seq > state["seq"][seat]
                ):
                    state["seq"][seat] = cmd.seq
                    changed = True
                    before = _period(table)
                    if cmd.epoch == state["epoch"] or cmd.action == "move":
                        engine.control(table, seat, cmd.action, cmd.model_dump())
                    elif engine is club_spin and cmd.action in ("serve", "smash"):
                        # A late strike cannot change a return that already happened,
                        # but its paddle position is still the latest movement.
                        engine.control(table, seat, "move", cmd.model_dump())
                    if before != _period(table):
                        state["epoch"] += 1
                if pause_action:
                    updated, _ = club_pause.change(
                        state, cmd.action, seat, now, table["winner"] is None, cmd.pause_cycle
                    )
                    if updated:
                        # Do not replay input captured on the other side of a pause.
                        state["epoch"] += 1
                        state["pause_epoch"] = state["epoch"]
                        changed = True
            checkpoint = changed or age >= 0.2 or _period(table) != previous or stalled
            # During motion the heartbeat doubles as the last visible frame time.
            # A full checkpoint already includes that frame.
            if now - me["seen"] >= 0.35 or (
                table["phase"] == "flight" and not checkpoint
            ):
                db.execute(
                    "UPDATE club_queue SET seen=%s WHERE ticket=%s", (now, cmd.ticket)
                )
            if table["winner"] is not None:
                db.execute(
                    "UPDATE club_queue SET finished=TRUE WHERE room=%s", (cmd.room,)
                )
            if checkpoint:
                db.execute(
                    "UPDATE club_live SET state=%s, updated_at=%s WHERE room=%s",
                    (Jsonb(state), max(start, now), cmd.room),
                )
        phase = (
            "end"
            if table["winner"] is not None
            else "countdown"
            if now < start
            else "live"
        )
        return {
            "phase": phase,
            "seat": seat,
            "epoch": state["epoch"],
            "ack": state["seq"][seat],
            "countdown": max(0, start - now),
            "paused": not connected or stalled or bool(state.get("pause")),
            "opponentLeft": bool(other and other["left_game"]),
            **club_pause.response(state, phase == "end"),
            "reason": state["reason"],
            "table": engine.snapshot(table),
        }


@router.post("/api/club/live")
def http_exchange(
    cmd: Command,
    authorization: str | None = Header(default=None),
    x_guest_id: str | None = Header(default=None, alias="X-Guest-Id"),
):
    owner = owner_id(authorization, x_guest_id)
    with get_connection() as db:
        return exchange(db, owner, cmd)


class Hello(BaseModel):
    authorization: str | None = Field(None, max_length=4096)
    guest: str | None = Field(None, max_length=64)


@router.websocket("/ws/club")
async def websocket(socket: WebSocket):
    if not permitted_write(socket):
        await socket.close(code=1008)
        return
    await socket.accept()
    try:
        hello = Hello.model_validate(await asyncio.wait_for(socket.receive_json(), 5))
        marker = session_cookie_token.set(socket.cookies.get("mb_session"))
        try:
            owner = await asyncio.to_thread(owner_id, hello.authorization, hello.guest)
        finally:
            session_cookie_token.reset(marker)
        # Validate the seat before accepting further frames on this connection.
        cmd = Command.model_validate(await asyncio.wait_for(socket.receive_json(), 5))
        binding = cmd.room, cmd.ticket
        db = await asyncio.to_thread(get_connection)
        # A pooled connection may use a different backend on each transaction.
        db.prepare_threshold = None
        try:
            while True:
                if (cmd.room, cmd.ticket) != binding:
                    raise HTTPException(403, "Table changed")
                response = await asyncio.to_thread(exchange, db, owner, cmd)
                await socket.send_json(response)
                if response["phase"] == "end":
                    await socket.close()
                    return
                await asyncio.sleep(0.015)
                cmd = Command.model_validate(
                    await asyncio.wait_for(socket.receive_json(), 6)
                )
        finally:
            await asyncio.to_thread(db.close)
    except WebSocketDisconnect:
        return
    except HTTPException as error:
        await socket.close(code=4400 + error.status_code % 100)
    except (ValueError, ValidationError, TimeoutError):
        await socket.close(code=1008)
