"""Hyper Puck online 1v1: live matchmaking queue and a server-authoritative match engine.

The physics mirror client/src/hyperpuck/game.ts (same table, radii, bounces, goal mouth and
first-to-7 rules) so both players see the same fair game. Queue, matches and reward claims are stored in Postgres (hyper_puck_store) so every
worker shares them and a restart or redeploy loses nothing.
"""

from __future__ import annotations

import asyncio
import logging
import math
import secrets
import threading
import time
import unicodedata
from dataclasses import dataclass, field
from contextlib import contextmanager, suppress
from functools import partial
from typing import Any, Callable, Iterator, Literal

import psycopg
from psycopg.types.json import Jsonb

from app.game_control import GameSuspended, game_available, init_game_control
from app.hyper_puck_store import decode_json, store

from fastapi import APIRouter, HTTPException, WebSocket, WebSocketDisconnect
from pydantic import BaseModel, Field, model_validator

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
MATCH_GRACE_SECONDS = 15.0  # reconnect grace before the opponent wins by forfeit
SOCKET_IDLE_SECONDS = 8.0  # an open socket silent this long counts as gone
RECONNECT_NOTICE_SECONDS = 3.0  # silent this long: tell the opponent, well before any forfeit
MATCH_KEEP_SECONDS = 120.0
COUNTDOWN_SECONDS = 3.2  # "Match found" banner plus 3-2-1
LEASE_SECONDS = 2.0  # a match owner that stops renewing its lease is replaced
WORKER_ALIVE_SECONDS = 5.0  # no worker heartbeat for this long means the service was down
RESTART_GAP_SECONDS = 3.0  # a checkpoint older than this on takeover means an outage
RESTART_GRACE_SECONDS = 15.0  # reconnect window after a restart before disconnect rules apply
CHECKPOINT_SECONDS = 0.5  # owned matches are checkpointed to Postgres this often, not every tick
PERSIST_INTERVAL = 0.05  # background persistence thread wake-up interval
INPUT_FORWARD_SECONDS = 0.05  # newest forwarded input reaches the owning worker within this
REJECT_CACHE_SECONDS = 2.0  # repeated 403/404 lookups are answered from memory this long
GAME_STATUS_TTL = 2.0  # At most this long without a fresh availability check across workers.

router = APIRouter()
logger = logging.getLogger(__name__)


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


def _apply_controls(control: Control, target: Any, keys: Any) -> None:
    """Keep the last valid control vector when a transport sends invalid input."""
    if isinstance(target, dict):
        try:
            x, z = float(target.get("x")), float(target.get("z"))
            if math.isfinite(x) and math.isfinite(z):
                control.target = (_clamp(x, -10, 10), _clamp(z, -10, 10))
        except (TypeError, ValueError, OverflowError):
            pass
    if isinstance(keys, dict):
        try:
            x, z = float(keys.get("x", 0)), float(keys.get("z", 0))
            if math.isfinite(x) and math.isfinite(z):
                control.keys = (_clamp(x, -1, 1), _clamp(z, -1, 1))
        except (TypeError, ValueError, OverflowError):
            pass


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
        self.pause_state: dict[str, Any] | None = None
        self.pause_version = 0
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
        self.rev: int | None = None
        self.changed = True
        self.sim_at = now
        self.restart_grace_until = 0.0
        self.owner_worker: str | None = None
        self.owner_lease_until = 0.0
        self.input_seq = [0, 0]
        self.saved_status = "active"
        # (rev, state) of a save whose commit failed: it may still have reached Postgres.
        self.unconfirmed: tuple[int, dict[str, Any]] | None = None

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

    def set_pause(self, pause_state: dict[str, Any] | None, version: int, now: float) -> None:
        if version <= self.pause_version:
            return
        if bool(self.pause_state) != bool(pause_state):
            # Do not apply held steering or wall-clock catch-up from before the transition.
            self.controls = [Control(), Control()]
            self.sim_at = now
        self.pause_state = pause_state
        self.pause_version = version

    def step(self, dt: float) -> None:
        if self.phase == "over" or self.pause_state or dt <= 0:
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
        events_before = self.event_seq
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

        # One clack per mallet/wall per tick, however many sub-steps touched. Only events from
        # this tick are deduplicated: earlier hits stay in the list so clients still receive
        # every later hit (and its power-smash flag).
        heard: set[str] = set()
        kept = []
        for event in self.events:
            if event["type"] in ("hit", "wall") and int(event.get("id", 0)) > events_before:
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
        self.ended_at = time.time()
        self._emit({"type": "end", "winner": winner, "reason": reason})

    def snapshot(self, seat: int) -> dict[str, Any]:
        me = self.players[seat - 1]
        other = self.players[2 - seat]
        now = time.time()
        return {
            "type": "state",
            "match_id": self.id,
            "seat": seat,
            "tick": self.tick,
            "phase": self.phase,
            "timer": round(max(0.0, self.timer), 3),
            "pause_state": self.pause_state if self.phase != "over" else None,
            "pause_version": self.pause_version,
            "puck": self.puck.out(),
            "mallets": [self.mallets[0].out(), self.mallets[1].out()],
            "goals": list(self.goals),
            "you": me.name,
            "opponent": other.name,
            "opponent_connected": other.connected(now),
            "winner": self.winner,
            "reason": self.reason,
            "left": [p.left for p in self.players],
            "events": list(self.events[-24:]),
            "event_seq": self.event_seq,
            "match_status": _db_status(self, now),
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
    rev: int | None = None
    db_status: str = "waiting"
    outbox: list[dict[str, Any]] = field(default_factory=list)

    def connected(self, now: float) -> bool:
        """Heard from just now. Drives the "reconnecting" notice; never decides a forfeit."""
        return not self.left and now - self.seen_at < RECONNECT_NOTICE_SECONDS

    def present(self, now: float) -> bool:
        if self.left:
            return False
        # An open socket counts unless it stopped answering pings.
        if self.sockets > 0 and now - self.seen_at < SOCKET_IDLE_SECONDS:
            return True
        return self.sockets == 0 and now - self.seen_at < MATCH_GRACE_SECONDS


def clean_name(name: Any) -> str:
    # Control characters and unpaired surrogates are not text. Everything else stays,
    # including the invisible joiners inside emoji.
    text = "".join(" " if unicodedata.category(c) in ("Cc", "Cs") else c for c in str(name or ""))
    text = " ".join(text.split())[:24]
    return text or "Guest"


def clean_id(value: Any) -> str:
    text = str(value or "").strip()
    if not (4 <= len(text) <= 80) or not all(c.isalnum() or c in "-_" for c in text):
        raise HTTPException(status_code=422, detail="Invalid player id")
    return text



def _body_dump(b: Body) -> list[float]:
    return [b.x, b.z, b.vx, b.vz]


def _body_load(v: Any) -> Body:
    return Body(float(v[0]), float(v[1]), float(v[2]), float(v[3]))


def _dump_state(m: Match) -> dict[str, Any]:
    return {
        "phase": m.phase,
        "timer": m.timer,
        "time": m.time,
        "tick": m.tick,
        "puck": _body_dump(m.puck),
        "mallets": [_body_dump(b) for b in m.mallets],
        "controls": [
            {"target": list(c.target) if c.target is not None else None, "keys": list(c.keys)} for c in m.controls
        ],
        "goals": list(m.goals),
        "last_hitter": m.last_hitter,
        "banked": m.banked,
        "smashed": m.smashed,
        "last_goal": m.last_goal,
        "slow": m.slow,
        "winner": m.winner,
        "reason": m.reason,
        "events": list(m.events[-24:]),
        "event_seq": m.event_seq,
        "ended_at": m.ended_at,
        "faceoff_puck_z": m.faceoff_puck_z,
    }


def _restore_state(m: Match, s: dict[str, Any]) -> None:
    m.phase = str(s["phase"])
    m.timer = float(s["timer"])
    m.time = float(s["time"])
    m.tick = int(s["tick"])
    m.puck = _body_load(s["puck"])
    m.mallets = [_body_load(b) for b in s["mallets"]]
    controls = []
    for c in s["controls"]:
        target = c.get("target")
        controls.append(Control(tuple(target) if target is not None else None, tuple(c.get("keys") or (0.0, 0.0))))
    m.controls = controls
    m.goals = [int(g) for g in s["goals"]]
    m.last_hitter = s.get("last_hitter")
    m.banked = bool(s.get("banked"))
    m.smashed = bool(s.get("smashed"))
    m.last_goal = s.get("last_goal")
    m.slow = float(s.get("slow") or 0.0)
    m.winner = s.get("winner")
    m.reason = s.get("reason")
    m.events = list(s.get("events") or [])
    m.event_seq = int(s.get("event_seq") or 0)
    m.ended_at = s.get("ended_at")
    m.faceoff_puck_z = float(s.get("faceoff_puck_z") or 0.7)


def _db_status(m: Match, now: float) -> str:
    if m.phase != "over":
        if m.restart_grace_until > now or any(not p.present(now) for p in m.players):
            return "reconnecting"
        return "active"
    if m.reason in ("canceled_restart", "canceled_suspension"):
        return m.reason
    if m.reason in ("forfeit", "disconnect"):
        return "forfeited"
    return "finished"


def _outcome(m: Match, seat: int) -> str:
    if m.reason in ("canceled_restart", "canceled_suspension"):
        return "none"
    if m.winner is None:
        return "draw"
    return "win" if m.winner == seat else "loss"


@dataclass
class Checkpoint:
    """Everything one database cycle writes, copied under hub.lock so the SQL runs without it."""

    inputs: dict[tuple[str, int], tuple[dict[str, Any], int]]
    dirty_players: set[str]
    deleted_players: set[str]
    deleted_matches: set[str]
    saved_sig: dict[str, tuple[Any, ...]]
    saved_players: dict[str, tuple[Any, ...]]
    player_records: list[tuple[Player, dict[str, Any]]] = field(default_factory=list)
    heartbeats: list[tuple[Player, float]] = field(default_factory=list)
    gone_players: list[str] = field(default_factory=list)
    match_records: list[tuple[Match, int | None, dict[str, Any], list[tuple[str, str]]]] = field(default_factory=list)
    owned: list[tuple[Match, dict[str, Any]]] = field(default_factory=list)
    # Filled in by the SQL and applied to memory only once the transaction has committed.
    input_seqs: dict[str, list[int]] = field(default_factory=dict)
    player_revs: dict[str, int] = field(default_factory=dict)
    match_revs: dict[str, int] = field(default_factory=dict)
    # Rows Postgres refused. Everything else in the Checkpoint is still saved.
    rejected: list[Any] = field(default_factory=list)
    error: Exception | None = None


class Hub:
    """Matchmaking and matches for one worker.

    In-memory objects are a working cache of the Postgres rows (see hyper_puck_store). Every
    public operation runs in one advisory-locked transaction: pull rows other workers changed,
    apply the operation, simulate owned matches, then write this worker's changes back.

    Locking. store.mutex (always taken first) serializes database cycles in this process and the
    advisory lock serializes them across workers. hub.lock guards the objects in memory and is
    never held during SQL, because the 60 Hz loop needs it on every tick. A cycle therefore
    reads rows, takes hub.lock to merge them, change state and copy a Checkpoint, releases it to
    write, commits, then takes it again to record the result. Rules that keep this correct:

    - Only a cycle adds players, pairs them, changes a pause, a rev or an input sequence. Ticks,
      polls and inputs served from memory may step, finish or sweep a match at any point.
    - store.mutex is held until the result is recorded, so a later cycle never mistakes this
      worker's own save for a newer remote one.
    - Dirty marks move into the Checkpoint when it is copied. Marks set during the SQL belong to
      the next cycle, and a failed cycle puts its own marks back.
    - A newer remote rev replaces local state; an equal rev keeps it.
    """

    def __init__(self, worker_id: str | None = None) -> None:
        self.lock = threading.RLock()
        self.queue: list[Player] = []
        self.players: dict[str, Player] = {}
        self.matches: dict[str, Match] = {}
        self.loop_task: asyncio.Task | None = None
        self.worker_id = worker_id or secrets.token_hex(8)
        self.boot_id = secrets.token_hex(6)
        self.started = False
        self.deleted_players: set[str] = set()
        self.deleted_matches: set[str] = set()
        self.dirty_players: set[str] = set()
        # Newest mallet input per (match, seat) that still has to reach Postgres for a match
        # owned by another worker. Locally owned matches never queue database input writes.
        self.pending_inputs: dict[tuple[str, int], tuple[dict[str, Any], int]] = {}
        # Recent 403/404 answers, so a client hammering a dead match is rejected from memory
        # instead of taking the database advisory lock on every retry.
        self.reject_cache: dict[tuple[str, str, str], tuple[float, int, str]] = {}
        self.defer_db = False  # True while the background persistence thread owns DB syncing
        self.persist_thread: threading.Thread | None = None
        self.persist_stop = threading.Event()
        self.persist_wake = threading.Event()
        self.last_worker_heartbeat = 0.0
        # Throttled checkpointing: the 60 Hz loop simulates in memory and only talks to
        # Postgres on meaningful events or every CHECKPOINT_SECONDS.
        self.sim_accum = 0.0
        self.last_db_sync = 0.0
        self.last_db_sync_sim = 0.0
        self.game_status = (False, 0.0)
        self.saved_sig: dict[str, tuple[Any, ...]] = {}
        self.saved_players: dict[str, tuple[Any, ...]] = {}

    # ---- persistence ---------------------------------------------------
    def startup(self) -> None:
        """Register this worker and recover state left behind by a restart."""
        with store.tx() as conn:
            now = time.time()
            status = self._read_game_status(conn)
            previous = store.newest_other_heartbeat(conn, self.worker_id)
            store.register_worker(conn, self.worker_id, self.boot_id, now)
            outage = previous is None or now - previous > WORKER_ALIVE_SECONDS
            if outage:
                # No worker was serving recently: the service restarted. Nobody loses their
                # queue slot or match because the server was down.
                store.refresh_waiting_heartbeats(conn, now)
                for row in store.matches(conn):
                    if row["status"] in ("active", "reconnecting"):
                        conn.execute(
                            """
                            UPDATE hyper_puck_matches SET status = 'reconnecting', restart_grace_until = %s,
                                host_last_seen_at = %s, guest_last_seen_at = %s, owner_lease_until = 0,
                                sim_at = %s, rev = rev + 1
                            WHERE match_id = %s
                            """,
                            (now + RESTART_GRACE_SECONDS, now, now, now, row["match_id"]),
                        )
            rows = self._read_rows(conn)
            with self.lock:
                self.game_status = status
                self._pull(rows, now)
                self.started = True
                self.last_worker_heartbeat = now
                if self not in _LOCAL_HUBS:
                    _LOCAL_HUBS.append(self)
                self.last_db_sync = now
                self.last_db_sync_sim = self.sim_accum

    def shutdown(self) -> None:
        """Graceful stop: release leases so another worker resumes at once.

        The one place that keeps hub.lock during SQL: nothing may move after the final save.
        """
        self.stop_persistence()
        try:
            with store.tx() as conn, self.lock:
                if not self.started:
                    return
                try:
                    now = time.time()
                    self.game_status = self._read_game_status(conn)
                    if not self.game_status[0]:
                        self._cancel_suspended_matches(now)
                    self._write(conn, self._checkpoint(now))
                    store.forget_worker(conn, self.worker_id)
                except Exception:  # noqa: BLE001 - shutdown must not fail the process
                    pass
                self.started = False
                if self in _LOCAL_HUBS:
                    _LOCAL_HUBS.remove(self)
        except Exception:  # noqa: BLE001 - shutdown must not fail the process
            with self.lock:
                self.started = False
                if self in _LOCAL_HUBS:
                    _LOCAL_HUBS.remove(self)

    def _ensure_started(self) -> None:
        if not self.started:
            self.startup()

    @staticmethod
    def _read_game_status(conn: psycopg.Connection) -> tuple[bool, float]:
        # The row stays share-locked until this transaction ends, so a suspension commits, and
        # invalidates game_status, only after the caller has stored this answer.
        return game_available(conn, "hyper_puck"), time.monotonic() + GAME_STATUS_TTL

    def _can_play_from_memory(self) -> bool:
        available, until = self.game_status
        if until <= time.monotonic():
            return False
        if not available:
            raise GameSuspended()
        return True

    def _cancel_suspended_matches(self, now: float) -> None:
        self.pending_inputs.clear()
        self.queue.clear()
        for match in self.matches.values():
            if match.phase == "over" or not self._owns(match, now):
                continue
            match.owner_worker = self.worker_id
            match.owner_lease_until = now + LEASE_SECONDS
            match.finish(None, "canceled_suspension")
            match.changed = True

    @staticmethod
    def _read_rows(conn: psycopg.Connection) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
        return store.players(conn), store.matches(conn)

    def _pull(self, stored: tuple[list[dict[str, Any]], list[dict[str, Any]]], now: float) -> None:
        """Merge rows read earlier in this transaction. Ticks may have run since that read."""
        rows, match_rows = stored
        seen_ids = set()
        for row in rows:
            pid = row["player_id"]
            seen_ids.add(pid)
            local = self.players.get(pid)
            if local is None:
                if pid in self.deleted_players:
                    continue
                p = Player(pid, row["display_name"], row["token"], float(row["joined_at"]), float(row["last_heartbeat_at"]))
                p.rev = int(row["rev"])
                self.players[pid] = p
                local = p
            elif int(row["rev"]) != local.rev:
                local.name = row["display_name"]
                local.token = row["token"]
                local.joined_at = float(row["joined_at"])
                local.seen_at = max(local.seen_at, float(row["last_heartbeat_at"]))
                local.rev = int(row["rev"])
            local.left = bool(row["left_match"])
            local.match_id = row["matched_match_id"] if row["status"] in ("matched", "ended") else None
            local.seat = int(row["seat"] or 0)
            local.db_status = row["status"]
        for pid, p in list(self.players.items()):
            if pid not in seen_ids and p.rev is not None and pid not in self.deleted_players:
                # Removed by another worker (cancel, stale sweep or cleanup).
                self.players.pop(pid, None)
        self.deleted_players.clear()

        seen_matches = set()
        for row in match_rows:
            mid = row["match_id"]
            seen_matches.add(mid)
            local_m = self.matches.get(mid)
            if local_m is None:
                if mid in self.deleted_matches:
                    continue
                local_m = self._load_match(row, now)
                if local_m is None:
                    continue
                self.matches[mid] = local_m
            elif local_m.unconfirmed == (int(row["rev"]), decode_json(row["state_json"])):
                # Our own save went through although its commit reported an error. Memory has
                # moved on since, so keep it.
                local_m.rev = int(row["rev"])
                local_m.input_seq = [int(row["host_input_seq"] or 0), int(row["guest_input_seq"] or 0)]
            elif int(row["rev"]) != local_m.rev:
                restored = self._load_match(row, now, local_m)
                if restored is None:
                    continue
            local_m.unconfirmed = None
            local_m.owner_worker = row["owner_worker"]
            local_m.owner_lease_until = float(row["owner_lease_until"] or 0)
            local_m.restart_grace_until = max(local_m.restart_grace_until, float(row["restart_grace_until"] or 0))
            local_m.set_pause(decode_json(row.get("pause_state")), int(row.get("pause_version") or 0), now)
            self._apply_remote_inputs(local_m, row)
            for i, col in enumerate(("host", "guest")):
                if bool(row[f"{col}_left"]):
                    local_m.players[i].left = True
            self._attach_players(local_m, row)
        for mid, m in list(self.matches.items()):
            if mid not in seen_matches and m.rev is not None and mid not in self.deleted_matches:
                self.matches.pop(mid, None)
        self.deleted_matches.clear()

        waiting = [p for p in self.players.values() if getattr(p, "db_status", "waiting") == "waiting" and not p.match_id]
        waiting.sort(key=lambda p: (p.joined_at, p.player_id))
        self.queue = waiting

    def _load_match(self, row: dict[str, Any], now: float, into: Match | None = None) -> Match | None:
        mid = row["match_id"]
        state = decode_json(row["state_json"])
        host = self.players.get(row["host_id"])
        guest = self.players.get(row["guest_id"])
        if host is None:
            host = Player(row["host_id"], row["host_name"], row["host_token"], now, float(row["host_last_seen_at"]))
            host.rev = None
            self.players[host.player_id] = host
        if guest is None:
            guest = Player(row["guest_id"], row["guest_name"], row["guest_token"], now, float(row["guest_last_seen_at"]))
            guest.rev = None
            self.players[guest.player_id] = guest
        match = into or Match(mid, [host, guest], now)
        match.players = [host, guest]
        # Now identical to the row. Saving it back would bump rev and rewind the owner's live game.
        match.changed = False
        try:
            if not isinstance(state, dict) or "phase" not in state:
                raise ValueError("bad checkpoint")
            _restore_state(match, state)
        except Exception:  # noqa: BLE001 - unreadable checkpoint: cancel cleanly, never forfeit
            match.phase = "over"
            match.winner = None
            match.reason = "canceled_restart"
            match.ended_at = now
            match.changed = True  # record the cancellation in Postgres
        match.rev = int(row["rev"])
        match.sim_at = float(row["sim_at"])
        match.restart_grace_until = float(row["restart_grace_until"] or 0)
        match.owner_worker = row["owner_worker"]
        match.owner_lease_until = float(row["owner_lease_until"] or 0)
        # Re-apply the latest stored inputs: they may be newer than this checkpoint.
        match.input_seq = [0, 0]
        match.saved_status = row["status"]
        return match

    def _attach_players(self, match: Match, row: dict[str, Any]) -> None:
        for i, pid in enumerate((row["host_id"], row["guest_id"])):
            p = self.players.get(pid)
            if p is not None and p.match_id in (None, match.id) and getattr(p, "db_status", "") in ("matched", "ended", ""):
                match.players[i] = p
                p.seat = i + 1
                if p.match_id is None and getattr(p, "db_status", "") in ("matched", "ended"):
                    p.match_id = match.id

    def _apply_remote_inputs(self, match: Match, row: dict[str, Any]) -> None:
        for i, col in enumerate(("host", "guest")):
            seq = int(row[f"{col}_input_seq"] or 0)
            if seq > match.input_seq[i]:
                match.input_seq[i] = seq
                if match.pause_state:
                    continue
                data = decode_json(row[f"{col}_input"]) or {}
                control = match.controls[i]
                target = data.get("target")
                control.target = tuple(target) if isinstance(target, (list, tuple)) and len(target) == 2 else None
                keys = data.get("keys") or [0.0, 0.0]
                control.keys = (float(keys[0]), float(keys[1]))

    def _apply_remote_seen(self, match: Match, row: dict[str, Any]) -> None:
        for i, col in enumerate(("host", "guest")):
            p = match.players[i]
            remote = float(row[f"{col}_last_seen_at"])
            if remote > p.seen_at and p.rev is not None:
                p.seen_at = remote
            if bool(row[f"{col}_left"]):
                p.left = True

    def _owns(self, match: Match, now: float) -> bool:
        if match.owner_worker == self.worker_id:
            return True
        return match.owner_worker is None or match.owner_lease_until < now

    def _checkpoint(self, now: float) -> Checkpoint:
        """Copy what has to be written. Caller holds hub.lock and a database transaction."""
        cp = Checkpoint(
            inputs=self.pending_inputs,
            dirty_players=self.dirty_players,
            deleted_players=self.deleted_players,
            deleted_matches=self.deleted_matches,
            saved_sig={},
            saved_players={pid: self._player_sig(p) for pid, p in self.players.items()},
            gone_players=[pid for pid in self.deleted_players if pid not in self.players],
        )
        self.pending_inputs = {}
        self.dirty_players = set()
        self.deleted_players = set()
        self.deleted_matches = set()
        for (mid, seat), (_control, version) in list(cp.inputs.items()):
            om = self.matches.get(mid)
            if om is None or om.owner_worker == self.worker_id or om.pause_state or om.pause_version != version:
                # Do not forward old steering after a pause or after taking over the match.
                del cp.inputs[(mid, seat)]

        for p in self.players.values():
            status = cp.saved_players[p.player_id][0]
            if p.rev is None or p.player_id in cp.dirty_players or status != p.db_status:
                cp.player_records.append((p, {
                    "player_id": p.player_id,
                    "display_name": p.name,
                    "token": p.token,
                    "session_key": p.player_id,
                    "joined_at": p.joined_at,
                    "last_heartbeat_at": p.seen_at,
                    "status": status,
                    "matched_match_id": p.match_id,
                    "seat": p.seat,
                    "left_match": p.left,
                }))
            else:
                cp.heartbeats.append((p, p.seen_at))

        for m in self.matches.values():
            if m.rev is None:
                m.owner_worker = self.worker_id
                m.owner_lease_until = now + LEASE_SECONDS
            cp.saved_sig[m.id] = self._match_sig(m)
            # A row nobody changed here is already right: another worker's match, or a finished
            # one whose result and claims were saved together.
            if m.rev is None or m.changed:
                claims = [(p.player_id, _outcome(m, i + 1)) for i, p in enumerate(m.players)] if m.phase == "over" else []
                cp.match_records.append((m, m.rev, self._match_record(m, now), claims))
                m.changed = False
            if m.owner_worker == self.worker_id and m.phase != "over":
                cp.owned.append((m, {
                    "match_id": m.id,
                    "owner_lease_until": m.owner_lease_until,
                    "sim_at": m.sim_at,
                    "controls": [
                        {"target": list(c.target) if c.target is not None else None, "keys": list(c.keys)}
                        for c in m.controls
                    ],
                    "input_seq": list(m.input_seq),
                }))
        return cp

    @staticmethod
    def _match_record(m: Match, now: float) -> dict[str, Any]:
        host, guest = m.players
        return {
            "match_id": m.id,
            "host_id": host.player_id,
            "guest_id": guest.player_id,
            "host_token": host.token,
            "guest_token": guest.token,
            "host_name": host.name,
            "guest_name": guest.name,
            "status": _db_status(m, now),
            "host_score": m.goals[0],
            "guest_score": m.goals[1],
            "state_json": _dump_state(m),
            "winner_side": m.winner,
            "reason": m.reason,
            "host_last_seen_at": host.seen_at,
            "guest_last_seen_at": guest.seen_at,
            "host_left": host.left,
            "guest_left": guest.left,
            "owner_worker": m.owner_worker,
            "owner_lease_until": m.owner_lease_until,
            "sim_at": m.sim_at or now,
            "restart_grace_until": m.restart_grace_until,
            "done": m.phase == "over",
        }

    def _write(self, conn: psycopg.Connection, cp: Checkpoint) -> None:
        """Run a Checkpoint's SQL. Reads only the Checkpoint: live state may be moving."""
        try:
            with conn.transaction():
                self._write_rows(conn, cp, one_by_one=False)
        except psycopg.OperationalError:
            raise  # the connection or transaction is gone: the whole cycle is retried later
        except Exception:  # noqa: BLE001 - find the row that cannot be stored and save the rest
            cp.input_seqs.clear()
            cp.player_revs.clear()
            cp.match_revs.clear()
            self._write_rows(conn, cp, one_by_one=True)

    def _write_rows(self, conn: psycopg.Connection, cp: Checkpoint, *, one_by_one: bool) -> None:
        def save(rows: list[Player | Match], write: Callable[[], None]) -> None:
            if not one_by_one:
                write()
                return
            try:
                with conn.transaction():
                    write()
            except psycopg.OperationalError:
                raise
            except Exception as exc:  # noqa: BLE001 - only these rows are rejected
                logger.warning("Hyper Puck could not store %d row(s): %s", len(rows), type(exc).__name__)
                cp.rejected.extend(rows)
                if any(row.rev is None or isinstance(row, Player) for row in rows):
                    cp.error = cp.error or exc

        def save_player(p: Player) -> None:
            cp.player_revs[p.player_id] = store.save_player(conn, players.pop(p.player_id)[1])

        def save_match(m: Match, rev: int | None, record: dict[str, Any], claims: list[tuple[str, str]]) -> None:
            if rev is None:
                # A new match and its players' tickets are stored together or not at all.
                for p in m.players:
                    if p.player_id in players:
                        save_player(p)
            cp.match_revs[m.id] = (store.insert_match if rev is None else store.save_match_state)(conn, record)
            for player_id, outcome in claims:
                store.claim(conn, m.id, player_id, outcome)

        def forward(mid: str, seat: int, control: dict[str, Any]) -> None:
            seqs = store.write_input(conn, mid, seat, control)
            if seqs:
                cp.input_seqs[mid] = seqs

        for (mid, seat), (control, _version) in cp.inputs.items():
            save([], partial(forward, mid, seat, control))
        players = {p.player_id: (p, record) for p, record in cp.player_records}
        for m, rev, record, claims in cp.match_records:
            members = m.players if rev is None else []
            save([m, *members], partial(save_match, m, rev, record, claims))
            for p in members:
                players.pop(p.player_id, None)
        for p, _record in list(players.values()):
            save([p], partial(save_player, p))
        # Heartbeats are cheap updates that still bump rev so other workers reload them.
        for batch in [[h] for h in cp.heartbeats] if one_by_one else [cp.heartbeats]:
            seen = [(p.player_id, at) for p, at in batch]
            save([], lambda: cp.player_revs.update(store.save_heartbeats(conn, seen)))
        owned = [row for m, row in cp.owned if m not in cp.rejected]
        for rows in [[row] for row in owned] if one_by_one else [owned]:
            save([], lambda: cp.input_seqs.update(store.save_owned(conn, self.worker_id, rows)))
        store.delete_players(conn, cp.gone_players)
        store.delete_matches(conn, list(cp.deleted_matches))

    def _committed(self, cp: Checkpoint) -> None:
        """Record a committed Checkpoint. Anything that changed since it was copied stays dirty."""
        self.saved_sig = cp.saved_sig
        self.saved_players = cp.saved_players
        for p, record in cp.player_records:
            if p not in cp.rejected:
                p.rev = cp.player_revs[p.player_id]
                p.db_status = record["status"]
        for p, _seen in cp.heartbeats:
            p.rev = cp.player_revs.get(p.player_id, p.rev)
        for m, _rev, _record, _claims in cp.match_records:
            if m not in cp.rejected:
                m.rev = cp.match_revs[m.id]
        for mid, seqs in cp.input_seqs.items():
            m = self.matches.get(mid)
            if m is not None:
                # Our own stored inputs must not be re-applied over newer in-memory inputs.
                m.input_seq = seqs
        for row in cp.rejected:
            # Matches no stored rev, so the next pull, due at once, reloads or drops the row.
            row.rev = 0
            self.saved_sig.pop(getattr(row, "id", ""), None)
            self.saved_players.pop(getattr(row, "player_id", ""), None)
        for m, rev, _record, _claims in cp.match_records:
            if rev is None and m in cp.rejected:
                self.matches.pop(m.id, None)

    def _not_committed(self, cp: Checkpoint) -> None:
        """Put a failed Checkpoint's marks back so the next cycle writes the newest state."""
        self.pending_inputs = {**cp.inputs, **self.pending_inputs}
        self.dirty_players |= cp.dirty_players
        self.deleted_players |= cp.deleted_players
        self.deleted_matches |= cp.deleted_matches
        for m, rev, record, _claims in cp.match_records:
            m.changed = True
            if rev is not None:
                m.unconfirmed = (rev + 1, record["state_json"])
        self._forget_unsaved()

    def _forget_unsaved(self) -> None:
        """Discard new players and matches of a failed operation.

        rev 0 matches no stored rev: the next pull drops the player from memory, or reloads the
        ticket if the commit did go through or an earlier version exists.
        """
        for p in self.players.values():
            if p.rev is None:
                p.rev = 0
        self.matches = {mid: m for mid, m in self.matches.items() if m.rev is not None}

    def _match_sig(self, m: Match) -> tuple[Any, ...]:
        """Lifecycle facts that must reach Postgres immediately when they change."""
        return (
            m.phase,
            tuple(m.goals),
            m.winner,
            m.reason,
            m.pause_version,
            tuple(bool(p.left) for p in m.players),
            round(m.restart_grace_until, 3),
            _db_status(m, time.time()) if m.phase == "over" else "",
        )

    def _player_sig(self, p: Player) -> tuple[Any, ...]:
        if p.match_id and p.match_id in self.matches:
            status = "ended" if self.matches[p.match_id].phase == "over" else "matched"
        elif p in self.queue:
            status = "waiting"
        else:
            status = "idle"
        return (status, p.match_id, p.token, bool(p.left))

    def _needs_flush(self) -> bool:
        if self.deleted_matches or self.deleted_players:
            return True
        for m in self.matches.values():
            if m.rev is None or self.saved_sig.get(m.id) != self._match_sig(m):
                return True
        for p in self.players.values():
            if p.rev is None or self.saved_players.get(p.player_id) != self._player_sig(p):
                return True
        return False

    def _local_peers(self) -> list["Hub"]:
        return [h for h in list(_LOCAL_HUBS) if h is not self and h.started]

    def _peer_owner(self, match_id: str) -> "Hub | None":
        """The in-process worker that owns and simulates this match, if any."""
        for h in self._local_peers():
            m = h.matches.get(match_id)
            if m is not None and m.rev is not None and m.owner_worker == h.worker_id:
                return h
        return None

    def _merge_peer_presence(self, now: float) -> None:
        """Adopt fresher heartbeats seen by other workers in this process."""
        for h in self._local_peers():
            for pid, other in list(h.players.items()):
                local = self.players.get(pid)
                if local is not None and other.seen_at > local.seen_at:
                    local.seen_at = other.seen_at

    @contextmanager
    def _cycle(
        self, now: float | None = None, *, gameplay: bool = False,
        read: Callable[[psycopg.Connection], None] | None = None,
    ) -> Iterator[float]:
        """One advisory-locked DB cycle: pull, catch up frozen sims, sweep, pair, push.

        The body runs under hub.lock and must not run SQL; `read` loads anything extra it needs
        in the same transaction. The lock is released for every statement, so a slow
        database never blocks the 60 Hz physics loop or in-memory socket traffic.
        """
        with store.mutex:
            cp: Checkpoint | None = None
            try:
                with store.tx() as conn:
                    status = self._read_game_status(conn)
                    available = status[0]
                    if gameplay and not available:
                        with self.lock:
                            self.game_status = status
                        raise GameSuspended()
                    beat = time.time() if now is None else now
                    if beat - self.last_worker_heartbeat > 1.0:
                        store.heartbeat_worker(conn, self.worker_id, beat)
                    else:
                        beat = self.last_worker_heartbeat
                    if available:
                        store.lock_waiting(conn)
                    rows = self._read_rows(conn)
                    if read is not None:
                        read(conn)
                    with self.lock:
                        now = time.time() if now is None else now
                        self.game_status = status
                        self._pull(rows, now)
                        self._merge_peer_presence(now)
                        if available:
                            self._simulate(None, now, None)  # type: ignore[arg-type]
                            self._sweep(now)
                        else:
                            self._cancel_suspended_matches(now)
                        yield now
                        if available:
                            self._sweep(now)
                            self._pair(now)
                        cp = self._checkpoint(now)
                        sim = self.sim_accum
                    self._write(conn, cp)
            except BaseException as exc:
                with self.lock:
                    if cp is not None:
                        self._not_committed(cp)
                    elif not isinstance(exc, HTTPException):
                        self._forget_unsaved()
                raise
            with self.lock:
                self._committed(cp)
                self.last_worker_heartbeat = beat
                self.last_db_sync = now
                self.last_db_sync_sim = sim
        if cp.error is not None:
            # The rest is saved. Tell whoever asked for the refused change.
            raise cp.error

    def _sync(self, now: float) -> None:
        with self._cycle(now):
            pass

    @contextmanager
    def _op(
        self, *, gameplay: bool = True, read: Callable[[psycopg.Connection], None] | None = None,
    ) -> Iterator[float]:
        self._ensure_started()
        with self._cycle(gameplay=gameplay, read=read) as now:
            yield now

    # ---- simulation ----------------------------------------------------
    def _simulate(self, conn: psycopg.Connection, now: float, dt: float | None) -> None:
        for m in self.matches.values():
            if m.phase == "over":
                continue
            if not self._owns(m, now):
                continue
            took_over = m.owner_worker != self.worker_id
            if took_over and m.sim_at and now - m.sim_at > RESTART_GAP_SECONDS:
                # The previous owner stopped a while ago (restart or outage). Resume from the
                # checkpoint and give both players a fresh grace window instead of forfeiting.
                m.restart_grace_until = now + RESTART_GRACE_SECONDS
                for p in m.players:
                    p.seen_at = max(p.seen_at, now)
                    self.dirty_players.add(p.player_id)
            m.owner_worker = self.worker_id
            m.owner_lease_until = now + LEASE_SECONDS
            if dt is not None:
                m.step(dt)
                m.changed = True
                m.sim_at = now
            elif m.sim_at and 0.25 < now - m.sim_at <= RESTART_GAP_SECONDS:
                # The tick loop is not running (frozen or serverless instance): advance by wall clock.
                remaining = now - m.sim_at
                while remaining > 1e-6 and m.phase != "over":
                    h = min(TICK, remaining)
                    m.step(h)
                    remaining -= h
                m.changed = True
                m.sim_at = now
            elif took_over:
                m.sim_at = now
            if took_over:
                m.changed = True

    # ---- queue ---------------------------------------------------------
    def _sweep(self, now: float) -> None:
        alive = []
        for p in self.queue:
            if p.sockets > 0 or now - p.seen_at < QUEUE_STALE_SECONDS:
                alive.append(p)
            else:
                self.players.pop(p.player_id, None)
                self.deleted_players.add(p.player_id)
        self.queue = alive
        for mid, match in list(self.matches.items()):
            if match.phase != "over":
                if now < match.restart_grace_until:
                    continue
                if not self._owns(match, now) and match.owner_lease_until >= now:
                    # The owner decides forfeits; it sees heartbeats written by every worker.
                    continue
                gone = [not p.present(now) for p in match.players]
                if all(gone):
                    match.finish(None, "disconnect")
                    match.changed = True
                elif any(gone):
                    i = gone.index(True)
                    match.finish(match.players[1 - i].seat, "disconnect")
                    match.changed = True
            elif match.ended_at is not None and now - match.ended_at > MATCH_KEEP_SECONDS:
                for p in match.players:
                    if self.players.get(p.player_id) is p:
                        self.players.pop(p.player_id, None)
                        self.deleted_players.add(p.player_id)
                self.matches.pop(mid, None)
                self.deleted_matches.add(mid)

    def _pair(self, now: float) -> None:
        while len(self.queue) >= 2:
            # Accepted badge invitations share a random room prefix. Legacy
            # clients still pair FIFO, without stealing either accepted seat.
            waiting = {}
            for index, player in enumerate(self.queue):
                prefix = player.player_id.split("_", 1)[0]
                room = prefix if prefix.startswith("arena-") and len(prefix) == 30 else ""
                if room in waiting:
                    b = self.queue.pop(index)
                    a = self.queue.pop(waiting[room])
                    break
                waiting[room] = index
            else:
                return
            match = Match(secrets.token_urlsafe(9), [a, b], now)
            a.seat, b.seat = 1, 2
            a.match_id = b.match_id = match.id
            a.db_status = b.db_status = "matched"
            match.owner_worker = self.worker_id
            match.owner_lease_until = now + LEASE_SECONDS
            match.sim_at = now
            match.changed = True
            self.matches[match.id] = match
            self.dirty_players.update((a.player_id, b.player_id))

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
        with self._op() as now:
            p = self.players.get(player_id)
            if p is not None:
                # Duplicate join: keep the existing queue slot or match.
                if p in self.queue or (p.match_id in self.matches and self.matches[p.match_id].phase != "over"):
                    p.seen_at = now
                    p.name = clean_name(name) if name else p.name
                    self.dirty_players.add(player_id)
                    self._pair(now)
                    return self._status(p, now)
                self.players.pop(player_id, None)
                self.deleted_players.add(player_id)
            p = Player(player_id, clean_name(name), secrets.token_urlsafe(12), now, now)
            self.players[player_id] = p
            self.queue.append(p)
            self.dirty_players.add(player_id)
            self._pair(now)
            return self._status(p, now)

    def _auth(self, player_id: str, token: str | None) -> Player:
        p = self.players.get(player_id)
        if p is None or not token or not secrets.compare_digest(p.token, token):
            raise HTTPException(status_code=403, detail="Unknown player or bad token")
        return p

    def poll(self, player_id: str, token: str | None) -> dict[str, Any]:
        self._ensure_started()
        result = None
        with self.lock:
            now = time.time()
            p = self.players.get(player_id)
            if p is not None and p.match_id and token and secrets.compare_digest(p.token, token):
                found = self._memory_match(p.match_id, now)
                if found is not None:
                    owner, match = found
                    with owner.lock:
                        mp = self._memory_player(owner, match, player_id, token)
                        mp.seen_at = now
                        p.seen_at = now
                        if mp.sockets == 0:
                            mp.disconnected_at = None
                        self._catch_up_if_frozen(owner, now)
                        owner._sweep(now)
                        seat = 1 if match.players[0].player_id == player_id else 2
                        result = {
                            "status": "matched" if match.phase != "over" else "ended",
                            "player_id": mp.player_id,
                            "token": mp.token,
                            "match_id": match.id,
                            "seat": seat,
                            "state": match.snapshot(seat),
                        }
        if result is not None:
            self._flush_finished_if_unsaved(owner, match)
            return result
        key = ("", player_id, str(token or ""))
        cached = self._cached_rejection(key)
        if cached is not None:
            raise cached
        try:
            with self._op() as now:
                p = self._auth(player_id, token)
                p.seen_at = now
                if p.disconnected_at is not None and p.sockets == 0:
                    p.disconnected_at = None
                self._sweep(now)
                self._pair(now)
                if self.players.get(player_id) is not p:
                    return {"status": "idle", "player_id": player_id}
                return self._status(p, now)

        except HTTPException as exc:
            self._remember_rejection(key, exc)
            raise
    def cancel(self, player_id: str, token: str | None) -> dict[str, Any]:
        with self._op(gameplay=False) as now:
            p = self._auth(player_id, token)
            if p in self.queue:
                self.queue.remove(p)
                self.players.pop(player_id, None)
                self.deleted_players.add(player_id)
                return {"status": "idle", "player_id": player_id}
            return self._status(p, now)

    def _match_player(self, match_id: str, player_id: str, token: str | None) -> tuple[Match, Player]:
        p = self._auth(player_id, token)
        match = self.matches.get(match_id)
        if match is None or p.match_id != match_id:
            raise HTTPException(status_code=404, detail="Match not found")
        return match, p

    def _memory_match(self, match_id: str, now: float) -> tuple["Hub", Match] | None:
        """Return the hub whose memory holds the live match, if it can be served without Postgres.

        Only when this worker owns the match, or the owning worker lives in this process.
        Otherwise the caller falls back to the Postgres path. A finished match never changes
        again, so any worker holding it answers from memory without the database lock. A match
        whose first save has not committed (rev None) is not served: it may still be undone.
        """
        if not self._can_play_from_memory():
            return None
        m = self.matches.get(match_id)
        if m is not None and m.rev is None:
            return None
        if m is not None and m.owner_worker == self.worker_id and not self._local_peers():
            return self, m
        if m is not None and m.phase == "over":
            peer = self._peer_owner(match_id)
            if peer is None:
                return self, m
        peer = self._peer_owner(match_id)
        if peer is not None and peer._can_play_from_memory():
            return peer, peer.matches[match_id]
        return None

    def _memory_player(self, owner: "Hub", match: Match, player_id: str, token: str | None) -> Player:
        for p in match.players:
            if p.player_id == player_id:
                if not token or not secrets.compare_digest(p.token, token):
                    raise HTTPException(status_code=403, detail="Unknown player or bad token")
                return p
        local = self.players.get(player_id)
        if local is not None and (not token or not secrets.compare_digest(local.token, token)):
            raise HTTPException(status_code=403, detail="Unknown player or bad token")
        raise HTTPException(status_code=404, detail="Match not found")

    def _catch_up_if_frozen(self, owner: "Hub", now: float) -> None:
        # If the tick loop is not running, advance owned matches by wall clock.
        owner._simulate(None, now, None)  # type: ignore[arg-type]

    def _flush_finished_if_unsaved(self, owner: "Hub", match: Match) -> None:
        """A finished match answered from memory still records its result in Postgres promptly."""
        with owner.lock:
            unsaved = match.phase == "over" and (match.rev is None or owner.saved_sig.get(match.id) != owner._match_sig(match))
            defer = owner.defer_db
        if not unsaved:
            return
        if defer:
            owner.persist_wake.set()
        else:
            owner._sync(time.time())

    def _cached_rejection(self, key: tuple[str, str, str]) -> HTTPException | None:
        with self.lock:
            hit = self.reject_cache.get(key)
            if hit is None:
                return None
            at, status, detail = hit
            if time.time() - at > REJECT_CACHE_SECONDS:
                self.reject_cache.pop(key, None)
                return None
            return HTTPException(status_code=status, detail=detail)

    def _remember_rejection(self, key: tuple[str, str, str], exc: HTTPException) -> None:
        if exc.status_code not in (403, 404):
            return
        with self.lock:
            if len(self.reject_cache) > 4096:
                cutoff = time.time() - REJECT_CACHE_SECONDS
                self.reject_cache = {k: v for k, v in self.reject_cache.items() if v[0] >= cutoff}
            self.reject_cache[key] = (time.time(), exc.status_code, str(exc.detail))

    def input(
        self, match_id: str, player_id: str, token: str | None, target: Any, keys: Any,
        pause_version: int | None = None,
    ) -> dict[str, Any]:
        self._ensure_started()
        with self.lock:
            now = time.time()
            found = self._memory_match(match_id, now)
            if found is not None:
                owner, match = found
                with owner.lock:
                    p = self._memory_player(owner, match, player_id, token)
                    seat = 1 if match.players[0].player_id == player_id else 2
                    p.seen_at = now
                    if match.pause_state or (pause_version is not None and pause_version != match.pause_version):
                        return match.snapshot(seat)
                    control = match.controls[seat - 1]
                    _apply_controls(control, target, keys)
                    # Applied directly to the owner in this process: no Postgres write needed.
                    self._catch_up_if_frozen(owner, now)
                    return match.snapshot(seat)
        key = (match_id, player_id, str(token or ""))
        cached = self._cached_rejection(key)
        if cached is not None:
            raise cached
        try:
            with self._op() as now:
                match, p = self._match_player(match_id, player_id, token)
                p.seen_at = now
                if match.pause_state or (pause_version is not None and pause_version != match.pause_version):
                    return match.snapshot(p.seat)
                control = match.controls[p.seat - 1]
                _apply_controls(control, target, keys)
                if not self._owns(match, now):
                    # Another worker simulates this match: forward only the newest input.
                    self.pending_inputs[(match.id, p.seat)] = ({
                        "target": list(control.target) if control.target is not None else None,
                        "keys": list(control.keys),
                    }, match.pause_version)
                else:
                    match.changed = True
                return match.snapshot(p.seat)

        except HTTPException as exc:
            self._remember_rejection(key, exc)
            raise
    def state(self, match_id: str, player_id: str, token: str | None) -> dict[str, Any]:
        self._ensure_started()
        snap = None
        with self.lock:
            now = time.time()
            found = self._memory_match(match_id, now)
            if found is not None:
                owner, match = found
                with owner.lock:
                    p = self._memory_player(owner, match, player_id, token)
                    seat = 1 if match.players[0].player_id == player_id else 2
                    p.seen_at = now
                    if p.sockets == 0:
                        p.disconnected_at = None
                    self._catch_up_if_frozen(owner, now)
                    owner._sweep(now)
                    snap = match.snapshot(seat)
        if snap is not None:
            self._flush_finished_if_unsaved(owner, match)
            return snap
        key = (match_id, player_id, str(token or ""))
        cached = self._cached_rejection(key)
        if cached is not None:
            raise cached
        try:
            with self._op() as now:
                match, p = self._match_player(match_id, player_id, token)
                p.seen_at = now
                if p.sockets == 0:
                    p.disconnected_at = None
                self._sweep(now)
                return match.snapshot(p.seat)

        except HTTPException as exc:
            self._remember_rejection(key, exc)
            raise

    def pause(
        self, match_id: str, player_id: str, token: str | None, action: Literal["pause", "ready"],
        version: int | None = None, pause_id: int | None = None,
    ) -> dict[str, Any]:
        self._ensure_started()
        with store.mutex:
            with store.tx() as conn:
                status = self._read_game_status(conn)
                rows = self._read_rows(conn) if status[0] else None
                with self.lock:
                    self.game_status = status
                    if rows is None:
                        raise GameSuspended()
                    now = time.time()
                    self._pull(rows, now)
                    self._simulate(None, now, None)  # type: ignore[arg-type]
                    match, player = self._match_player(match_id, player_id, token)
                    # Without an owner here, the owning process applies the command to the live
                    # simulation on its next sync. A follower never overwrites the owner with an
                    # older checkpoint.
                    owner = self if self._owns(match, now) else self._peer_owner(match_id)
                    holder = owner or self
                    with holder.lock:
                        live = holder.matches[match_id]
                        if owner is not None:
                            live.players[player.seat - 1].seen_at = now
                            self._catch_up_if_frozen(owner, now)
                        previous = live.pause_state
                        pause_state = self._next_pause(live, player.seat, action, version, pause_id)
                stored = store.write_pause(conn, match_id, pause_state) if pause_state != previous else None
            # The simulation ran on during the write. It stops only once the pause has committed,
            # so a failed write leaves nobody paused.
            with holder.lock:
                if stored is not None:
                    live.set_pause(pause_state, stored, time.time())
                    live.changed = live.changed or owner is not None
                if live.phase == "over":
                    raise HTTPException(status_code=409, detail="This match has already ended")
                outcome = {"pause_state": live.pause_state, "pause_version": live.pause_version}
        if stored is not None and owner is not None:
            # Save the paused frame now. The pause itself is stored, so on failure the next
            # checkpoint does it.
            with suppress(Exception):
                owner._sync(time.time())
        return outcome

    @staticmethod
    def _next_pause(
        match: Match, seat: int, action: Literal["pause", "ready"], version: int | None, pause_id: int | None,
    ) -> dict[str, Any] | None:
        if match.phase == "over":
            raise HTTPException(status_code=409, detail="This match has already ended")
        previous = match.pause_state
        # Readiness belongs to a pause cycle. A delayed retry from an older
        # cycle may neither resume the new pause nor create another one.
        cycle = previous.get("id") if previous else None
        if action == "pause" and (version is None or version >= (cycle or match.pause_version)):
            ready = list(previous["ready"]) if previous else [False, False]
            ready[seat - 1] = False
            return {"id": cycle or match.pause_version + 1, "by": previous["by"] if previous else seat - 1, "ready": ready}
        if action == "ready" and previous and pause_id == cycle:
            ready = list(previous["ready"])
            ready[seat - 1] = True
            return None if all(ready) else {**previous, "ready": ready}
        return previous

    def leave(self, match_id: str, player_id: str, token: str | None) -> dict[str, Any]:
        with self._op(gameplay=False) as now:
            match, p = self._match_player(match_id, player_id, token)
            self._leave_match(match, p)
            snap = match.snapshot(p.seat)
            if self.players.get(player_id) is p:
                self.players.pop(player_id, None)
                self.deleted_players.add(player_id)
            return snap

    def _leave_match(self, match: Match, p: Player) -> None:
        p.left = True
        match.changed = True
        self.dirty_players.add(p.player_id)
        if match.phase != "over":
            other = match.players[2 - p.seat]
            if self.game_status[0]:
                match.finish(other.seat, "forfeit")
            else:
                match.finish(None, "canceled_suspension")

    def disconnect_socket(self, player_id: str, token: str) -> None:
        now = time.time()
        with self.lock:
            p = self.players.get(player_id)
            if p is None or p.token != token:
                return
            p.sockets = max(0, p.sockets - 1)
            p.seen_at = now
            if p.sockets == 0 and p.match_id:
                p.disconnected_at = now

    def advance(self, dt: float) -> None:
        """Advance owned matches by dt in memory; touch Postgres only when needed.

        Postgres is synced when a lifecycle event happened (phase, score, finish, forfeit,
        pairing, removal) or every CHECKPOINT_SECONDS of wall-clock or simulated time, which
        renews the worker lease, checkpoints state and picks up cross-worker inputs.
        """
        self._ensure_started()
        sync_now = False
        with self.lock:
            now = time.time()
            self.sim_accum += max(0.0, dt)
            available, until = self.game_status
            if available and until > time.monotonic():
                self._simulate(None, now, dt)  # type: ignore[arg-type]
                self._sweep(now)
            if not self.defer_db:
                due = (
                    now - self.last_db_sync >= CHECKPOINT_SECONDS
                    or self.sim_accum - self.last_db_sync_sim >= CHECKPOINT_SECONDS
                )
                # A match this worker does not own may have been released (owner crashed or its
                # lease lapsed), so check Postgres promptly to take it over.
                foreign = any(
                    m.phase != "over" and m.owner_worker not in (None, self.worker_id) for m in self.matches.values()
                )
                sync_now = due or foreign or self._needs_flush() or len(self.queue) >= 2 or bool(self.pending_inputs)
        if self.defer_db:
            # The live server: the background persistence thread does every database sync, so
            # this tick never waits on Postgres.
            if self._needs_flush_soon():
                self.persist_wake.set()
            return
        if sync_now:
            self._sync(now)

    def _needs_flush_soon(self) -> bool:
        with self.lock:
            return bool(self.pending_inputs) or self._needs_flush()

    # ---- background persistence ---------------------------------------
    def start_persistence(self) -> None:
        """Move periodic checkpoints and input forwarding onto a dedicated thread."""
        self.defer_db = True
        if self.persist_thread is not None and self.persist_thread.is_alive():
            return
        self.persist_stop.clear()
        self.persist_thread = threading.Thread(target=self._persist_loop, name="hyper-puck-persist", daemon=True)
        self.persist_thread.start()

    def stop_persistence(self) -> None:
        thread = self.persist_thread
        self.persist_thread = None
        self.persist_stop.set()
        self.persist_wake.set()
        if thread is not None and thread.is_alive() and thread is not threading.current_thread():
            thread.join(timeout=2.0)
        self.defer_db = False

    def _persist_loop(self) -> None:
        while not self.persist_stop.is_set():
            self.persist_wake.wait(PERSIST_INTERVAL)
            self.persist_wake.clear()
            if self.persist_stop.is_set():
                break
            try:
                self.persist_once()
            except Exception:  # noqa: BLE001 - a database hiccup must not kill persistence
                time.sleep(0.2)

    def persist_once(self) -> None:
        """One background DB cycle when a checkpoint, lifecycle change or forwarded input is due."""
        if not self.started:
            return
        with self.lock:
            now = time.time()
            due = (
                now - self.last_db_sync >= CHECKPOINT_SECONDS
                or self.sim_accum - self.last_db_sync_sim >= CHECKPOINT_SECONDS
            )
            foreign = any(
                m.phase != "over" and m.owner_worker not in (None, self.worker_id) for m in self.matches.values()
            )
            pending = bool(self.pending_inputs)
            flush = self._needs_flush() or len(self.queue) >= 2
            # Inputs forwarded to another worker go out promptly, but not on every frame.
            pending_due = pending and now - self.last_db_sync >= INPUT_FORWARD_SECONDS
        if due or foreign or flush or pending_due:
            self._sync(now)

    def reward(self, match_id: str, player_id: str, token: str | None) -> dict[str, Any]:
        """Idempotent reward claim. The first call records the claim; retries are no-ops."""
        claimed: dict[str, str] = {}

        def read_claims(conn: psycopg.Connection) -> None:
            claimed.update((row["player_key"], row["outcome"]) for row in store.claims(conn, match_id))

        with self._op(read=read_claims):
            self._auth(player_id, token)
            match = self.matches.get(match_id)
            if match is None:
                if player_id in claimed:
                    return {"match_id": match_id, "claimed": False, "duplicate": True, "outcome": claimed[player_id],
                            "reward": claimed[player_id] == "win"}
                raise HTTPException(status_code=404, detail="Match not found")
            if player_id not in (match.players[0].player_id, match.players[1].player_id):
                raise HTTPException(status_code=404, detail="Match not found")
            if match.phase != "over":
                raise HTTPException(status_code=409, detail="Match is still in progress")
            seat = 1 if match.players[0].player_id == player_id else 2
            outcome = _outcome(match, seat)
            fresh = player_id not in claimed
            if fresh:
                # Claims are recorded with the result, in the transaction that ends this block.
                match.changed = True
            return {"match_id": match_id, "claimed": fresh, "duplicate": not fresh, "outcome": outcome,
                    "reward": outcome == "win"}

    def stats(self) -> dict[str, Any]:
        with self._op() as now:
            return {
                "waiting": len(self.queue),
                "matches": sum(1 for m in self.matches.values() if m.phase != "over"),
                "tick_hz": TICK_HZ,
                "storage": "postgres",
            }

    def reset_for_tests(self) -> None:
        self.stop_persistence()
        with store.tx() as conn, self.lock:
            init_game_control(conn)
            self.queue.clear()
            self.players.clear()
            self.matches.clear()
            self.deleted_players.clear()
            self.deleted_matches.clear()
            self.pending_inputs.clear()
            self.reject_cache.clear()
            self.started = False
            self.game_status = (False, 0.0)
            conn.execute("DELETE FROM hyper_puck_queue")
            conn.execute("DELETE FROM hyper_puck_matches")
            conn.execute("DELETE FROM hyper_puck_reward_claims")
            conn.execute("DELETE FROM hyper_puck_workers")


HyperPuckOnlineManager = Hub

hub = Hub()

# Every hub living in this process (normally just "hub"; tests run several workers in one
# process). A worker that does not own a match can read the owner's live in-memory state
# directly when that owner is in the same process, instead of waiting for a checkpoint.
_LOCAL_HUBS: list[Hub] = []


def invalidate_game_availability() -> None:
    for worker in list(_LOCAL_HUBS):
        with worker.lock:
            worker.game_status = (False, 0.0)
            worker.persist_wake.set()


async def _run_loop() -> None:
    last = time.monotonic()
    while True:
        await asyncio.sleep(TICK)
        now = time.monotonic()
        dt = min(now - last, 0.1)
        last = now
        if not hub.started:
            # Starting runs SQL, which must not happen on the event loop. The service startup or
            # the first request does it on its own thread.
            continue
        # Catch up in fixed steps so physics stays stable under scheduling jitter.
        while dt > 0:
            h = min(TICK, dt)
            try:
                hub.advance(h)
            except Exception:  # noqa: BLE001 - a database hiccup must not kill the loop
                break
            dt -= h


def ensure_loop() -> None:
    try:
        loop = asyncio.get_running_loop()
    except RuntimeError:
        return
    if hub.loop_task is None or hub.loop_task.done():
        hub.start_persistence()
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
    pause_version: int | None = Field(default=None, ge=0)


class PauseIn(PlayerAuth):
    action: Literal["pause", "ready"]
    pause_version: int | None = Field(default=None, ge=0)
    pause_id: int | None = Field(default=None, ge=1)

    @model_validator(mode="after")
    def require_pause_id_for_ready(self) -> "PauseIn":
        if self.action == "ready" and self.pause_id is None:
            raise ValueError("Ready requires the current pause id")
        return self


@router.get("/api/hyper-puck/online")
def online_status() -> dict[str, Any]:
    ensure_loop()
    return hub.stats()


@router.post("/api/hyper-puck/queue")
def http_queue(payload: QueueIn) -> dict[str, Any]:
    ensure_loop()
    return hub.join(clean_id(payload.player_id), payload.name)


@router.post("/api/hyper-puck/queue/status")
def http_queue_status(payload: PlayerAuth) -> dict[str, Any]:
    ensure_loop()
    return hub.poll(clean_id(payload.player_id), payload.token)


@router.post("/api/hyper-puck/queue/cancel")
def http_queue_cancel(payload: PlayerAuth) -> dict[str, Any]:
    return hub.cancel(clean_id(payload.player_id), payload.token)


@router.post("/api/hyper-puck/match/{match_id}/input")
def http_input(match_id: str, payload: InputIn) -> dict[str, Any]:
    ensure_loop()
    return hub.input(match_id, clean_id(payload.player_id), payload.token, payload.target, payload.keys, payload.pause_version)


@router.post("/api/hyper-puck/match/{match_id}/state")
def http_state(match_id: str, payload: PlayerAuth) -> dict[str, Any]:
    ensure_loop()
    return hub.state(match_id, clean_id(payload.player_id), payload.token)


@router.post("/api/hyper-puck/match/{match_id}/pause")
def http_pause(match_id: str, payload: PauseIn) -> dict[str, Any]:
    ensure_loop()
    return hub.pause(match_id, clean_id(payload.player_id), payload.token, payload.action, payload.pause_version, payload.pause_id)


@router.post("/api/hyper-puck/match/{match_id}/leave")
def http_leave(match_id: str, payload: PlayerAuth) -> dict[str, Any]:
    return hub.leave(match_id, clean_id(payload.player_id), payload.token)


@router.post("/api/hyper-puck/match/{match_id}/reward")
def http_reward(match_id: str, payload: PlayerAuth) -> dict[str, Any]:
    return hub.reward(match_id, clean_id(payload.player_id), payload.token)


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
                        result = await asyncio.to_thread(hub.join, pid, message.get("name"))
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
                            await asyncio.to_thread(hub.poll, player_id, token)
                        continue
                    if not player_id or not token:
                        await ws.send_json({"type": "error", "detail": "Join the queue first"})
                        continue
                    if kind == "cancel":
                        await ws.send_json(await asyncio.to_thread(hub.cancel, player_id, token))
                    elif kind == "input":
                        mid = str(message.get("match_id") or "")
                        await asyncio.to_thread(
                            hub.input, mid, player_id, token, message.get("target"), message.get("keys"), message.get("pause_version"),
                        )
                    elif kind == "leave":
                        mid = str(message.get("match_id") or "")
                        snap = await asyncio.to_thread(hub.leave, mid, player_id, token)
                        await ws.send_json(snap)
                        player_id = token = None
                    elif kind == "resume":
                        await asyncio.to_thread(hub.poll, player_id, token)
                except GameSuspended:
                    raise
                except HTTPException as exc:
                    await ws.send_json({"type": "error", "detail": exc.detail, "status": exc.status_code})
            if player_id and token:
                try:
                    status = await asyncio.to_thread(hub.poll, player_id, token)
                except GameSuspended:
                    raise
                except HTTPException as exc:
                    # Tell the client the session is gone (403/404) so it stops retrying.
                    await ws.send_json({"type": "error", "detail": exc.detail, "status": exc.status_code})
                    player_id = token = None
                    continue
                if status.get("status") in ("matched", "ended"):
                    status = status["state"]
                key = repr(status) if status.get("type") != "state" else f"{status['tick']}|{status['phase']}|{status['event_seq']}|{status['opponent_connected']}|{status['pause_version']}"
                if key != last_sent:
                    last_sent = key
                    await ws.send_json(status)
    except GameSuspended as exc:
        with suppress(WebSocketDisconnect, RuntimeError):
            await ws.send_json({"type": "error", "detail": exc.detail, "status": exc.status_code})
            await ws.close(code=4423)
    except (WebSocketDisconnect, RuntimeError):
        pass
    finally:
        if player_id and token:
            hub.disconnect_socket(player_id, token)

