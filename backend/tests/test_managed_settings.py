"""Consumer coverage for migrated application settings after source variables are removed."""
import asyncio
import base64
import os

import pytest
from fastapi import HTTPException
from starlette.requests import Request

from app import auth, ci_queue, dev_git_workflow, dev_secrets, feedback_access, feedback_mcp
from app import maintainer_apps, mcp_oauth, pr_workflow, retention, retention_cron, runtime_config
from app.db import get_connection


@pytest.fixture
def imported(disposable_database, monkeypatch):
    # Isolate the import from all shell credentials, including those provided by CI.
    for name in runtime_config.DYNAMIC | {"VERCEL", "VERCEL_ENV", "DEV_SECRETS_MASTER_KEY"}:
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setenv("DEV_SECRETS_ENV", "local")
    dev_secrets.init_dev_secrets()
    with get_connection() as conn:
        conn.execute("TRUNCATE dev_secret_history, dev_secret_values")

    def migrate(**values):
        monkeypatch.setenv("DEV_SECRETS_MASTER_KEY", base64.b64encode(os.urandom(32)).decode())
        for name, value in values.items():
            monkeypatch.setenv(name, value)
        # Opt in to additional supported providers beyond the production defaults.
        with get_connection() as conn:
            conn.execute("""
                INSERT INTO dev_secret_values(environment,name,version,listed)
                SELECT 'local', unnest(%s::text[]), 0, TRUE
            """, (list(values),))
        dev_secrets.init_dev_secrets()
        for name in values:
            monkeypatch.delenv(name)

    yield migrate
    with get_connection() as conn:
        conn.execute("TRUNCATE dev_secret_history, dev_secret_values")


def test_sign_in_and_mcp_use_migrated_settings(imported, monkeypatch):
    monkeypatch.setenv("DEV_MODE_EMAILS", "admin@example.org")
    imported(GOOGLE_CLIENT_ID="test.apps.googleusercontent.com", FACEBOOK_APP_ID="123456",
             APPLE_CLIENT_ID="org.example.test", FACEBOOK_APP_SECRET="f" * 40,
             DEV_AC_RELOAD_EMAILS="admin@example.org,Dev@Example.org",
             GITHUB_MCP_CLIENT_ID="client", GITHUB_MCP_CLIENT_SECRET="x" * 40,
             FEEDBACK_MCP_TOKEN_SECRET="s" * 48, FEEDBACK_MCP_WRITERS="Writer,Editor",
             FEEDBACK_MCP_READERS="Reader", FEEDBACK_MCP_PUBLIC_ORIGIN="https://example.org")
    providers = auth.provider_config()
    assert providers.google.client_id == "test.apps.googleusercontent.com"
    assert providers.facebook.enabled and providers.facebook.client_id == "123456"
    assert providers.apple.client_id == "org.example.test"
    assert "f" * 40 not in providers.model_dump_json()
    assert auth.ac_reload_emails() == {"admin@example.org", "dev@example.org"}
    assert auth.developer_emails() == {"admin@example.org"}
    assert mcp_oauth.configured()
    assert mcp_oauth.public_origin(Request({"type": "http"})) == "https://example.org"
    assert mcp_oauth.WRITE in mcp_oauth.allowed_scopes("editor")
    assert mcp_oauth.allowed_scopes("reader") == {mcp_oauth.READ, mcp_oauth.OFFLINE}
    assert not mcp_oauth.allowed_scopes("outsider")

    def worker_connection():
        with pytest.raises(RuntimeError):
            asyncio.get_running_loop()
        return get_connection()

    monkeypatch.setattr(dev_secrets, "get_connection", worker_connection)
    challenge = asyncio.run(feedback_mcp.mcp_post(Request({"type": "http", "headers": []})))
    assert challenge.status_code == 401
    assert "https://example.org/.well-known/oauth-protected-resource" in challenge.headers["www-authenticate"]


def test_rest_roles_and_credential_separation(imported, monkeypatch):
    imported(FEEDBACK_READ_TOKEN="r" * 40, FEEDBACK_REVIEW_TOKEN="w" * 40,
             MAINTAINER_APPS_CI_TOKEN="m" * 40, CI_QUEUE_TEAM_LOGINS="Builder")
    assert feedback_access.is_reader("r" * 40)
    assert not feedback_access.is_reader("w" * 40)
    assert feedback_access.is_reviewer("w" * 40)
    assert not feedback_access.is_reviewer("r" * 40)
    maintainer_apps._authorize("Bearer " + "m" * 40)
    with pytest.raises(HTTPException) as rejected:
        maintainer_apps._authorize("Bearer " + "r" * 40)
    assert rejected.value.status_code == 401
    monkeypatch.setattr(ci_queue, "is_mcp_owner", lambda *args, **kwargs: False)
    monkeypatch.setattr(ci_queue, "is_approved_contributor", lambda login: True)
    identity = mcp_oauth.Identity("builder", "123", frozenset({mcp_oauth.WRITE}))
    assert ci_queue.queue_role(identity) == "team_member"


def test_cron_consumers_share_external_secret_without_performing_cleanup(imported, monkeypatch):
    monkeypatch.setenv("CRON_SECRET", "c" * 40)
    imported(RETENTION_CLOSED_REPORT_DAYS="61")
    assert retention.closed_report_days() == 61
    assert retention.closed_report_days(12) == 12
    monkeypatch.setattr(retention_cron, "run_retention_cleanup",
                        lambda: retention.RetentionResult(True, 61, 0, 0, 0))
    monkeypatch.setattr(dev_git_workflow, "github_snapshot", lambda: None)
    monkeypatch.setattr(pr_workflow, "reconcile_due", lambda snapshot: {"checked": 0})
    authorized = Request({"type": "http", "headers": [(b"authorization", b"Bearer " + b"c" * 40)]})
    assert retention_cron.scheduled_retention_cleanup(authorized).status_code == 200
    assert dev_git_workflow.reconcile_pr_workflow(authorized).status_code == 200
    denied = Request({"type": "http", "headers": []})
    assert retention_cron.scheduled_retention_cleanup(denied).status_code == 401
    with pytest.raises(HTTPException) as rejected:
        dev_git_workflow.reconcile_pr_workflow(denied)
    assert rejected.value.status_code == 401
