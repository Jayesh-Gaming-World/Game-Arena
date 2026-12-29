import logging
import os
from time import sleep

import psycopg
from psycopg.rows import dict_row

from app.startup_ddl import SchemaConnection


def database_url() -> str:
    url = os.environ.get("DATABASE_URL", "").strip()
    if not url:
        raise RuntimeError("DATABASE_URL is required")
    return url


def get_connection() -> psycopg.Connection:
    return psycopg.connect(database_url(), row_factory=dict_row)


def get_schema_connection() -> SchemaConnection:
    """For init functions: skips DDL that is already applied, without locking the table."""
    return SchemaConnection.connect(database_url(), row_factory=dict_row)


def column_exists(connection: psycopg.Connection, table: str, column: str) -> bool:
    return connection.execute(
        """
        SELECT 1 FROM pg_attribute
        WHERE attrelid = to_regclass(%s) AND attname = %s
          AND attnum > 0 AND NOT attisdropped
        """,
        (table, column),
    ).fetchone() is not None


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
    from app.schema_registry import initialize_core_schema, initialize_feature_schemas

    last_error: Exception | None = None
    for attempt in range(1, 21):
        try:
            with get_schema_connection() as connection:
                initialize_core_schema(
                    connection,
                    init_game_control=init_game_control,
                    init_test_suites_schema=init_test_suites_schema,
                )
                connection.commit()
            initialize_feature_schemas()
            return
        except Exception as error:  # noqa: BLE001 - startup retry until Postgres accepts connections
            last_error = error
            if attempt == 20:
                break
            sleep(1)
    raise RuntimeError("Postgres is not ready") from last_error
