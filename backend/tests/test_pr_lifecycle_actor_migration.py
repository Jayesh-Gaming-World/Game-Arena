"""One-time startup correction of role names stored as lifecycle claim actors."""
import json
import logging

import pytest

from app import db, pr_lifecycle


@pytest.fixture
def legacy_db(disposable_database):
    db.init_db()
    with db.get_connection() as connection:
        connection.execute("TRUNCATE pr_lifecycle_jobs, pr_lifecycle_migrations")
    yield
    with db.get_connection() as connection:
        connection.execute("TRUNCATE pr_lifecycle_jobs")
    db.init_db()


def insert(pr, login, actor, *, active=False, job_type="pr_review"):
    with db.get_connection() as connection:
        if active:
            connection.execute("""
                INSERT INTO pr_lifecycle_jobs
                    (pr_number, job_type, feedback_id, owner_login, actor, head_sha, eligible_at,
                     generation, worker_id, invocation_id, lease_expires_at, checkpoint)
                VALUES (%s, %s, %s, %s, %s, %s, clock_timestamp(), 3,
                        'local-primary', 'private-invocation', clock_timestamp() + interval '10 minutes', 'checkpoint')
            """, (pr, job_type, pr, login, actor, "a" * 40))
        else:
            connection.execute("""
                INSERT INTO pr_lifecycle_jobs
                    (pr_number, job_type, feedback_id, owner_login, actor, head_sha, eligible_at,
                     generation, completed_at, review_outcome)
                VALUES (%s, %s, %s, %s, %s, %s, clock_timestamp(), 2, clock_timestamp(), 'approved_merged')
            """, (pr, job_type, pr, login, actor, "a" * 40))


def rows():
    with db.get_connection() as connection:
        return {row["pr_number"]: row for row in connection.execute(
            "SELECT * FROM pr_lifecycle_jobs ORDER BY pr_number").fetchall()}


def migration_rows():
    with db.get_connection() as connection:
        return connection.execute("SELECT * FROM pr_lifecycle_migrations").fetchall()


def messages(caplog):
    return [record.getMessage() for record in caplog.records
            if "PR lifecycle actor migration" in record.getMessage()]


def test_startup_migration_counts_scope_and_idempotency(legacy_db, caplog):
    insert(1, "jayeshvenkat", "review")
    insert(2, "JayeshVenkat", "review")
    insert(3, "JAYESHVENKAT", "ci")
    insert(4, "jayeshVenkat", "code-review")
    insert(5, "jayeshvenkat", "build", active=True, job_type="address_ci_failures")
    insert(6, "jayeshvenkat", "grok-bot")
    insert(7, "jayeshvenkat", "chatgpt")
    other = [
        (8, "second-writer", "review"),
        (9, "second-writer", "ci"),
        (10, "second-writer", "code-review"),
        (11, "second-writer", "build"),
        (12, "jayeshvenkat-other", "review"),
    ]
    for pr, login, actor in other:
        insert(pr, login, actor)
    before = rows()

    with caplog.at_level(logging.INFO, logger="uvicorn.error"):
        caplog.clear()
        db.init_db()

    after = rows()
    for pr in range(1, 14):
        if pr not in before:
            continue
        expected = dict(before[pr])
        if pr <= 5:
            expected["actor"] = "grok-bot"
        assert after[pr] == expected

    expected_before = {"review": 2, "ci": 1, "code-review": 1, "build": 1, "grok-bot": 1}
    expected_after = {"review": 0, "ci": 0, "code-review": 0, "build": 0, "grok-bot": 6}
    [saved] = migration_rows()
    assert saved["migrated"] == 5
    assert saved["before_counts"] == expected_before
    assert saved["after_counts"] == expected_after
    [line] = messages(caplog)
    assert "status=applied" in line and "migrated=5" in line
    assert "before=" + json.dumps(expected_before, sort_keys=True) in line
    assert "after=" + json.dumps(expected_after, sort_keys=True) in line
    assert "private-invocation" not in line

    # A later startup must not repeat the one-time correction or replace its saved counts.
    insert(13, "jayeshvenkat", "review")
    later = rows()
    with caplog.at_level(logging.INFO, logger="uvicorn.error"):
        caplog.clear()
        db.init_db()
        pr_lifecycle.init_pr_lifecycle()
    assert rows() == later
    assert migration_rows() == [saved]
    repeated = messages(caplog)
    assert len(repeated) == 2
    assert all("status=already_applied" in item and "original_migrated=5" in item for item in repeated)


def test_migration_with_no_matching_claims_records_zero(legacy_db, caplog):
    insert(1, "second-writer", "review")
    with caplog.at_level(logging.INFO, logger="uvicorn.error"):
        caplog.clear()
        db.init_db()
    [saved] = migration_rows()
    zero = {"review": 0, "ci": 0, "code-review": 0, "build": 0, "grok-bot": 0}
    assert saved["migrated"] == 0
    assert saved["before_counts"] == zero and saved["after_counts"] == zero
    assert rows()[1]["actor"] == "review"
    assert "migrated=0" in messages(caplog)[0]


def test_concurrent_initializations_apply_migration_once(legacy_db, caplog):
    from concurrent.futures import ThreadPoolExecutor

    insert(1, "jayeshvenkat", "review")
    with caplog.at_level(logging.INFO, logger="uvicorn.error"):
        caplog.clear()
        with ThreadPoolExecutor(max_workers=2) as pool:
            list(pool.map(lambda _: pr_lifecycle.init_pr_lifecycle(), range(2)))
    lines = messages(caplog)
    assert sum("status=applied" in line for line in lines) == 1
    assert sum("status=already_applied" in line for line in lines) == 1
    assert migration_rows()[0]["migrated"] == 1


def test_developer_endpoint_returns_saved_migration_counts(legacy_db, monkeypatch):
    from fastapi.testclient import TestClient
    from app import auth
    from app.main import app
    from test_boost_prices import _sign_in

    monkeypatch.setenv("DEV_MODE_EMAILS", "dev@example.com")
    monkeypatch.setattr(auth, "google_client_id", lambda: "google-test-id")
    insert(1, "JAYESHVENKAT", "review")
    db.init_db()
    db.init_db()
    path = "/api/dev/pr-lifecycle/actor-migration"
    with TestClient(app) as client:
        assert client.get(path).status_code == 401
        player = _sign_in(client, monkeypatch, "player@example.com")
        assert client.get(path, headers=player).status_code == 403
        developer = _sign_in(client, monkeypatch, "dev@example.com")
        response = client.get(path, headers=developer)
        assert response.status_code == 200, response.text
        assert "no-store" in response.headers["cache-control"]
        body = response.json()
        assert body["applied"] is True
        assert body["migration"]["migrated"] == 1
        assert body["migration"]["before_counts"]["review"] == 1
        assert body["migration"]["after_counts"] == {
            "review": 0, "ci": 0, "code-review": 0, "build": 0, "grok-bot": 1,
        }
