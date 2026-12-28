"""Game lifecycle and official game access against disposable PostgreSQL."""

import uuid
from typing import get_args

import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError
from starlette.websockets import WebSocketDisconnect

from app import auth
from app.db import get_connection, init_db
from app.game_control import ARCHIVED_AT_LAUNCH, GAME_SLUGS, STORY_GAME_SLUGS
from app.hyper_puck_online import hub
from app.main import app
from app.schemas import Game
from tools.feedback import FeedbackCreate, clean_reported_game


DEV_EMAIL = "game-control@example.test"


def _clear_game_status():
    with get_connection() as db:
        db.execute("UPDATE game_control SET status=CASE WHEN game = ANY(%s::text[]) THEN 'archived' ELSE 'active' END", (list(ARCHIVED_AT_LAUNCH),))
        db.execute("TRUNCATE club_queue, club_live, login_limits, score_posts RESTART IDENTITY")
        db.execute("DELETE FROM scores WHERE player_name='GameControlTest'")
    hub.reset_for_tests()


@pytest.fixture
def client(disposable_database, monkeypatch):
    monkeypatch.setenv("DEV_MODE_EMAILS", DEV_EMAIL)
    monkeypatch.setattr(auth, "google_client_id", lambda: "google-test-id")
    init_db()
    _clear_game_status()
    with TestClient(app) as client:
        yield client
    _clear_game_status()


def _login(client, monkeypatch, email=DEV_EMAIL, *, verified=True):
    monkeypatch.setattr(auth, "verify_google", lambda _: {
        "provider_user_id": str(uuid.uuid4()),
        "display_name": "Arena tester",
        "email": email,
        "email_verified": verified,
    })
    response = client.post("/api/auth/login", json={"provider": "google", "id_token": "test"})
    assert response.status_code == 200, response.text
    return {"Authorization": "Bearer " + response.json()["token"]}


@pytest.fixture
def developer(client, monkeypatch):
    return _login(client, monkeypatch)


def _update(client, developer, slug, status):
    update = client.patch(f"/api/dev/games/{slug}", json={"status": status}, headers=developer)
    assert update.status_code == 200, update.text
    assert update.headers["Cache-Control"] == "private, no-store"
    assert update.json()["slug"] == slug
    assert update.json()["status"] == status
    assert update.json()["updated_at"]


def _guest():
    return {"X-Guest-Id": str(uuid.uuid4())}


def test_default_catalog_and_developer_permissions(client, monkeypatch):
    catalog = client.get("/api/games/status")
    assert catalog.headers["Cache-Control"] == "no-store"
    # This first request may wait for startup. The next real catalog read is warm.
    assert catalog.headers["Server-Timing"].startswith("arena-service-wait;dur=")
    assert client.get("/api/games/status").headers["Server-Timing"] == "arena-service-wait;dur=0.0"
    assert {g["slug"]: g["status"] for g in catalog.json()["games"]} == {
        slug: "archived" if game in ARCHIVED_AT_LAUNCH else "active"
        for game, slug in GAME_SLUGS.items()
    }
    path = "/api/dev/games/cricket-smash"
    assert client.patch(path, json={"status": "archived"}).status_code == 401
    player = _login(client, monkeypatch, email="regular-player@example.test")
    assert client.patch(path, json={"status": "suspended"}, headers=player).status_code == 403
    unverified = _login(client, monkeypatch, verified=False)
    assert client.patch(path, json={"status": "suspended"}, headers=unverified).status_code == 403
    developer = _login(client, monkeypatch)
    assert client.patch(path, json={"status": "removed"}, headers=developer).status_code == 422
    assert client.patch(path, json={"status": "archived", "game": "pool-masters"}, headers=developer).status_code == 422
    assert client.patch("/api/dev/games/missing", json={"status": "archived"}, headers=developer).status_code == 404
    client.cookies.set("mb_session", developer["Authorization"].split()[1])
    assert client.patch(path, json={"status": "suspended"}, headers={"Origin": "https://elsewhere.test"}).status_code == 403
    assert client.patch(path, json={"status": "archived"}, headers={"Origin": "https://testserver"}).status_code == 200


def test_story_catalog_activates_only_with_developer_and_never_accepts_scores(client, monkeypatch, developer):
    assert STORY_GAME_SLUGS == {
        "sunken_signal": "sunken-signal", "ember_circuit": "ember-circuit",
        "skybound_courier": "skybound-courier", "echoes_archive": "echoes-archive",
    }
    assert not set(STORY_GAME_SLUGS) & set(get_args(Game))
    player = _login(client, monkeypatch, email="story-player@example.test")
    client.cookies.clear()
    for game, slug in STORY_GAME_SLUGS.items():
        path = f"/api/dev/games/{slug}"
        assert client.patch(path, json={"status": "active"}).status_code == 401
        assert client.patch(path, json={"status": "active"}, headers=player).status_code == 403
        _update(client, developer, slug, "active")
        # Re-initializing on a new instance must not overwrite developer decisions.
        init_db()
        catalog = {g["slug"]: g["status"] for g in client.get("/api/games/status").json()["games"]}
        assert catalog[slug] == "active"
        for supplied_game in (game, slug):
            score = {"player_name": "GameControlTest", "platform": "web", "score": 13, "game": supplied_game}
            assert client.post("/api/scores", json=score).status_code == 422
        feedback = FeedbackCreate(kind="gameplay", message="Story checkpoint", platform="web", reported_game=slug)
        assert feedback.reported_game == slug
        assert clean_reported_game(slug) == slug
        _update(client, developer, slug, "suspended")
        catalog = {g["slug"]: g["status"] for g in client.get("/api/games/status").json()["games"]}
        assert catalog[slug] == "suspended"
    with pytest.raises(ValidationError):
        FeedbackCreate(kind="gameplay", message="Unknown story", platform="web", reported_game="unknown-story")


def test_story_presence_metrics_and_suspension(client, developer):
    client.cookies.clear()
    tab, run = str(uuid.uuid4()), str(uuid.uuid4())
    guest = _guest()
    data = {"session_id": tab, "activity_state": "playing", "game_slug": "sunken_signal",
            "game_mode": "solo", "play_active": True, "play_session_id": run}
    try:
        _update(client, developer, "sunken-signal", "active")
        reply = client.post("/api/presence/heartbeat", headers=guest, json=data)
        assert reply.status_code == 200, reply.text
        with get_connection() as db:
            presence = db.execute("SELECT game_slug, game_mode FROM active_player_sessions WHERE session_id=%s", (tab,)).fetchone()
            assert presence == {"game_slug": "sunken_signal", "game_mode": "solo"}
            segment = db.execute("SELECT game, is_open FROM game_play_segments WHERE tab_id=%s", (tab,)).fetchone()
            assert segment == {"game": "sunken_signal", "is_open": True}
        stats = client.get("/api/dev/games/stats", params={"period":"all"}, headers=developer)
        assert stats.status_code == 200, stats.text
        assert next(row for row in stats.json()["games"] if row["slug"] == "sunken-signal")["active_players"] == 1
        _update(client, developer, "sunken-signal", "suspended")
        # A stale heartbeat cannot reopen suspended play, nor count as an active player.
        assert client.post("/api/presence/heartbeat", headers=guest, json=data).status_code == 200
        with get_connection() as db:
            assert db.execute("SELECT COUNT(*) AS total FROM game_play_segments WHERE tab_id=%s AND is_open", (tab,)).fetchone()["total"] == 0
        stats = client.get("/api/dev/games/stats", params={"period":"all"}, headers=developer)
        assert stats.status_code == 200, stats.text
        assert next(row for row in stats.json()["games"] if row["slug"] == "sunken-signal")["active_players"] == 0
    finally:
        with get_connection() as db:
            db.execute("DELETE FROM game_play_segments WHERE tab_id=%s", (tab,))
            db.execute("DELETE FROM active_player_sessions WHERE session_id=%s", (tab,))
            db.execute("DELETE FROM wallets WHERE guest_id=%s", (guest["X-Guest-Id"],))


def test_scores_and_challenges_are_playable_archived_and_blocked_when_suspended(client, developer):
    _update(client, developer, "strike-zone", "archived")
    init_db()
    catalog = {g["slug"]: g["status"] for g in client.get("/api/games/status").json()["games"]}
    assert catalog["strike-zone"] == "archived"
    assert catalog["basketball"] == "active"
    score = {"player_name": "GameControlTest", "platform": "web", "score": 13, "game": "bowling"}
    guest = _guest()
    roll = {"event_id": uuid.uuid4().hex, "pins": 2, "strikes": 0, "spares": 0, "game_score": 2}
    assert client.post("/api/scores", json=score).status_code == 201
    assert client.post("/api/wallet/bowling", json=roll, headers=guest).status_code == 200
    _update(client, developer, "strike-zone", "suspended")
    assert client.post("/api/scores", json=score).status_code == 423
    roll["event_id"] = uuid.uuid4().hex
    assert client.post("/api/wallet/bowling", json=roll, headers=guest).status_code == 423
    assert client.get("/api/wallet/bowling", headers=guest).status_code == 423
    assert client.get("/api/wallet", headers=guest).status_code == 200
    assert client.get("/api/leaderboard?game=strike_zone").status_code == 200
    with get_connection() as db:
        assert db.execute(
            "SELECT count(*) AS total FROM game_challenge_events WHERE event_id=%s",
            (roll["event_id"],),
        ).fetchone()["total"] == 0
    _update(client, developer, "strike-zone", "active")
    assert client.post("/api/scores", json=score).status_code == 201
    assert client.post("/api/wallet/bowling", json=roll, headers=guest).status_code == 200


def test_suspending_a_club_game_blocks_established_http_and_socket_play(client, developer):
    queue = "/api/club/pool_masters/queue"
    first, second = _guest(), _guest()
    one = client.post(queue, json={"action": "join"}, headers=first).json()["ticket"]
    two = client.post(queue, json={"action": "join"}, headers=second).json()["ticket"]
    assert client.post(queue, json={"action": "accept", "ticket": one}, headers=first).status_code == 200
    paired = client.post(queue, json={"action": "accept", "ticket": two}, headers=second).json()
    command = {"room": paired["room"], "ticket": one, "action": "sync"}
    _update(client, developer, "pool-masters", "archived")
    assert client.post("/api/club/live", json=command, headers=first).status_code == 200
    with client.websocket_connect("/ws/club") as socket:
        socket.send_json({"guest": first["X-Guest-Id"]})
        socket.send_json(command)
        assert socket.receive_json()["phase"] in {"countdown", "live"}
        _update(client, developer, "pool-masters", "suspended")
        socket.send_json(command)
        with pytest.raises(WebSocketDisconnect) as closed:
            socket.receive_json()
        assert closed.value.code == 4423
    assert client.post("/api/club/live", json=command, headers=first).status_code == 423
    assert client.post(queue, json={"action": "poll", "ticket": one}, headers=first).status_code == 423
    assert client.post(queue, json={"action": "join"}, headers=_guest()).status_code == 423
    assert client.post(queue, json={"action": "leave", "ticket": one}, headers=first).status_code == 200
    assert client.post("/api/club/bullseye/queue", json={"action": "join"}, headers=_guest()).status_code == 200


def test_suspending_hyper_puck_blocks_state_and_rewards_but_allows_cleanup(client, developer):
    queue = "/api/hyper-puck/queue"
    one, two = f"control-{uuid.uuid4().hex}", f"control-{uuid.uuid4().hex}"
    _update(client, developer, "hyper-puck", "archived")
    first = client.post(queue, json={"player_id": one, "name": "First"}).json()
    second = client.post(queue, json={"player_id": two, "name": "Second"}).json()
    phase = f"/api/hyper-puck/match/{second['match_id']}"
    credentials = {"player_id": one, "token": first["token"]}
    assert client.post(phase + "/state", json=credentials).status_code == 200
    with client.websocket_connect("/ws/hyper-puck") as socket:
        socket.send_json({"type": "queue", "player_id": one, "name": "First"})
        assert socket.receive_json()["match_id"] == second["match_id"]
        _update(client, developer, "hyper-puck", "suspended")
        for _ in range(8):
            message = socket.receive_json()
            if message.get("type") != "state":
                break
        assert message == {"type": "error", "detail": "Game is suspended", "status": 423}
        with pytest.raises(WebSocketDisconnect) as closed:
            socket.receive_json()
        assert closed.value.code == 4423
    assert client.post(queue, json={"player_id": two, "name": "Second"}).status_code == 423
    assert client.post(queue + "/status", json=credentials).status_code == 423
    assert client.post(phase + "/state", json=credentials).status_code == 423
    assert client.post(phase + "/input", json={**credentials, "target": {"x": 0, "z": 1}}).status_code == 423
    assert client.post(phase + "/reward", json=credentials).status_code == 423
    leave = client.post(phase + "/leave", json=credentials)
    assert leave.status_code == 200, leave.text
    assert leave.json()["reason"] == "canceled_suspension"
    assert leave.json()["winner"] is None
    _update(client, developer, "hyper-puck", "active")
    assert client.post(queue, json={"player_id": one, "name": "First"}).status_code == 200
