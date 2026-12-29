"""Score, leaderboard and score-submission throttle schema."""

from __future__ import annotations

from psycopg import Connection


def init_scores_schema(connection: Connection) -> None:
    connection.execute(
        """
        CREATE TABLE IF NOT EXISTS scores (
            id SERIAL PRIMARY KEY,
            player_name TEXT NOT NULL,
            score INTEGER NOT NULL,
            platform TEXT NOT NULL,
            shots_made INTEGER NOT NULL,
            shots_taken INTEGER NOT NULL,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
        """
    )
    connection.execute(
        "ALTER TABLE scores ADD COLUMN IF NOT EXISTS user_id INTEGER REFERENCES users (id)"
    )
    # Existing rows are Fast Hoops scores; each other game keeps its own leaderboard.
    connection.execute(
        "ALTER TABLE scores ADD COLUMN IF NOT EXISTS game TEXT NOT NULL DEFAULT 'basketball'"
    )
    # Optional Cricket Smash details shown on its leaderboard rows.
    connection.execute("ALTER TABLE scores ADD COLUMN IF NOT EXISTS overs INTEGER")
    connection.execute("ALTER TABLE scores ADD COLUMN IF NOT EXISTS result TEXT")
    connection.execute(
        "CREATE INDEX IF NOT EXISTS idx_scores_game ON scores (game, score DESC, created_at ASC)"
    )
    connection.execute(
        "CREATE INDEX IF NOT EXISTS idx_scores_score ON scores (score DESC, created_at ASC)"
    )
    connection.execute(
        "CREATE INDEX IF NOT EXISTS idx_scores_user ON scores (user_id, created_at DESC)"
    )
    connection.execute(
        """
        CREATE TABLE IF NOT EXISTS score_posts (
            id SERIAL PRIMARY KEY,
            client_key TEXT NOT NULL,
            posted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
        """
    )
    connection.execute(
        "CREATE INDEX IF NOT EXISTS idx_score_posts_client ON score_posts (client_key, posted_at)"
    )
