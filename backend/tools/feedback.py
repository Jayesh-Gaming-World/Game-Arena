"""Feedback tool: store bug reports and feature requests in Postgres."""

from __future__ import annotations

import os
from typing import Any

import psycopg
from psycopg.rows import dict_row

DEFAULT_DATABASE_URL = "postgresql://minibasketball:minibasketball@127.0.0.1:5432/minibasketball"


def database_url() -> str:
    return os.environ.get("DATABASE_URL", DEFAULT_DATABASE_URL)


def get_connection() -> psycopg.Connection:
    return psycopg.connect(database_url(), row_factory=dict_row)


def init_feedback_db() -> None:
    with get_connection() as connection:
        connection.execute(
            """
            CREATE TABLE IF NOT EXISTS feedback (
                id SERIAL PRIMARY KEY,
                player_name TEXT NOT NULL,
                kind TEXT NOT NULL CHECK (kind IN ('bug', 'feature')),
                message TEXT NOT NULL,
                platform TEXT NOT NULL,
                created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
            )
            """
        )
        connection.commit()


def submit_feedback(
    *,
    player_name: str,
    kind: str,
    message: str,
    platform: str,
) -> dict[str, Any]:
    with get_connection() as connection:
        row = connection.execute(
            """
            INSERT INTO feedback (player_name, kind, message, platform)
            VALUES (%s, %s, %s, %s)
            RETURNING id, player_name, kind, message, platform, created_at
            """,
            (player_name, kind, message, platform),
        ).fetchone()
        connection.commit()
    if row is None:
        raise RuntimeError("feedback insert returned no row")
    created = dict(row)
    created["created_at"] = created["created_at"].isoformat()
    return created


def list_feedback(limit: int = 20) -> list[dict[str, Any]]:
    with get_connection() as connection:
        rows = connection.execute(
            """
            SELECT id, player_name, kind, message, platform, created_at
            FROM feedback
            ORDER BY created_at DESC, id DESC
            LIMIT %s
            """,
            (limit,),
        ).fetchall()
    results = []
    for row in rows:
        item = dict(row)
        item["created_at"] = item["created_at"].isoformat()
        results.append(item)
    return results
