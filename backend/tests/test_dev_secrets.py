"""Exercise the real FastAPI and PostgreSQL boundaries with disposable credentials."""
import base64
import os
from concurrent.futures import ThreadPoolExecutor

import pytest
from fastapi import HTTPException

from app import runtime_config
from app.db import get_connection
from test_dev_mode import DEV_EMAIL, _bearer, _identity, _sign_in, client, dev  # noqa: F401

PATH = "/api/dev/secrets"
ACCESS = "/api/dev/secrets/access"
PUT = "/api/dev/secrets/{name}"
VALUE = "fake-private-credential-never-return"
SETTING = "GITHUB_TOKEN"


@pytest.fixture(autouse=True)
def vault(client, monkeypatch):
    monkeypatch.delenv("VERCEL_ENV", raising=False)
    monkeypatch.delenv("VERCEL", raising=False)
    monkeypatch.setenv("DEV_SECRETS_ENV", "local")
    monkeypatch.setenv("DEV_SECRETS_MASTER_KEY", base64.urlsafe_b64encode(os.urandom(32)).decode())
    monkeypatch.setenv(SETTING, VALUE)
    with get_connection() as conn:
        conn.execute("TRUNCATE dev_secret_history,dev_secret_values")
    yield
    with get_connection() as conn:
        conn.execute("TRUNCATE dev_secret_history,dev_secret_values")


def entries(response):
    assert response.status_code == 200, response.status_code
    assert "no-store" in response.headers["cache-control"]
    assert VALUE not in response.text
    return {e["name"]: e for e in response.json()["entries"]}


def save(client, dev, name=SETTING, value=VALUE, version=0):
    return client.put(PUT.format(name=name), headers=dev, json={"value": value, "version": version})


def actor(email):
    with get_connection() as conn:
        identity = conn.execute(
            "SELECT user_id FROM user_identities WHERE provider='google' AND lower(email)=%s", (email,)
        ).fetchone()
    return f"developer:{identity['user_id']}"


def assert_denied(client, headers, status):
    assert client.get(ACCESS, headers=headers).status_code == status
    assert client.get(PATH, headers=headers).status_code == status
    assert save(client, headers).status_code == status


def test_anonymous_access_denied(client):
    assert_denied(client, {}, 401)


@pytest.mark.parametrize("provider, email, verified", [
    ("google", "player@example.com", True),
    ("google", DEV_EMAIL, False),
    ("facebook", DEV_EMAIL, True),
])
def test_access_requires_verified_allowlisted_google_email(client, monkeypatch, provider, email, verified):
    headers = _bearer(_sign_in(client, monkeypatch, provider=provider, email=email, verified=verified))
    assert_denied(client, headers, 403)


def test_allowlisted_developers_can_share_edits_and_revocation_is_immediate(client, dev, monkeypatch):
    other_email = "someone@else.test"
    identity = dict(_identity(other_email, True), display_name="Second Tester")
    other = _bearer(_sign_in(client, monkeypatch, identity=identity))
    for headers in (dev, other):
        assert client.get(ACCESS, headers=headers).json() == {"allowed": True}
        assert client.get(PATH, headers=headers).status_code == 200
    assert save(client, other, "NEW_PROVIDER_KEY").status_code == 200
    assert save(client, dev, "NEW_PROVIDER_KEY", version=1).status_code == 200
    monkeypatch.setenv("DEV_MODE_EMAILS", other_email)
    assert_denied(client, dev, 403)
    assert save(client, other, "NEW_PROVIDER_KEY", version=2).status_code == 200
    response = client.get(PATH, headers=other)
    assert entries(response)["NEW_PROVIDER_KEY"]["version"] == 3
    assert [h["actor"] for h in response.json()["history"]] == [
        actor(other_email), actor(DEV_EMAIL), actor(other_email)
    ]


def test_existing_variables_masking_versions_and_audit(client, dev, monkeypatch):
    monkeypatch.setenv("GOOGLE_CLIENT_ID", "public.example")
    monkeypatch.setenv("UNRELATED_PROCESS_VAR", VALUE)
    rows = entries(client.get(PATH, headers=dev))
    assert "UNRELATED_PROCESS_VAR" not in rows
    assert rows["GOOGLE_CLIENT_ID"]["value"] == "public.example"
    assert all(r["value"] is None for r in rows.values() if r["sensitive"])
    assert rows[SETTING]["source"] == "environment" and rows[SETTING]["configured"]
    assert runtime_config.getenv(SETTING) == VALUE
    assert save(client, dev, value=VALUE+"2").json() == {"name": SETTING, "version": 1}
    assert runtime_config.getenv(SETTING) == VALUE+"2" and os.getenv(SETTING) == VALUE
    assert save(client, dev).status_code == 409
    assert save(client, dev, value=VALUE+"3", version=1).status_code == 200
    assert runtime_config.getenv(SETTING) == VALUE+"3"
    assert save(client, dev, "NEW_PROVIDER_KEY").status_code == 200
    assert runtime_config.getenv("NEW_PROVIDER_KEY") == VALUE
    response = client.get(PATH, headers=dev)
    rows = entries(response)
    assert rows[SETTING]["version"] == 2 and rows["NEW_PROVIDER_KEY"]["value"] is None
    assert rows["NEW_PROVIDER_KEY"]["source"] == "override"
    history = response.json()["history"]
    assert [h["action"] for h in history] == ["add", "edit", "edit"]
    expected_actor = actor(DEV_EMAIL)
    assert all(h["actor"] == expected_actor and h["at"] for h in history)
    with get_connection() as conn:
        records = conn.execute("SELECT sealed FROM dev_secret_values").fetchall()
        assert len(records) == 2 and all(VALUE.encode() not in r["sealed"] for r in records)


def test_rejection_never_echoes_input(client, dev, caplog):
    for name in ("PATH", "DATABASE_URL", "DEV_SECRETS_MASTER_KEY", "DEV_SECRETS_ENV",
                 "CRON_SECRET", "DEV_MODE_EMAILS", "VERCEL_ENV", "GOOGLE_CLIENT_ID"):
        assert save(client, dev, name).status_code == 422
    for payload in ({"version": 1}, {"value": VALUE, "version": True},
                    {"value": VALUE, "version": 0, "extra": VALUE},
                    {"value": VALUE*500, "version": 0}, {"value": VALUE+"\n", "version": 0}):
        r = client.put(PUT.format(name=SETTING), headers=dev, json=payload)
        assert r.status_code == 422 and VALUE not in r.text
    assert save(client, dev, "bad-name").status_code == 422
    assert VALUE not in caplog.text
    assert client.get(PATH, headers=dev).json()["history"] == []


def test_namespace_and_wrong_key_protection(client, dev, monkeypatch):
    assert save(client, dev, value=VALUE+"local").status_code == 200
    monkeypatch.setenv("VERCEL", "1")
    monkeypatch.setenv("VERCEL_ENV", "production")
    assert runtime_config.getenv(SETTING) == VALUE
    assert client.get(PATH, headers=dev).json()["history"] == []
    assert save(client, dev, value=VALUE+"prod").status_code == 200
    assert runtime_config.getenv(SETTING) == VALUE+"prod"
    monkeypatch.setenv("VERCEL_ENV", "preview")
    assert runtime_config.getenv(SETTING) == VALUE
    monkeypatch.setenv("VERCEL_ENV", "production")
    monkeypatch.setenv("DEV_SECRETS_MASTER_KEY", base64.b64encode(os.urandom(32)).decode())
    assert not client.get(PATH, headers=dev).json()["writable"]
    assert save(client, dev, "OTHER_PROVIDER").status_code == 503
    with pytest.raises(HTTPException) as error:
        runtime_config.getenv(SETTING)
    assert error.value.status_code == 503
    monkeypatch.delenv("DEV_SECRETS_MASTER_KEY")
    assert save(client, dev).status_code == 503


def test_conflicting_writes_only_commit_once_and_tampering_fails(client, dev):
    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(lambda n: save(client, dev, value=VALUE+str(n)).status_code, range(2)))
    assert sorted(results) == [200, 409]
    assert len(client.get(PATH, headers=dev).json()["history"]) == 1
    with get_connection() as conn:
        conn.execute("UPDATE dev_secret_values SET name='ANOTHER_KEY'")
    with pytest.raises(HTTPException):
        runtime_config.getenv("ANOTHER_KEY")


def test_application_uses_rotated_credential_without_restart(client, dev, monkeypatch):
    from app.dev_test_suites import _verify_ingest_secret
    name = "CI_TEST_METRICS_SECRET"
    monkeypatch.setenv(name, "previous")
    _verify_ingest_secret("previous", None)
    assert save(client, dev, name).status_code == 200
    _verify_ingest_secret(VALUE, None)
    with pytest.raises(HTTPException) as denied:
        _verify_ingest_secret("previous", None)
    assert denied.value.status_code == 401 and VALUE not in str(denied.value)
