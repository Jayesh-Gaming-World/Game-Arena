"""OpenClaw synchronization reuses the gateway's saved policy and current key."""
import stat

import pytest
from fastapi.testclient import TestClient

from app import model_gateway
from app.gateway_openclaw_access import OpenClawModelAccess
from app.gateway_openclaw_sync import OpenClawSyncError
from test_model_gateway import ORIGIN, browser_headers, gateway_factory

SAVE = "/local/openclaw/models"
RETRY = "/local/openclaw/sync"
SESSION = "/local/session"


@pytest.fixture
def sync_gateway(monkeypatch, tmp_path):
    credentials = tmp_path / "credentials.json"
    create_disabled, _, _ = gateway_factory(monkeypatch, credentials)
    executable = tmp_path / "openclaw"
    executable.write_text("#!/bin/sh\nexit 1\n")
    executable.chmod(0o700)
    synced = []
    failures = []

    class FakeSync:
        def __init__(self, *_):
            pass

        async def sync(self, models, gateway_key):
            # Access changes take effect before attempting to notify OpenClaw.
            assert OpenClawModelAccess(credentials).selected() == set(models)
            synced.append((models.copy(), gateway_key))
            if failures:
                raise OpenClawSyncError(failures.pop(0))

    monkeypatch.setattr(model_gateway, "OpenClawSync", FakeSync)

    def create_enabled():
        return model_gateway.create_gateway(
            8765, credentials, {"review": "test-model"}, openclaw_cli=executable,
        )

    return create_enabled, create_disabled, credentials, synced, failures


def _client_key(client, headers):
    return client.post("/local/key", headers=headers).raise_for_status().json()["key"]


def _client_models(client, key):
    response = client.get("/v1/models", headers={"Authorization": f"Bearer {key}"})
    return {row["id"] for row in response.raise_for_status().json()["data"]}


def test_save_syncs_exact_selection_with_existing_key(sync_gateway):
    create, _, credentials, synced, _ = sync_gateway
    with TestClient(create(), base_url=ORIGIN) as client:
        assert client.get(SESSION).json()["openclaw_sync_enabled"] is True
        headers = browser_headers(client)
        key = _client_key(client, headers)
        key_path = credentials.with_suffix(".openclaw-key")
        before = key_path.read_bytes()
        result = client.post(SAVE, headers=headers, json={"models": ["review", "gpt-6-luna"]})
        saved = result.raise_for_status().json()
        assert set(saved["models"]) == {"review", "gpt-6-luna"}
        assert saved["sync"] == {"status": "synced"}
        assert len(synced) == 1
        assert set(synced[0][0]) == {"review", "gpt-6-luna"}
        assert synced[0][1] == key
        assert _client_models(client, key) == {"review", "gpt-6-luna"}
        assert key_path.read_bytes() == before
        assert stat.S_IMODE(key_path.stat().st_mode) == 0o600

    with TestClient(create(), base_url=ORIGIN) as restarted:
        assert _client_models(restarted, key) == {"review", "gpt-6-luna"}
        result = restarted.post(RETRY, headers=browser_headers(restarted)).raise_for_status().json()
        assert result["sync"] == {"status": "synced"}
        assert synced[-1][1] == key


def test_failure_preserves_selected_models_until_retry(sync_gateway):
    create, _, _, synced, failures = sync_gateway
    failures.append("OpenClaw did not accept the configuration.")
    with TestClient(create(), base_url=ORIGIN) as client:
        headers = browser_headers(client)
        key = _client_key(client, headers)
        result = client.post(SAVE, headers=headers, json={"models": ["review"]})
        assert result.raise_for_status().json() == {
            "models": ["review"],
            "sync": {"status": "failed", "message": "OpenClaw did not accept the configuration."},
        }
        assert _client_models(client, key) == {"review"}
        assert client.get(SESSION).json()["openclaw_models"] == ["review"]
        result = client.post(RETRY, headers=headers).raise_for_status().json()
        assert result == {"models": ["review"], "sync": {"status": "synced"}}
        assert synced == [(["review"], key), (["review"], key)]


def test_invalid_save_or_unauthenticated_retry_never_syncs(sync_gateway):
    create, _, _, synced, _ = sync_gateway
    with TestClient(create(), base_url=ORIGIN) as client:
        headers = browser_headers(client)
        assert client.post(RETRY).status_code == 403
        assert client.post(RETRY, headers={**headers, "Origin": "https://untrusted.example"}).status_code == 403
        assert client.post(SAVE, headers=headers, json={"models": ["not-eligible"]}).status_code == 422
        assert not synced


def test_empty_selection_stays_enforced_and_syncs_empty_list(sync_gateway):
    create, _, _, synced, _ = sync_gateway
    with TestClient(create(), base_url=ORIGIN) as client:
        headers = browser_headers(client)
        key = _client_key(client, headers)
        response = client.post(SAVE, headers=headers, json={"models": []}).raise_for_status()
        assert response.json() == {"models": [], "sync": {"status": "synced"}}
        assert synced == [([], key)]
        assert _client_models(client, key) == set()


def test_opt_out_preserves_existing_http_contract(sync_gateway):
    _, create, credentials, synced, _ = sync_gateway
    with TestClient(create(), base_url=ORIGIN) as client:
        assert client.get(SESSION).json()["openclaw_sync_enabled"] is False
        headers = browser_headers(client)
        response = client.post(SAVE, headers=headers, json={"models": ["review"]}).raise_for_status()
        assert response.json() == {"models": ["review"]}
        assert not credentials.with_suffix(".openclaw-key").exists()
        assert not synced


def test_explicit_key_rotation_cannot_restore_old_key_on_restart(sync_gateway):
    create, _, _, synced, _ = sync_gateway
    with TestClient(create(), base_url=ORIGIN) as client:
        headers = browser_headers(client)
        previous = _client_key(client, headers)
        replacement = _client_key(client, headers)
        assert replacement != previous
    with TestClient(create(), base_url=ORIGIN) as restarted:
        denied = restarted.get("/v1/models", headers={"Authorization": f"Bearer {previous}"})
        assert denied.status_code == 401
        assert _client_models(restarted, replacement) == {"gpt-6-luna"}
    assert not synced


def test_preserves_private_key_seeded_from_existing_gateway(sync_gateway):
    create, _, credentials, synced, _ = sync_gateway
    existing = "L" * 43
    path = credentials.with_suffix(".openclaw-key")
    path.write_text(existing)
    path.chmod(0o600)
    with TestClient(create(), base_url=ORIGIN) as client:
        assert _client_models(client, existing) == {"gpt-6-luna"}
        response = client.post(SAVE, headers=browser_headers(client), json={"models": ["review"]})
        assert response.raise_for_status().json() == {"models": ["review"], "sync": {"status": "synced"}}
    assert synced == [(["review"], existing)]
    assert path.read_text() == existing


def test_insecure_local_key_file_is_rejected(sync_gateway):
    create, _, credentials, _, _ = sync_gateway
    path = credentials.with_suffix(".openclaw-key")
    path.write_text("L" * 43)
    path.chmod(0o644)
    with pytest.raises(model_gateway.GatewayAuthError, match="private files"):
        create()
