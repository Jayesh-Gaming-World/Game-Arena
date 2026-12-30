"""Tests for the data-driven PR lifecycle maintainer actor migration and dev route."""
import uuid
import pytest
from fastapi.testclient import TestClient

from app import auth, db, pr_lifecycle
from app.main import app

ORIGIN = "https://testserver"
DEV_EMAIL = "maint-dev@example.com"


@pytest.fixture()
def dev_client(disposable_database, monkeypatch):
    monkeypatch.setenv("DEV_MODE_EMAILS", DEV_EMAIL)
    monkeypatch.setattr(auth, "google_client_id", lambda: "google-test-id")
    db.init_db()
    with db.get_connection() as connection:
        connection.execute(
            "TRUNCATE approved_contributors, pr_lifecycle_jobs, pr_lifecycle_migrations, "
            "login_limits, sessions, user_identities, users, wallets RESTART IDENTITY CASCADE"
        )
        connection.commit()
    with TestClient(app, base_url=ORIGIN) as test_client:
        yield test_client


def _dev_headers(client, monkeypatch):
    identity = {
        "provider_user_id": str(uuid.uuid4()),
        "display_name": "Dev",
        "email": DEV_EMAIL,
        "email_verified": True,
    }
    monkeypatch.setattr(auth, "verify_google", lambda _token: identity)
    login = client.post("/api/auth/login", json={"provider": "google", "id_token": "t"}).json()
    return {"Authorization": f"Bearer {login['token']}", "Origin": ORIGIN}


def test_data_driven_role_actor_migration_and_dev_endpoint(dev_client, monkeypatch):
    with db.get_connection() as conn:
        conn.execute(
            """
            INSERT INTO approved_contributors (github_login, github_login_lower, role, status, added_by, maintainer_actor)
            VALUES
              ('alice-maint', 'alice-maint', 'owner', 'active', 'test', 'grok-bot'),
              ('bob-maint', 'bob-maint', 'owner', 'active', 'test', 'claude'),
              ('carol-contrib', 'carol-contrib', 'contributor', 'active', 'test', NULL)
            """
        )
        for pr_num, owner, actor in [
            (101, "alice-maint", "build"),
            (102, "alice-maint", "review"),
            (103, "bob-maint", "ci"),
            (104, "carol-contrib", "build"),
            (105, "alice-maint", "grok-bot"),
        ]:
            conn.execute(
                """
                INSERT INTO pr_lifecycle_jobs (
                    pr_number, job_type, feedback_id, owner_login, actor, head_sha, eligible_at, generation
                )
                VALUES (%s, 'address_ci_failures', %s, %s, %s, %s, NOW(), 1)
                """,
                (pr_num, pr_num, owner, actor, "a" * 40),
            )
        conn.commit()

    # Run migration via init_pr_lifecycle
    pr_lifecycle.init_pr_lifecycle()

    with db.get_connection() as conn:
        rows = {
            r["pr_number"]: r["actor"]
            for r in conn.execute("SELECT pr_number, actor FROM pr_lifecycle_jobs ORDER BY pr_number").fetchall()
        }
    assert rows == {
        101: "grok-bot",
        102: "grok-bot",
        103: "claude",
        104: "build",      # contributor untouched
        105: "grok-bot",   # already migrated
    }

    # Re-running init_pr_lifecycle is idempotent
    pr_lifecycle.init_pr_lifecycle()

    # Developer-only endpoint requires auth and returns migration record
    assert dev_client.get("/api/dev/pr-lifecycle/actor-migration").status_code == 401
    headers = _dev_headers(dev_client, monkeypatch)
    res = dev_client.get("/api/dev/pr-lifecycle/actor-migration", headers=headers)
    assert res.status_code == 200, res.text
    body = res.json()
    assert body["applied"] is True
    assert body["migration"]["name"] == pr_lifecycle.ACTOR_MIGRATION
    assert body["migration"]["migrated"] == 3


def test_role_actor_migration_waits_for_configured_actors_and_migrates_per_maintainer(dev_client, monkeypatch):
    """Blocker #2: startup without configured actors does not mark migration complete; later maintainers still migrate."""
    with db.get_connection() as conn:
        conn.execute(
            """
            INSERT INTO approved_contributors (github_login, github_login_lower, role, status, added_by, maintainer_actor)
            VALUES
              ('alice-later', 'alice-later', 'owner', 'active', 'test', NULL),
              ('bob-later', 'bob-later', 'owner', 'active', 'test', NULL)
            """
        )
        for pr_num, owner, actor in [
            (201, "alice-later", "build"),
            (202, "bob-later", "review"),
        ]:
            conn.execute(
                """
                INSERT INTO pr_lifecycle_jobs (
                    pr_number, job_type, feedback_id, owner_login, actor, head_sha, eligible_at, generation
                )
                VALUES (%s, 'address_ci_failures', %s, %s, %s, %s, NOW(), 1)
                """,
                (pr_num, pr_num, owner, actor, "b" * 40),
            )
        conn.commit()

    # Startup with no configured actors must NOT mark ACTOR_MIGRATION applied
    pr_lifecycle.init_pr_lifecycle()
    headers = _dev_headers(dev_client, monkeypatch)
    before = dev_client.get("/api/dev/pr-lifecycle/actor-migration", headers=headers).json()
    assert before["applied"] is False

    # Configure alice-later via PATCH -> migrates alice-later only
    with db.get_connection() as conn:
        ids = {
            r["github_login_lower"]: r["id"]
            for r in conn.execute("SELECT id, github_login_lower FROM approved_contributors").fetchall()
        }
    r1 = dev_client.patch(
        "/api/dev/contributors/alice-later",
        headers=headers,
        json={"maintainer_actor": "grok-bot"},
    )
    assert r1.status_code == 200, r1.text
    with db.get_connection() as conn:
        rows = {
            r["pr_number"]: r["actor"]
            for r in conn.execute("SELECT pr_number, actor FROM pr_lifecycle_jobs ORDER BY pr_number").fetchall()
        }
    assert rows == {201: "grok-bot", 202: "review"}

    # Later configure bob-later via PATCH -> migrates bob-later too
    r2 = dev_client.patch(
        "/api/dev/contributors/bob-later",
        headers=headers,
        json={"maintainer_actor": "claude"},
    )
    assert r2.status_code == 200, r2.text
    with db.get_connection() as conn:
        rows = {
            r["pr_number"]: r["actor"]
            for r in conn.execute("SELECT pr_number, actor FROM pr_lifecycle_jobs ORDER BY pr_number").fetchall()
        }
    assert rows == {201: "grok-bot", 202: "claude"}

    after = dev_client.get("/api/dev/pr-lifecycle/actor-migration", headers=headers).json()
    assert after["applied"] is True
    assert after["migration"]["migrated"] == 2
