import logging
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


# Readiness probes must answer quickly even when Postgres is down or hung.
READINESS_TIMEOUT_SECONDS = 2
READINESS_QUERY = "SELECT 1"


def check_database_ready(timeout_seconds: int = READINESS_TIMEOUT_SECONDS) -> bool:
    """Run a bounded ``SELECT 1``. True when Postgres answers, False on any failure.

    Never raises and never returns error details, so callers cannot leak
    connection strings, hostnames or SQL errors.

    The statement timeout is set inside the transaction, not as a libpq startup
    ``options`` parameter: connection poolers such as Neon's PgBouncer endpoint
    reject that parameter and refuse the whole connection.
    """
    try:
        timeout = max(1, int(timeout_seconds))
        with psycopg.connect(
            database_url(),
            connect_timeout=timeout,
        ) as connection:
            # Transaction-local, so it cannot leak into a pooled server session.
            connection.execute(f"SET LOCAL statement_timeout = {timeout * 1000}")
            row = connection.execute(READINESS_QUERY).fetchone()
        return row is not None and row[0] == 1
    except Exception as error:  # noqa: BLE001 - any failure means "not ready"
        # Log the class only: messages can carry hostnames or connection strings.
        logging.getLogger("uvicorn.error").warning("Readiness check failed: %s", type(error).__name__)
        return False


def init_db() -> None:
    from app.dev_test_suites import init_test_suites_schema
    from app.game_control import init_game_control

    last_error: Exception | None = None
    for attempt in range(1, 21):
        try:
            with get_connection() as connection:
                init_game_control(connection)
                init_test_suites_schema(connection)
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
                connection.execute(
                    """
                    CREATE TABLE IF NOT EXISTS users (
                        id SERIAL PRIMARY KEY,
                        display_name TEXT NOT NULL,
                        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
                    )
                    """
                )
                connection.execute(
                    """
                    CREATE TABLE IF NOT EXISTS user_identities (
                        id SERIAL PRIMARY KEY,
                        user_id INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
                        provider TEXT NOT NULL,
                        provider_user_id TEXT NOT NULL,
                        UNIQUE (provider, provider_user_id)
                    )
                    """
                )
                # The public name a player picked (display_name mirrors it) and the private
                # provider profile name. gamer_id_set_at stays NULL until the player chooses.
                # Run once: even "IF NOT EXISTS" DDL locks users, which can deadlock live requests.
                if connection.execute("SELECT to_regclass('idx_gamer_id_changes_user') AS done").fetchone()["done"] is None:
                    connection.execute("ALTER TABLE users ADD COLUMN IF NOT EXISTS oauth_name TEXT")
                    connection.execute("ALTER TABLE users ADD COLUMN IF NOT EXISTS gamer_id TEXT")
                    connection.execute("ALTER TABLE users ADD COLUMN IF NOT EXISTS gamer_id_set_at TIMESTAMPTZ")
                    connection.execute(
                        "CREATE UNIQUE INDEX IF NOT EXISTS users_gamer_id_lower_uidx "
                        "ON users (LOWER(gamer_id)) WHERE gamer_id IS NOT NULL"
                    )
                    connection.execute(
                        """
                        CREATE TABLE IF NOT EXISTS gamer_id_changes (
                            id SERIAL PRIMARY KEY,
                            user_id INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
                            old_gamer_id TEXT NOT NULL,
                            new_gamer_id TEXT NOT NULL,
                            changed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
                        )
                        """
                    )
                    connection.execute(
                        "CREATE INDEX IF NOT EXISTS idx_gamer_id_changes_user "
                        "ON gamer_id_changes (user_id, changed_at)"
                    )
                # OAuth email kept privately on each provider identity (google, facebook, apple).
                # Never returned by public endpoints; used later for server-side dev whitelisting.
                connection.execute("ALTER TABLE user_identities ADD COLUMN IF NOT EXISTS email TEXT")
                connection.execute(
                    "ALTER TABLE user_identities ADD COLUMN IF NOT EXISTS email_verified BOOLEAN NOT NULL DEFAULT FALSE"
                )
                connection.execute(
                    """
                    CREATE TABLE IF NOT EXISTS sessions (
                        token_hash TEXT PRIMARY KEY,
                        user_id INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
                        provider TEXT NOT NULL,
                        expires_at TIMESTAMPTZ NOT NULL,
                        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
                    )
                    """
                )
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
                connection.execute(
                    """
                    CREATE TABLE IF NOT EXISTS login_limits (
                        client_key TEXT PRIMARY KEY,
                        attempts INTEGER NOT NULL,
                        expires_at TIMESTAMPTZ NOT NULL
                    )
                    """
                )
                connection.execute("CREATE INDEX IF NOT EXISTS idx_login_expiry ON login_limits (expires_at)")
                connection.commit()
            from app.wallet import init_wallet
            from tools import init_tools

            init_wallet()
            from app.dev_ac_reload import init_dev_ac_reload

            init_dev_ac_reload()
            from app.boosts import init_boosts

            init_boosts()
            from app.boost_prices import init_boost_prices

            init_boost_prices()
            from app.garage import init_garage

            init_garage()
            from app.game_challenges import init_game_challenges

            init_game_challenges()
            init_tools()
            from app.presence import init_presence

            init_presence()
            from app.game_metrics import init_game_metrics

            init_game_metrics()
            from app.contributors import init_contributors

            init_contributors()
            from app.pr_lifecycle import init_pr_lifecycle

            init_pr_lifecycle()
            from app.bot_collaboration import init_bot_collaboration

            init_bot_collaboration()
            from app.dev_git_workflow import init_workflow_monitor

            init_workflow_monitor()
            from app.ci_queue import init_ci_queue

            init_ci_queue()

            # All referenced tables exist and schema transactions are committed.
            # Build these lookup indexes outside a transaction to allow ordinary writes.
            from app.user_lookup_indexes import ensure_user_lookup_indexes

            ensure_user_lookup_indexes()

            from app.review_knowledge import init_review_knowledge

            init_review_knowledge()
            return
        except Exception as error:  # noqa: BLE001 - startup retry until Postgres accepts connections
            last_error = error
            if attempt == 20:
                break
            sleep(1)
    raise RuntimeError("Postgres is not ready") from last_error
