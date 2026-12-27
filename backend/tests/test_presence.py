"""Live presence heartbeats and the developer-only Active Players Online list (#123)."""
import uuid

import pytest
from fastapi.testclient import TestClient

from app import auth
from app.db import get_connection, init_db
from app.main import app

DEV_EMAIL = "presence-dev@example.com"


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


def _sign_in(client, monkeypatch, provider="google", email=DEV_EMAIL):
    identity = {"provider_user_id": str(uuid.uuid4()), "display_name": "Tester", "email": email, "email_verified": True}
    monkeypatch.setattr(auth, f"verify_{provider}", lambda _token: identity)
    body = {"provider": provider, "id_token": "t"} if provider == "google" else {"provider": provider, "access_token": "t"}
    response = client.post("/api/auth/login", json=body)
    assert response.status_code == 200, response.text
    return {"Authorization": "Bearer " + response.json()["token"]}


def _beat(client, session_id, headers=None, **fields):
    payload = {
        "session_id": session_id,
        "activity_state": "hanging_out",
        "activity_label": "Lobby",
        "game_mode": "none",
        "device_type": "desktop",
        "os_name": "macOS",
        "browser_name": "Chrome",
        **fields,
    }
    return client.post("/api/presence/heartbeat", json=payload, headers=headers or {})


def _row(session_id):
    with get_connection() as connection:
        return connection.execute(
            "SELECT * FROM active_player_sessions WHERE session_id = %s", (session_id,)
        ).fetchone()


def _age(session_id, seconds):
    with get_connection() as connection:
        connection.execute(
            "UPDATE active_player_sessions SET last_seen_at = NOW() - make_interval(secs => %s) WHERE session_id = %s",
            (seconds, session_id),
        )
        connection.commit()


def test_heartbeat_creates_and_updates_session_preserving_start(client):
    sid = str(uuid.uuid4())
    response = _beat(client, sid, display_name="Guest Ace")
    assert response.status_code == 200, response.text
    assert response.json() == {"ok": True}
    assert response.headers["x-content-type-options"] == "nosniff"
    first = _row(sid)
    assert first["display_name"] == "Guest Ace"
    assert first["account_type"] == "guest"
    assert first["user_id"] is None

    with get_connection() as connection:
        connection.execute(
            "UPDATE active_player_sessions SET session_started_at = NOW() - INTERVAL '10 minutes', "
            "activity_started_at = NOW() - INTERVAL '5 minutes' WHERE session_id = %s",
            (sid,),
        )
        connection.commit()
    before = _row(sid)

    # Same activity: both timestamps stay.
    assert _beat(client, sid, display_name="Guest Ace").status_code == 200
    same = _row(sid)
    assert same["session_started_at"] == before["session_started_at"]
    assert same["activity_started_at"] == before["activity_started_at"]

    # Mode change resets only activity_started_at.
    assert _beat(client, sid, activity_state="playing", activity_label="Strike Zone",
                 game_slug="strike_zone", game_mode="dual").status_code == 200
    changed = _row(sid)
    assert changed["session_started_at"] == before["session_started_at"]
    assert changed["activity_started_at"] > before["activity_started_at"]
    assert changed["game_mode"] == "dual"

    # Game change resets it again.
    assert _beat(client, sid, activity_state="playing", activity_label="Fast Hoops",
                 game_slug="basketball", game_mode="1v1").status_code == 200
    again = _row(sid)
    assert again["activity_started_at"] >= changed["activity_started_at"]
    assert again["session_started_at"] == before["session_started_at"]


def test_signed_in_identity_comes_from_session_not_client(client, monkeypatch):
    headers = _sign_in(client, monkeypatch, provider="facebook", email=None)
    sid = str(uuid.uuid4())
    assert _beat(client, sid, headers=headers, display_name="Spoofed", user_id=999, account_type="google").status_code == 200
    row = _row(sid)
    assert row["account_type"] == "facebook"
    assert row["provider_label"] == "Facebook"
    assert row["display_name"] != "Spoofed"
    assert row["user_id"] is not None and row["user_id"] != 999


def test_leave_removes_session(client):
    sid = str(uuid.uuid4())
    _beat(client, sid)
    assert _row(sid) is not None
    response = client.post("/api/presence/leave", json={"session_id": sid})
    assert response.status_code == 200
    assert _row(sid) is None
    # sendBeacon may deliver the JSON as text/plain.
    _beat(client, sid)
    response = client.post("/api/presence/leave", content='{"session_id": "%s"}' % sid,
                           headers={"Content-Type": "text/plain"})
    assert response.status_code == 200
    assert _row(sid) is None


def test_active_players_requires_developer(client, monkeypatch):
    assert client.get("/api/dev/active-players").status_code == 401
    player = _sign_in(client, monkeypatch, email="someone@example.com")
    denied = client.get("/api/dev/active-players", headers=player)
    assert denied.status_code == 403, denied.text


def test_active_players_summary_and_stale_exclusion(client, monkeypatch):
    dev = _sign_in(client, monkeypatch)
    lobby = str(uuid.uuid4())
    solo = str(uuid.uuid4())
    dual = str(uuid.uuid4())
    duel = str(uuid.uuid4())
    stale = str(uuid.uuid4())
    _beat(client, lobby, device_type="desktop")
    _beat(client, solo, activity_state="playing", activity_label="Bullseye", game_slug="bullseye",
          game_mode="solo", device_type="mobile", os_name="iOS", browser_name="Safari")
    _beat(client, dual, activity_state="playing", activity_label="Strike Zone", game_slug="strike_zone",
          game_mode="dual", device_type="tablet")
    _beat(client, duel, activity_state="playing", activity_label="Hyper Puck", game_slug="hyper_puck",
          game_mode="1v1", device_type="desktop")
    _beat(client, stale, device_type="mobile")
    _age(stale, 120)

    response = client.get("/api/dev/active-players", headers=dev)
    assert response.status_code == 200, response.text
    assert response.headers["cache-control"] == "private, no-store"
    data = response.json()
    assert data["summary"] == {
        "total_online": 4, "playing": 3, "hanging_out": 1, "solo": 1, "dual": 1, "one_v_one": 1,
        "desktop": 2, "mobile": 1, "tablet": 1,
    }
    ids = [player["session_id"] for player in data["players"]]
    assert stale not in ids
    assert ids[-1] == lobby  # playing first, hanging out after
    player = next(p for p in data["players"] if p["session_id"] == solo)
    assert player["session_duration_seconds"] >= 0
    assert player["activity_duration_seconds"] >= 0
    assert player["last_seen_seconds_ago"] < 90
    assert player["os_name"] == "iOS"


def test_hostile_and_oversized_heartbeat_values_are_bounded(client, monkeypatch):
    sid = str(uuid.uuid4())
    response = _beat(
        client, sid,
        display_name="<script>alert(1)</script>" + "x" * 500,
        activity_state="DROP TABLE users",
        game_mode="'; DELETE FROM active_player_sessions; --",
        device_type="fridge",
        game_slug="../../etc/passwd",
        activity_label="<b>" + "L" * 300 + "</b>",
        os_name="O" * 500,
        browser_name="B" * 500,
        network_type="n" * 100,
        gpu_renderer="<img src=x onerror=alert(1)>" + "g" * 500,
        viewport_width=10 ** 9,
        cpu_cores=-4,
        memory_gb="lots",
        pixel_ratio=float("nan") if False else 99,
    )
    assert response.status_code == 200, response.text
    row = _row(sid)
    assert "<" not in row["display_name"] and len(row["display_name"]) <= 40
    assert row["activity_state"] == "hanging_out"
    assert row["game_mode"] == "none"
    assert row["device_type"] == "desktop"
    assert row["game_slug"] is None
    assert len(row["activity_label"]) <= 40 and "<" not in row["activity_label"]
    assert len(row["os_name"]) <= 40 and len(row["browser_name"]) <= 40
    assert len(row["network_type"]) <= 16
    assert len(row["gpu_renderer"]) <= 80 and "<" not in row["gpu_renderer"]
    assert row["viewport_width"] is None
    assert row["cpu_cores"] is None
    assert row["memory_gb"] is None
    assert row["pixel_ratio"] is None

    assert client.post("/api/presence/heartbeat", json={"session_id": "not-a-uuid"}).status_code == 422
    assert client.post("/api/presence/heartbeat", json={"session_id": "' OR 1=1 --"}).status_code == 422
    big = client.post("/api/presence/heartbeat", content=b'{"session_id": "' + b"a" * 5000 + b'"}',
                      headers={"Content-Type": "application/json"})
    assert big.status_code == 413
    with get_connection() as connection:
        assert connection.execute("SELECT COUNT(*) AS n FROM users").fetchone()["n"] >= 0


def test_presence_writes_are_rate_limited_per_client(client, monkeypatch):
    from app import presence

    monkeypatch.setattr(presence, "MAX_LIVE_SESSIONS_PER_CLIENT", 10_000)

    for _ in range(presence.WRITE_LIMIT):
        assert _beat(client, str(uuid.uuid4())).status_code == 200
    blocked = _beat(client, str(uuid.uuid4()))
    assert blocked.status_code == 429, blocked.text
    assert blocked.headers.get("retry-after")
    leave = client.post("/api/presence/leave", json={"session_id": str(uuid.uuid4())})
    assert leave.status_code == 429


def test_live_sessions_per_client_are_capped(client, monkeypatch):
    from app import presence

    monkeypatch.setattr(presence, "WRITE_LIMIT", 10_000)
    ids = [str(uuid.uuid4()) for _ in range(presence.MAX_LIVE_SESSIONS_PER_CLIENT)]
    for sid in ids:
        assert _beat(client, sid).status_code == 200
    extra = _beat(client, str(uuid.uuid4()))
    assert extra.status_code == 429, extra.text
    # Existing sessions keep updating even at the cap.
    assert _beat(client, ids[0], activity_label="Settings").status_code == 200
    # Once a session leaves, a new one is accepted again.
    assert client.post("/api/presence/leave", json={"session_id": ids[1]}).status_code == 200
    assert _beat(client, str(uuid.uuid4())).status_code == 200
