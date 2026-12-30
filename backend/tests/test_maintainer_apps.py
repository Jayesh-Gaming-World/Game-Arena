"""Registered maintainer Apps: read-only CI endpoint and maintainer-only MCP tool (#377)."""
from pathlib import Path
from unittest.mock import patch

import pytest

from app import db, maintainer_apps
from test_bot_collaboration import (  # noqa: F401
    MAINTAINER,
    client,
    github,
    list_names,
    mailbox,
    ok,
    rejected,
    rpc,
)

MIGRATION = Path(__file__).resolve().parents[1] / "migrations" / "377_maintainer_apps.sql"
URL = "/api/ci/maintainer-apps"
TOKEN = "test-ci-token-" + "x" * 32
AUTH = {"Authorization": "Bearer " + TOKEN}


def apply_migration():
    with db.get_connection() as connection:
        connection.execute(MIGRATION.read_text())
        connection.commit()


def insert(app_id, bot_user_id, maintainer="jayeshVenkat", active=True):
    with db.get_connection() as connection:
        connection.execute(
            """INSERT INTO maintainer_apps (app_id, bot_user_id, slug, maintainer_login, ai_tool, active)
               VALUES (%s, %s, %s, %s, 'grok', %s)""",
            (app_id, bot_user_id, f"test-app-{app_id}", maintainer, active),
        )
        connection.commit()


@pytest.fixture()
def registry(client, monkeypatch):
    monkeypatch.setenv("MAINTAINER_APPS_CI_TOKEN", TOKEN)
    apply_migration()
    with db.get_connection() as connection:
        connection.execute("TRUNCATE maintainer_apps")
        saved = connection.execute(
            "SELECT github_login_lower, role, status FROM approved_contributors"
        ).fetchall()
        connection.commit()
    yield
    with db.get_connection() as connection:
        for row in saved:
            connection.execute(
                "UPDATE approved_contributors SET role=%s, status=%s WHERE github_login_lower=%s",
                (row["role"], row["status"], row["github_login_lower"]),
            )
        connection.execute("DROP TABLE IF EXISTS maintainer_apps")
        connection.commit()


def test_migration_is_repeatable_and_has_only_the_requested_columns(client, registry):
    insert(101, 201)
    apply_migration()
    with db.get_connection() as connection:
        columns = connection.execute(
            """SELECT column_name FROM information_schema.columns
               WHERE table_name='maintainer_apps' ORDER BY ordinal_position"""
        ).fetchall()
        count = connection.execute("SELECT count(*) AS n FROM maintainer_apps").fetchone()["n"]
    assert [c["column_name"] for c in columns] == [
        "app_id", "bot_user_id", "slug", "maintainer_login", "ai_tool", "active"
    ]
    assert count == 1


def test_ci_endpoint_returns_only_active_maintainer_apps_and_needed_fields(client, registry):
    insert(101, 201)
    insert(102, 202, active=False)
    insert(103, 203, maintainer="y3shw8nth")
    insert(104, 204, maintainer="unknown-user")
    response = client.get(URL, headers=AUTH)
    assert response.status_code == 200
    assert response.json() == {"apps": [{"bot_user_id": 201, "maintainer_login": "jayeshVenkat"}]}
    assert response.headers["cache-control"] == "no-store"


@pytest.mark.parametrize("headers", [
    {},
    {"Authorization": "Bearer wrong"},
    {"Authorization": "Basic " + TOKEN},
    {"Authorization": TOKEN},
])
def test_ci_endpoint_rejects_missing_or_wrong_credentials(client, registry, headers):
    insert(101, 201)
    with patch.object(maintainer_apps, "list_active_maintainer_apps") as lookup:
        response = client.get(URL, headers=headers)
    assert response.status_code == 401
    assert "apps" not in response.json()
    lookup.assert_not_called()


@pytest.mark.parametrize("configured", [None, "", "short"])
def test_ci_endpoint_is_unavailable_without_a_configured_secret(client, registry, monkeypatch, configured):
    if configured is None:
        monkeypatch.delenv("MAINTAINER_APPS_CI_TOKEN", raising=False)
    else:
        monkeypatch.setenv("MAINTAINER_APPS_CI_TOKEN", configured)
    response = client.get(URL, headers={"Authorization": "Bearer " + (configured or "")})
    assert response.status_code == 503


def test_ci_secret_does_not_authenticate_mcp_and_endpoint_is_read_only(client, registry):
    insert(101, 201)
    for method in ("post", "put", "patch", "delete"):
        assert getattr(client, method)(URL, headers=AUTH).status_code == 405
    response = rpc(client, TOKEN, "tools/call", {"name": "list_maintainer_apps", "arguments": {}})
    assert response.status_code in (401, 403)


def test_revoked_or_demoted_maintainer_removes_its_apps(client, registry):
    insert(101, 201)
    with db.get_connection() as connection:
        connection.execute("UPDATE approved_contributors SET status='revoked' WHERE github_login_lower='jayeshvenkat'")
        connection.commit()
    assert client.get(URL, headers=AUTH).json() == {"apps": []}
    with db.get_connection() as connection:
        connection.execute(
            "UPDATE approved_contributors SET status='active', role='contributor' WHERE github_login_lower='jayeshvenkat'"
        )
        connection.commit()
    assert client.get(URL, headers=AUTH).json() == {"apps": []}


def test_mcp_tool_is_read_only_and_shares_the_ci_lookup(client, mailbox, registry):
    insert(101, 201)
    insert(102, 202, active=False)
    maintainer = mailbox["maintainer"]
    listed = rpc(client, maintainer, "tools/list").json()["result"]["tools"]
    tool = next(t for t in listed if t["name"] == "list_maintainer_apps")
    assert tool["annotations"]["readOnlyHint"] is True
    apps = ok(client, maintainer, "list_maintainer_apps")["apps"]
    assert apps == [{
        "app_id": 101,
        "bot_user_id": 201,
        "slug": "test-app-101",
        "maintainer_login": "jayeshVenkat",
        "ai_tool": "grok",
        "active": True,
    }]
    ci = client.get(URL, headers=AUTH).json()["apps"]
    assert [(a["bot_user_id"], a["maintainer_login"]) for a in apps] == [
        (a["bot_user_id"], a["maintainer_login"]) for a in ci
    ]
    rejected(client, maintainer, "list_maintainer_apps", active=False)


def test_mcp_tool_rejects_contributors_and_impostors(client, mailbox, registry):
    insert(101, 201)
    impostor = mailbox["token"](MAINTAINER, 707)
    for token in (mailbox["contributor"], impostor):
        assert "list_maintainer_apps" not in list_names(client, token)
        with patch.object(maintainer_apps, "list_active_maintainer_apps") as lookup:
            rejected(client, token, "list_maintainer_apps")
        lookup.assert_not_called()


def test_missing_table_fails_closed_for_ci_and_mcp(client, mailbox, registry):
    with db.get_connection() as connection:
        connection.execute("DROP TABLE maintainer_apps")
        connection.commit()
    response = client.get(URL, headers=AUTH)
    assert response.status_code == 503
    assert response.json() == {"detail": "The maintainer Apps registry is unavailable."}
    result = rejected(client, mailbox["maintainer"], "list_maintainer_apps")
    assert "unavailable" in result["content"][0]["text"]
