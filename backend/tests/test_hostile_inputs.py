"""Hostile-input regression tests for SQL/query injection and XSS (feedback #107, #14 row 8).

Every request goes through the real FastAPI app against the disposable local
`arena_test` database selected by `conftest.py`. The tests send realistic SQL
metacharacter and markup payloads to player names, score and leaderboard
endpoints, feedback messages, reporter names, reviewer and developer filters,
and auth/session endpoints, then confirm that:

* payloads are rejected by validation or stored and returned as literal data,
* every table still exists and holds exactly the rows that were written,
* no database error text or stack trace leaks into a response,
* stored markup is only ever returned as JSON data with
  `Content-Type: application/json` and `X-Content-Type-Options: nosniff`.
"""
import re
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient

from app import auth, db
from app.main import app

pytestmark = pytest.mark.reuse_schema

SQL_PAYLOADS = [
    "' OR '1'='1",
    "' OR 1=1 --",
    "\"; DROP TABLE players; --",
    "'; DROP TABLE feedback; --",
    "Robert'); DROP TABLE scores;--",
    "1; SELECT pg_sleep(5)",
    "' UNION SELECT token_hash FROM sessions --",
    "%' OR '1'='1' /*",
]

XSS_PAYLOADS = [
    "<script>alert(1)</script>",
    "<img src=x onerror=alert(1)>",
    "javascript:alert(1)",
    "\"><svg onload=alert(1)>",
    "<iframe src=javascript:alert(1)>",
]

# SQL keywords that are also valid name characters, so they pass name validation
# and must be stored and returned verbatim instead of being executed.
SQL_WORD_NAMES = ["DROP TABLE scores", "OR 1 1", "UNION SELECT users"]

CORE_TABLES = {"scores", "score_posts", "feedback", "private_feedback", "users", "sessions", "user_identities", "wallets"}

# Database error text that must never reach a client. Payloads themselves are echoed
# back inside validation errors, so plain SQL keywords are not markers.
LEAK_MARKERS = (
    "syntax error",
    "psycopg",
    "traceback",
    "unterminated quoted",
    "relation \"",
    "database_url",
    "programmingerror",
    "dataintegrityerror",
)

DEV_EMAIL = "dev@example.com"


@pytest.fixture()
def client(disposable_database, api_database, monkeypatch) -> TestClient:
    monkeypatch.setenv("DEV_MODE_EMAILS", DEV_EMAIL)
    monkeypatch.setenv("FEEDBACK_REVIEW_TOKEN", "hostile-input-review-token")
    with api_database() as connection:
        connection.execute(
            "TRUNCATE login_limits, scores, score_posts, feedback, private_feedback, wallet_badges, wallets, "
            "sessions, user_identities, users RESTART IDENTITY CASCADE"
        )
    with TestClient(app) as test_client:
        test_client.headers["X-Feedback-Session"] = str(uuid4())
        yield test_client


@pytest.fixture()
def reviewer() -> dict[str, str]:
    return {"X-Feedback-Review-Token": "hostile-input-review-token"}


def _tables() -> set[str]:
    with db.get_connection() as connection:
        rows = connection.execute("SELECT tablename FROM pg_tables WHERE schemaname = 'public'").fetchall()
    return {row["tablename"] for row in rows}


def _count(table: str) -> int:
    assert table in CORE_TABLES
    with db.get_connection() as connection:
        return int(connection.execute(f"SELECT COUNT(*) AS n FROM {table}").fetchone()["n"])


def _assert_schema_intact() -> None:
    missing = CORE_TABLES - _tables()
    assert not missing, f"tables disappeared after hostile input: {sorted(missing)}"


def _assert_safe_json(response, *payloads: str) -> None:
    """Responses are JSON data, never HTML, carry nosniff, and leak no database internals."""
    content_type = response.headers.get("content-type", "")
    assert content_type.split(";")[0].strip().lower() == "application/json", content_type
    assert response.headers.get("x-content-type-options") == "nosniff"
    body = response.text
    lowered = body.lower()
    for marker in LEAK_MARKERS:
        assert marker not in lowered, f"response leaks {marker!r}: {body[:300]}"
    # Whatever markup a payload carried, the body parses as JSON and never as an HTML document.
    assert not lowered.lstrip().startswith(("<!doctype", "<html"))
    response.json()


def _score(client: TestClient, name: str, score: int = 4):
    return client.post(
        "/api/scores",
        json={"player_name": name, "score": score, "platform": "web", "shots_made": 2, "shots_taken": 2},
    )


def _feedback(client: TestClient, message: str, reporter: str = "Jayesh"):
    return client.post(
        "/api/feedback",
        json={"kind": "bug", "message": message, "reporter": reporter, "platform": "web", "source": "arena"},
    )


def _sign_in_dev(client: TestClient, monkeypatch, display_name: str = "Tester") -> dict[str, str]:
    monkeypatch.setattr(auth, "google_client_id", lambda: "google-test-id")
    monkeypatch.setattr(
        auth,
        "verify_google",
        lambda _token: {
            "provider_user_id": str(uuid4()),
            "display_name": display_name,
            "email": DEV_EMAIL,
            "email_verified": True,
        },
    )
    response = client.post("/api/auth/login", json={"provider": "google", "id_token": "t"})
    assert response.status_code == 200, response.text
    return {"Authorization": f"Bearer {response.json()['token']}"}


# --- Player names and score endpoints -------------------------------------------------------


@pytest.mark.parametrize("payload", SQL_PAYLOADS + XSS_PAYLOADS)
def test_hostile_score_names_are_rejected_and_not_stored(client: TestClient, payload: str) -> None:
    response = _score(client, payload)
    assert response.status_code == 422, response.text
    _assert_safe_json(response)
    assert _count("scores") == 0
    _assert_schema_intact()


@pytest.mark.parametrize("name", SQL_WORD_NAMES)
def test_sql_keyword_names_are_stored_as_literal_text(client: TestClient, name: str) -> None:
    assert not client.cookies
    created = _score(client, name, score=7)
    assert created.status_code == 201, created.text
    _assert_safe_json(created)
    assert created.json()["player_name"] == name
    assert created.json()["id"] == 1  # RESTART IDENTITY must hold across parameter cases.

    fetched = client.get(f"/api/scores/{created.json()['id']}")
    assert fetched.status_code == 200
    assert fetched.json()["player_name"] == name

    board = client.get("/api/leaderboard")
    _assert_safe_json(board)
    assert [entry["player_name"] for entry in board.json()] == [name]
    with db.get_connection() as connection:
        stored = connection.execute("SELECT player_name FROM scores").fetchall()
    assert [row["player_name"] for row in stored] == [name]
    _assert_schema_intact()


@pytest.mark.parametrize("payload", SQL_PAYLOADS + XSS_PAYLOADS)
def test_hostile_leaderboard_and_stats_queries_are_rejected(client: TestClient, payload: str) -> None:
    assert _score(client, "Jayesh", score=5).status_code == 201
    for path in ("/api/leaderboard", "/api/stats"):
        by_game = client.get(path, params={"game": payload})
        assert by_game.status_code == 422, (path, by_game.text)
        _assert_safe_json(by_game)
    # The cricket leaderboard takes no game filter; a hostile game value is ignored, never queried.
    cricket = client.get("/api/cricket/leaderboard", params={"game": payload})
    assert cricket.status_code == 200, cricket.text
    _assert_safe_json(cricket)
    assert cricket.json() == []
    for path in ("/api/leaderboard", "/api/cricket/leaderboard"):
        by_limit = client.get(path, params={"limit": payload})
        assert by_limit.status_code == 422, (path, by_limit.text)
        _assert_safe_json(by_limit)
    board = client.get("/api/leaderboard")
    assert [entry["player_name"] for entry in board.json()] == ["Jayesh"]
    _assert_schema_intact()


@pytest.mark.parametrize("payload", ["1 OR 1=1", "1;DROP TABLE scores", "' OR '1'='1", "<script>", "-1 UNION SELECT 1"])
def test_hostile_score_ids_are_rejected(client: TestClient, payload: str) -> None:
    assert _score(client, "Jayesh").status_code == 201
    response = client.get("/api/scores/" + payload)
    assert response.status_code in (404, 422), response.text
    _assert_safe_json(response)
    assert _count("scores") == 1
    _assert_schema_intact()


# --- Feedback messages, reporters and filters -----------------------------------------------


@pytest.mark.parametrize("payload", XSS_PAYLOADS + SQL_PAYLOADS)
def test_hostile_feedback_messages_round_trip_as_plain_json_data(client: TestClient, payload: str) -> None:
    created = _feedback(client, payload)
    assert created.status_code == 201, created.text
    _assert_safe_json(created)
    assert created.json()["message"] == payload

    mine = client.get("/api/feedback")
    assert mine.status_code == 200
    _assert_safe_json(mine)
    assert [row["message"] for row in mine.json()] == [payload]

    with db.get_connection() as connection:
        stored = connection.execute("SELECT message FROM private_feedback").fetchall()
    assert [row["message"] for row in stored] == [payload]
    _assert_schema_intact()


@pytest.mark.parametrize("payload", SQL_PAYLOADS + XSS_PAYLOADS)
def test_hostile_feedback_reporters_are_rejected(client: TestClient, payload: str) -> None:
    response = _feedback(client, "The rim rattled after a dunk.", reporter=payload)
    assert response.status_code == 422, response.text
    _assert_safe_json(response)
    assert _count("private_feedback") == 0
    _assert_schema_intact()


@pytest.mark.parametrize("payload", XSS_PAYLOADS + SQL_PAYLOADS)
def test_reviewer_list_returns_stored_markup_as_json_data(client: TestClient, reviewer, payload: str) -> None:
    assert _feedback(client, payload).status_code == 201
    listed = client.get("/api/feedback/private", headers=reviewer)
    assert listed.status_code == 200, listed.text
    _assert_safe_json(listed)
    assert [row["message"] for row in listed.json()] == [payload]


@pytest.mark.parametrize("payload", SQL_PAYLOADS + XSS_PAYLOADS)
@pytest.mark.parametrize("field", ["status", "kind", "priority", "scope"])
def test_hostile_reviewer_filters_do_not_widen_or_break_results(
    client: TestClient, reviewer, field: str, payload: str
) -> None:
    assert _feedback(client, "Lobby tiles overlap on a small phone.").status_code == 201
    response = client.get("/api/feedback/private", headers=reviewer, params={field: payload})
    # Enum filters reject unknown values; free-text filters may treat them as a literal that matches nothing.
    assert response.status_code in (200, 422), response.text
    _assert_safe_json(response)
    if response.status_code == 200:
        assert response.json() == []
    assert _count("private_feedback") == 1
    _assert_schema_intact()


@pytest.mark.parametrize("payload", SQL_PAYLOADS + XSS_PAYLOADS)
@pytest.mark.parametrize("field", ["game", "tag", "fixer", "offset", "limit"])
def test_hostile_reviewer_text_filters_are_literal_or_rejected(
    client: TestClient, reviewer, field: str, payload: str
) -> None:
    assert _feedback(client, "Lobby tiles overlap on a small phone.").status_code == 201
    response = client.get("/api/feedback/private", headers=reviewer, params={field: payload})
    assert response.status_code in (200, 422), response.text
    _assert_safe_json(response)
    if response.status_code == 200:
        assert response.json() == []
    assert _count("private_feedback") == 1
    _assert_schema_intact()


@pytest.mark.parametrize("payload", ["1 OR 1=1", "1;DROP TABLE private_feedback", "' OR '1'='1"])
def test_hostile_feedback_ids_on_triage_are_rejected(client: TestClient, reviewer, payload: str) -> None:
    assert _feedback(client, "Lobby tiles overlap on a small phone.").status_code == 201
    response = client.post(f"/api/feedback/{payload}/triage", headers=reviewer, json={"status": "in_progress"})
    assert response.status_code in (404, 422), response.text
    _assert_safe_json(response)
    with db.get_connection() as connection:
        statuses = connection.execute("SELECT status FROM private_feedback").fetchall()
    assert [row["status"] for row in statuses] == ["open"]
    _assert_schema_intact()


# --- Developer search and edits -------------------------------------------------------------


@pytest.mark.parametrize("payload", SQL_PAYLOADS + ["%", "_", "%%", "' OR 1=1 --"])
def test_developer_search_treats_sql_and_wildcards_as_literal_text(
    client: TestClient, monkeypatch, payload: str
) -> None:
    dev = _sign_in_dev(client, monkeypatch)
    assert _feedback(client, "Lobby tiles overlap on a small phone.").status_code == 201
    assert _feedback(client, "Score card flickers.").status_code == 201

    everything = client.get("/api/dev/feedback", headers=dev)
    assert everything.status_code == 200, everything.text
    assert everything.json()["total"] == 2

    searched = client.get("/api/dev/feedback", headers=dev, params={"q": payload})
    assert searched.status_code == 200, searched.text
    _assert_safe_json(searched)
    assert searched.json()["total"] == 0, searched.text
    assert searched.json()["feedback"] == []

    by_fixer = client.get("/api/dev/feedback", headers=dev, params={"fixer": payload})
    assert by_fixer.status_code in (200, 422), by_fixer.text
    _assert_safe_json(by_fixer)
    if by_fixer.status_code == 200:
        assert by_fixer.json()["total"] == 0
    _assert_schema_intact()


def test_developer_search_finds_a_stored_sql_payload_only_by_its_literal_text(client: TestClient, monkeypatch) -> None:
    dev = _sign_in_dev(client, monkeypatch)
    payload = "' OR '1'='1"
    assert _feedback(client, f"Search broke on {payload} input").status_code == 201
    assert _feedback(client, "Unrelated report").status_code == 201

    found = client.get("/api/dev/feedback", headers=dev, params={"q": payload})
    assert found.status_code == 200
    _assert_safe_json(found)
    assert found.json()["total"] == 1
    assert found.json()["feedback"][0]["message"] == f"Search broke on {payload} input"


@pytest.mark.parametrize("payload", XSS_PAYLOADS)
def test_developer_list_returns_stored_markup_as_json_data(client: TestClient, monkeypatch, payload: str) -> None:
    dev = _sign_in_dev(client, monkeypatch)
    assert _feedback(client, payload).status_code == 201
    listed = client.get("/api/dev/feedback", headers=dev, params={"q": payload})
    assert listed.status_code == 200, listed.text
    _assert_safe_json(listed)
    assert [row["message"] for row in listed.json()["feedback"]] == [payload]


@pytest.mark.parametrize("payload", SQL_PAYLOADS + XSS_PAYLOADS)
def test_developer_edits_reject_hostile_reporter_and_fixer(client: TestClient, monkeypatch, payload: str) -> None:
    dev = _sign_in_dev(client, monkeypatch)
    report = _feedback(client, "Lobby tiles overlap on a small phone.").json()["id"]
    for field in ("reporter", "fixer"):
        response = client.patch(f"/api/dev/feedback/{report}", headers=dev, json={field: payload})
        assert response.status_code == 422, (field, response.text)
        _assert_safe_json(response)
    with db.get_connection() as connection:
        row = connection.execute("SELECT reporter, fixer FROM private_feedback WHERE id = %s", (report,)).fetchone()
    assert row["reporter"].startswith("Jayesh")
    assert row["fixer"] is None
    _assert_schema_intact()


@pytest.mark.parametrize("payload", XSS_PAYLOADS + SQL_PAYLOADS)
def test_developer_message_edits_store_markup_as_plain_data(client: TestClient, monkeypatch, payload: str) -> None:
    dev = _sign_in_dev(client, monkeypatch)
    report = _feedback(client, "Lobby tiles overlap on a small phone.").json()["id"]
    response = client.patch(f"/api/dev/feedback/{report}", headers=dev, json={"message": payload})
    assert response.status_code == 200, response.text
    _assert_safe_json(response)
    assert response.json()["feedback"]["message"] == payload
    _assert_schema_intact()


def test_developer_endpoints_reject_hostile_credentials(client: TestClient) -> None:
    for payload in SQL_PAYLOADS + XSS_PAYLOADS:
        response = client.get("/api/dev/feedback", headers={"Authorization": f"Bearer {payload}"})
        assert response.status_code == 401, response.text
        _assert_safe_json(response)
    _assert_schema_intact()


# --- Auth and session endpoints -------------------------------------------------------------


@pytest.mark.parametrize("payload", SQL_PAYLOADS + XSS_PAYLOADS)
def test_hostile_session_tokens_never_authenticate(client: TestClient, payload: str) -> None:
    for headers in ({"Authorization": f"Bearer {payload}"}, {"Authorization": payload}):
        response = client.get("/api/me", headers=headers)
        assert response.status_code == 401, response.text
        _assert_safe_json(response)
    cookie = client.get("/api/me", headers={"Cookie": f"mb_session={payload}"})
    assert cookie.status_code == 401, cookie.text
    _assert_safe_json(cookie)
    assert _count("sessions") == 0
    _assert_schema_intact()


@pytest.mark.parametrize("payload", SQL_PAYLOADS + XSS_PAYLOADS)
def test_hostile_login_provider_and_tokens_are_rejected(client: TestClient, monkeypatch, payload: str) -> None:
    monkeypatch.setattr(auth, "google_client_id", lambda: "")
    bad_provider = client.post("/api/auth/login", json={"provider": payload, "id_token": "t"})
    assert bad_provider.status_code == 422, bad_provider.text
    _assert_safe_json(bad_provider)
    for provider, field in (("google", "id_token"), ("facebook", "access_token")):
        response = client.post("/api/auth/login", json={"provider": provider, field: payload})
        assert response.status_code in (401, 422, 503), response.text
        assert response.status_code < 500 or response.status_code == 503
        _assert_safe_json(response)
        assert "token" not in response.json()
    assert _count("users") == 0
    assert _count("sessions") == 0
    _assert_schema_intact()


@pytest.mark.parametrize("payload", SQL_PAYLOADS + XSS_PAYLOADS)
def test_hostile_display_names_are_rejected_and_profile_unchanged(client: TestClient, monkeypatch, payload: str) -> None:
    dev = _sign_in_dev(client, monkeypatch, display_name="Tester")
    before = client.get("/api/me", headers=dev).json()["display_name"]
    response = client.post("/api/me/name", headers=dev, json={"display_name": payload})
    assert response.status_code == 422, response.text
    _assert_safe_json(response)
    after = client.get("/api/me", headers=dev)
    _assert_safe_json(after)
    assert after.json()["display_name"] == before
    _assert_schema_intact()


@pytest.mark.parametrize("payload", XSS_PAYLOADS + SQL_PAYLOADS)
def test_provider_profile_names_drop_markup_and_sql_metacharacters(payload: str) -> None:
    """Provider names are sanitized separately from the public nickname."""
    name = auth._safe_display_name(payload)
    assert name
    assert all(char.isalnum() or char in " _-" for char in name), name
    assert len(name) <= 24


def test_new_profile_uses_neutral_nickname_instead_of_sanitized_provider_name(client: TestClient, monkeypatch) -> None:
    safe = auth._safe_display_name("<img src=x onerror=alert(1)>")
    headers = _sign_in_dev(client, monkeypatch, display_name=safe)
    profile = client.get("/api/me", headers=headers)
    assert profile.status_code == 200
    _assert_safe_json(profile)
    nickname = profile.json()["display_name"]
    assert nickname != safe
    assert re.fullmatch(r"Player-[0-9A-F]{4}", nickname)
    with db.get_connection() as connection:
        stored = connection.execute("SELECT display_name FROM users").fetchall()
    assert [row["display_name"] for row in stored] == [nickname]


@pytest.mark.parametrize("payload", XSS_PAYLOADS + SQL_PAYLOADS)
def test_new_account_never_publishes_a_hostile_provider_name(client: TestClient, monkeypatch, payload: str) -> None:
    """New accounts get a neutral Player-XXXX nickname, so a raw hostile provider name is never stored or returned."""
    headers = _sign_in_dev(client, monkeypatch, display_name=payload)
    profile = client.get("/api/me", headers=headers)
    assert profile.status_code == 200
    _assert_safe_json(profile)
    name = profile.json()["display_name"]
    assert re.fullmatch(r"Player-[0-9A-F]{4}", name), name
    assert payload not in profile.text
    with db.get_connection() as connection:
        stored = connection.execute("SELECT display_name FROM users").fetchall()
    assert [row["display_name"] for row in stored] == [name]


def test_hostile_logout_token_is_harmless(client: TestClient, monkeypatch) -> None:
    dev = _sign_in_dev(client, monkeypatch)
    for payload in SQL_PAYLOADS:
        response = client.post("/api/auth/logout", headers={"Authorization": f"Bearer {payload}"})
        assert response.status_code == 200, response.text
        _assert_safe_json(response)
    # The real session survives hostile logout attempts.
    assert client.get("/api/me", headers=dev).status_code == 200
    assert _count("sessions") == 1
    _assert_schema_intact()
