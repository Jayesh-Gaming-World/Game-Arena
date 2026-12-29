"""Club queue and live-match schema; uses the caller's transaction."""

from __future__ import annotations

from psycopg import Connection


def init_club_schema(connection: Connection) -> None:
    connection.execute("""
        CREATE TABLE IF NOT EXISTS club_queue (
            id BIGSERIAL PRIMARY KEY, owner TEXT NOT NULL,
            game TEXT NOT NULL, ticket TEXT UNIQUE NOT NULL, rival TEXT,
            seen DOUBLE PRECISION NOT NULL, start_at DOUBLE PRECISION,
            score INTEGER NOT NULL DEFAULT 0, finished BOOLEAN DEFAULT FALSE,
            left_game BOOLEAN DEFAULT FALSE, ready_until DOUBLE PRECISION DEFAULT 0,
            room TEXT, UNIQUE(owner, game)
        )
    """)
    connection.execute(
        """
        CREATE TABLE IF NOT EXISTS club_live (
            room TEXT PRIMARY KEY, game TEXT NOT NULL, state JSONB NOT NULL,
            updated_at DOUBLE PRECISION NOT NULL
        )
        """
    )
    connection.execute("CREATE INDEX IF NOT EXISTS club_queue_room ON club_queue(room)")
    # Post-match rematch votes for shared tables ('' / want / no).
    connection.execute(
        "ALTER TABLE club_queue ADD COLUMN IF NOT EXISTS rematch TEXT NOT NULL DEFAULT ''"
    )
    # Latest car position in a live race.
    connection.execute(
        "ALTER TABLE club_queue ADD COLUMN IF NOT EXISTS car JSONB"
    )
