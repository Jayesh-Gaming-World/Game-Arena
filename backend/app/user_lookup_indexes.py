"""Online indexes for account, developer and presence user-ID lookups.

Run only after all three tables exist. PostgreSQL concurrent index commands
must execute outside a transaction block; normal reads and writes can continue
while the build scans or waits for older transactions. An already valid index
requires no DDL, including on serverless cold starts.
"""
from __future__ import annotations

from time import sleep

import psycopg
from psycopg import sql
from psycopg.rows import dict_row

from app.db import database_url


USER_LOOKUP_INDEXES = (
    ("idx_user_identities_user", "user_identities"),
    ("idx_sessions_user", "sessions"),
    ("idx_active_player_sessions_user", "active_player_sessions"),
)


def _index_state(connection: psycopg.Connection, name: str, table: str):
    return connection.execute(
        """
        SELECT i.indisvalid AND i.indisready AS usable,
               i.indrelid = to_regclass(%s)
               AND NOT i.indisunique
               AND i.indnkeyatts = 1 AND i.indnatts = 1
               AND i.indpred IS NULL AND i.indexprs IS NULL
               AND am.amname = 'btree'
               AND i.indkey[0] = a.attnum AS expected_definition
        FROM pg_index i
        JOIN pg_class c ON c.oid = i.indexrelid
        JOIN pg_am am ON am.oid = c.relam
        JOIN pg_attribute a ON a.attrelid = i.indrelid
          AND a.attname = 'user_id' AND NOT a.attisdropped
        WHERE i.indexrelid = to_regclass(%s)
        """,
        (table, name),
    ).fetchone()


def _all_usable(connection: psycopg.Connection) -> bool:
    for name, table in USER_LOOKUP_INDEXES:
        state = _index_state(connection, name, table)
        if state is None or not state["expected_definition"] or not state["usable"]:
            return False
    return True


def _build_missing(connection: psycopg.Connection) -> None:
    for name, table in USER_LOOKUP_INDEXES:
        state = _index_state(connection, name, table)
        if state is not None and not state["expected_definition"]:
            raise RuntimeError(f"Unexpected definition for lookup index {name}")
        if state is not None and state["usable"]:
            continue

        if state is None:
            connection.execute(
                sql.SQL("CREATE INDEX CONCURRENTLY IF NOT EXISTS {} ON {} (user_id)").format(
                    sql.Identifier(name), sql.Identifier(table)
                )
            )
        else:
            # A cancelled concurrent build can leave an invalid index behind.
            # If an administrator (or a worker whose coordinator connection was
            # lost) is still building it, do not try to repair an active build.
            if connection.execute(
                """
                SELECT 1 FROM pg_stat_progress_create_index
                WHERE index_relid = to_regclass(%s)
                """,
                (name,),
            ).fetchone():
                raise RuntimeError(f"Lookup index build already running: {name}")
            # PostgreSQL supports concurrently repairing an invalid index.
            connection.execute(
                sql.SQL("REINDEX INDEX CONCURRENTLY {}").format(sql.Identifier(name))
            )

        state = _index_state(connection, name, table)
        if state is None or not state["expected_definition"] or not state["usable"]:
            raise RuntimeError(f"Lookup index is not usable yet: {name}")


def ensure_user_lookup_indexes() -> None:
    url = database_url()
    with psycopg.connect(url, autocommit=True, row_factory=dict_row) as ddl:
        if _all_usable(ddl):
            return

        # Coordinate cold starts using a transaction-level advisory lock on a
        # second connection. A session lock on the DDL connection would be
        # unsafe with transaction poolers (e.g. Neon's PgBouncer endpoint).
        # Only the coordinator holds a lock; it never reads/writes target
        # tables or retains a snapshot (READ COMMITTED).
        with psycopg.connect(url, autocommit=True, row_factory=dict_row) as coordinator:
            for _ in range(60):
                with coordinator.transaction():
                    coordinator.execute("SET TRANSACTION ISOLATION LEVEL READ COMMITTED")
                    acquired = coordinator.execute(
                        "SELECT pg_try_advisory_xact_lock(242, 1) AS acquired"
                    ).fetchone()["acquired"]
                    if acquired:
                        # Reinspect under the mutex. Closing the coordinator
                        # transaction releases the advisory lock even on error.
                        _build_missing(ddl)
                        return
                # Never block on an advisory lock: a waiting SELECT could
                # retain an old snapshot and stall CREATE INDEX CONCURRENTLY.
                # End that transaction before sleeping or checking progress.
                if _all_usable(ddl):
                    return
                sleep(1)
    raise RuntimeError("Timed out waiting for user lookup index migration")
