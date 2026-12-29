"""User identities, sessions and authentication throttling schema."""

from __future__ import annotations

from psycopg import Connection

from app.db import column_exists


def init_identity_schema(connection: Connection) -> None:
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
    if not column_exists(connection, "user_identities", "email"):
        connection.execute("ALTER TABLE user_identities ADD COLUMN IF NOT EXISTS email TEXT")
    if not column_exists(connection, "user_identities", "email_verified"):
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


def init_login_limits_schema(connection: Connection) -> None:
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
