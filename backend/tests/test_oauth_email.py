"""OAuth email and email_verified are stored privately on user_identities at sign-in."""
import json

import pytest
from fastapi.testclient import TestClient

from app import auth, db


class _FakeResponse:
    def __init__(self, payload: dict) -> None:
        self._payload = payload

    def raise_for_status(self) -> None:
        return None

    def json(self) -> dict:
        return self._payload


@pytest.fixture()
def client(disposable_database) -> TestClient:
    db.init_db()
    with db.get_connection() as connection:
        connection.execute(
            "TRUNCATE login_limits, scores, score_posts, feedback, private_feedback, wallet_badges, wallets, sessions, user_identities, users RESTART IDENTITY CASCADE"
        )
        connection.commit()
    with TestClient(app_module()) as test_client:
        yield test_client


def app_module():
    from app.main import app

    return app


def _identity_row(provider: str, provider_user_id: str) -> dict:
    with db.get_connection() as connection:
        return connection.execute(
            "SELECT user_id, email, email_verified FROM user_identities WHERE provider = %s AND provider_user_id = %s",
            (provider, provider_user_id),
        ).fetchone()


def _mock_google(monkeypatch: pytest.MonkeyPatch, payload: dict) -> None:
    monkeypatch.setenv("GOOGLE_CLIENT_ID", "google-client")
    monkeypatch.setattr(auth.httpx, "get", lambda url, params=None, timeout=None: _FakeResponse(payload))


def _mock_facebook(monkeypatch: pytest.MonkeyPatch, profile: dict, seen: list | None = None) -> None:
    monkeypatch.setenv("FACEBOOK_APP_ID", "fb-app")
    monkeypatch.setenv("FACEBOOK_APP_SECRET", "fb-secret")

    def fake_get(url, params=None, timeout=None):
        if url.endswith("/debug_token"):
            return _FakeResponse({"data": {"is_valid": True, "app_id": "fb-app"}})
        if seen is not None:
            seen.append(params)
        return _FakeResponse(profile)

    monkeypatch.setattr(auth.httpx, "get", fake_get)


def _google_login(client: TestClient) -> dict:
    client.cookies.clear()
    response = client.post("/api/auth/login", json={"provider": "google", "id_token": "google-token"})
    assert response.status_code == 200, response.text
    return response.json()


def _facebook_login(client: TestClient) -> dict:
    client.cookies.clear()
    response = client.post("/api/auth/login", json={"provider": "facebook", "access_token": "fb-token"})
    assert response.status_code == 200, response.text
    return response.json()


def test_schema_adds_email_columns_idempotently(client: TestClient) -> None:
    db.init_db()
    db.init_db()
    with db.get_connection() as connection:
        columns = {
            row["column_name"]: (row["data_type"], row["is_nullable"], row["column_default"])
            for row in connection.execute(
                "SELECT column_name, data_type, is_nullable, column_default FROM information_schema.columns WHERE table_name = 'user_identities'"
            ).fetchall()
        }
    assert columns["email"][0] == "text" and columns["email"][1] == "YES"
    assert columns["email_verified"][0] == "boolean" and columns["email_verified"][1] == "NO"
    assert "false" in str(columns["email_verified"][2]).lower()


@pytest.mark.parametrize("verified_claim", ["true", True, "1"])
def test_google_sign_in_stores_lowercased_verified_email(client: TestClient, monkeypatch: pytest.MonkeyPatch, verified_claim) -> None:
    _mock_google(
        monkeypatch,
        {"aud": "google-client", "sub": "g-1", "name": "Jayesh", "email": "  Jayesh.Y@Example.COM ", "email_verified": verified_claim},
    )
    body = _google_login(client)
    row = _identity_row("google", "g-1")
    assert row["email"] == "jayesh.y@example.com"
    assert row["email_verified"] is True
    assert "email" not in json.dumps(body)


@pytest.mark.parametrize("verified_claim", ["false", False, None])
def test_google_unverified_email_is_stored_as_unverified(client: TestClient, monkeypatch: pytest.MonkeyPatch, verified_claim) -> None:
    payload = {"aud": "google-client", "sub": "g-2", "name": "Jayesh", "email": "dev@example.com"}
    if verified_claim is not None:
        payload["email_verified"] = verified_claim
    _mock_google(monkeypatch, payload)
    _google_login(client)
    row = _identity_row("google", "g-2")
    assert row["email"] == "dev@example.com"
    assert row["email_verified"] is False


@pytest.mark.parametrize("bad_email", [None, "", "not-an-email", "a b@example.com", "@example.com", "a@", "a@@b.com", 42, "x" * 250 + "@example.com"])
def test_google_missing_or_malformed_email_is_stored_as_null(client: TestClient, monkeypatch: pytest.MonkeyPatch, bad_email) -> None:
    payload = {"aud": "google-client", "sub": "g-3", "name": "Jayesh", "email_verified": "true"}
    if bad_email is not None:
        payload["email"] = bad_email
    _mock_google(monkeypatch, payload)
    _google_login(client)
    row = _identity_row("google", "g-3")
    assert row["email"] is None
    assert row["email_verified"] is False


def test_existing_user_is_backfilled_and_updated_on_next_sign_in(client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    # An account created before the email columns existed.
    with db.get_connection() as connection:
        user = connection.execute("INSERT INTO users (display_name) VALUES ('Legacy') RETURNING id").fetchone()
        connection.execute(
            "INSERT INTO user_identities (user_id, provider, provider_user_id) VALUES (%s, 'google', 'g-legacy')",
            (user["id"],),
        )
        connection.commit()
    assert _identity_row("google", "g-legacy")["email"] is None

    _mock_google(monkeypatch, {"aud": "google-client", "sub": "g-legacy", "name": "Legacy", "email": "Legacy@Example.com", "email_verified": "true"})
    body = _google_login(client)
    assert body["new_account"] is False
    row = _identity_row("google", "g-legacy")
    assert row["user_id"] == user["id"]
    assert row["email"] == "legacy@example.com"
    assert row["email_verified"] is True

    # A later sign-in without an email keeps the stored one.
    _mock_google(monkeypatch, {"aud": "google-client", "sub": "g-legacy", "name": "Legacy"})
    _google_login(client)
    row = _identity_row("google", "g-legacy")
    assert row["email"] == "legacy@example.com"
    assert row["email_verified"] is True

    # A changed email from the provider replaces the stored one, with its verified flag.
    _mock_google(monkeypatch, {"aud": "google-client", "sub": "g-legacy", "name": "Legacy", "email": "new@example.com", "email_verified": "false"})
    _google_login(client)
    row = _identity_row("google", "g-legacy")
    assert row["email"] == "new@example.com"
    assert row["email_verified"] is False
    with db.get_connection() as connection:
        assert connection.execute("SELECT COUNT(*) AS n FROM users").fetchone()["n"] == 1


def test_facebook_sign_in_stores_email_when_granted(client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    seen: list = []
    _mock_facebook(monkeypatch, {"id": "fb-1", "name": "Fb Player", "email": "FB.Player@Example.com"}, seen)
    body = _facebook_login(client)
    assert seen and seen[0]["fields"] == "id,name,email"
    row = _identity_row("facebook", "fb-1")
    assert row["email"] == "fb.player@example.com"
    # Facebook has no email_verified claim.
    assert row["email_verified"] is False
    assert "email" not in json.dumps(body)


def test_facebook_sign_in_succeeds_when_email_declined(client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    _mock_facebook(monkeypatch, {"id": "fb-2", "name": "No Email"})
    _facebook_login(client)
    row = _identity_row("facebook", "fb-2")
    assert row["email"] is None
    assert row["email_verified"] is False

    # Granting email on a later sign-in backfills it.
    _mock_facebook(monkeypatch, {"id": "fb-2", "name": "No Email", "email": "later@example.com"})
    _facebook_login(client)
    assert _identity_row("facebook", "fb-2")["email"] == "later@example.com"

    # Declining it afterwards keeps the stored email.
    _mock_facebook(monkeypatch, {"id": "fb-2", "name": "No Email"})
    _facebook_login(client)
    assert _identity_row("facebook", "fb-2")["email"] == "later@example.com"


def test_public_responses_never_include_email(client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    _mock_google(monkeypatch, {"aud": "google-client", "sub": "g-pub", "name": "Public", "email": "secret-dev@example.com", "email_verified": "true"})
    login = _google_login(client)
    token_hash_lookup = login["token"]
    headers = {"Authorization": "Bearer " + token_hash_lookup}
    assert set(login["player"]) == {"progress_scope", "display_name", "provider", "games_played", "best_score", "average_score", "is_dev", "can_reload_ac", "gamer_id", "needs_gamer_id", "gamer_id_changes_remaining", "gamer_id_next_change_at"}
    client.post(
        "/api/scores",
        headers=headers,
        json={"player_name": "Public", "score": 7, "platform": "web", "shots_made": 7, "shots_taken": 10},
    )
    responses = [
        client.get("/api/me", headers=headers),
        client.post("/api/me/name", headers=headers, json={"display_name": "Public Two"}),
        client.get("/api/leaderboard"),
        client.get("/api/leaderboard?game=strike_zone"),
        client.get("/api/cricket/leaderboard"),
    ]
    for response in responses:
        assert response.status_code == 200, (response.request.url, response.text)
        assert "secret-dev@example.com" not in response.text.lower()
        assert '"email"' not in response.text
    assert _identity_row("google", "g-pub")["email"] == "secret-dev@example.com"

    # The player's own data export includes their stored email and verified flag.
    exported = client.get("/api/account/data", headers=headers)
    assert exported.status_code == 200, exported.text
    assert exported.json()["identities"] == [
        {"provider": "google", "email": "secret-dev@example.com", "email_verified": True}
    ]


def test_normalize_email_helper() -> None:
    assert auth._normalize_email(" A@B.C ") == "a@b.c"
    assert auth._normalize_email(None) is None
    assert auth._normalize_email("a b@c.d") is None
    assert auth._claim_is_true(True) and auth._claim_is_true("TRUE") and auth._claim_is_true("1")
    assert not auth._claim_is_true(False) and not auth._claim_is_true("false") and not auth._claim_is_true("")
