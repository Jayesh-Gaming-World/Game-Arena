"""Hyper Puck online 1v1: live matchmaking queue and a server-authoritative match engine.

The physics mirror client/src/hyperpuck/game.ts (same table, radii, bounces, goal mouth and
first-to-7 rules) so both players see the same fair game. Queue and matches live in memory;
the process runs as one long-lived container both in Docker and on Vercel.
"""

from __future__ import annotations

import asyncio
import math
import secrets
import threading
import time
from dataclasses import dataclass, field
from typing import Any

from fastapi import APIRouter, HTTPException, WebSocket, WebSocketDisconnect
from pydantic import BaseModel, Field

TABLE_HALF_X = 2.0
TABLE_HALF_Z = 3.6
GOAL_HALF_X = 0.74
MALLET_RADIUS = 0.34
PUCK_RADIUS = 0.21
CORNER_CHAMFER = 0.38
MAX_PUCK_SPEED = 12.5
SMASH_SPEED = 8.6
WIN_GOALS = 7
PLAYER_SPEED = 22.0
MAX_TRANSFER = 5.0
WALL_BOUNCE = 0.9
MALLET_BOUNCE = 0.9
DRAG = 0.2
SUBSTEP = 1 / 600
POST_RADIUS = 0.03
KEY_SPEED = 5.5

TICK_HZ = 60
TICK = 1 / TICK_HZ
SNAPSHOT_EVERY = 2  # broadcast state at 30 Hz
QUEUE_STALE_SECONDS = 12.0  # a waiter not heard from for this long leaves the queue
MATCH_GRACE_SECONDS = 5.0  # disconnect grace before the opponent wins by forfeit
SOCKET_IDLE_SECONDS = 8.0  # an open socket silent this long counts as gone
MATCH_KEEP_SECONDS = 120.0
COUNTDOWN_SECONDS = 3.2  # "Match found" banner plus 3-2-1

router = APIRouter()


def _clamp(v: float, lo: float, hi: float) -> float:
    return lo if v < lo else hi if v > hi else v


@dataclass
class Body:
    x: float = 0.0
    z: float = 0.0
    vx: float = 0.0
    vz: float = 0.0

    def out(self) -> dict[str, float]:
        return {"x": round(self.x, 4), "z": round(self.z, 4), "vx": round(self.vx, 3), "vz": round(self.vz, 3)}


@dataclass
class Control:
    target: tuple[float, float] | None = None
    keys: tuple[float, float] = (0.0, 0.0)


def clamp_to_half(x: float, z: float, seat: int) -> tuple[float, float]:
    cx = _clamp(x, -TABLE_HALF_X + MALLET_RADIUS, TABLE_HALF_X - MALLET_RADIUS)
    if seat == 1:
        cz = _clamp(z, MALLET_RADIUS, TABLE_HALF_Z - MALLET_RADIUS)
    else:
        cz = _clamp(z, -TABLE_HALF_Z + MALLET_RADIUS, -MALLET_RADIUS)
    return cx, cz


def _approach(fx: float, fz: float, x: float, z: float, max_step: float) -> tuple[float, float]:
    dx = x - fx
    dz = z - fz
    d = math.hypot(dx, dz)
    if d <= max_step or d == 0:
        return x, z
    return fx + dx / d * max_step, fz + dz / d * max_step


class Match:
    """One online game. Seat 1 defends +z (bottom of the table), seat 2 defends -z."""

    def __init__(self, match_id: str, players: list["Player"], now: float) -> None:
        self.id = match_id
        self.players = players  # index 0 = seat 1, index 1 = seat 2
        self.phase = "countdown"  # countdown | play | goal | over
        self.timer = COUNTDOWN_SECONDS
        self.time = 0.0
        self.tick = 0
        self.puck = Body(0, 0.7)
        self.mallets = [Body(0, TABLE_HALF_Z - 0.8), Body(0, -TABLE_HALF_Z + 0.7)]
        self.controls = [Control(), Control()]
        self.goals = [0, 0]
        self.last_hitter: int | None = None
        self.banked = False
        self.smashed = False
        self.last_goal: int | None = None
        self.slow = 0.0
        self.winner: int | None = None
        self.reason: str | None = None
        self.events: list[dict[str, Any]] = []
        self.event_seq = 0
        self.created = now
        self.ended_at: float | None = None
        self.faceoff_puck_z = 0.7

    # ---- physics -------------------------------------------------------
    def _emit(self, event: dict[str, Any]) -> None:
        self.event_seq += 1
        event["id"] = self.event_seq
        self.events.append(event)

    def _faceoff(self, puck_z: float, seconds: float) -> None:
        self.phase = "countdown" if self.time == 0 else "faceoff"
        self.timer = seconds
        self.puck = Body(0, puck_z)
        self.mallets[1] = Body(0, -TABLE_HALF_Z + 0.7)
        self.mallets[0].vx = self.mallets[0].vz = 0
        self.last_hitter = None
        self.banked = self.smashed = False
        self.slow = 0.0

    def _collide_walls(self) -> None:
        p = self.puck

        def bounce(nx: float, nz: float, depth: float) -> None:
            p.x += nx * depth
            p.z += nz * depth
            into = p.vx * nx + p.vz * nz
            if into >= 0:
                return
            p.vx -= (1 + WALL_BOUNCE) * into * nx
            p.vz -= (1 + WALL_BOUNCE) * into * nz
            self.banked = True
            if -into > 0.6:
                self._emit({"type": "wall", "speed": round(-into, 3), "x": p.x - nx * PUCK_RADIUS, "z": p.z - nz * PUCK_RADIUS, "nx": nx, "nz": nz})

        max_x = TABLE_HALF_X - PUCK_RADIUS
        max_z = TABLE_HALF_Z - PUCK_RADIUS
        if p.x > max_x:
            bounce(-1, 0, p.x - max_x)
        if p.x < -max_x:
            bounce(1, 0, -max_x - p.x)
        in_mouth = abs(p.x) < GOAL_HALF_X
        if not in_mouth:
            if p.z > max_z:
                bounce(0, -1, p.z - max_z)
            if p.z < -max_z:
                bounce(0, 1, -max_z - p.z)
        elif abs(p.z) > max_z:
            for px in (-GOAL_HALF_X, GOAL_HALF_X):
                dx = p.x - px
                dz = p.z - math.copysign(1, p.z) * TABLE_HALF_Z
                d = math.hypot(dx, dz)
                minimum = PUCK_RADIUS + POST_RADIUS
                if 1e-6 < d < minimum:
                    bounce(dx / d, dz / d, minimum - d)
        limit = TABLE_HALF_X + TABLE_HALF_Z - CORNER_CHAMFER - PUCK_RADIUS * math.sqrt(2)
        over = abs(p.x) + abs(p.z) - limit
        if over > 0:
            bounce(-math.copysign(math.sqrt(0.5), p.x), -math.copysign(math.sqrt(0.5), p.z), over * math.sqrt(0.5))

    def _collide_mallet(self, mallet: Body, seat: int) -> None:
        p = self.puck
        dx = p.x - mallet.x
        dz = p.z - mallet.z
        d = math.hypot(dx, dz)
        minimum = MALLET_RADIUS + PUCK_RADIUS
        if d >= minimum:
            return
        if d < 1e-6:
            dx, dz, d = 0.0, (-1.0 if seat == 1 else 1.0), 1.0
        nx = dx / d
        nz = dz / d
        p.x = mallet.x + nx * minimum
        p.z = mallet.z + nz * minimum
        speed = math.hypot(mallet.vx, mallet.vz)
        scale = MAX_TRANSFER / speed if speed > MAX_TRANSFER else 1
        rel = (p.vx - mallet.vx * scale) * nx + (p.vz - mallet.vz * scale) * nz
        if rel >= 0:
            return
        p.vx -= (1 + MALLET_BOUNCE) * rel * nx
        p.vz -= (1 + MALLET_BOUNCE) * rel * nz
        out = math.hypot(p.vx, p.vz)
        if out > MAX_PUCK_SPEED:
            p.vx *= MAX_PUCK_SPEED / out
            p.vz *= MAX_PUCK_SPEED / out
            out = MAX_PUCK_SPEED
        smash = out >= SMASH_SPEED
        self.last_hitter = seat
        self.banked = False
        self.smashed = smash
        if -rel > 0.5:
            self._emit({"type": "hit", "by": seat, "speed": round(out, 3), "x": p.x - nx * PUCK_RADIUS, "z": p.z - nz * PUCK_RADIUS, "smash": smash})

    def _unpin(self, mallet: Body) -> bool:
        p = self.puck
        dx = mallet.x - p.x
        dz = mallet.z - p.z
        d = math.hypot(dx, dz)
        minimum = MALLET_RADIUS + PUCK_RADIUS
        if d >= minimum - 1e-4 or d < 1e-6:
            return False
        mallet.x = p.x + dx / d * minimum
        mallet.z = p.z + dz / d * minimum
        return True

    def _score_goal(self, by: int) -> None:
        self.goals[by - 1] += 1
        self.last_goal = by
        self.phase = "goal"
        self.timer = 1.7
        self.puck.vx = self.puck.vz = 0
        self._emit({"type": "goal", "by": by, "bank": self.last_hitter == by and self.banked, "smash": self.last_hitter == by and self.smashed})

    def _move_mallet(self, index: int, dt: float) -> tuple[tuple[float, float], tuple[float, float]]:
        mallet = self.mallets[index]
        control = self.controls[index]
        gx, gz = mallet.x, mallet.z
        kx, kz = control.keys
        if kx or kz:
            n = math.hypot(kx, kz) or 1
            gx += kx / n * KEY_SPEED * dt
            gz += kz / n * KEY_SPEED * dt
        elif control.target is not None:
            gx, gz = control.target
        wx, wz = clamp_to_half(gx, gz, index + 1)
        ex, ez = _approach(mallet.x, mallet.z, wx, wz, PLAYER_SPEED * dt)
        start = (mallet.x, mallet.z)
        mallet.vx = (ex - start[0]) / dt
        mallet.vz = (ez - start[1]) / dt
        return start, (ex, ez)

    def step(self, dt: float) -> None:
        if self.phase == "over" or dt <= 0:
            return
        dt = min(dt, 1 / 20)
        self.time += dt
        self.tick += 1
        moves = [self._move_mallet(0, dt), self._move_mallet(1, dt)]

        if self.phase != "play":
            for i in range(2):
                self.mallets[i].x, self.mallets[i].z = moves[i][1]
            before = math.ceil(self.timer / 0.8)
            self.timer -= dt
            if self.phase in ("countdown", "faceoff"):
                after = math.ceil(self.timer / 0.8)
                if after != before and after > 0:
                    self._emit({"type": "count", "n": after})
                for i in range(2):
                    m = self.mallets[i]
                    dx = m.x - self.puck.x
                    dz = m.z - self.puck.z
                    d = math.hypot(dx, dz)
                    minimum = MALLET_RADIUS + PUCK_RADIUS
                    if d < minimum:
                        m.x = self.puck.x + (dx / d if d > 1e-6 else 0) * minimum
                        m.z = self.puck.z + (dz / d if d > 1e-6 else (1 if i == 0 else -1)) * minimum
                if self.timer <= 0:
                    self.phase = "play"
                    self._emit({"type": "faceoff"})
            elif self.timer <= 0:
                if max(self.goals) >= WIN_GOALS:
                    self.finish(1 if self.goals[0] > self.goals[1] else 2, "score")
                else:
                    self._faceoff(-0.7 if self.last_goal == 1 else 0.7, 1.6)
            return

        puck = self.puck
        steps = max(1, math.ceil(dt / SUBSTEP))
        h = dt / steps
        starts = [moves[0][0], moves[1][0]]
        ends = [moves[0][1], moves[1][1]]
        for i in range(1, steps + 1):
            t = i / steps
            for k in range(2):
                self.mallets[k].x = starts[k][0] + (ends[k][0] - starts[k][0]) * t
                self.mallets[k].z = starts[k][1] + (ends[k][1] - starts[k][1]) * t
            drag = math.exp(-DRAG * h)
            puck.vx *= drag
            puck.vz *= drag
            puck.x += puck.vx * h
            puck.z += puck.vz * h
            self._collide_mallet(self.mallets[0], 1)
            self._collide_mallet(self.mallets[1], 2)
            self._collide_walls()
            for k in range(2):
                if self._unpin(self.mallets[k]):
                    starts[k] = ends[k] = (self.mallets[k].x, self.mallets[k].z)
                    self.mallets[k].vx = self.mallets[k].vz = 0
            if abs(puck.z) > TABLE_HALF_Z + PUCK_RADIUS * 0.4:
                # Puck past -z went into seat 2's goal: seat 1 scores.
                self._score_goal(1 if puck.z < 0 else 2)
                break

        heard: set[str] = set()
        kept = []
        for event in self.events:
            if event["type"] in ("hit", "wall"):
                key = f"hit{event['by']}" if event["type"] == "hit" else f"wall{event['nx']},{event['nz']}"
                if key in heard:
                    continue
                heard.add(key)
            kept.append(event)
        self.events = kept

        if self.phase == "play":
            speed = math.hypot(puck.vx, puck.vz)
            corner = abs(puck.x) > TABLE_HALF_X - 0.55 and abs(puck.z) > TABLE_HALF_Z - 0.55
            parked = abs(puck.z) > MALLET_RADIUS
            self.slow = self.slow + dt if speed < 0.7 and (corner or parked) else 0.0
            if self.slow > (0.9 if corner else 3):
                d = math.hypot(puck.x, puck.z) or 1
                puck.vx = -puck.x / d * 2.6
                puck.vz = -puck.z / d * 2.6
                self.slow = 0.0

    def finish(self, winner: int | None, reason: str) -> None:
        if self.phase == "over":
            return
        self.phase = "over"
        self.winner = winner
        self.reason = reason
        self.ended_at = time.monotonic()
        self._emit({"type": "end", "winner": winner, "reason": reason})

    def snapshot(self, seat: int) -> dict[str, Any]:
        me = self.players[seat - 1]
        other = self.players[2 - seat]
        now = time.monotonic()
        return {
            "type": "state",
            "match_id": self.id,
            "seat": seat,
            "tick": self.tick,
            "phase": self.phase,
            "timer": round(max(0.0, self.timer), 3),
            "puck": self.puck.out(),
            "mallets": [self.mallets[0].out(), self.mallets[1].out()],
            "goals": list(self.goals),
            "you": me.name,
            "opponent": other.name,
            "opponent_connected": other.present(now),
            "winner": self.winner,
            "reason": self.reason,
            "left": [p.left for p in self.players],
            "events": list(self.events[-24:]),
            "event_seq": self.event_seq,
        }


@dataclass
class Player:
    player_id: str
    name: str
    token: str
    joined_at: float
    seen_at: float
    match_id: str | None = None
    seat: int = 0
    sockets: int = 0
    disconnected_at: float | None = None
    left: bool = False
    outbox: list[dict[str, Any]] = field(default_factory=list)

    def present(self, now: float) -> bool:
        if self.left:
            return False
        # An open socket counts unless it stopped answering pings.
        if self.sockets > 0 and now - self.seen_at < SOCKET_IDLE_SECONDS:
            return True
        return self.sockets == 0 and now - self.seen_at < MATCH_GRACE_SECONDS


def clean_name(name: Any) -> str:
    text = " ".join(str(name or "").split())[:24]
    return text or "Guest"


def clean_id(value: Any) -> str:
    text = str(value or "").strip()
    if not (4 <= len(text) <= 80) or not all(c.isalnum() or c in "-_" for c in text):
        raise HTTPException(status_code=422, detail="Invalid player id")
    return text


class Hub:
    def __init__(self) -> None:
        self.lock = threading.RLock()
        self.queue: list[Player] = []
        self.players: dict[str, Player] = {}
        self.matches: dict[str, Match] = {}
        self.loop_task: asyncio.Task | None = None

    # ---- queue ---------------------------------------------------------
    def _sweep(self, now: float) -> None:
        alive = []
        for p in self.queue:
            if p.sockets > 0 or now - p.seen_at < QUEUE_STALE_SECONDS:
                alive.append(p)
            else:
                self.players.pop(p.player_id, None)
        self.queue = alive
        for mid, match in list(self.matches.items()):
            if match.phase != "over":
                gone = [not p.present(now) for p in match.players]
                if all(gone):
                    match.finish(None, "disconnect")
                elif any(gone):
                    i = gone.index(True)
                    match.finish(match.players[1 - i].seat, "disconnect")
            elif match.ended_at is not None and now - match.ended_at > MATCH_KEEP_SECONDS:
                for p in match.players:
                    if self.players.get(p.player_id) is p:
                        self.players.pop(p.player_id, None)
                self.matches.pop(mid, None)

    def _pair(self, now: float) -> None:
        while len(self.queue) >= 2:
            a = self.queue.pop(0)
            b = self.queue.pop(0)
            match = Match(secrets.token_urlsafe(9), [a, b], now)
            a.seat, b.seat = 1, 2
            a.match_id = b.match_id = match.id
            self.matches[match.id] = match

    def _status(self, p: Player, now: float) -> dict[str, Any]:
        if p.match_id and p.match_id in self.matches:
            match = self.matches[p.match_id]
            return {
                "status": "matched" if match.phase != "over" else "ended",
                "player_id": p.player_id,
                "token": p.token,
                "match_id": match.id,
                "seat": p.seat,
                "state": match.snapshot(p.seat),
            }
        if p in self.queue:
            return {
                "status": "queued",
                "player_id": p.player_id,
                "token": p.token,
                "position": self.queue.index(p) + 1,
                "waiting": len(self.queue),
                "elapsed": round(now - p.joined_at, 1),
            }
        return {"status": "idle", "player_id": p.player_id}

    def join(self, player_id: str, name: str) -> dict[str, Any]:
        now = time.monotonic()
        with self.lock:
            self._sweep(now)
            p = self.players.get(player_id)
            if p is not None:
                # Duplicate join: keep the existing queue slot or match.
                if p in self.queue or (p.match_id in self.matches and self.matches[p.match_id].phase != "over"):
                    p.seen_at = now
                    p.name = clean_name(name) if name else p.name
                    self._pair(now)
                    return self._status(p, now)
                self.players.pop(player_id, None)
            p = Player(player_id, clean_name(name), secrets.token_urlsafe(12), now, now)
            self.players[player_id] = p
            self.queue.append(p)
            self._pair(now)
            return self._status(p, now)

    def _auth(self, player_id: str, token: str | None) -> Player:
        p = self.players.get(player_id)
        if p is None or not token or not secrets.compare_digest(p.token, token):
            raise HTTPException(status_code=403, detail="Unknown player or bad token")
        return p

    def poll(self, player_id: str, token: str | None) -> dict[str, Any]:
        now = time.monotonic()
        with self.lock:
            p = self._auth(player_id, token)
            p.seen_at = now
            if p.disconnected_at is not None and p.sockets == 0:
                p.disconnected_at = None
            self._sweep(now)
            self._pair(now)
            if self.players.get(player_id) is not p:
                return {"status": "idle", "player_id": player_id}
            return self._status(p, now)

    def cancel(self, player_id: str, token: str | None) -> dict[str, Any]:
        now = time.monotonic()
        with self.lock:
            p = self._auth(player_id, token)
            if p in self.queue:
                self.queue.remove(p)
                self.players.pop(player_id, None)
                return {"status": "idle", "player_id": player_id}
            return self._status(p, now)

    def _match_player(self, match_id: str, player_id: str, token: str | None) -> tuple[Match, Player]:
        p = self._auth(player_id, token)
        match = self.matches.get(match_id)
        if match is None or p.match_id != match_id:
            raise HTTPException(status_code=404, detail="Match not found")
        return match, p

    def input(self, match_id: str, player_id: str, token: str | None, target: Any, keys: Any) -> dict[str, Any]:
        now = time.monotonic()
        with self.lock:
            match, p = self._match_player(match_id, player_id, token)
            p.seen_at = now
            control = match.controls[p.seat - 1]
            if isinstance(target, dict):
                try:
                    x = float(target.get("x"))
                    z = float(target.get("z"))
                    if math.isfinite(x) and math.isfinite(z):
                        control.target = (_clamp(x, -10, 10), _clamp(z, -10, 10))
                except (TypeError, ValueError):
                    pass
            if isinstance(keys, dict):
                try:
                    control.keys = (_clamp(float(keys.get("x", 0)), -1, 1), _clamp(float(keys.get("z", 0)), -1, 1))
                except (TypeError, ValueError):
                    pass
            return match.snapshot(p.seat)

    def state(self, match_id: str, player_id: str, token: str | None) -> dict[str, Any]:
        now = time.monotonic()
        with self.lock:
            match, p = self._match_player(match_id, player_id, token)
            p.seen_at = now
            if p.sockets == 0:
                p.disconnected_at = None
            self._sweep(now)
            return match.snapshot(p.seat)

    def leave(self, match_id: str, player_id: str, token: str | None) -> dict[str, Any]:
        with self.lock:
            match, p = self._match_player(match_id, player_id, token)
            self._leave_match(match, p)
            snap = match.snapshot(p.seat)
            if self.players.get(player_id) is p:
                self.players.pop(player_id, None)
            return snap

    def _leave_match(self, match: Match, p: Player) -> None:
        p.left = True
        if match.phase != "over":
            other = match.players[2 - p.seat]
            match.finish(other.seat, "forfeit")

    def disconnect_socket(self, player_id: str, token: str) -> None:
        now = time.monotonic()
        with self.lock:
            p = self.players.get(player_id)
            if p is None or p.token != token:
                return
            p.sockets = max(0, p.sockets - 1)
            p.seen_at = now
            if p.sockets == 0 and p.match_id:
                p.disconnected_at = now

    def advance(self, dt: float) -> None:
        with self.lock:
            now = time.monotonic()
            self._sweep(now)
            self._pair(now)
            for match in self.matches.values():
                before = match.event_seq
                match.step(dt)
                del before

    def stats(self) -> dict[str, Any]:
        with self.lock:
            self._sweep(time.monotonic())
            return {"waiting": len(self.queue), "matches": sum(1 for m in self.matches.values() if m.phase != "over"), "tick_hz": TICK_HZ}


hub = Hub()


async def _run_loop() -> None:
    last = time.monotonic()
    while True:
        await asyncio.sleep(TICK)
        now = time.monotonic()
        dt = min(now - last, 0.1)
        last = now
        # Catch up in fixed steps so physics stays stable under scheduling jitter.
        while dt > 0:
            h = min(TICK, dt)
            hub.advance(h)
            dt -= h


def ensure_loop() -> None:
    try:
        loop = asyncio.get_running_loop()
    except RuntimeError:
        return
    if hub.loop_task is None or hub.loop_task.done():
        hub.loop_task = loop.create_task(_run_loop())


class QueueIn(BaseModel):
    player_id: str = Field(min_length=4, max_length=80)
    name: str = Field(default="Guest", max_length=60)


class PlayerAuth(BaseModel):
    player_id: str = Field(min_length=4, max_length=80)
    token: str = Field(min_length=4, max_length=80)


class InputIn(PlayerAuth):
    target: dict[str, float] | None = None
    keys: dict[str, float] | None = None
    seq: int | None = None


@router.get("/api/hyper-puck/online")
async def online_status() -> dict[str, Any]:
    ensure_loop()
    return hub.stats()


@router.post("/api/hyper-puck/queue")
async def http_queue(payload: QueueIn) -> dict[str, Any]:
    ensure_loop()
    return hub.join(clean_id(payload.player_id), payload.name)


@router.post("/api/hyper-puck/queue/status")
async def http_queue_status(payload: PlayerAuth) -> dict[str, Any]:
    ensure_loop()
    return hub.poll(clean_id(payload.player_id), payload.token)


@router.post("/api/hyper-puck/queue/cancel")
async def http_queue_cancel(payload: PlayerAuth) -> dict[str, Any]:
    return hub.cancel(clean_id(payload.player_id), payload.token)


@router.post("/api/hyper-puck/match/{match_id}/input")
async def http_input(match_id: str, payload: InputIn) -> dict[str, Any]:
    ensure_loop()
    return hub.input(match_id, clean_id(payload.player_id), payload.token, payload.target, payload.keys)


@router.post("/api/hyper-puck/match/{match_id}/state")
async def http_state(match_id: str, payload: PlayerAuth) -> dict[str, Any]:
    ensure_loop()
    return hub.state(match_id, clean_id(payload.player_id), payload.token)


@router.post("/api/hyper-puck/match/{match_id}/leave")
async def http_leave(match_id: str, payload: PlayerAuth) -> dict[str, Any]:
    return hub.leave(match_id, clean_id(payload.player_id), payload.token)


def _origin_ok(ws: WebSocket) -> bool:
    origin = ws.headers.get("origin")
    if not origin:
        return True
    host = ws.headers.get("host", "").lower()
    return origin.split("://", 1)[-1].lower() == host


@router.websocket("/ws/hyper-puck")
async def ws_hyper_puck(ws: WebSocket) -> None:
    if not _origin_ok(ws):
        await ws.close(code=4403)
        return
    await ws.accept()
    ensure_loop()
    player_id: str | None = None
    token: str | None = None
    last_sent = ""
    try:
        while True:
            try:
                message = await asyncio.wait_for(ws.receive_json(), timeout=1 / 30)
            except asyncio.TimeoutError:
                message = None
            except (ValueError, KeyError):
                message = None
            if isinstance(message, dict):
                kind = message.get("type")
                try:
                    if kind == "queue":
                        pid = clean_id(message.get("player_id"))
                        if player_id and token and player_id != pid:
                            hub.disconnect_socket(player_id, token)
                        result = hub.join(pid, message.get("name"))
                        player_id, token = pid, result.get("token")
                        with hub.lock:
                            p = hub.players.get(pid)
                            if p is not None and token:
                                p.sockets += 1
                                p.disconnected_at = None
                        await ws.send_json(result)
                        last_sent = ""
                        continue
                    if kind == "ping":
                        await ws.send_json({"type": "pong", "t": message.get("t")})
                        if player_id and token:
                            hub.poll(player_id, token)
                        continue
                    if not player_id or not token:
                        await ws.send_json({"type": "error", "detail": "Join the queue first"})
                        continue
                    if kind == "cancel":
                        await ws.send_json(hub.cancel(player_id, token))
                    elif kind == "input":
                        mid = str(message.get("match_id") or "")
                        hub.input(mid, player_id, token, message.get("target"), message.get("keys"))
                    elif kind == "leave":
                        mid = str(message.get("match_id") or "")
                        snap = hub.leave(mid, player_id, token)
                        await ws.send_json(snap)
                        player_id = token = None
                    elif kind == "resume":
                        hub.poll(player_id, token)
                except HTTPException as exc:
                    await ws.send_json({"type": "error", "detail": exc.detail, "status": exc.status_code})
            if player_id and token:
                try:
                    status = hub.poll(player_id, token)
                except HTTPException:
                    status = {"status": "idle", "player_id": player_id}
                if status.get("status") in ("matched", "ended"):
                    status = status["state"]
                key = repr(status) if status.get("type") != "state" else f"{status['tick']}|{status['phase']}|{status['event_seq']}|{status['opponent_connected']}"
                if key != last_sent:
                    last_sent = key
                    await ws.send_json(status)
    except (WebSocketDisconnect, RuntimeError):
        pass
    finally:
        if player_id and token:
            hub.disconnect_socket(player_id, token)

