"""Postgres persistence for Hyper Puck online 1v1.

The queue, match lifecycle, live match checkpoints, player inputs and reward claims live in
Postgres so every backend worker sees the same state and a restart loses nothing.

Coordination rules:
- Every hub operation runs inside one transaction holding a Postgres advisory lock, so
  pairing, input, physics and lifecycle changes are serialized across workers.
- Exactly one worker simulates a match at a time: the worker holding its lease. The lease is
  renewed on every simulation step; when it lapses (owner died or restarted) another worker
  takes over from the last checkpoint.
- Player inputs are written to their own columns so a non-owner worker can steer a match that
  another worker simulates.
"""

from __future__ import annotations

import json
import threading
import time
from contextlib import contextmanager
from typing import Any, Iterator

import psycopg
from psycopg.rows import dict_row
from psycopg.types.json import Jsonb

from app.db import database_url

LOCK_KEY = 0x4850_4F4E  # "HPON"

SCHEMA = """
CREATE TABLE IF NOT EXISTS hyper_puck_queue (
    player_id TEXT PRIMARY KEY,
    display_name TEXT NOT NULL,
    token TEXT NOT NULL,
    session_key TEXT,
    joined_at DOUBLE PRECISION NOT NULL,
    last_heartbeat_at DOUBLE PRECISION NOT NULL,
    status TEXT NOT NULL DEFAULT 'waiting',
    matched_match_id TEXT,
    seat INTEGER NOT NULL DEFAULT 0,
    left_match BOOLEAN NOT NULL DEFAULT FALSE,
    rev BIGINT NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS idx_hp_queue_status ON hyper_puck_queue (status, joined_at);
CREATE TABLE IF NOT EXISTS hyper_puck_matches (
    match_id TEXT PRIMARY KEY,
    host_id TEXT NOT NULL,
    guest_id TEXT NOT NULL,
    host_token TEXT NOT NULL,
    guest_token TEXT NOT NULL,
    host_name TEXT NOT NULL DEFAULT 'Guest',
    guest_name TEXT NOT NULL DEFAULT 'Guest',
    status TEXT NOT NULL DEFAULT 'active',
    host_score INTEGER NOT NULL DEFAULT 0,
    guest_score INTEGER NOT NULL DEFAULT 0,
    state_json JSONB NOT NULL,
    winner_side INTEGER,
    reason TEXT,
    host_last_seen_at DOUBLE PRECISION NOT NULL,
    guest_last_seen_at DOUBLE PRECISION NOT NULL,
    host_left BOOLEAN NOT NULL DEFAULT FALSE,
    guest_left BOOLEAN NOT NULL DEFAULT FALSE,
    host_input JSONB,
    guest_input JSONB,
    host_input_seq BIGINT NOT NULL DEFAULT 0,
    guest_input_seq BIGINT NOT NULL DEFAULT 0,
    owner_worker TEXT,
    owner_lease_until DOUBLE PRECISION NOT NULL DEFAULT 0,
    sim_at DOUBLE PRECISION NOT NULL,
    restart_grace_until DOUBLE PRECISION NOT NULL DEFAULT 0,
    rev BIGINT NOT NULL DEFAULT 1,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    finished_at TIMESTAMPTZ
);
ALTER TABLE hyper_puck_matches ADD COLUMN IF NOT EXISTS pause_state JSONB;
ALTER TABLE hyper_puck_matches ADD COLUMN IF NOT EXISTS pause_version BIGINT NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS idx_hp_matches_status ON hyper_puck_matches (status);
CREATE TABLE IF NOT EXISTS hyper_puck_reward_claims (
    match_id TEXT NOT NULL,
    player_key TEXT NOT NULL,
    outcome TEXT NOT NULL,
    claimed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (match_id, player_key)
);
CREATE TABLE IF NOT EXISTS hyper_puck_workers (
    worker_id TEXT PRIMARY KEY,
    boot_id TEXT NOT NULL,
    started_at DOUBLE PRECISION NOT NULL,
    heartbeat_at DOUBLE PRECISION NOT NULL
);
"""


def wall() -> float:
    return time.time()


class Store:
    """One lazily opened connection per worker, guarded by mutex (taken before any hub lock)."""

    def __init__(self) -> None:
        self._conn: psycopg.Connection | None = None
        self._schema_ready = False
        self.mutex = threading.RLock()

    def _connection(self) -> psycopg.Connection:
        if self._conn is None or self._conn.closed:
            self._conn = psycopg.connect(database_url(), row_factory=dict_row, autocommit=True)
            self._schema_ready = False
        if not self._schema_ready:
            self._conn.execute(SCHEMA)
            self._schema_ready = True
        return self._conn

    def close(self) -> None:
        if self._conn is not None and not self._conn.closed:
            self._conn.close()
        self._conn = None

    @contextmanager
    def tx(self) -> Iterator[psycopg.Connection]:
        """Transaction holding the global Hyper Puck advisory lock."""
        with self.mutex:
            for attempt in (1, 2):
                entered = False
                try:
                    conn = self._connection()
                    with conn.transaction():
                        conn.execute("SELECT pg_advisory_xact_lock(%s)", (LOCK_KEY,))
                        entered = True
                        yield conn
                    return
                except psycopg.OperationalError:
                    self.close()
                    # Only opening the transaction is retried: the caller's block cannot be re-run.
                    if entered or attempt == 2:
                        raise

    # ---- workers -------------------------------------------------------
    def register_worker(self, conn: psycopg.Connection, worker_id: str, boot_id: str, now: float) -> None:
        conn.execute(
            """
            INSERT INTO hyper_puck_workers (worker_id, boot_id, started_at, heartbeat_at)
            VALUES (%s, %s, %s, %s)
            ON CONFLICT (worker_id) DO UPDATE SET boot_id = EXCLUDED.boot_id,
                started_at = EXCLUDED.started_at, heartbeat_at = EXCLUDED.heartbeat_at
            """,
            (worker_id, boot_id, now, now),
        )

    def heartbeat_worker(self, conn: psycopg.Connection, worker_id: str, now: float) -> None:
        conn.execute("UPDATE hyper_puck_workers SET heartbeat_at = %s WHERE worker_id = %s", (now, worker_id))

    def newest_other_heartbeat(self, conn: psycopg.Connection, worker_id: str) -> float | None:
        row = conn.execute(
            "SELECT MAX(heartbeat_at) AS hb FROM hyper_puck_workers WHERE worker_id <> %s", (worker_id,)
        ).fetchone()
        return None if row is None or row["hb"] is None else float(row["hb"])

    def forget_worker(self, conn: psycopg.Connection, worker_id: str) -> None:
        conn.execute("DELETE FROM hyper_puck_workers WHERE worker_id = %s", (worker_id,))
        # Hand leases back immediately so another worker resumes without waiting for expiry.
        conn.execute(
            "UPDATE hyper_puck_matches SET owner_lease_until = 0 WHERE owner_worker = %s AND status IN ('active', 'reconnecting')",
            (worker_id,),
        )

    # ---- players / queue ----------------------------------------------
    def players(self, conn: psycopg.Connection) -> list[dict[str, Any]]:
        return conn.execute("SELECT * FROM hyper_puck_queue").fetchall()

    def lock_waiting(self, conn: psycopg.Connection) -> list[dict[str, Any]]:
        """Lock waiting tickets for pairing; rows locked by another transaction are skipped."""
        return conn.execute(
            """
            SELECT player_id FROM hyper_puck_queue
            WHERE status = 'waiting'
            ORDER BY joined_at, player_id
            FOR UPDATE SKIP LOCKED
            """
        ).fetchall()

    def save_player(self, conn: psycopg.Connection, p: dict[str, Any]) -> int:
        row = conn.execute(
            """
            INSERT INTO hyper_puck_queue (player_id, display_name, token, session_key, joined_at, last_heartbeat_at,
                                          status, matched_match_id, seat, left_match, rev)
            VALUES (%(player_id)s, %(display_name)s, %(token)s, %(session_key)s, %(joined_at)s, %(last_heartbeat_at)s,
                    %(status)s, %(matched_match_id)s, %(seat)s, %(left_match)s, 1)
            ON CONFLICT (player_id) DO UPDATE SET
                display_name = EXCLUDED.display_name, token = EXCLUDED.token, session_key = EXCLUDED.session_key,
                joined_at = EXCLUDED.joined_at, last_heartbeat_at = EXCLUDED.last_heartbeat_at,
                status = EXCLUDED.status, matched_match_id = EXCLUDED.matched_match_id, seat = EXCLUDED.seat,
                left_match = EXCLUDED.left_match, rev = hyper_puck_queue.rev + 1
            RETURNING rev
            """,
            p,
        ).fetchone()
        return int(row["rev"])

    def save_heartbeats(self, conn: psycopg.Connection, seen: list[tuple[str, float]]) -> dict[str, int]:
        """Store newer heartbeats in one statement; returns the new rev of each row it changed."""
        if not seen:
            return {}
        rows = conn.execute(
            """
            UPDATE hyper_puck_queue AS q SET last_heartbeat_at = v.seen_at, rev = q.rev + 1
            FROM unnest(%s::text[], %s::float8[]) AS v(player_id, seen_at)
            WHERE q.player_id = v.player_id AND q.last_heartbeat_at < v.seen_at
            RETURNING q.player_id, q.rev
            """,
            ([pid for pid, _ in seen], [at for _, at in seen]),
        ).fetchall()
        return {row["player_id"]: int(row["rev"]) for row in rows}

    def delete_players(self, conn: psycopg.Connection, ids: list[str]) -> None:
        if ids:
            conn.execute("DELETE FROM hyper_puck_queue WHERE player_id = ANY(%s)", (ids,))

    def refresh_waiting_heartbeats(self, conn: psycopg.Connection, now: float) -> None:
        conn.execute(
            "UPDATE hyper_puck_queue SET last_heartbeat_at = %s, rev = rev + 1 WHERE status = 'waiting'", (now,)
        )

    # ---- matches -------------------------------------------------------
    def matches(self, conn: psycopg.Connection) -> list[dict[str, Any]]:
        return conn.execute("SELECT * FROM hyper_puck_matches").fetchall()

    def insert_match(self, conn: psycopg.Connection, m: dict[str, Any]) -> int:
        row = conn.execute(
            """
            INSERT INTO hyper_puck_matches (match_id, host_id, guest_id, host_token, guest_token, host_name, guest_name,
                status, host_score, guest_score, state_json, winner_side, reason, host_last_seen_at, guest_last_seen_at,
                host_left, guest_left, owner_worker, owner_lease_until, sim_at, restart_grace_until, rev)
            VALUES (%(match_id)s, %(host_id)s, %(guest_id)s, %(host_token)s, %(guest_token)s, %(host_name)s, %(guest_name)s,
                %(status)s, %(host_score)s, %(guest_score)s, %(state_json)s, %(winner_side)s, %(reason)s,
                %(host_last_seen_at)s, %(guest_last_seen_at)s, %(host_left)s, %(guest_left)s, %(owner_worker)s,
                %(owner_lease_until)s, %(sim_at)s, %(restart_grace_until)s, 1)
            ON CONFLICT (match_id) DO NOTHING
            RETURNING rev
            """,
            {**m, "state_json": Jsonb(m["state_json"])},
        ).fetchone()
        return int(row["rev"]) if row else 0

    def save_match_state(self, conn: psycopg.Connection, m: dict[str, Any]) -> int:
        row = conn.execute(
            """
            UPDATE hyper_puck_matches SET status = %(status)s, host_score = %(host_score)s, guest_score = %(guest_score)s,
                state_json = %(state_json)s, winner_side = %(winner_side)s, reason = %(reason)s,
                host_last_seen_at = %(host_last_seen_at)s, guest_last_seen_at = %(guest_last_seen_at)s,
                host_left = %(host_left)s, guest_left = %(guest_left)s,
                owner_worker = %(owner_worker)s, owner_lease_until = %(owner_lease_until)s, sim_at = %(sim_at)s,
                restart_grace_until = %(restart_grace_until)s,
                finished_at = CASE WHEN %(done)s AND finished_at IS NULL THEN NOW() ELSE finished_at END,
                updated_at = NOW(), rev = rev + 1
            WHERE match_id = %(match_id)s
            RETURNING rev
            """,
            {**m, "state_json": Jsonb(m["state_json"])},
        ).fetchone()
        return int(row["rev"]) if row else 0

    def write_pause(self, conn: psycopg.Connection, match_id: str, pause_state: dict[str, Any] | None) -> int:
        # Keep this independent of the physics checkpoint revision. A caller on a follower
        # may change readiness without writing its older copy of the puck position.
        row = conn.execute(
            """
            UPDATE hyper_puck_matches
            SET pause_state = %s, pause_version = pause_version + 1,
                host_input = NULL, guest_input = NULL,
                host_input_seq = host_input_seq + 1, guest_input_seq = guest_input_seq + 1
            WHERE match_id = %s
            RETURNING pause_version
            """,
            (Jsonb(pause_state) if pause_state else None, match_id),
        ).fetchone()
        assert row is not None
        return int(row["pause_version"])

    def write_input(self, conn: psycopg.Connection, match_id: str, seat: int, control: dict[str, Any]) -> list[int] | None:
        """Forward an input to the owning worker; returns both seats' stored input sequences."""
        col = "host" if seat == 1 else "guest"
        row = conn.execute(
            f"UPDATE hyper_puck_matches SET {col}_input = %s, {col}_input_seq = {col}_input_seq + 1, updated_at = NOW() "
            "WHERE match_id = %s RETURNING host_input_seq, guest_input_seq",
            (Jsonb(control), match_id),
        ).fetchone()
        return [int(row["host_input_seq"]), int(row["guest_input_seq"])] if row else None

    def save_owned(self, conn: psycopg.Connection, worker_id: str, owned: list[dict[str, Any]]) -> dict[str, list[int]]:
        """Renew this worker's leases and store the controls it simulates with.

        Returns the input sequences already reflected in the owner's memory. An input another
        worker stored that the owner has not applied yet is kept, and its sequence not returned.
        """
        if not owned:
            return {}
        ids = [m["match_id"] for m in owned]
        stored = {
            row["match_id"]: (int(row["host_input_seq"]), int(row["guest_input_seq"]))
            for row in conn.execute(
                "SELECT match_id, host_input_seq, guest_input_seq FROM hyper_puck_matches WHERE match_id = ANY(%s)", (ids,)
            ).fetchall()
        }
        applied: dict[str, list[int]] = {}
        controls: tuple[list[Jsonb | None], list[Jsonb | None]] = ([], [])
        for m in owned:
            seqs = list(m["input_seq"])
            for i in range(2):
                current = stored.get(m["match_id"], seqs)[i]
                waiting = current > seqs[i]
                controls[i].append(None if waiting else Jsonb(m["controls"][i]))
                if not waiting:
                    seqs[i] = max(seqs[i], current + 1)
            applied[m["match_id"]] = seqs
        conn.execute(
            """
            UPDATE hyper_puck_matches AS m SET owner_worker = %s, owner_lease_until = v.lease, sim_at = v.sim_at,
                host_input = COALESCE(v.host_input, m.host_input),
                guest_input = COALESCE(v.guest_input, m.guest_input),
                host_input_seq = m.host_input_seq + (v.host_input IS NOT NULL)::int,
                guest_input_seq = m.guest_input_seq + (v.guest_input IS NOT NULL)::int
            FROM unnest(%s::text[], %s::float8[], %s::float8[], %s::jsonb[], %s::jsonb[])
                AS v(match_id, lease, sim_at, host_input, guest_input)
            WHERE m.match_id = v.match_id
            """,
            (worker_id, ids, [m["owner_lease_until"] for m in owned], [m["sim_at"] for m in owned], *controls),
        )
        return applied

    def touch_seen(self, conn: psycopg.Connection, match_id: str, seat: int, now: float) -> None:
        col = "host" if seat == 1 else "guest"
        conn.execute(
            f"UPDATE hyper_puck_matches SET {col}_last_seen_at = GREATEST({col}_last_seen_at, %s) WHERE match_id = %s",
            (now, match_id),
        )

    def delete_matches(self, conn: psycopg.Connection, ids: list[str]) -> None:
        if ids:
            conn.execute("DELETE FROM hyper_puck_matches WHERE match_id = ANY(%s)", (ids,))

    # ---- rewards -------------------------------------------------------
    def claim(self, conn: psycopg.Connection, match_id: str, player_key: str, outcome: str) -> bool:
        row = conn.execute(
            """
            INSERT INTO hyper_puck_reward_claims (match_id, player_key, outcome) VALUES (%s, %s, %s)
            ON CONFLICT (match_id, player_key) DO NOTHING RETURNING match_id
            """,
            (match_id, player_key, outcome),
        ).fetchone()
        return row is not None

    def claims(self, conn: psycopg.Connection, match_id: str) -> list[dict[str, Any]]:
        return conn.execute(
            "SELECT player_key, outcome, claimed_at FROM hyper_puck_reward_claims WHERE match_id = %s ORDER BY player_key",
            (match_id,),
        ).fetchall()


def decode_json(value: Any) -> Any:
    if isinstance(value, (str, bytes)):
        return json.loads(value)
    return value


store = Store()
