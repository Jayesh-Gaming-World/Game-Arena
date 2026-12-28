"""Developer-only OAuth identity (oauth_name, email) on Active Players Online (#193)."""
import uuid

import pytest
from fastapi.testclient import TestClient

from app import auth
from app.db import get_connection, init_db
from app.main import app

DEV_EMAIL = "presence-identity-dev@example.com"


def _clear():
    with get_connection() as connection:
        connection.execute(
            "TRUNCATE presence_writes, active_player_sessions, login_limits, sessions, user_identities, users RESTART IDENTITY CASCADE"
        )
        connection.commit()


@pytest.fixture
def client(disposable_database, monkeypatch):
    monkeypatch.setenv("DEV_MODE_EMAILS", DEV_EMAIL)
    monkeypatch.setattr(auth, "google_client_id", lambda: "google-test-id")
    init_db()
    _clear()
    with TestClient(app) as test_client:
        yield test_client
    _clear()


def _sign_in(client, monkeypatch, provider="google", email=DEV_EMAIL, name="Tester"):
    identity = {"provider_user_id": str(uuid.uuid4()), "display_name": name, "email": email, "email_verified": True}
    monkeypatch.setattr(auth, f"verify_{provider}", lambda _token: identity)
    body = {"provider": provider, "id_token": "t"} if provider == "google" else {"provider": provider, "access_token": "t"}
    response = client.post("/api/auth/login", json=body)
    assert response.status_code == 200, response.text
    return {"Authorization": "Bearer " + response.json()["token"]}


def _beat(client, headers=None, **fields):
    sid = str(uuid.uuid4())
    payload = {
        "session_id": sid,
        "activity_state": "hanging_out",
        "activity_label": "Lobby",
        "game_mode": "none",
        "device_type": "desktop",
        "os_name": "macOS",
        "browser_name": "Chrome",
        **fields,
    }
    response = client.post("/api/presence/heartbeat", json=payload, headers=headers or {})
    assert response.status_code == 200, response.text
    assert "email" not in response.text and "oauth_name" not in response.text
    return sid


def _players(client, dev):
    response = client.get("/api/dev/active-players", headers=dev)
    assert response.status_code == 200, response.text
    return {player["session_id"]: player for player in response.json()["players"]}


def _user_id(session_id):
    with get_connection() as connection:
        return connection.execute(
            "SELECT user_id FROM active_player_sessions WHERE session_id = %s", (session_id,)
        ).fetchone()["user_id"]


def test_active_players_returns_oauth_name_and_email_to_developers(client, monkeypatch):
    dev = _sign_in(client, monkeypatch)
    player = _sign_in(client, monkeypatch, email="jordan@example.com", name="Jordan Realname")
    renamed = client.post("/api/me/name", json={"display_name": "NeonLynx"}, headers=player)
    assert renamed.status_code == 200, renamed.text
    sid = _beat(client, headers=player)

    row = _players(client, dev)[sid]
    assert row["display_name"] == "NeonLynx"  # Editing the in-game name never replaces the OAuth name.
    assert row["oauth_name"] == "Jordan Realname"
    assert row["email"] == "jordan@example.com"


def test_active_players_falls_back_when_oauth_name_is_missing(client, monkeypatch):
    dev = _sign_in(client, monkeypatch)
    player = _sign_in(client, monkeypatch, provider="facebook", email="legacy@example.com", name="Legacy Person")
    sid = _beat(client, headers=player)
    with get_connection() as connection:
        # Accounts created before oauth_name existed and that have not signed in again.
        connection.execute("UPDATE users SET oauth_name = NULL WHERE id = %s", (_user_id(sid),))
        connection.commit()

    row = _players(client, dev)[sid]
    assert row["oauth_name"] is None
    assert row["email"] == "legacy@example.com"

    # A signed-in player whose provider shared neither a name nor an email.
    nameless = _sign_in(client, monkeypatch, provider="facebook", email=None, name="")
    nameless_sid = _beat(client, headers=nameless)
    with get_connection() as connection:
        connection.execute("UPDATE users SET oauth_name = NULL WHERE id = %s", (_user_id(nameless_sid),))
        connection.commit()
    row = _players(client, dev)[nameless_sid]
    assert row["oauth_name"] is None
    assert row["email"] is None


def test_guest_rows_have_no_oauth_identity(client, monkeypatch):
    dev = _sign_in(client, monkeypatch)
    guest = _beat(client, display_name="Guest Ace", oauth_name="Spoofed", email="spoof@example.com")
    row = _players(client, dev)[guest]
    assert row["user_id"] is None
    assert row["account_type"] == "guest"
    assert row["oauth_name"] is None
    assert row["email"] is None


def test_oauth_identity_is_developer_only(client, monkeypatch):
    player = _sign_in(client, monkeypatch, email="someone@example.com", name="Someone Private")
    _beat(client, headers=player)
    assert client.get("/api/dev/active-players").status_code == 401
    denied = client.get("/api/dev/active-players", headers=player)
    assert denied.status_code == 403, denied.text
    assert "someone@example.com" not in denied.text and "Someone Private" not in denied.text

    # Public endpoints for signed-in players never carry the private OAuth identity of others.
    me = client.get("/api/me", headers=player)
    assert me.status_code == 200
    assert "oauth_name" not in me.json()
