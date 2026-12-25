import os
import subprocess
import sys
from pathlib import Path

import pytest

from app import db
from app.retention import RetentionConfigError, ensure_retention_schema, run_retention_cleanup

BACKEND = Path(__file__).resolve().parents[1]


@pytest.fixture()
def database(disposable_database):
    db.init_db()
    ensure_retention_schema()
    with db.get_connection() as connection:
        connection.execute(
            "TRUNCATE login_limits, scores, score_posts, feedback, private_feedback, wallet_badges, wallets, sessions, user_identities, users RESTART IDENTITY CASCADE"
        )
        user = connection.execute("INSERT INTO users (display_name) VALUES ('Retention') RETURNING id").fetchone()
        connection.commit()
    return int(user["id"])


def add_session(user_id: int, token_hash: str, expires_sql: str) -> None:
    with db.get_connection() as connection:
        connection.execute(
            f"INSERT INTO sessions (token_hash, user_id, provider, expires_at) VALUES (%s, %s, 'guest', {expires_sql})",
            (token_hash, user_id),
        )
        connection.commit()


def add_report(status: str, created_days_ago: int, closed_days_ago: int | None = None, hold: bool = False,
               table: str = "private_feedback") -> int:
    with db.get_connection() as connection:
        row = connection.execute(
            f"""
            INSERT INTO {table} (id, kind, message, player_name, platform, client_key, status, source, priority, created_at)
            VALUES (nextval(pg_get_serial_sequence('feedback', 'id')), 'bug', 'retention test', 'Player', 'web', 'test', %s, 'game', 'P2', NOW() - (%s * INTERVAL '1 day'))
            RETURNING id
            """,
            (status, created_days_ago),
        ).fetchone()
        if closed_days_ago is not None and table == "private_feedback":
            connection.execute(
                "UPDATE private_feedback SET closed_at = NOW() - (%s * INTERVAL '1 day') WHERE id = %s",
                (closed_days_ago, row["id"]),
            )
        if hold:
            connection.execute("UPDATE private_feedback SET retention_hold = TRUE WHERE id = %s", (row["id"],))
        connection.commit()
    return int(row["id"])


def session_hashes() -> set[str]:
    with db.get_connection() as connection:
        return {row["token_hash"] for row in connection.execute("SELECT token_hash FROM sessions").fetchall()}


def report_ids(table: str = "private_feedback") -> set[int]:
    with db.get_connection() as connection:
        return {int(row["id"]) for row in connection.execute(f"SELECT id FROM {table}").fetchall()}


def test_expired_sessions_removed_and_active_sessions_survive(database):
    add_session(database, "expired", "NOW() - INTERVAL '1 minute'")
    add_session(database, "long-expired", "NOW() - INTERVAL '40 days'")
    add_session(database, "active", "NOW() + INTERVAL '1 hour'")
    add_session(database, "active-long", "NOW() + INTERVAL '30 days'")

    result = run_retention_cleanup()

    assert result.expired_sessions == 2
    assert session_hashes() == {"active", "active-long"}


def test_aged_closed_private_reports_removed_others_survive(database):
    aged_closed = add_report("closed", created_days_ago=200, closed_days_ago=91)
    recent_closed = add_report("closed", created_days_ago=200, closed_days_ago=10)
    held_closed = add_report("closed", created_days_ago=300, closed_days_ago=250, hold=True)
    old_open = add_report("open", created_days_ago=400)
    old_in_progress = add_report("in_progress", created_days_ago=400)
    old_fixed = add_report("fixed", created_days_ago=400)
    old_deployed = add_report("deployed", created_days_ago=400)
    legacy_public = add_report("closed", created_days_ago=400, table="feedback")

    result = run_retention_cleanup()

    assert result.closed_private_reports == 1
    assert result.held_closed_private_reports == 1
    assert report_ids() == {recent_closed, held_closed, old_open, old_in_progress, old_fixed, old_deployed}
    assert aged_closed not in report_ids()
    assert report_ids("feedback") == {legacy_public}


def test_retention_window_counts_from_closure_not_submission(database):
    # Submitted long ago, closed just now through a status update: must survive.
    report = add_report("open", created_days_ago=365)
    with db.get_connection() as connection:
        connection.execute("UPDATE private_feedback SET status = 'closed' WHERE id = %s", (report,))
        stamped = connection.execute("SELECT closed_at FROM private_feedback WHERE id = %s", (report,)).fetchone()
        connection.commit()
    assert stamped["closed_at"] is not None

    run_retention_cleanup()

    assert report in report_ids()


def test_reopened_report_clears_closed_at_and_survives(database):
    report = add_report("closed", created_days_ago=300, closed_days_ago=200)
    with db.get_connection() as connection:
        connection.execute("UPDATE private_feedback SET status = 'in_progress' WHERE id = %s", (report,))
        stamped = connection.execute("SELECT closed_at FROM private_feedback WHERE id = %s", (report,)).fetchone()
        connection.commit()
    assert stamped["closed_at"] is None

    run_retention_cleanup()

    assert report in report_ids()


def test_custom_retention_window(database, monkeypatch):
    closed_40 = add_report("closed", created_days_ago=60, closed_days_ago=40)
    closed_20 = add_report("closed", created_days_ago=60, closed_days_ago=20)
    monkeypatch.setenv("RETENTION_CLOSED_REPORT_DAYS", "30")

    result = run_retention_cleanup()

    assert result.closed_report_days == 30
    assert report_ids() == {closed_20}
    assert closed_40 not in report_ids()


@pytest.mark.parametrize("value", ["0", "-5", "abc"])
def test_invalid_retention_window_rejected_without_deleting(database, monkeypatch, value):
    add_session(database, "expired", "NOW() - INTERVAL '1 day'")
    monkeypatch.setenv("RETENTION_CLOSED_REPORT_DAYS", value)

    with pytest.raises(RetentionConfigError):
        run_retention_cleanup()

    assert session_hashes() == {"expired"}


def test_dry_run_reports_counts_without_deleting(database):
    add_session(database, "expired", "NOW() - INTERVAL '1 day'")
    add_session(database, "active", "NOW() + INTERVAL '1 day'")
    aged_closed = add_report("closed", created_days_ago=120, closed_days_ago=100)

    result = run_retention_cleanup(dry_run=True)

    assert result.dry_run is True
    assert result.expired_sessions == 1
    assert result.closed_private_reports == 1
    assert session_hashes() == {"expired", "active"}
    assert aged_closed in report_ids()


def test_cleanup_is_idempotent(database):
    add_session(database, "expired", "NOW() - INTERVAL '1 day'")
    add_report("closed", created_days_ago=120, closed_days_ago=100)
    run_retention_cleanup()

    again = run_retention_cleanup()

    assert again.expired_sessions == 0
    assert again.closed_private_reports == 0


def test_cli_dry_run_and_purge(database):
    add_session(database, "expired", "NOW() - INTERVAL '1 day'")
    add_session(database, "active", "NOW() + INTERVAL '1 day'")
    env = {**os.environ, "PYTHONPATH": str(BACKEND)}

    dry = subprocess.run(
        [sys.executable, "-m", "tools.cleanup_retention", "--dry-run"],
        cwd=BACKEND, env=env, capture_output=True, text=True, check=False,
    )
    assert dry.returncode == 0, dry.stderr
    assert '"dry_run": true' in dry.stdout
    assert "expired" in session_hashes()

    real = subprocess.run(
        [sys.executable, "-m", "tools.cleanup_retention"],
        cwd=BACKEND, env=env, capture_output=True, text=True, check=False,
    )
    assert real.returncode == 0, real.stderr
    assert '"expired_sessions": 1' in real.stdout
    assert session_hashes() == {"active"}

    bad = subprocess.run(
        [sys.executable, "-m", "tools.cleanup_retention", "--closed-report-days", "0"],
        cwd=BACKEND, env=env, capture_output=True, text=True, check=False,
    )
    assert bad.returncode == 2
