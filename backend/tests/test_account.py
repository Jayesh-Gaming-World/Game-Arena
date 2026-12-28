import pytest
from fastapi.testclient import TestClient

from app import db
from app.main import app
from app.retention import DELETED_ACCOUNT_PLAYER_NAME, ensure_retention_schema


@pytest.fixture()
def client(disposable_database) -> TestClient:
    db.init_db()
    ensure_retention_schema()
    with db.get_connection() as connection:
        connection.execute(
            "TRUNCATE login_limits, scores, score_posts, feedback, private_feedback, wallet_badges, wallets, sessions, user_identities, users RESTART IDENTITY CASCADE"
        )
        connection.commit()
    with TestClient(app) as test_client:
        yield test_client


def _login(client: TestClient, monkeypatch: pytest.MonkeyPatch, identity: str, name: str) -> dict[str, str]:
    from app import auth

    monkeypatch.setattr(
        auth,
        "verify_google",
        lambda token: {"provider_user_id": token, "display_name": name},
    )
    client.cookies.clear()
    result = client.post("/api/auth/login", json={"provider": "google", "id_token": identity})
    assert result.status_code == 200
    headers = {"Authorization": "Bearer " + result.json()["token"]}
    # New accounts start with a neutral nickname. These tests use a chosen name,
    # the same way a player can rename themselves in Settings.
    if result.json().get("new_account"):
        renamed = client.post("/api/me/name", headers=headers, json={"display_name": name})
        assert renamed.status_code == 200
        assert renamed.json()["display_name"] == name
    return headers


def _user_id(headers: dict[str, str]) -> int:
    token = headers["Authorization"].split(" ", 1)[1]
    from app.auth import _hash_token

    with db.get_connection() as connection:
        row = connection.execute(
            "SELECT user_id FROM sessions WHERE token_hash = %s",
            (_hash_token(token),),
        ).fetchone()
    return int(row["user_id"])


def test_account_export_and_delete_require_sign_in(client: TestClient) -> None:
    exported = client.get("/api/account/data")
    assert exported.status_code == 401
    deleted = client.post("/api/account/delete", json={"confirm": "DELETE"})
    assert deleted.status_code == 401


def test_account_export_returns_only_the_signed_in_users_data(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    first = _login(client, monkeypatch, "export-one", "Ada")
    second = _login(client, monkeypatch, "export-two", "Bea")

    client.post(
        "/api/scores",
        headers=first,
        json={"player_name": "Ada", "score": 7, "platform": "web", "shots_made": 7, "shots_taken": 10},
    )
    client.post(
        "/api/scores",
        headers=second,
        json={"player_name": "Bea", "score": 9, "platform": "web", "shots_made": 9, "shots_taken": 10},
    )
    client.get("/api/wallet", headers=first)
    client.post(
        "/api/wallet/shot",
        headers=first,
        json={"event_id": "export-shot-1", "made": True, "session_finished": False},
    )
    saved = client.post(
        "/api/feedback",
        headers=first,
        json={"kind": "privacy", "message": "Please export my reports.", "platform": "web",
              "player_name": "Ada", "reported_game": "cricket-smash"},
    )
    assert saved.status_code == 201
    client.post(
        "/api/feedback",
        headers=second,
        json={"kind": "bug", "message": "Other player report.", "platform": "web", "player_name": "Bea"},
    )

    exported = client.get("/api/account/data", headers=first)
    assert exported.status_code == 200
    assert "no-store" in exported.headers["cache-control"]
    body = exported.json()
    assert body["account"]["display_name"] == "Ada"
    assert body["account"]["id"] == _user_id(first)
    assert body["identities"] == [{"provider": "google", "email": None, "email_verified": False}]
    assert body["sessions"]
    assert all("token_hash" not in session for session in body["sessions"])
    assert all(set(session) == {"provider", "created_at", "expires_at"} for session in body["sessions"])
    assert [score["player_name"] for score in body["scores"]] == ["Ada"]
    assert body["wallet"]["balance"] >= 0
    assert body["wallet"]["daily_challenge_progress"]
    assert [report["message"] for report in body["private_feedback"]] == ["Please export my reports."]
    assert [report["reported_game"] for report in body["private_feedback"]] == ["cricket-smash"]
    assert "exported_at" in body
    assert body["retention_policy"]["closed_report_days"] == 90
    dumped = exported.text
    assert "token_hash" not in dumped
    assert "provider_user_id" not in dumped
    assert "id_token" not in dumped
    assert "Bea" not in dumped
    assert "Other player report." not in dumped

    other = client.get("/api/account/data", headers=second).json()
    assert other["account"]["display_name"] == "Bea"
    assert [score["player_name"] for score in other["scores"]] == ["Bea"]
    assert [report["message"] for report in other["private_feedback"]] == ["Other player report."]


def test_account_delete_rejects_missing_or_wrong_confirmation(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    headers = _login(client, monkeypatch, "confirm-user", "Casey")
    missing = client.post("/api/account/delete", headers=headers, json={})
    assert missing.status_code == 422
    wrong = client.post("/api/account/delete", headers=headers, json={"confirm": "delete"})
    assert wrong.status_code == 400
    still = client.get("/api/me", headers=headers)
    assert still.status_code == 200
    assert still.json()["display_name"] == "Casey"


def test_account_delete_removes_account_records_and_invalidates_session(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    first = _login(client, monkeypatch, "delete-one", "Ada")
    second = _login(client, monkeypatch, "delete-two", "Bea")
    first_id = _user_id(first)
    second_id = _user_id(second)

    client.post(
        "/api/scores",
        headers=first,
        json={"player_name": "Ada", "score": 6, "platform": "web", "shots_made": 6, "shots_taken": 10},
    )
    client.post(
        "/api/scores",
        headers=second,
        json={"player_name": "Bea", "score": 4, "platform": "ios", "shots_made": 4, "shots_taken": 10},
    )
    client.get("/api/wallet", headers=first)
    client.get("/api/wallet", headers=second)
    aged = client.post(
        "/api/feedback",
        headers=first,
        json={"kind": "bug", "message": "Aged closed report.", "platform": "web", "player_name": "Ada"},
    ).json()
    held = client.post(
        "/api/feedback",
        headers=first,
        json={"kind": "bug", "message": "Held closed report.", "platform": "web", "player_name": "Ada"},
    ).json()
    open_report = client.post(
        "/api/feedback",
        headers=first,
        json={"kind": "ui", "message": "Still open report.", "platform": "web", "player_name": "Ada"},
    ).json()
    recent = client.post(
        "/api/feedback",
        headers=first,
        json={"kind": "feature", "message": "Recently closed report.", "platform": "web", "player_name": "Ada"},
    ).json()
    other = client.post(
        "/api/feedback",
        headers=second,
        json={"kind": "bug", "message": "Bea's report stays.", "platform": "web", "player_name": "Bea"},
    ).json()

    with db.get_connection() as connection:
        # The closed_at trigger stamps NOW() when status becomes closed, so age the
        # timestamp in a second update that does not change status.
        connection.execute("UPDATE private_feedback SET status = 'closed' WHERE id = %s", (aged["id"],))
        connection.execute(
            "UPDATE private_feedback SET closed_at = NOW() - INTERVAL '120 days' WHERE id = %s",
            (aged["id"],),
        )
        connection.execute(
            "UPDATE private_feedback SET status = 'closed', retention_hold = TRUE WHERE id = %s",
            (held["id"],),
        )
        connection.execute(
            "UPDATE private_feedback SET closed_at = NOW() - INTERVAL '120 days' WHERE id = %s",
            (held["id"],),
        )
        connection.execute("UPDATE private_feedback SET status = 'closed' WHERE id = %s", (recent["id"],))
        connection.execute(
            "UPDATE private_feedback SET closed_at = NOW() - INTERVAL '10 days' WHERE id = %s",
            (recent["id"],),
        )
        connection.commit()

    deleted = client.post("/api/account/delete", headers=first, json={"confirm": "DELETE"})
    assert deleted.status_code == 200
    assert deleted.json() == {"status": "deleted"}
    assert client.get("/api/me", headers=first).status_code == 401
    assert client.get("/api/account/data", headers=first).status_code == 401

    with db.get_connection() as connection:
        assert connection.execute("SELECT id FROM users WHERE id = %s", (first_id,)).fetchone() is None
        assert connection.execute("SELECT id FROM user_identities WHERE user_id = %s", (first_id,)).fetchone() is None
        assert connection.execute("SELECT token_hash FROM sessions WHERE user_id = %s", (first_id,)).fetchone() is None
        assert connection.execute("SELECT id FROM wallets WHERE user_id = %s", (first_id,)).fetchone() is None
        assert connection.execute("SELECT id FROM scores WHERE user_id = %s", (first_id,)).fetchone() is None
        remaining = {
            int(row["id"]): row
            for row in connection.execute(
                "SELECT id, owner_key, reporter, message, retention_hold, status FROM private_feedback"
            ).fetchall()
        }
        assert aged["id"] not in remaining
        assert remaining[held["id"]]["owner_key"] is None
        assert remaining[held["id"]]["reporter"] == DELETED_ACCOUNT_PLAYER_NAME
        assert remaining[held["id"]]["retention_hold"] is True
        assert remaining[open_report["id"]]["owner_key"] is None
        assert remaining[recent["id"]]["owner_key"] is None
        assert remaining[other["id"]]["owner_key"] == f"user:{second_id}"
        assert remaining[other["id"]]["reporter"] == "Bea (Google)"
        assert connection.execute("SELECT id FROM users WHERE id = %s", (second_id,)).fetchone() is not None
        assert connection.execute("SELECT id FROM scores WHERE user_id = %s", (second_id,)).fetchone() is not None
        assert connection.execute("SELECT id FROM wallets WHERE user_id = %s", (second_id,)).fetchone() is not None

    still_other = client.get("/api/me", headers=second)
    assert still_other.status_code == 200
    assert still_other.json()["display_name"] == "Bea"


def test_account_delete_clears_browser_session_cookie(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    from app import auth

    monkeypatch.setattr(
        auth,
        "verify_google",
        lambda token: {"provider_user_id": token, "display_name": "Cookie"},
    )
    origin = {"Origin": "https://testserver"}
    login = client.post(
        "/api/auth/login",
        headers=origin,
        json={"provider": "google", "id_token": "cookie-delete"},
    )
    assert login.status_code == 200
    assert login.json()["token"] == "cookie-session"
    assert client.get("/api/me").status_code == 200
    assert client.post("/api/account/delete", json={"confirm": "DELETE"}).status_code == 403

    expected = client.get("/api/me").json()["progress_scope"]
    deleted = client.post("/api/account/delete", headers={**origin, "X-Expected-Account": expected}, json={"confirm": "DELETE"})
    assert deleted.status_code == 200
    cookie = deleted.headers.get("set-cookie", "").lower()
    assert "mb_session=" in cookie
    assert "max-age=0" in cookie or "expires=" in cookie
    assert client.get("/api/me").status_code == 401
    assert client.get("/api/account/data").status_code == 401


def test_cookie_account_consent_cannot_follow_a_cross_tab_account_switch(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    from app import auth

    # Both logins use the same isolated browser cookie jar. The first tab keeps
    # its displayed profile while the second tab changes the cookie.
    monkeypatch.setattr(
        auth, "verify_google",
        lambda token: {"provider_user_id": token, "display_name": token},
    )
    origin = {"Origin": "https://testserver"}
    def sign_in(identity: str) -> dict:
        response = client.post("/api/auth/login", headers=origin,
                               json={"provider": "google", "id_token": identity})
        assert response.status_code == 200
        assert response.json()["token"] == "cookie-session"
        return response.json()["player"]

    first = sign_in("consent-first")
    second = sign_in("consent-second")
    assert first["progress_scope"] != second["progress_scope"]
    stale = {**origin, "X-Expected-Account": first["progress_scope"]}
    current = {**origin, "X-Expected-Account": second["progress_scope"]}

    for headers in (stale, origin):
        assert client.get("/api/account/data", headers=headers).status_code == 409
        assert client.post("/api/account/delete", headers=headers,
                           json={"confirm": "DELETE"}).status_code == 409

    assert client.get("/api/me").json()["progress_scope"] == second["progress_scope"]
    assert client.get("/api/account/data", headers=current).status_code == 200
    deleted = client.post("/api/account/delete", headers=current, json={"confirm": "DELETE"})
    assert deleted.status_code == 200
    assert client.get("/api/me").status_code == 401
    assert sign_in("consent-first")["progress_scope"] == first["progress_scope"]


def test_explicit_bearer_cannot_override_a_mismatching_consent_scope(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    first = _login(client, monkeypatch, "bearer-first", "Ada")
    first_scope = client.get("/api/me", headers=first).json()["progress_scope"]
    second = _login(client, monkeypatch, "bearer-second", "Bea")
    stale = {**second, "X-Expected-Account": first_scope}
    assert client.get("/api/account/data", headers=stale).status_code == 409
    assert client.post("/api/account/delete", headers=stale, json={"confirm": "DELETE"}).status_code == 409
    assert client.get("/api/me", headers=first).status_code == 200
    assert client.get("/api/me", headers=second).status_code == 200


def test_cross_user_cannot_delete_another_account(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    first = _login(client, monkeypatch, "keep-one", "Ada")
    second = _login(client, monkeypatch, "keep-two", "Bea")
    deleted = client.post("/api/account/delete", headers=second, json={"confirm": "DELETE"})
    assert deleted.status_code == 200
    remaining = client.get("/api/me", headers=first)
    assert remaining.status_code == 200
    assert remaining.json()["display_name"] == "Ada"
    exported = client.get("/api/account/data", headers=first)
    assert exported.status_code == 200
    assert exported.json()["account"]["display_name"] == "Ada"


def test_account_export_includes_only_the_signed_in_users_oauth_email(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    first = _login(client, monkeypatch, "email-one", "Ada")
    second = _login(client, monkeypatch, "email-two", "Bea")
    first_id = _user_id(first)
    second_id = _user_id(second)
    with db.get_connection() as connection:
        connection.execute(
            "UPDATE user_identities SET email = %s, email_verified = TRUE WHERE user_id = %s",
            ("ada@example.com", first_id),
        )
        connection.execute(
            "UPDATE user_identities SET email = %s, email_verified = FALSE WHERE user_id = %s",
            ("bea@example.com", second_id),
        )
        connection.commit()

    exported = client.get("/api/account/data", headers=first)
    assert exported.status_code == 200
    assert exported.json()["identities"] == [
        {"provider": "google", "email": "ada@example.com", "email_verified": True}
    ]
    assert "bea@example.com" not in exported.text

    other = client.get("/api/account/data", headers=second)
    assert other.status_code == 200
    assert other.json()["identities"] == [
        {"provider": "google", "email": "bea@example.com", "email_verified": False}
    ]
    assert "ada@example.com" not in other.text

    # Other signed-in endpoints stay email-free.
    for response in (client.get("/api/me", headers=first), client.get("/api/leaderboard")):
        assert response.status_code == 200
        assert "example.com" not in response.text
        assert '"email"' not in response.text


def _seed_multiplayer_rows(user_id: int, other_id: int) -> None:
    from app.hyper_puck_store import SCHEMA

    mine = f"user:{user_id}"
    other = f"user:{other_id}"
    with db.get_connection() as connection:
        connection.execute(SCHEMA)
        for table in ("club_queue", "hyper_puck_queue", "hyper_puck_matches", "hyper_puck_reward_claims"):
            connection.execute(f"DELETE FROM {table}")
        for index, owner in enumerate((mine, other, "guest:abc")):
            connection.execute(
                "INSERT INTO club_queue (owner, game, ticket, seen) VALUES (%s, 'pool', %s, 1)",
                (owner, f"{index:032x}"),
            )
        for player in (mine, other, "hp-random-guest"):
            connection.execute(
                """
                INSERT INTO hyper_puck_queue (player_id, display_name, token, session_key, joined_at, last_heartbeat_at)
                VALUES (%s, 'Player', 'tok', %s, 1, 1)
                """,
                (player, player),
            )
        connection.execute(
            """
            INSERT INTO hyper_puck_matches (match_id, host_id, guest_id, host_token, guest_token, state_json,
                                            host_last_seen_at, guest_last_seen_at, sim_at)
            VALUES ('m-mine', %s, 'hp-rival', 'a', 'b', '{}'::jsonb, 1, 1, 1),
                   ('m-guest-seat', 'hp-rival-2', %s, 'a', 'b', '{}'::jsonb, 1, 1, 1),
                   ('m-other', %s, 'hp-rival-3', 'a', 'b', '{}'::jsonb, 1, 1, 1)
            """,
            (mine, mine, other),
        )
        connection.execute(
            "INSERT INTO hyper_puck_reward_claims (match_id, player_key, outcome) VALUES ('m-mine', %s, 'win'), ('m-other', %s, 'win')",
            (mine, other),
        )
        connection.commit()


def _multiplayer_keys() -> dict[str, list[str]]:
    with db.get_connection() as connection:
        return {
            "club": sorted(r["owner"] for r in connection.execute("SELECT owner FROM club_queue").fetchall()),
            "hp_queue": sorted(r["player_id"] for r in connection.execute("SELECT player_id FROM hyper_puck_queue").fetchall()),
            "hp_matches": sorted(r["match_id"] for r in connection.execute("SELECT match_id FROM hyper_puck_matches").fetchall()),
            "hp_claims": sorted(r["player_key"] for r in connection.execute("SELECT player_key FROM hyper_puck_reward_claims").fetchall()),
        }


def test_account_delete_removes_multiplayer_queue_rows_keyed_by_the_account(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    first = _login(client, monkeypatch, "queue-one", "Ada")
    second = _login(client, monkeypatch, "queue-two", "Bea")
    first_id = _user_id(first)
    second_id = _user_id(second)
    _seed_multiplayer_rows(first_id, second_id)

    deleted = client.post("/api/account/delete", headers=first, json={"confirm": "DELETE"})
    assert deleted.status_code == 200

    keys = _multiplayer_keys()
    assert keys["club"] == sorted([f"user:{second_id}", "guest:abc"])
    assert keys["hp_queue"] == sorted([f"user:{second_id}", "hp-random-guest"])
    assert keys["hp_matches"] == ["m-other"]
    assert keys["hp_claims"] == [f"user:{second_id}"]


def test_account_delete_succeeds_when_multiplayer_tables_are_missing(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    from app.hyper_puck_store import SCHEMA

    headers = _login(client, monkeypatch, "queue-missing", "Ada")
    user_id = _user_id(headers)
    with db.get_connection() as connection:
        connection.execute(
            "DROP TABLE IF EXISTS hyper_puck_reward_claims, hyper_puck_matches, hyper_puck_queue, club_queue"
        )
        connection.commit()
    try:
        deleted = client.post("/api/account/delete", headers=headers, json={"confirm": "DELETE"})
        assert deleted.status_code == 200
        with db.get_connection() as connection:
            assert connection.execute("SELECT id FROM users WHERE id = %s", (user_id,)).fetchone() is None
    finally:
        db.init_db()
        with db.get_connection() as connection:
            connection.execute(SCHEMA)
            connection.commit()



def test_account_info_requires_valid_current_session(client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    unauthorized = client.get("/api/account/info")
    assert unauthorized.status_code == 401
    assert "no-store" in unauthorized.headers["cache-control"]

    headers = _login(client, monkeypatch, "info-expired", "Ada")
    from app.auth import _hash_token

    with db.get_connection() as connection:
        connection.execute(
            "UPDATE sessions SET expires_at = NOW() - INTERVAL '1 second' WHERE token_hash = %s",
            (_hash_token(headers["Authorization"].split(" ", 1)[1]),),
        )
        connection.commit()

    expired = client.get("/api/account/info", headers=headers)
    assert expired.status_code == 401
    assert "no-store" in expired.headers["cache-control"]
    assert '"email"' not in expired.text


def test_account_info_is_minimal_and_bound_to_current_session(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    from app import gamer_id
    from app.auth import _hash_token

    first = _login(client, monkeypatch, "info-first", "Ada")
    first_id = _user_id(first)
    assert client.post("/api/account/gamer-id", headers=first, json={"gamer_id": "AdaRacer"}).status_code == 200
    assert client.post("/api/account/gamer-id", headers=first, json={"gamer_id": "AdaPlayer"}).status_code == 200
    newer = _login(client, monkeypatch, "info-first", "Ada")
    second = _login(client, monkeypatch, "info-second", "Bea")
    second_id = _user_id(second)
    with db.get_connection() as connection:
        connection.execute(
            "UPDATE users SET created_at = '2025-01-10 05:30:00+00' WHERE id = %s",
            (first_id,),
        )
        connection.execute(
            "UPDATE sessions SET created_at = '2025-02-01 03:45:00+00' WHERE token_hash = %s",
            (_hash_token(first["Authorization"].split(" ", 1)[1]),),
        )
        connection.execute(
            "UPDATE sessions SET created_at = '2025-03-02 01:20:00+00' WHERE token_hash = %s",
            (_hash_token(newer["Authorization"].split(" ", 1)[1]),),
        )
        connection.execute(
            "UPDATE user_identities SET email = 'ada@example.com' WHERE user_id = %s AND provider = 'google'",
            (first_id,),
        )
        connection.execute(
            "INSERT INTO user_identities (user_id, provider, provider_user_id, email) VALUES (%s, 'apple', 'info-alt', 'alternate@example.com')",
            (first_id,),
        )
        connection.execute(
            "UPDATE user_identities SET email = 'bea@example.com' WHERE user_id = %s",
            (second_id,),
        )
        connection.commit()

    client.cookies.set("mb_session", second["Authorization"].split(" ", 1)[1])
    # An explicit bearer must win over another user's cookie. Query parameters
    # cannot change the account or provider that the session authorizes.
    info = client.get(
        f"/api/account/info?user_id={second_id}&provider=apple", headers=first,
    )
    assert info.status_code == 200
    assert info.headers["cache-control"] == "private, no-store"
    assert info.json() == {
        "gamer_id": "AdaPlayer",
        "provider": "google",
        "email": "ada@example.com",
        "member_since": "2025-01-10T05:30:00Z",
        "session_started_at": "2025-02-01T03:45:00Z",
        "gamer_id_changes_remaining": gamer_id.MAX_CHANGES - 1,
        "gamer_id_next_change_at": None,
    }
    assert "bea@example.com" not in info.text
    assert "alternate@example.com" not in info.text
    assert "token" not in info.text
    assert "provider_user_id" not in info.text

    newer_info = client.get("/api/account/info", headers=newer)
    assert newer_info.status_code == 200
    assert newer_info.json()["session_started_at"] == "2025-03-02T01:20:00Z"

    # No bearer means the currently signed-in browser session, not the last
    # account-info reply or the most recently created session for another user.
    cookie_info = client.get("/api/account/info")
    assert cookie_info.status_code == 200
    assert cookie_info.json()["email"] == "bea@example.com"
    assert "ada@example.com" not in cookie_info.text
    profile = client.get("/api/me", headers=first)
    assert profile.status_code == 200
    assert '"email"' not in profile.text
    assert "ada@example.com" not in profile.text
    assert "session_started_at" not in profile.json()


def test_account_info_handles_missing_and_ambiguous_provider_email(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    headers = _login(client, monkeypatch, "info-no-email", "Ada")
    user_id = _user_id(headers)
    info = client.get("/api/account/info", headers=headers)
    assert info.status_code == 200
    assert info.json()["email"] is None
    assert info.json()["gamer_id"] is None

    with db.get_connection() as connection:
        connection.execute(
            "UPDATE user_identities SET email = 'one@example.com' WHERE user_id = %s",
            (user_id,),
        )
        connection.execute(
            "INSERT INTO user_identities (user_id, provider, provider_user_id, email) VALUES (%s, 'google', 'info-ambiguous', 'two@example.com')",
            (user_id,),
        )
        connection.commit()

    ambiguous = client.get("/api/account/info", headers=headers)
    assert ambiguous.status_code == 200
    assert ambiguous.json()["email"] is None
    assert "one@example.com" not in ambiguous.text
    assert "two@example.com" not in ambiguous.text
