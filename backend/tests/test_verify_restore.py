"""Read-only restore verification tool (feedback #17). Runs against disposable arena_test."""
import json
import os
import subprocess
import sys
from pathlib import Path

import psycopg
import pytest

from app import db
from tools import verify_restore

BACKEND = Path(__file__).resolve().parents[1]

PII_MARKERS = ("Drill Player", "drill-provider-id", "drill-token-hash", "drill-guest", "Drill feedback text")


@pytest.fixture()
def seeded(disposable_database):
    db.init_db()
    with db.get_connection() as connection:
        connection.execute(
            "TRUNCATE login_limits, scores, score_posts, feedback, private_feedback, wallet_badges, wallets, "
            "sessions, user_identities, users RESTART IDENTITY CASCADE"
        )
        ids = [
            connection.execute("INSERT INTO users (display_name) VALUES (%s) RETURNING id", (f"Drill Player {n}",)).fetchone()["id"]
            for n in range(3)
        ]
        for n, user_id in enumerate(ids[:2]):
            connection.execute(
                "INSERT INTO user_identities (user_id, provider, provider_user_id) VALUES (%s, 'guest', %s)",
                (user_id, f"drill-provider-id-{n}"),
            )
            connection.execute(
                "INSERT INTO sessions (token_hash, user_id, provider, expires_at) "
                "VALUES (%s, %s, 'guest', NOW() + INTERVAL '1 day')",
                (f"drill-token-hash-{n}", user_id),
            )
        for n in range(4):
            connection.execute(
                "INSERT INTO scores (player_name, score, platform, shots_made, shots_taken, user_id) "
                "VALUES ('Drill Player 0', %s, 'web', 1, 2, %s)",
                (10 + n, ids[0]),
            )
        wallet_ids = []
        for user_id, balance in zip(ids, (100, 250, 0)):
            wallet_ids.append(
                connection.execute(
                    "INSERT INTO wallets (user_id, balance) VALUES (%s, %s) RETURNING id", (user_id, balance)
                ).fetchone()["id"]
            )
        connection.execute("INSERT INTO wallets (guest_id, balance) VALUES ('drill-guest-1', 40)")
        connection.execute(
            "INSERT INTO daily_challenge_progress (wallet_id, day, challenge_id) VALUES (%s, CURRENT_DATE, 'drill')",
            (wallet_ids[0],),
        )
        connection.execute(
            "INSERT INTO wallet_badges (wallet_id, badge_id, awarded_ac) VALUES (%s, 'drill-badge', 5)",
            (wallet_ids[1],),
        )
        for table in ("feedback", "private_feedback"):
            for n in range(2):
                connection.execute(
                    f"INSERT INTO {table} (id, kind, message, player_name, platform, client_key, status, source, priority, created_at) "
                    "VALUES (nextval(pg_get_serial_sequence('feedback', 'id')), 'bug', 'Drill feedback text', 'Drill Player 1', 'web', %s, 'open', 'arena', 'P2', NOW())",
                    (f"drill-client-{n}",),
                )
        connection.commit()
    return ids


def run_cli(*args: str, env_url: str | None = None) -> subprocess.CompletedProcess:
    env = dict(os.environ)
    env["PYTHONPATH"] = str(BACKEND)
    if env_url is None:
        env.pop("DATABASE_URL", None)
    else:
        env["DATABASE_URL"] = env_url
    return subprocess.run(
        [sys.executable, "-m", "tools.verify_restore", *args],
        cwd=BACKEND, env=env, capture_output=True, text=True, timeout=60,
    )


def test_reports_expected_aggregates(seeded):
    result = verify_restore.collect(os.environ["DATABASE_URL"])
    counts = result["counts"]
    assert result["transaction_read_only"] is True
    assert result["integrity_ok"] is True
    assert result["problems"] == []
    assert counts["accounts"] == 3
    assert counts["identities"] == 2
    assert counts["sessions"] == 2
    assert counts["scores"] == 4
    assert counts["wallets"] == 4
    assert counts["total_ac"] == 390
    assert counts["negative_wallet_balances"] == 0
    assert counts["orphan_wallets"] == 0
    assert counts["feedback_reports"] == 2
    assert counts["private_feedback_reports"] == 2
    assert counts["challenges"]["daily_challenge_progress"] == 1
    assert counts["challenges"]["wallet_badges"] == 1
    assert result["missing_tables"] == []


def test_cli_outputs_clean_json_without_pii(seeded):
    proc = run_cli(env_url=os.environ["DATABASE_URL"])
    assert proc.returncode == 0, proc.stderr
    payload = json.loads(proc.stdout)
    assert payload["counts"]["accounts"] == 3
    for marker in PII_MARKERS:
        assert marker not in proc.stdout
    assert "local_ci_only" not in proc.stdout + proc.stderr
    assert "postgres://" not in proc.stdout + proc.stderr


def test_check_never_writes(seeded):
    url = os.environ["DATABASE_URL"]
    before = verify_restore.collect(url)["counts"]
    verify_restore.collect(url)
    with psycopg.connect(url) as connection:
        connection.execute("BEGIN READ ONLY")
        with pytest.raises(psycopg.errors.ReadOnlySqlTransaction):
            connection.execute("DELETE FROM scores")
        connection.rollback()
    assert verify_restore.collect(url)["counts"] == before


def test_detects_negative_balance_and_orphan_wallet(seeded):
    url = os.environ["DATABASE_URL"]
    with psycopg.connect(url) as connection:
        connection.execute("ALTER TABLE wallets DROP CONSTRAINT wallets_balance_check")
        connection.execute("ALTER TABLE wallets DROP CONSTRAINT wallets_user_id_fkey")
        connection.execute("UPDATE wallets SET balance = -5 WHERE user_id = %s", (seeded[2],))
        connection.execute("INSERT INTO wallets (user_id, balance) VALUES (999999, 7)")
        connection.commit()
    try:
        proc = run_cli("--database-url", url)
        assert proc.returncode == 3, proc.stderr
        payload = json.loads(proc.stdout)
        assert payload["counts"]["negative_wallet_balances"] == 1
        assert payload["counts"]["orphan_wallets"] == 1
        assert payload["integrity_ok"] is False
        assert sorted(payload["problems"]) == ["negative_wallet_balances", "orphan_wallets"]
    finally:
        with psycopg.connect(url) as connection:
            connection.execute("DELETE FROM wallets WHERE user_id = 999999 OR balance < 0")
            connection.execute("ALTER TABLE wallets ADD CONSTRAINT wallets_balance_check CHECK (balance >= 0)")
            connection.execute(
                "ALTER TABLE wallets ADD CONSTRAINT wallets_user_id_fkey "
                "FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE"
            )
            connection.commit()


def test_missing_url_and_bad_connection_do_not_leak(seeded):
    proc = run_cli()
    assert proc.returncode == 2
    assert proc.stdout == ""
    proc = run_cli("--database-url", "postgres://arena:secretpw@127.0.0.1:1/arena_drill_missing")
    assert proc.returncode == 1
    assert "secretpw" not in proc.stdout + proc.stderr
    assert proc.stdout == ""
