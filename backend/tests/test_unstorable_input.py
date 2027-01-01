"""Text and numbers the server cannot store or compare get a clear answer, never a 500 (#279)."""
import json
import uuid

import pytest
from fastapi.testclient import TestClient

from app import auth, db, hyper_puck_online
from app.main import app
from app.safe_text import same_secret, storable

GUEST = {"X-Guest-Id": "unstorable-guest-0001"}
# An accent, a joined emoji and a flag: all of them valid text.
REAL_TEXT = "Zoë 👩‍🚀 🇮🇳"


@pytest.fixture()
def client(disposable_database, monkeypatch):
    monkeypatch.setenv("CI_TEST_METRICS_SECRET", "ci-metrics-test-value")
    db.init_db()
    with db.get_connection() as connection:
        # Other tests can leave rows in the older feedback table, which the search also reads,
        # or leave a game suspended.
        connection.execute("UPDATE game_control SET status = 'active'")
        connection.execute(
            "TRUNCATE feedback, private_feedback, club_queue, presence_writes, active_player_sessions, login_limits RESTART IDENTITY"
        )
        connection.execute("DELETE FROM approved_contributors WHERE github_login_lower = 'octocat'")
        connection.commit()
    hyper_puck_online.hub.reset_for_tests()
    with TestClient(app, raise_server_exceptions=False) as test_client:
        yield test_client
    hyper_puck_online.hub.reset_for_tests()


@pytest.fixture()
def developer(client, monkeypatch):
    monkeypatch.setenv("DEV_MODE_EMAILS", "unstorable-dev@example.com")
    monkeypatch.setattr(auth, "verify_google", lambda _token: {
        "provider_user_id": "unstorable-dev", "display_name": "Tester",
        "email": "unstorable-dev@example.com", "email_verified": True,
    })
    response = client.post("/api/auth/login", json={"provider": "google", "id_token": "t"})
    assert response.status_code == 200, response.text
    return {"Authorization": "Bearer " + response.json()["token"]}


def send_feedback(client, message):
    return client.post("/api/feedback", headers=GUEST, json={"kind": "bug", "message": message, "platform": "web"})


def test_feedback_message(client):
    cleaned = send_feedback(client, "Ball\x00stuck")
    assert cleaned.status_code == 201, cleaned.text
    with db.get_connection() as connection:
        stored = connection.execute("SELECT message FROM private_feedback").fetchone()
    assert stored["message"] == "Ball stuck"
    assert send_feedback(client, "\x00").status_code == 422
    assert send_feedback(client, REAL_TEXT).status_code == 201
    with db.get_connection() as connection:
        stored = connection.execute("SELECT message FROM private_feedback ORDER BY id DESC LIMIT 1").fetchone()
    assert stored["message"] == REAL_TEXT


@pytest.mark.parametrize("game", ["pool_masters", "hyper_puck"])
@pytest.mark.parametrize("action", ["poll", "leave", "accept"])
def test_club_queue_ticket(client, game, action):
    url = f"/api/club/{game}/queue"
    assert client.post(url, headers=GUEST, json={"action": action, "ticket": "a\x00b"}).status_code == 422
    # A ticket that is merely unknown keeps its own answer.
    assert client.post(url, headers=GUEST, json={"action": action, "ticket": "é"}).status_code == 404
    joined = client.post(url, headers=GUEST, json={"action": "join"})
    assert joined.status_code == 200, joined.text
    polled = client.post(url, headers=GUEST, json={"action": "poll", "ticket": joined.json()["ticket"]})
    assert polled.status_code == 200, polled.text


def beat(client, **fields):
    session = str(uuid.uuid4())
    # json.dumps escapes an unpaired surrogate, as a browser does.
    response = client.post("/api/presence/heartbeat", headers={**GUEST, "Content-Type": "application/json"},
                           content=json.dumps({"session_id": session, **fields}))
    with db.get_connection() as connection:
        return response, connection.execute(
            "SELECT * FROM active_player_sessions WHERE session_id = %s", (session,)
        ).fetchone()


@pytest.mark.parametrize("field", ["display_name", "activity_label", "os_name", "browser_name", "network_type", "gpu_renderer"])
def test_presence_text(client, field):
    response, row = beat(client, **{field: "a\ud800b\x00c"})
    assert response.status_code == 200, response.text
    assert row[field] == "a b c"
    response, row = beat(client, **{field: "Zoë 🚀"})
    assert response.status_code == 200, response.text
    assert row[field] == "Zoë 🚀"


@pytest.mark.parametrize("field", ["pixel_ratio", "memory_gb", "viewport_width", "touch_points"])
@pytest.mark.parametrize("value", [10**400, -(10**400)], ids=["huge", "negative"])
def test_presence_numbers(client, field, value):
    response, row = beat(client, **{field: value})
    assert response.status_code == 200, response.text
    assert row[field] is None
    response, row = beat(client, **{field: 2})
    assert response.status_code == 200, response.text
    assert row[field] == 2


@pytest.mark.parametrize("path", [
    "queue/status", "queue/cancel", "match/{match}/input", "match/{match}/state",
    "match/{match}/pause", "match/{match}/leave", "match/{match}/reward",
])
@pytest.mark.parametrize("matched", [False, True], ids=["waiting", "matched"])
def test_hyper_puck_token(client, path, matched):
    first = client.post("/api/hyper-puck/queue", json={"player_id": "unstorable-one", "name": "Zoë"}).json()
    if matched:
        other = client.post("/api/hyper-puck/queue", json={"player_id": "unstorable-two", "name": "Ada"}).json()
        assert other["status"] == "matched", other
    match = other["match_id"] if matched else "none"
    url = "/api/hyper-puck/" + path.format(match=match)
    for token in ("töken-é", "🚀🚀🚀🚀", "wrong-token"):
        body = {"player_id": "unstorable-one", "token": token, "action": "pause"}
        assert client.post(url, json=body).status_code == 403
    good = client.post("/api/hyper-puck/queue/status", json={"player_id": "unstorable-one", "token": first["token"]})
    assert good.status_code == 200, good.text


@pytest.mark.parametrize("header, prefix", [("X-CI-Metrics-Secret", ""), ("Authorization", "Bearer ")])
def test_ingest_secret(client, header, prefix):
    run = {"suite_name": "unstorable", "github_run_id": 1, "status": "passed"}
    for secret in ("sécret", "wrong"):
        headers = {header: (prefix + secret).encode("latin-1")}
        refused = client.post("/api/dev/test-suites/ingest", headers=headers, json=run)
        assert refused.status_code == 401, refused.text
    accepted = client.post("/api/dev/test-suites/ingest", headers={header: prefix + "ci-metrics-test-value"}, json=run)
    assert accepted.status_code == 200, accepted.text


def test_developer_feedback_search(client, developer):
    assert send_feedback(client, REAL_TEXT).status_code == 201

    def found(**params):
        response = client.get("/api/dev/feedback", headers=developer, params=params)
        assert response.status_code == 200, response.text
        return response.json()["total"]

    assert found(q="Zoë\x00👩‍🚀") == 1
    assert found(q="\x00") == 1
    assert found(q=REAL_TEXT) == 1
    assert found(q="a\x00b") == 0
    assert found(fixer="a\x00b") == 0


def test_contributor_note(client, developer):
    body = {"github_login": "octocat", "note": "Art\x00lead", "display_name": "Zoë\x00"}
    added = client.post("/api/dev/contributors", headers=developer, json=body)
    assert added.status_code == 201, added.text
    assert added.json()["contributor"]["note"] == "Art lead"
    assert added.json()["contributor"]["display_name"] == "Zoë"
    for note, stored in (("a\x00b", "a b"), ("\x00", None), (REAL_TEXT, REAL_TEXT)):
        changed = client.patch("/api/dev/contributors/octocat", headers=developer, json={"note": note})
        assert changed.status_code == 200, changed.text
        assert changed.json()["contributor"]["note"] == stored


def test_helpers_keep_valid_text_and_compare_any_text():
    assert storable(REAL_TEXT) == REAL_TEXT
    assert storable("a\x00b\ud800") == "a b "
    assert same_secret("é", "é") and not same_secret("é", "e") and not same_secret("\ud800", "e")
