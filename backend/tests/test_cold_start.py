"""Feedback #238: starting an instance must not lock tables that live requests use.

Every test runs in its own Postgres schema, so dropping things cannot affect other suites.
"""
import re
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from uuid import uuid4

import psycopg
import pytest

from app import db
from app.hyper_puck_store import Store

# The shape of tables from before their later columns, indexes, checks and renames.
LEGACY_SCHEMA = """
CREATE TABLE users (
    id SERIAL PRIMARY KEY, display_name TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW());
CREATE TABLE user_identities (
    id SERIAL PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    provider TEXT NOT NULL, provider_user_id TEXT NOT NULL, UNIQUE (provider, provider_user_id));
CREATE TABLE scores (
    id SERIAL PRIMARY KEY, player_name TEXT NOT NULL, score INTEGER NOT NULL, platform TEXT NOT NULL,
    shots_made INTEGER NOT NULL, shots_taken INTEGER NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW());
CREATE TABLE feedback (
    id SERIAL PRIMARY KEY, kind TEXT NOT NULL, message TEXT NOT NULL, player_name TEXT NOT NULL,
    platform TEXT NOT NULL, client_key TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW());
CREATE TABLE club_queue (
    id BIGSERIAL PRIMARY KEY, owner TEXT NOT NULL, game TEXT NOT NULL, ticket TEXT UNIQUE NOT NULL, rival TEXT,
    seen DOUBLE PRECISION NOT NULL, start_at DOUBLE PRECISION, score INTEGER NOT NULL DEFAULT 0,
    finished BOOLEAN DEFAULT FALSE, left_game BOOLEAN DEFAULT FALSE, ready_until DOUBLE PRECISION DEFAULT 0,
    room TEXT, UNIQUE(owner, game));
INSERT INTO users (display_name) VALUES ('Ada');
INSERT INTO user_identities (user_id, provider, provider_user_id) VALUES (1, 'google', 'ada');
INSERT INTO scores (player_name, score, platform, shots_made, shots_taken) VALUES ('Ada', 21, 'web', 7, 9);
INSERT INTO feedback (kind, message, player_name, platform, client_key) VALUES ('bug', 'Old report', 'Ada', 'web', 'k');
"""


def start() -> None:
    """Every schema statement a cold start runs: init_db, then the Hyper Puck store."""
    db.init_db()
    store = Store()
    try:
        with store.tx():
            pass
    finally:
        store.close()


@contextmanager
def empty_schema(monkeypatch, url):
    name = f"cold_start_{uuid4().hex[:12]}"
    with psycopg.connect(url, autocommit=True) as admin:
        admin.execute(f"CREATE SCHEMA {name}")
        with monkeypatch.context() as patch:
            patch.setenv("DATABASE_URL", f"{url}?options=-csearch_path%3D{name}")
            try:
                yield name
            finally:
                admin.execute(f"DROP SCHEMA {name} CASCADE")


@pytest.fixture()
def schema(disposable_database, monkeypatch):
    # The CI suite tables are looked up in "public", so they must already exist there.
    db.init_db()
    with empty_schema(monkeypatch, db.database_url()) as name:
        yield name


@pytest.fixture()
def current_schema(schema):
    start()
    return schema


def snapshot(name: str) -> set[tuple]:
    """Every column, index, constraint, trigger and function, without the schema's own name."""
    with psycopg.connect(db.database_url()) as connection:
        rows = connection.execute(
            """
            SELECT 'column', table_name, column_name, data_type || is_nullable || COALESCE(column_default, '')
            FROM information_schema.columns WHERE table_schema = current_schema()
            UNION ALL SELECT 'index', tablename, indexname, indexdef
            FROM pg_indexes WHERE schemaname = current_schema()
            UNION ALL SELECT 'constraint', conrelid::regclass::text, '', pg_get_constraintdef(oid)
            FROM pg_constraint WHERE connamespace = current_schema()::regnamespace
            UNION ALL SELECT 'trigger', tgrelid::regclass::text, tgname, pg_get_triggerdef(oid, true) || tgenabled::text
            FROM pg_trigger WHERE NOT tgisinternal
                AND tgrelid IN (SELECT oid FROM pg_class WHERE relnamespace = current_schema()::regnamespace)
            UNION ALL SELECT 'function', proname, '', prosrc
            FROM pg_proc WHERE pronamespace = current_schema()::regnamespace
            """
        ).fetchall()
    return {tuple(part.replace(f"{name}.", "") for part in row) for row in rows}


def tables() -> list[str]:
    with psycopg.connect(db.database_url()) as connection:
        return [row[0] for row in connection.execute(
            "SELECT tablename FROM pg_tables WHERE schemaname = current_schema()"
        ).fetchall()]


@contextmanager
def in_background(target):
    """Run target in a thread, yield it, and re-raise its failure after the block."""
    errors: list[BaseException] = []

    def run():
        try:
            target()
        except BaseException as error:  # noqa: BLE001 - reported below
            errors.append(error)

    thread = threading.Thread(target=run, daemon=True)
    thread.start()
    try:
        yield thread
    finally:
        thread.join(30)
    assert not thread.is_alive() and not errors, errors


# Feedback #247 covers these: tools/feedback.py and app/retention.py own their schema code.
FEEDBACK_TABLES = {"feedback", "private_feedback", "sessions"}


# ACCESS SHARE is what pg_dump holds. ROW EXCLUSIVE is an open write: anything that would
# block writes conflicts with it, including CREATE INDEX and CREATE TRIGGER.
@pytest.mark.parametrize("mode", ["ACCESS SHARE", "ROW EXCLUSIVE"])
def test_start_on_a_current_schema_never_waits_for_a_table(current_schema, mode):
    with psycopg.connect(db.database_url()) as holder, psycopg.connect(db.database_url(), autocommit=True) as watch:
        holder.execute(f"LOCK TABLE {', '.join(set(tables()) - FEEDBACK_TABLES)} IN {mode} MODE")
        with in_background(start) as starting:
            deadline, waiting = time.monotonic() + 30, set()
            while starting.is_alive() and not waiting and time.monotonic() < deadline:
                waiting |= {" ".join(row[0].split()) for row in watch.execute(
                    "SELECT query FROM pg_stat_activity WHERE %s = ANY(pg_blocking_pids(pid))",
                    (holder.info.backend_pid,),
                ).fetchall()}
                starting.join(0.02)
            finished = not starting.is_alive()
            holder.rollback()
    assert not waiting, f"Startup statements must check the catalog before locking a table: {waiting}"
    assert finished, "The start did not finish while the tables were held"


def test_blocked_migration_lets_traffic_through_and_finishes_later(current_schema, monkeypatch):
    expected, retries = snapshot(current_schema), []
    monkeypatch.setattr(db, "sleep", lambda seconds: retries.append(seconds) or time.sleep(0.1))
    with psycopg.connect(db.database_url(), autocommit=True) as connection:
        connection.execute("ALTER TABLE scores DROP COLUMN overs")
    with psycopg.connect(db.database_url()) as dump, psycopg.connect(db.database_url(), autocommit=True) as player:
        # Without a bounded wait the first queued read never returns while the dump runs.
        player.execute("SET lock_timeout = '15s'")
        dump.execute("LOCK TABLE scores IN ACCESS SHARE MODE")
        with in_background(start) as starting:
            try:
                while len(retries) < 3 and starting.is_alive():
                    player.execute("SELECT COUNT(*) FROM scores")
                    time.sleep(0.01)
                assert starting.is_alive(), "The migration cannot have finished while the table was held"
            finally:
                dump.rollback()
    assert snapshot(current_schema) == expected


def test_servers_starting_together_on_an_empty_database(schema, monkeypatch):
    with ThreadPoolExecutor(6) as pool:
        list(pool.map(lambda _: start(), range(6)))
    # Racing starts can number the feedback sequence differently; that code does not take turns.
    together = {row for row in snapshot(schema) if row[1] not in FEEDBACK_TABLES}
    with empty_schema(monkeypatch, db.database_url().split("?")[0]) as alone:
        start()
        assert {row for row in snapshot(alone) if row[1] not in FEEDBACK_TABLES} == together


def test_older_schema_upgrades_to_the_same_schema_as_a_new_database(schema, monkeypatch):
    with psycopg.connect(db.database_url()) as connection:
        connection.execute(LEGACY_SCHEMA)
    start()
    with db.get_connection() as connection:
        score = connection.execute("SELECT player_name, score, game, user_id FROM scores").fetchone()
        assert score == {"player_name": "Ada", "score": 21, "game": "basketball", "user_id": None}
        report = connection.execute("SELECT message, reporter, status, source, priority FROM feedback").fetchone()
        assert report == {"message": "Old report", "reporter": "Ada", "status": "open", "source": "game", "priority": "P2"}
    upgraded = snapshot(schema)
    with empty_schema(monkeypatch, db.database_url().split("?")[0]) as new:
        start()
        assert snapshot(new) == upgraded


def test_start_restores_every_missing_column_index_and_trigger(current_schema, monkeypatch):
    """A guard that skipped too much would leave one of these missing."""
    from app import startup_ddl

    expected, statements = snapshot(current_schema), []
    real = startup_ddl.already_applied
    monkeypatch.setattr(startup_ddl, "already_applied",
                        lambda connection, sql: statements.append(sql) or real(connection, sql))
    start()
    added = {(match[1], column) for sql in statements if (match := re.match(r"\s*ALTER TABLE (\w+)", sql))
             for column in re.findall(r"ADD COLUMN IF NOT EXISTS (\w+)", sql)}
    indexes = {name for sql in statements for name in re.findall(r"INDEX IF NOT EXISTS (\w+)", sql)}
    assert ("scores", "game") in added and "idx_scores_game" in indexes
    with psycopg.connect(db.database_url()) as connection:
        for index in indexes:
            connection.execute(f"DROP INDEX {index}")
        for table, column in added:
            connection.execute(f"ALTER TABLE {table} DROP COLUMN {column} CASCADE")
    assert len(expected - snapshot(current_schema)) >= len(added) + len(indexes)
    start()
    assert snapshot(current_schema) == expected


def test_only_statements_postgres_would_skip_are_skipped(current_schema, monkeypatch):
    """Send each skipped statement to Postgres: it must report every part as already there."""
    from app import startup_ddl

    skipped = []
    real = startup_ddl.already_applied

    def record(connection, sql):
        applied = real(connection, sql)
        if applied:
            skipped.append(sql)
        return applied

    monkeypatch.setattr(startup_ddl, "already_applied", record)
    start()
    assert len(skipped) > 50
    before = snapshot(current_schema)
    with psycopg.connect(db.database_url()) as connection:
        notices = []
        connection.add_notice_handler(lambda notice: notices.append(notice.message_primary))
        for sql in skipped:
            notices.clear()
            connection.execute(sql)
            assert len(notices) == sql.count("IF NOT EXISTS"), sql
            assert all(notice.endswith("already exists, skipping") for notice in notices), notices
    assert snapshot(current_schema) == before


def test_changed_ddl_runs_without_any_version_to_bump(schema):
    def run(*statements):
        with db.get_schema_connection() as connection:
            for statement in statements:
                connection.execute(statement)

    def columns():
        with psycopg.connect(db.database_url()) as connection:
            return {row[0] for row in connection.execute(
                "SELECT column_name FROM information_schema.columns "
                "WHERE table_schema = current_schema() AND table_name = 'demo'").fetchall()}

    run("CREATE TABLE IF NOT EXISTS demo (id INTEGER)", "ALTER TABLE demo ADD COLUMN IF NOT EXISTS a TEXT")
    assert columns() == {"id", "a"}
    # A second column added to an existing statement, even behind commas in types and defaults.
    run("ALTER TABLE demo ADD COLUMN IF NOT EXISTS a NUMERIC(4, 2) DEFAULT 1, ADD COLUMN IF NOT EXISTS b TEXT DEFAULT ', (', "
        "ADD COLUMN IF NOT EXISTS c TEXT")
    assert columns() == {"id", "a", "b", "c"}
    # Actions other than ADD COLUMN IF NOT EXISTS always run, also next to one that is applied.
    run("ALTER TABLE demo ADD COLUMN IF NOT EXISTS a TEXT, DROP COLUMN c")
    run("ALTER TABLE demo ADD COLUMN IF NOT EXISTS a TEXT; ALTER TABLE demo DROP COLUMN b")
    assert columns() == {"id", "a"}
    # New indexes are built.
    run("CREATE INDEX IF NOT EXISTS demo_a ON demo (a)", "CREATE INDEX IF NOT EXISTS demo_id ON demo (id)")
    assert {("index", "demo", "demo_a"), ("index", "demo", "demo_id")} <= {row[:3] for row in snapshot(schema)}
    # A dropped column is missing again, and one that never had IF NOT EXISTS still fails loudly.
    run("ALTER TABLE demo DROP COLUMN a", "ALTER TABLE demo ADD COLUMN IF NOT EXISTS a TEXT")
    assert columns() == {"id", "a"}
    with pytest.raises(psycopg.errors.DuplicateColumn):
        run("ALTER TABLE demo ADD COLUMN a TEXT")
