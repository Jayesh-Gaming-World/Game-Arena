"""Exercise the real FastAPI and PostgreSQL boundaries with disposable credentials."""
import base64
import hashlib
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
ROTATE = PATH + "/rotate"
PRIMARY = "DEV_SECRETS_MASTER_KEY"
NEXT = "DEV_SECRETS_NEXT_KEY"


@pytest.fixture(autouse=True)
def vault(client, monkeypatch):
    # Wait for background startup before setting up the pre-import environment.
    assert client.get(ACCESS).status_code == 401
    monkeypatch.delenv("DEV_MASTER_EMAILS", raising=False)
    monkeypatch.delenv(NEXT, raising=False)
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
    monkeypatch.setenv("DEV_MASTER_EMAILS", DEV_EMAIL)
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
                 "TEST_DATABASE_URL", "DEV_MASTER_EMAILS", "VERCEL_ENV", "ARENA_LOCAL_DEV"):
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


def test_import_is_atomic_idempotent_and_preserves_saved_edits(client, dev, monkeypatch):
    from app.dev_secrets import init_dev_secrets

    monkeypatch.setenv("GOOGLE_CLIENT_ID", "initial.apps.googleusercontent.com")
    monkeypatch.setenv("UNRELATED_KEY", VALUE)
    assert save(client, dev, value=VALUE+"-saved").status_code == 200
    with ThreadPoolExecutor(max_workers=2) as pool:
        list(pool.map(lambda _: init_dev_secrets(), range(2)))
    response = client.get(PATH, headers=dev)
    rows = entries(response)
    assert rows[SETTING]["source"] == "override"
    assert runtime_config.getenv(SETTING) == VALUE+"-saved"
    public = rows["GOOGLE_CLIENT_ID"]
    assert (public["source"], public["version"], public["value"]) == (
        "imported", 1, "initial.apps.googleusercontent.com")
    assert save(client, dev, "GOOGLE_CLIENT_ID", "changed.apps.googleusercontent.com", 1).status_code == 200
    init_dev_secrets()
    updated = entries(client.get(PATH, headers=dev))["GOOGLE_CLIENT_ID"]
    assert updated["source"] == "override" and updated["value"] == "changed.apps.googleusercontent.com"
    with get_connection() as conn:
        imported = conn.execute("SELECT * FROM dev_secret_history WHERE action='import'").fetchall()
        assert [r["name"] for r in imported].count("GOOGLE_CLIENT_ID") == 1
        assert all(r["actor"] == "system" and r["name"] in runtime_config.DYNAMIC for r in imported)
        assert not any(r["name"] in (SETTING, "UNRELATED_KEY") for r in imported)


def test_vercel_view_only_and_masked_imports(client, dev, monkeypatch):
    from app.dev_secrets import init_dev_secrets

    monkeypatch.setenv("VERCEL", "1")
    monkeypatch.setenv("VERCEL_ENV", "production")
    monkeypatch.setenv("CRON_SECRET", VALUE)
    monkeypatch.setenv("POSTGRES_URL", VALUE)
    init_dev_secrets()
    rows = entries(client.get(PATH, headers=dev))
    assert rows[SETTING]["source"] == "imported" and rows[SETTING]["value"] is None
    monkeypatch.delenv(SETTING)
    assert runtime_config.getenv(SETTING) == VALUE
    for name in ("DEV_MASTER_EMAILS", "DEV_SECRETS_MASTER_KEY", "DATABASE_URL", "VERCEL_ENV",
                 "VERCEL", "POSTGRES_URL", "CRON_SECRET", "PORT", "VERCEL_GIT_COMMIT_SHA"):
        assert not rows[name]["editable"] and rows[name]["version"] == 0
        assert save(client, dev, name).status_code == 422
    monkeypatch.setenv("CRON_SECRET", "changed-in-platform")
    assert runtime_config.getenv("CRON_SECRET") == "changed-in-platform"
    with get_connection() as conn:
        assert VALUE.encode() not in conn.execute(
            "SELECT sealed FROM dev_secret_values WHERE name=%s", (SETTING,)).fetchone()["sealed"]


def test_import_waits_for_key_and_rejects_mixed_keys(client, dev, monkeypatch):
    from app.dev_secrets import init_dev_secrets

    monkeypatch.setenv("DEV_MASTER_EMAILS", DEV_EMAIL)
    key = os.environ["DEV_SECRETS_MASTER_KEY"]
    monkeypatch.delenv("DEV_SECRETS_MASTER_KEY")
    init_dev_secrets()
    assert entries(client.get(PATH, headers=dev))[SETTING]["version"] == 0
    monkeypatch.setenv("DEV_SECRETS_MASTER_KEY", key)
    init_dev_secrets()
    monkeypatch.setenv("DEV_SECRETS_MASTER_KEY", base64.b64encode(os.urandom(32)).decode())
    monkeypatch.setenv("FACEBOOK_APP_SECRET", VALUE)
    init_dev_secrets()
    assert entries(client.get(PATH, headers=dev))["FACEBOOK_APP_SECRET"]["version"] == 0


def test_managed_settings_reject_invalid_values(client, dev):
    for name, invalid in (("RETENTION_CLOSED_REPORT_DAYS", "0"), ("FEEDBACK_MCP_TOKEN_SECRET", "short"),
                          ("FEEDBACK_MCP_PUBLIC_ORIGIN", "https://example.org/redirect"),
                          ("DEV_AC_RELOAD_EMAILS", "invalid"), ("FEEDBACK_MCP_READERS", "bad/name")):
        assert save(client, dev, name, invalid).status_code == 422
    assert save(client, dev, "FEEDBACK_MCP_READERS", "first, second").status_code == 200


def test_only_external_masters_manage_access(client, dev, monkeypatch):
    from app import auth
    from app.dev_secrets import init_dev_secrets

    name = "DEV_MODE_EMAILS"
    master = "recovery@example.org"
    monkeypatch.setenv("DEV_MASTER_EMAILS", f" {master.upper()}, {master} ")
    monkeypatch.setenv(name, DEV_EMAIL)
    init_dev_secrets()
    owner = _bearer(_sign_in(client, monkeypatch, identity=dict(_identity(master, True), display_name="Owner")))
    assert auth.developer_emails() == {master, DEV_EMAIL}
    row = entries(client.get(PATH, headers=dev))[name]
    assert not row["editable"] and row["sensitive"] and row["value"] is None
    assert save(client, dev, name, DEV_EMAIL, 1).status_code == 403
    assert save(client, dev, "CUSTOM_KEY").status_code == 200
    rows = entries(client.get(PATH, headers=owner))
    assert rows[name]["editable"] and rows[name]["value"] == DEV_EMAIL
    assert not rows["DEV_MASTER_EMAILS"]["editable"] and rows["DEV_MASTER_EMAILS"]["value"] is None
    assert save(client, owner, "DEV_MASTER_EMAILS", DEV_EMAIL).status_code == 422
    assert save(client, owner, name, "bad-address", 1).status_code == 422
    assert save(client, owner, name, f" {master}, {DEV_EMAIL.upper()}, {DEV_EMAIL}", 1).status_code == 200
    assert runtime_config.getenv(name) == f"{DEV_EMAIL},{master}"
    assert save(client, owner, name, "", 1).status_code == 409
    assert save(client, owner, name, "", 2).status_code == 200
    init_dev_secrets()
    assert auth.developer_emails() == {master}
    assert_denied(client, dev, 403)
    assert entries(client.get(PATH, headers=owner))[name]["value"] == ""
    monkeypatch.delenv("DEV_SECRETS_MASTER_KEY")
    assert_denied(client, dev, 403)
    assert client.get(ACCESS, headers=owner).status_code == 200


def test_no_implicit_master_or_stale_privileges(client, dev, monkeypatch):
    assert save(client, dev, "DEV_MODE_EMAILS", DEV_EMAIL).status_code == 403
    monkeypatch.setenv("DEV_MASTER_EMAILS", DEV_EMAIL)
    assert save(client, dev, "DEV_MODE_EMAILS", DEV_EMAIL).status_code == 200
    monkeypatch.delenv("DEV_MASTER_EMAILS")
    assert save(client, dev, "DEV_MODE_EMAILS", "", 1).status_code == 403


def rotation_rows(env="local"):
    with get_connection() as conn:
        return {r["name"]: r for r in conn.execute(
            "SELECT name, version, sealed, key_id FROM dev_secret_values WHERE environment=%s", (env,)
        ).fetchall()}


def stage_key(monkeypatch):
    staged = base64.b64encode(os.urandom(32)).decode()
    monkeypatch.setenv("DEV_MASTER_EMAILS", DEV_EMAIL)
    monkeypatch.setenv(NEXT, staged)
    return staged


def test_rotation_requires_live_external_master_and_distinct_keys(client, dev, monkeypatch):
    assert save(client, dev).status_code == 200
    assert "rotation" not in client.get(PATH, headers=dev).json()
    monkeypatch.setenv("DEV_MASTER_EMAILS", DEV_EMAIL)
    assert client.get(PATH, headers=dev).json()["rotation"]["status"] == "needs_key"
    for invalid in (os.environ[PRIMARY], "invalid"):
        monkeypatch.setenv(NEXT, invalid)
        assert not client.get(PATH, headers=dev).json()["rotation"]["token"]
    staged = stage_key(monkeypatch)
    response = client.get(PATH, headers=dev)
    assert staged not in response.text and os.environ[PRIMARY] not in response.text
    assert not entries(response)[NEXT]["editable"]
    assert save(client, dev, NEXT).status_code == 422
    payload = {"token": response.json()["rotation"]["token"]}
    assert payload["token"]
    monkeypatch.delenv("DEV_MASTER_EMAILS")
    assert client.post(ROTATE, headers=dev, json=payload).status_code == 403
    client.cookies.clear()
    assert client.post(ROTATE, json=payload).status_code == 401
    stage_key(monkeypatch)
    assert client.post(ROTATE, headers=dev, json=payload).status_code == 409


def test_rotation_is_atomic_and_survives_promotion(client, dev, monkeypatch):
    from app.dev_secrets import init_dev_secrets

    monkeypatch.setenv("DEV_SECRETS_ENV", "preview")
    assert save(client, dev).status_code == 200
    preview = rotation_rows("preview")
    monkeypatch.setenv("DEV_SECRETS_ENV", "local")
    assert save(client, dev, value=VALUE+"-saved").status_code == 200
    assert save(client, dev, "CUSTOM_PROVIDER").status_code == 200
    before = rotation_rows()
    staged = stage_key(monkeypatch)
    rotation = client.get(PATH, headers=dev).json()["rotation"]
    assert rotation["status"] == "ready"
    payload = {"token": rotation["token"]}

    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(lambda _: client.post(ROTATE, headers=dev, json=payload), range(2)))
    assert sorted(r.status_code for r in results) == [200, 409]
    assert next(r for r in results if r.status_code == 200).json()["count"] == 2
    after = rotation_rows()
    assert after.keys() == before.keys() and rotation_rows("preview") == preview
    expected = hashlib.sha256(base64.b64decode(staged)).digest()
    for name, row in after.items():
        assert row["key_id"] == expected
        assert row["sealed"] != before[name]["sealed"]
        assert row["version"] == before[name]["version"]
    status = client.get(PATH, headers=dev)
    assert status.json()["rotation"]["status"] == "complete"
    assert staged not in status.text and os.environ[PRIMARY] not in status.text
    history = [item for item in status.json()["history"] if item["action"] == "rotate"]
    assert len(history) == 1 and history[0]["name"] == PRIMARY and history[0]["actor"] == actor(DEV_EMAIL)
    assert runtime_config.getenv(SETTING) == VALUE+"-saved"
    assert save(client, dev, "CUSTOM_PROVIDER", VALUE+"-updated", 1).status_code == 200
    monkeypatch.setenv("FACEBOOK_APP_SECRET", VALUE)
    init_dev_secrets()
    monkeypatch.delenv("FACEBOOK_APP_SECRET")
    records = rotation_rows()
    assert NEXT not in records and PRIMARY not in records
    assert all(row["key_id"] == expected for row in records.values())
    monkeypatch.setenv(PRIMARY, staged)
    monkeypatch.delenv(NEXT)
    assert runtime_config.getenv(SETTING) == VALUE+"-saved"
    assert runtime_config.getenv("CUSTOM_PROVIDER") == VALUE+"-updated"
    assert runtime_config.getenv("FACEBOOK_APP_SECRET") == VALUE


def test_corrupt_record_rolls_back_rotation(client, dev, monkeypatch):
    assert save(client, dev).status_code == 200
    assert save(client, dev, "Z_LAST").status_code == 200
    stage_key(monkeypatch)
    with get_connection() as conn:
        conn.execute("UPDATE dev_secret_values SET sealed=%s WHERE name='Z_LAST'", (os.urandom(40),))
    payload = {"token": client.get(PATH, headers=dev).json()["rotation"]["token"]}
    before = rotation_rows()
    assert client.post(ROTATE, headers=dev, json=payload).status_code == 409
    assert rotation_rows() == before
    assert runtime_config.getenv(SETTING) == VALUE
    assert not any(item["action"] == "rotate" for item in client.get(PATH, headers=dev).json()["history"])


def test_rotation_verifies_each_new_ciphertext_before_commit(client, dev, monkeypatch):
    from app import dev_secrets

    assert save(client, dev).status_code == 200
    assert save(client, dev, "ANOTHER_KEY").status_code == 200
    stage_key(monkeypatch)
    before = rotation_rows()
    payload = {"token": client.get(PATH, headers=dev).json()["rotation"]["token"]}
    seal = dev_secrets._seal
    calls = []

    def damaged_second_write(key, data, aad):
        calls.append(aad)
        result = seal(key, data, aad)
        return result if len(calls) == 1 else result[:-1]

    monkeypatch.setattr(dev_secrets, "_seal", damaged_second_write)
    response = client.post(ROTATE, headers=dev, json=payload)
    assert response.status_code == 409 and len(calls) == 2
    assert rotation_rows() == before
    assert runtime_config.getenv(SETTING) == VALUE
