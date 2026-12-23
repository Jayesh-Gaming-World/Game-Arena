import os
from time import sleep

import psycopg
from psycopg.rows import dict_row


def database_url() -> str:
    url = os.environ.get("DATABASE_URL", "").strip()
    if not url:
        raise RuntimeError("DATABASE_URL is required")
    return url


def get_connection() -> psycopg.Connection:
    return psycopg.connect(database_url(), row_factory=dict_row)


def init_db() -> None:
    last_error: Exception | None = None
    for attempt in range(1, 21):
        try:
            with get_connection() as connection:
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
                    "CREATE INDEX IF NOT EXISTS idx_scores_score ON scores (score DESC, created_at ASC)"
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
                connection.commit()
            from tools import init_tools

            init_tools()
            return
        except Exception as error:  # noqa: BLE001 - startup retry until Postgres accepts connections
            last_error = error
            if attempt == 20:
                break
            sleep(1)
    raise RuntimeError("Postgres is not ready") from last_error
