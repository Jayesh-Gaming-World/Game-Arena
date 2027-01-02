"""Database startup domains must keep the existing transaction and dependency order."""

from uuid import uuid4

import pytest

from app import (
    boost_prices, boosts, bot_collaboration, ci_queue, contributors, db,
    dev_ac_reload, dev_git_workflow, game_challenges, game_metrics, garage,
    pr_lifecycle, presence, review_knowledge, user_lookup_indexes, wallet,
)
import tools
from app import dev_agent_skillset
from app import dev_secrets
from app import bot_actions
from app.schema_registry import initialize_core_schema


class RecordingConnection:
    def __init__(self, events, migrated=False):
        self.events = events
        self.migrated = migrated

    def __enter__(self):
        self.events.append("enter")
        return self

    def __exit__(self, error_type, error, traceback):
        self.events.append("rollback" if error_type else "exit")

    def execute(self, sql, params=None):
        self.events.append(" ".join(sql.split()))
        return self

    def fetchone(self):
        if "FROM pg_attribute" in self.events[-1]:
            return {"exists": 1} if self.migrated else None
        return {"done": "idx_gamer_id_changes_user" if self.migrated else None}

    def commit(self):
        self.events.append("commit")


# The order is intentional: user foreign keys require users first; identity
# changes precede session creation, score tables precede score indexes, and
# feature initializers run only after the core schema transaction commits.
_CORE_TABLES = [
    "club_queue",
    "club_live",
    "users",
    "user_identities",
    "gamer_id_changes",
    "sessions",
    "scores",
    "score_posts",
    "login_limits",
    "agent_tool_policy",
    "agent_tool_policy_history",
    "agent_tool_confirmations",
]

_FEATURE_INITIALIZERS = [
    (wallet, "init_wallet"),
    (dev_ac_reload, "init_dev_ac_reload"),
    (boosts, "init_boosts"),
    (boost_prices, "init_boost_prices"),
    (garage, "init_garage"),
    (game_challenges, "init_game_challenges"),
    (tools, "init_tools"),
    (presence, "init_presence"),
    (game_metrics, "init_game_metrics"),
    (contributors, "init_contributors"),
    (dev_secrets, "init_dev_secrets"),
    (pr_lifecycle, "init_pr_lifecycle"),
    (bot_collaboration, "init_bot_collaboration"),
    (bot_actions, "init_bot_actions"),
    (dev_git_workflow, "init_workflow_monitor"),
    (dev_agent_skillset, "init_agent_skillset"),
    (ci_queue, "init_ci_queue"),
    (user_lookup_indexes, "ensure_user_lookup_indexes"),
    (review_knowledge, "init_review_knowledge"),
]


def _table_order(events):
    return [
        sql.split()[5]
        for sql in events
        if sql.startswith("CREATE TABLE IF NOT EXISTS ")
    ]


def test_core_schema_order_and_one_time_identity_migration():
    events = []
    connection = RecordingConnection(events)

    def initialize(conn):
        assert conn is connection
        events.append("core initializer")

    initialize_core_schema(
        connection,
        init_game_control=initialize,
        init_test_suites_schema=initialize,
    )
    assert events[:2] == ["core initializer", "core initializer"]
    assert _table_order(events) == _CORE_TABLES
    assert events.index("SELECT to_regclass('idx_gamer_id_changes_user') AS done") < events.index(
        "ALTER TABLE users ADD COLUMN IF NOT EXISTS gamer_id TEXT"
    )
    assert "ALTER TABLE user_identities ADD COLUMN IF NOT EXISTS email TEXT" in events
    assert "commit" not in events

    events.clear()
    connection.migrated = True
    initialize_core_schema(
        connection,
        init_game_control=initialize,
        init_test_suites_schema=initialize,
    )
    assert _table_order(events) == [table for table in _CORE_TABLES if table != "gamer_id_changes"]
    assert "ALTER TABLE users ADD COLUMN IF NOT EXISTS gamer_id TEXT" not in events
    assert not any(statement.startswith("ALTER TABLE user_identities") for statement in events)
    assert "commit" not in events


def test_startup_features_run_in_original_order_after_commit_and_retry(monkeypatch):
    events = []
    connection = RecordingConnection(events)
    monkeypatch.setattr(db, "get_connection", lambda: connection)
    monkeypatch.setattr(db, "sleep", lambda seconds: events.append(f"sleep-{seconds}"))

    from app import dev_test_suites, game_control

    monkeypatch.setattr(game_control, "init_game_control", lambda conn: events.append("game control"))
    monkeypatch.setattr(dev_test_suites, "init_test_suites_schema", lambda conn: events.append("test suites"))

    transient_failure = True

    def record_feature(name):
        def initialize():
            nonlocal transient_failure
            events.append(name)
            if name == "init_presence" and transient_failure:
                transient_failure = False
                raise RuntimeError("transient startup failure")

        return initialize

    for module, name in _FEATURE_INITIALIZERS:
        monkeypatch.setattr(module, name, record_feature(name))
    db.init_db()

    core = events[:events.index("commit")]
    assert core[:3] == ["enter", "game control", "test suites"]
    assert _table_order(core) == _CORE_TABLES
    feature_names = [name for _, name in _FEATURE_INITIALIZERS]
    assert events == (
        core + ["commit", "exit"] + feature_names[:feature_names.index("init_presence") + 1]
        + ["sleep-1"] + core + ["commit", "exit"] + feature_names
    )


def test_core_failure_retries_before_any_post_commit_initializer(monkeypatch):
    events = []
    connection = RecordingConnection(events)
    monkeypatch.setattr(db, "get_connection", lambda: connection)
    monkeypatch.setattr(db, "sleep", lambda seconds: events.append(f"sleep-{seconds}"))
    from app import schema_registry

    def fail_once(conn, **kwargs):
        events.append("core")
        if events.count("core") == 1:
            raise RuntimeError("core migration failed")

    monkeypatch.setattr(schema_registry, "initialize_core_schema", fail_once)
    monkeypatch.setattr(schema_registry, "initialize_feature_schemas", lambda: events.append("features"))
    db.init_db()
    assert events == ["enter", "core", "rollback", "sleep-1", "enter", "core", "commit", "exit", "features"]


def test_repeated_schema_initialization_preserves_existing_domain_rows(disposable_database):
    db.init_db()
    marker = f"schema-{uuid4().hex}"
    user_id = None
    try:
        with db.get_connection() as connection:
            user_id = connection.execute(
                "INSERT INTO users (display_name) VALUES (%s) RETURNING id", (marker,)
            ).fetchone()["id"]
            connection.execute(
                """
                INSERT INTO scores (player_name, score, platform, shots_made, shots_taken, user_id)
                VALUES (%s, 3, 'web', 3, 10, %s)
                """,
                (marker, user_id),
            )
            connection.execute(
                "INSERT INTO club_queue (owner, game, ticket, seen) VALUES (%s, 'pool', %s, 0)",
                (marker, marker),
            )
        db.init_db()
        db.init_db()
        with db.get_connection() as connection:
            assert connection.execute("SELECT display_name FROM users WHERE id = %s", (user_id,)).fetchone() == {
                "display_name": marker
            }
            assert connection.execute("SELECT game, score FROM scores WHERE user_id = %s", (user_id,)).fetchone() == {
                "game": "basketball", "score": 3
            }
            assert connection.execute("SELECT rematch, car FROM club_queue WHERE ticket = %s", (marker,)).fetchone() == {
                "rematch": "", "car": None
            }
    finally:
        with db.get_connection() as connection:
            connection.execute("DELETE FROM club_queue WHERE ticket = %s", (marker,))
            if user_id is not None:
                connection.execute("DELETE FROM scores WHERE user_id = %s", (user_id,))
                connection.execute("DELETE FROM users WHERE id = %s", (user_id,))


@pytest.mark.reuse_schema
def test_worker_cleanup_rolls_back_failed_setup_and_checks_target(api_database, monkeypatch):
    with pytest.raises(RuntimeError, match="fixture failed"):
        with api_database() as first:
            first.execute("CREATE TEMP TABLE uncommitted_setup (id integer)")
            raise RuntimeError("fixture failed")
    with api_database() as second:
        assert first is second
        assert second.execute("SELECT to_regclass('pg_temp.uncommitted_setup') AS t").fetchone()["t"] is None
        with db.get_connection() as application:
            assert application.info.backend_pid != second.info.backend_pid

    monkeypatch.setenv("DATABASE_URL", db.database_url() + "_changed")
    with pytest.raises(RuntimeError, match="Test database changed"):
        with api_database():
            pytest.fail("Refuse cleanup when the target changes")


def test_unmarked_api_fixture_keeps_full_startup(api_database, monkeypatch):
    from app import main

    calls = []
    original = db.init_db

    def initialize():
        calls.append(True)
        original()

    monkeypatch.setattr(db, "init_db", initialize)
    with api_database():
        assert calls == [True]
        assert main.init_db is original
