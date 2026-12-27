"""Developer aggregates from persisted awards and bounded play observations."""

from uuid import uuid4

import pytest
from fastapi.testclient import TestClient

from app import auth
from app.account import delete_account_data
from app.db import get_connection, init_db
from app.game_control import GAME_SLUGS
from app.main import app

DEV_EMAIL = "game-metrics@example.com"
STATS = "/api/dev/games/stats"


def _clear():
    with get_connection() as connection:
        connection.execute("""
            TRUNCATE game_play_segments, presence_writes, active_player_sessions, wallets, users
            RESTART IDENTITY CASCADE
        """)
        connection.execute("UPDATE game_control SET status = 'active'")


@pytest.fixture
def client(disposable_database, monkeypatch):
    monkeypatch.setenv("DEV_MODE_EMAILS", DEV_EMAIL)
    monkeypatch.setattr(auth, "google_client_id", lambda: "google-test-id")
    init_db()
    _clear()
    with TestClient(app) as test_client:
        yield test_client
    _clear()


def _login(client, monkeypatch, email=DEV_EMAIL, guest=None):
    identity = {
        "provider_user_id": str(uuid4()), "display_name": "Tester",
        "email": email, "email_verified": True,
    }
    monkeypatch.setattr(auth, "verify_google", lambda _token: identity)
    reply = client.post("/api/auth/login", json={"provider": "google", "id_token": "token"},
                        headers={"X-Guest-Id": guest} if guest else {})
    assert reply.status_code == 200, reply.text
    return {"Authorization": "Bearer " + reply.json()["token"]}


def _beat(client, tab, run, guest="guest-player-1", game="basketball", active=True, headers=None):
    reply = client.post("/api/presence/heartbeat", headers={"X-Guest-Id": guest, **(headers or {})}, json={
        "session_id": str(tab), "play_session_id": str(run), "play_active": active,
        "activity_state": "playing" if active else "hanging_out", "game_slug": game,
        "game_mode": "solo" if active else "none",
    })
    assert reply.status_code == 200, reply.text


def _stats(client, headers, period="7d"):
    reply = client.get(STATS, params={"period": period}, headers=headers)
    assert reply.status_code == 200, reply.text
    assert reply.headers["Cache-Control"] == "no-store"
    payload = reply.json()
    assert payload["period"] == period
    assert payload["tracked_since"]
    return {row["slug"]: row for row in payload["games"]}


def test_developer_only_stats_have_all_games(client, monkeypatch):
    assert client.get(STATS).status_code == 401
    other = _login(client, monkeypatch, email="other-player@example.com")
    assert client.get(STATS, headers=other).status_code == 403
    dev = _login(client, monkeypatch)
    assert client.get(STATS, params={"period": "60d"}, headers=dev).status_code == 422
    games = _stats(client, dev, "all")
    assert games.keys() == set(GAME_SLUGS.values())
    assert games["basketball"] == {
        "slug": "basketball", "active_players": 0, "play_seconds": 0, "unique_players": 0,
        "longest_session_seconds": None, "median_session_seconds": None, "sessions": 0,
        "returning_players": 0, "ac_earned": 0, "ac_spent": None,
    }


def test_play_intervals_do_not_credit_hidden_gaps_or_stale_heartbeats(client, monkeypatch):
    dev = _login(client, monkeypatch)
    tab, run = uuid4(), uuid4()
    _beat(client, tab, run)
    with get_connection() as connection:
        connection.execute("""
            UPDATE game_play_segments SET started_at = NOW() - INTERVAL '30 seconds',
                observed_until = NOW() - INTERVAL '30 seconds' WHERE tab_id = %s
        """, (tab,))
    _beat(client, tab, run)
    _beat(client, tab, run, active=False)
    paused = _stats(client, dev)["basketball"]
    assert paused["play_seconds"] == pytest.approx(30, abs=3)
    assert paused["active_players"] == 0
    assert paused["sessions"] == 1

    _beat(client, tab, run)
    with get_connection() as connection:
        connection.execute("""
            UPDATE game_play_segments SET started_at = NOW() - INTERVAL '4 minutes',
                observed_until = NOW() - INTERVAL '4 minutes' WHERE tab_id = %s AND is_open
        """, (tab,))
    _beat(client, tab, run)
    reconnected = _stats(client, dev)["basketball"]
    assert reconnected["play_seconds"] == paused["play_seconds"]
    assert reconnected["longest_session_seconds"] == paused["play_seconds"]
    assert reconnected["median_session_seconds"] == paused["play_seconds"]
    assert reconnected["sessions"] == 1
    assert reconnected["unique_players"] == 1
    assert reconnected["active_players"] == 1
    reply = client.post("/api/presence/leave", json={"session_id": str(tab)})
    assert reply.status_code == 200, reply.text
    after_leave = _stats(client, dev)["basketball"]
    assert after_leave["play_seconds"] == paused["play_seconds"]
    assert after_leave["active_players"] == 0


def test_same_guest_across_tabs_deduplicates_play_time_and_players(client, monkeypatch):
    dev = _login(client, monkeypatch)
    tab, other = uuid4(), uuid4()
    _beat(client, tab, uuid4())
    _beat(client, other, uuid4())
    with get_connection() as connection:
        connection.execute("""
            UPDATE game_play_segments
            SET started_at = NOW() - INTERVAL '40 seconds', observed_until = NOW() - INTERVAL '10 seconds'
            WHERE tab_id = %s
        """, (tab,))
        connection.execute("""
            UPDATE game_play_segments
            SET started_at = NOW() - INTERVAL '35 seconds', observed_until = NOW() - INTERVAL '15 seconds'
            WHERE tab_id = %s
        """, (other,))

    stats = _stats(client, dev)["basketball"]
    assert stats["active_players"] == 1
    assert stats["unique_players"] == 1
    assert stats["returning_players"] == 1
    assert stats["sessions"] == 2
    assert stats["play_seconds"] == 30
    assert stats["longest_session_seconds"] == 30
    assert stats["median_session_seconds"] == 25


def test_optional_invalid_play_fields_do_not_break_presence(client, monkeypatch):
    dev = _login(client, monkeypatch)
    _beat(client, uuid4(), "not-a-uuid")
    _beat(client, uuid4(), uuid4(), guest="invalid!")
    assert _stats(client, dev)["basketball"]["sessions"] == 0


def test_guest_transfer_joins_play_history_for_private_export_and_account_delete(client, monkeypatch):
    dev = _login(client, monkeypatch)
    _beat(client, uuid4(), uuid4(), game="bullseye", headers=dev)
    guest, tab, run = "guest-transfer-1", uuid4(), uuid4()
    _beat(client, tab, run, guest)
    account = _login(client, monkeypatch, email="new-player@example.com", guest=guest)
    _beat(client, tab, run, "other-guest-name", headers=account)

    stats = _stats(client, dev)["basketball"]
    assert stats["unique_players"] == 1
    assert stats["sessions"] == 1

    reply = client.get("/api/account/data", headers=account)
    assert reply.status_code == 200, reply.text
    export = reply.json()
    segments = export["wallet"]["game_play_segments"]
    assert [row["game"] for row in segments] == ["basketball", "basketball"]
    for row in segments:
        assert row.keys() == {"game", "started_at", "observed_until"}
        assert row["started_at"].endswith("Z")
        assert row["observed_until"].endswith("Z")
        assert row["started_at"] <= row["observed_until"]

    other = client.get("/api/account/data", headers=dev)
    assert other.status_code == 200, other.text
    assert [row["game"] for row in other.json()["wallet"]["game_play_segments"]] == ["bullseye"]

    delete_account_data(export["account"]["id"])
    after_delete = _stats(client, dev)
    assert after_delete["basketball"]["sessions"] == 0
    assert after_delete["bullseye"]["sessions"] == 1


def test_earned_ac_sums_attributable_claims_in_selected_periods(client, monkeypatch):
    dev = _login(client, monkeypatch)
    with get_connection() as connection:
        wallet = connection.execute("INSERT INTO wallets (guest_id) VALUES ('guest-awards') RETURNING id").fetchone()["id"]
        connection.execute("""
            INSERT INTO game_challenge_claims (wallet_id, game, day, challenge_id, awarded_ac, claimed_at)
            VALUES (%s, 'cricket', CURRENT_DATE, 'cricket-runs', 10, NOW() - INTERVAL '1 minute'),
                   (%s, 'cricket', CURRENT_DATE - 2, 'cricket-win', 20, NOW() - INTERVAL '2 days'),
                   (%s, 'penalty', CURRENT_DATE, 'penalty-win', 15, NOW() - INTERVAL '1 minute')
        """, (wallet, wallet, wallet))
        connection.execute("""
            INSERT INTO daily_challenge_progress (wallet_id, day, challenge_id, claimed, awarded_ac, claimed_at)
            VALUES (%s, CURRENT_DATE, 'daily', TRUE, 8, NOW() - INTERVAL '1 minute')
        """, (wallet,))
        connection.execute("""
            INSERT INTO daily_extra_challenge_claims (wallet_id, day, challenge_id, awarded_ac, claimed_at)
            VALUES (%s, CURRENT_DATE, 'extra', 7, NOW() - INTERVAL '1 minute')
        """, (wallet,))
        connection.execute("""
            INSERT INTO wallet_badges (wallet_id, badge_id, awarded_ac)
            VALUES (%s, 'arena_voice', 20), (%s, 'first_play', 10)
        """, (wallet, wallet))
        connection.execute("""
            INSERT INTO bullseye_challenge_claims (wallet_id, day, challenge_id, awarded_ac)
            VALUES (%s, CURRENT_DATE, 'darts', 5)
        """, (wallet,))

    day = _stats(client, dev, "24h")
    week = _stats(client, dev, "7d")
    assert day["cricket-smash"]["ac_earned"] == 10
    assert week["cricket-smash"]["ac_earned"] == 30
    assert day["penalty-kings"]["ac_earned"] == 15
    assert day["basketball"]["ac_earned"] == 25
    assert day["bullseye"]["ac_earned"] == 5
    assert len([game for game in day.values() if game["ac_spent"] is None]) == 12
