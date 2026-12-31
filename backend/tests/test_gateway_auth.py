"""OAuth gateway tests. The OpenAI account and upstream responses are simulated."""

import asyncio
import base64
import hashlib
import json
from pathlib import Path
import stat
import time
from urllib.parse import parse_qs, urlsplit

from cryptography.hazmat.primitives.asymmetric import rsa
import jwt
import pytest

from app.gateway_auth import GatewayAuth, GatewayAuthError, ISSUER, REQUESTED_SCOPES, _InvalidGrant


def run(awaitable):
    return asyncio.run(awaitable)


def authorize(auth, **kwargs):
    url = urlsplit(run(auth.begin(**kwargs)))
    assert (url.scheme, url.netloc, url.path) == ("https", "auth.openai.com", "/api/accounts/authorize")
    return {key: values[0] for key, values in parse_qs(url.query).items()}


@pytest.fixture
def auth(tmp_path):
    return GatewayAuth(tmp_path / "credentials.json", "http://127.0.0.1:18787")


def session(access="seed-access", refresh="seed-refresh", scope=REQUESTED_SCOPES, ttl=3600):
    return {
        "access_token": access,
        "refresh_token": refresh,
        "id_token": "mock-id-token",
        "expires_in": ttl,
        "token_type": "Bearer",
        "scope": scope,
    }


def sign_in(auth, monkeypatch, *, client="oaiapp_first", subject="account-1", new_account=False, tokens=None):
    params = authorize(auth, new_account=new_account)

    async def exchange(details):
        assert details["grant_type"] == "authorization_code"
        assert details["code"] == "one-time-code"
        assert details["client_id"] == client
        assert details["redirect_uri"] == params["redirect_uri"] == "http://127.0.0.1:18787/auth/callback"
        challenge = base64.urlsafe_b64encode(hashlib.sha256(details["code_verifier"].encode()).digest())
        assert params["code_challenge"] == challenge.rstrip(b"=").decode()
        return tokens if tokens is not None else session()

    async def identity(raw, cid, nonce):
        assert (raw, cid, nonce) == ("mock-id-token", client, params["nonce"])
        return {"sub": subject, "email": "dev@example.test"}

    monkeypatch.setattr(auth, "_exchange", exchange)
    monkeypatch.setattr(auth, "_verify_identity", identity)
    run(auth.finish(params["state"], "one-time-code", client))
    return params


def test_register_once_and_reuse_client_host_and_protected_credentials(auth, monkeypatch):
    first = sign_in(auth, monkeypatch)
    assert first["client_id"] == "dynamic_agent_client"
    assert first["agent_name_hint"] == "Game Arena"
    assert first["scope"] == REQUESTED_SCOPES
    assert auth.account == "dev@example.test (pp_first)"
    assert run(auth.access_token()) == "seed-access"
    for file in auth.path.parent.iterdir():
        assert stat.S_IMODE(file.stat().st_mode) == 0o600

    restarted = GatewayAuth(auth.path, "http://127.0.0.1:19999")
    second = authorize(restarted)
    assert second["client_id"] == "oaiapp_first"
    assert second["ext_agent_host_id"] == first["ext_agent_host_id"]
    assert second["redirect_uri"] == "http://127.0.0.1:19999/auth/callback"
    assert second["state"] != first["state"]
    assert second["nonce"] != first["nonce"]
    assert second["code_challenge"] != first["code_challenge"]
    assert "agent_name_hint" not in second
    assert second["id_token_hint"] == "mock-id-token"


def test_oauth_state_is_single_use_and_callback_client_cannot_change(auth, monkeypatch):
    sign_in(auth, monkeypatch)
    params = authorize(auth)

    async def exchange(_):
        pytest.fail("Invalid callback attempted a token exchange")

    monkeypatch.setattr(auth, "_exchange", exchange)
    with pytest.raises(GatewayAuthError, match="invalid or expired"):
        run(auth.finish("different-state", "one-time-code", "oaiapp_first"))
    with pytest.raises(GatewayAuthError, match="different client"):
        run(auth.finish(params["state"], "one-time-code", "oaiapp_another"))
    with pytest.raises(GatewayAuthError, match="invalid or expired"):
        run(auth.finish(params["state"], "one-time-code", "oaiapp_first"))


def test_plan_consent_is_required_and_reconnect_reuses_client(auth, monkeypatch):
    with pytest.raises(GatewayAuthError, match="not authorized"):
        sign_in(auth, monkeypatch, tokens=session(scope="openid profile email"))
    assert auth.account is None
    with pytest.raises(GatewayAuthError, match="Connect an eligible"):
        run(auth.access_token())
    params = authorize(auth)
    assert params["client_id"] == "oaiapp_first"
    assert params["prompt"] == "consent"


def test_saved_account_credentials_stay_separate(auth, monkeypatch):
    sign_in(auth, monkeypatch)
    sign_in(auth, monkeypatch, client="oaiapp_second", subject="account-2", new_account=True)
    saved = auth.registrations
    assert len(saved) == 2
    assert saved[0]["label"] != saved[1]["label"]
    assert [item["active"] for item in saved] == [False, True]
    with pytest.raises(GatewayAuthError, match="different account"):
        sign_in(auth, monkeypatch, client="oaiapp_second", subject="unexpected-account")
    assert auth.account == saved[1]["label"]
    assert authorize(auth, account_id="oaiapp_first")["client_id"] == "oaiapp_first"


def test_refresh_is_serialized_and_persists_rotating_credentials(auth, monkeypatch):
    sign_in(auth, monkeypatch, tokens=session(ttl=15))
    calls = []

    async def refresh(payload):
        calls.append(payload)
        await asyncio.sleep(0)
        return session(access="new-access", refresh="rotated-refresh")

    async def two_requests():
        return await asyncio.gather(auth.access_token(), auth.access_token())

    monkeypatch.setattr(auth, "_exchange", refresh)
    assert run(two_requests()) == ["new-access", "new-access"]
    assert calls == [{"grant_type": "refresh_token", "client_id": "oaiapp_first", "refresh_token": "seed-refresh"}]
    assert GatewayAuth(auth.path, "http://127.0.0.1:18999")._read()["accounts"]["oaiapp_first"]["refresh_token"] == "rotated-refresh"


def test_revoked_refresh_and_unconfirmed_signout_stop_access(auth, monkeypatch):
    sign_in(auth, monkeypatch, tokens=session(ttl=15))

    async def invalid_grant(_):
        raise _InvalidGrant("ChatGPT sign-in expired or was revoked. Sign in again.")

    monkeypatch.setattr(auth, "_exchange", invalid_grant)
    with pytest.raises(GatewayAuthError, match="revoked"):
        run(auth.access_token())
    assert auth.account is None
    assert authorize(auth)["client_id"] == "oaiapp_first"

    sign_in(auth, monkeypatch)

    async def revoke(cid, refresh):
        assert (cid, refresh) == ("oaiapp_first", "seed-refresh")
        return False

    monkeypatch.setattr(auth, "_revoke", revoke)
    with pytest.raises(GatewayAuthError, match="Signed out locally"):
        run(auth.disconnect())
    stored = json.loads(Path(auth.path).read_text())["accounts"]["oaiapp_first"]
    assert not {"access_token", "refresh_token", "id_token"}.intersection(stored)
    assert auth.account is None


def test_identity_signature_audience_issuer_and_nonce(auth, monkeypatch):
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    monkeypatch.setattr(auth._jwks, "get_signing_key_from_jwt", lambda _: type("Key", (), {"key": key.public_key()})())
    base = {
        "iss": ISSUER, "aud": "oaiapp_first", "iat": int(time.time()), "exp": int(time.time()) + 100,
        "sub": "verified-account", "nonce": "expected",
    }

    def verify(claims):
        token = jwt.encode(claims, key, algorithm="RS256", headers={"kid": "test-key"})
        return run(auth._verify_identity(token, "oaiapp_first", "expected"))

    assert verify(base)["sub"] == "verified-account"
    for claim, value in [("aud", "oaiapp_other"), ("iss", "https://example.test"), ("nonce", "other")]:
        with pytest.raises(GatewayAuthError):
            verify({**base, claim: value})
