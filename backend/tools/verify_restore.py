"""Read-only aggregate integrity check for restore and rollback drills.

Usage (from the backend/ directory):

    DATABASE_URL=postgres://... python -m tools.verify_restore
    python -m tools.verify_restore --database-url postgres://...

The target is read inside a single `BEGIN READ ONLY` transaction that is
always rolled back, so the check can never modify the database. Output is a
JSON document of aggregate counts only: no player rows, names, emails,
tokens or connection details are printed.

Exit codes: 0 checks ran and integrity holds, 1 connection or query failure,
2 invalid configuration, 3 checks ran but found negative balances or orphan
wallets.
"""

from __future__ import annotations

import argparse
import json
import os
import sys
from datetime import datetime, timezone

import psycopg

CONNECT_TIMEOUT_SECONDS = 10
STATEMENT_TIMEOUT_MS = 30000

# table -> output key. Only COUNT(*) is ever selected.
SIMPLE_COUNTS: tuple[tuple[str, str], ...] = (
    ("users", "accounts"),
    ("user_identities", "identities"),
    ("sessions", "sessions"),
    ("scores", "scores"),
    ("feedback", "feedback_reports"),
    ("private_feedback", "private_feedback_reports"),
)

CHALLENGE_TABLES: tuple[str, ...] = (
    "daily_challenge_progress",
    "daily_extra_challenge_claims",
    "daily_extra_challenge_sets",
    "daily_challenge_events",
    "bullseye_challenge_progress",
    "bullseye_challenge_claims",
    "bullseye_challenge_events",
    "galaxy_challenge_progress",
    "galaxy_challenge_claims",
    "galaxy_challenge_events",
    "turbo_challenge_progress",
    "turbo_challenge_claims",
    "turbo_challenge_events",
    "game_challenge_progress",
    "game_challenge_claims",
    "game_challenge_events",
    "wallet_badges",
)


def _table_exists(connection: psycopg.Connection, table: str) -> bool:
    row = connection.execute("SELECT to_regclass(%s) IS NOT NULL", (f"public.{table}",)).fetchone()
    return bool(row and row[0])


def _count(connection: psycopg.Connection, table: str) -> int | None:
    if not _table_exists(connection, table):
        return None
    # Table names come only from the constants above, never from input.
    row = connection.execute(f'SELECT count(*) FROM public."{table}"').fetchone()
    return int(row[0])


def collect(database_url: str) -> dict:
    """Run every aggregate check inside one read-only transaction."""
    counts: dict = {}
    with psycopg.connect(
        database_url,
        connect_timeout=CONNECT_TIMEOUT_SECONDS,
        options=f"-c statement_timeout={STATEMENT_TIMEOUT_MS} -c default_transaction_read_only=on",
    ) as connection:
        connection.execute("BEGIN READ ONLY")
        try:
            read_only = connection.execute("SHOW transaction_read_only").fetchone()[0] == "on"
            for table, key in SIMPLE_COUNTS:
                counts[key] = _count(connection, table)
            if _table_exists(connection, "wallets"):
                row = connection.execute(
                    """
                    SELECT count(*), coalesce(sum(balance), 0),
                           count(*) FILTER (WHERE balance < 0)
                    FROM wallets
                    """
                ).fetchone()
                counts["wallets"] = int(row[0])
                counts["total_ac"] = int(row[1])
                counts["negative_wallet_balances"] = int(row[2])
                row = connection.execute(
                    """
                    SELECT count(*) FROM wallets w
                    LEFT JOIN users u ON u.id = w.user_id
                    WHERE w.user_id IS NOT NULL AND u.id IS NULL
                    """
                ).fetchone()
                counts["orphan_wallets"] = int(row[0])
            else:
                counts["wallets"] = None
                counts["total_ac"] = None
                counts["negative_wallet_balances"] = None
                counts["orphan_wallets"] = None
            counts["challenges"] = {table: _count(connection, table) for table in CHALLENGE_TABLES}
        finally:
            connection.execute("ROLLBACK")

    problems = []
    if counts.get("negative_wallet_balances"):
        problems.append("negative_wallet_balances")
    if counts.get("orphan_wallets"):
        problems.append("orphan_wallets")
    missing = [key for key, value in counts.items() if value is None and key != "challenges"]
    missing += [f"challenges.{k}" for k, v in counts["challenges"].items() if v is None]
    return {
        "checked_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "transaction_read_only": read_only,
        "counts": counts,
        "missing_tables": missing,
        "integrity_ok": not problems and read_only,
        "problems": problems,
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Read-only aggregate integrity check for restore drills.")
    parser.add_argument(
        "--database-url",
        default=None,
        help="Target Postgres URL. Defaults to DATABASE_URL. Never printed.",
    )
    args = parser.parse_args(argv)
    url = (args.database_url or os.environ.get("DATABASE_URL", "")).strip()
    if not url:
        print("verify_restore: DATABASE_URL or --database-url is required", file=sys.stderr)
        return 2
    try:
        result = collect(url)
    except Exception as error:  # noqa: BLE001 - never echo connection strings or SQL errors
        print(f"verify_restore failed: {type(error).__name__}", file=sys.stderr)
        return 1
    print(json.dumps(result, indent=2, sort_keys=True))
    return 0 if result["integrity_ok"] else 3


if __name__ == "__main__":
    sys.exit(main())
