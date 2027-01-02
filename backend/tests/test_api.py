from uuid import uuid4

import pytest
from fastapi.testclient import TestClient

from app import db
from app.main import app


@pytest.fixture()
def client(disposable_database) -> TestClient:
    db.init_db()
    with db.get_connection() as connection:
        connection.execute(
            "TRUNCATE login_limits, scores, score_posts, feedback, private_feedback, wallet_badges, wallets, sessions, user_identities, users RESTART IDENTITY CASCADE"
        )
        connection.commit()
    with TestClient(app) as test_client:
        yield test_client


def test_health(client: TestClient) -> None:
    response = client.get("/health")
    assert response.status_code == 200
    assert response.json() == {"status": "ok"}


def test_create_score_and_leaderboard(client: TestClient) -> None:
    created = client.post(
        "/api/scores",
        json={
            "player_name": "Jayesh",
            "score": 8,
            "platform": "web",
            "shots_made": 8,
            "shots_taken": 10,
        },
    )
    assert created.status_code == 201
    body = created.json()
    assert body["player_name"] == "Jayesh"
    assert body["score"] == 8
    assert isinstance(body["created_at"], str)

    with db.get_connection() as connection:
        stored = connection.execute(
            "SELECT player_name, score FROM scores WHERE id = %s",
            (body["id"],),
        ).fetchone()
    assert stored["player_name"] == "Jayesh"
    assert stored["score"] == 8

    fetched = client.get(f"/api/scores/{body['id']}")
    assert fetched.status_code == 200
    assert fetched.json()["id"] == body["id"]

    board = client.get("/api/leaderboard")
    assert board.status_code == 200
    entries = board.json()
    assert entries[0]["rank"] == 1
    assert entries[0]["player_name"] == "Jayesh"
    assert entries[0]["score"] == 8

    stats = client.get("/api/stats")
    assert stats.status_code == 200
    assert stats.json()["games_played"] == 1
    assert stats.json()["best_score"] == 8
    assert stats.json()["average_score"] == 8


def test_accepts_android_and_ios(client: TestClient) -> None:
    for platform, name in (("android", "Casey"), ("ios", "Riley")):
        created = client.post(
            "/api/scores",
            json={
                "player_name": name,
                "score": 5,
                "platform": platform,
                "shots_made": 5,
                "shots_taken": 10,
            },
        )
        assert created.status_code == 201
        assert created.json()["platform"] == platform


def test_rejects_invalid_name(client: TestClient) -> None:
    response = client.post(
        "/api/scores",
        json={
            "player_name": "<script>",
            "score": 4,
            "platform": "android",
            "shots_made": 2,
            "shots_taken": 2,
        },
    )
    assert response.status_code == 422


def test_rejects_made_over_taken(client: TestClient) -> None:
    response = client.post(
        "/api/scores",
        json={
            "player_name": "Hooper",
            "score": 6,
            "platform": "web",
            "shots_made": 5,
            "shots_taken": 3,
        },
    )
    assert response.status_code == 422


def test_feedback_is_stored_in_postgres(client: TestClient) -> None:
    bug = client.post(
        "/api/feedback",
        json={
            "kind": "bug",
            "message": "The shot meter froze after the third free throw.",
            "client_build": "abcd123@sample",
            "server_build": "spoofed",
            "player_name": "Jayesh",
            "platform": "web",
        },
    )
    assert bug.status_code == 201
    assert bug.json()["kind"] == "bug"
    assert bug.json()["client_build"] == "abcd123@sample"
    assert bug.json()["server_build"] and bug.json()["server_build"] != "spoofed"
    assert bug.json()["status"] == "open"
    assert bug.json()["pr_details"] is None
    assert bug.json()["source"] == "game"

    feature = client.post(
        "/api/feedback",
        json={
            "kind": "feature",
            "message": "Add a streak counter for made free throws.",
            "player_name": "Riley",
            "platform": "ios",
        },
    )
    assert feature.status_code == 201
    assert feature.json()["platform"] == "ios"

    with db.get_connection() as connection:
        rows = connection.execute(
            "SELECT kind, platform FROM private_feedback ORDER BY id"
        ).fetchall()
    assert [row["kind"] for row in rows] == ["bug", "feature"]
    assert rows[1]["platform"] == "ios"


def test_lists_and_closes_feedback(client: TestClient, reviewer) -> None:
    client.headers["X-Feedback-Session"] = str(uuid4())
    created = client.post(
        "/api/feedback",
        json={
            "kind": "feature",
            "message": "Add arrow-key meter control.",
            "player_name": "Jayesh",
            "platform": "web",
        },
    )
    assert created.status_code == 201
    feedback_id = created.json()["id"]

    listed = client.get("/api/feedback")
    assert listed.status_code == 200
    assert listed.json()[0]["id"] == feedback_id
    assert listed.json()[0]["status"] == "open"
    assert listed.json()[0]["pr_details"] is None
    assert listed.json()[0]["implementation"] is None
    assert listed.json()[0]["source"] == "game"

    closed = client.post(
        f"/api/feedback/{feedback_id}/close",
        headers=reviewer,
        json={
            "status": "closed",
            "pr_details": "https://github.com/Jayesh-Gaming-World/Game-Arena/pull/6",
            "implementation": "Arrow keys now set power and direction. Holding a key keeps moving that value.",
        },
    )
    assert closed.status_code == 200
    assert closed.json()["status"] == "closed"
    assert closed.json()["pr_details"] == "https://github.com/Jayesh-Gaming-World/Game-Arena/pull/6"
    assert closed.json()["implementation"] == "Arrow keys now set power and direction. Holding a key keeps moving that value."

    listed_after = client.get("/api/feedback")
    assert listed_after.json()[0]["status"] == "closed"


def test_close_missing_feedback(client: TestClient, reviewer) -> None:
    response = client.post(
        "/api/feedback/999/close",
        headers=reviewer,
        json={"status": "closed", "pr_details": "PR 6"},
    )
    assert response.status_code == 404
    assert response.json()["detail"] == "Feedback not found"


def test_existing_feedback_rows_gain_open_status(client: TestClient, reviewer) -> None:
    from tools.feedback import init_feedback

    with db.get_connection() as connection:
        connection.execute("DROP TABLE feedback")
        connection.execute(
            """
            CREATE TABLE feedback (
                id SERIAL PRIMARY KEY,
                kind TEXT NOT NULL,
                message TEXT NOT NULL,
                player_name TEXT NOT NULL,
                platform TEXT NOT NULL,
                client_key TEXT NOT NULL,
                created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
            )
            """
        )
        connection.execute(
            """
            INSERT INTO feedback (kind, message, player_name, platform, client_key)
            VALUES ('bug', 'Older row from before the status columns.', 'Jayesh', 'web', 'test')
            """
        )
        connection.commit()
    init_feedback()
    assert client.get("/api/feedback").json() == []
    listed = client.get("/api/feedback/private", headers=reviewer)
    assert listed.status_code == 200
    row = listed.json()[0]
    assert row["message"] == "Older row from before the status columns."
    assert row["status"] == "open"
    assert row["pr_details"] is None
    assert row["implementation"] is None
    assert row["source"] == "game"
    assert row["priority"] == "P2"


def test_feedback_records_arena_and_game_sources(client: TestClient) -> None:
    client.headers["X-Feedback-Session"] = str(uuid4())
    arena = client.post(
        "/api/feedback",
        json={
            "kind": "bug",
            "message": "The Game Arena cards jumped after a refresh.",
            "player_name": "Jayesh",
            "platform": "web",
            "source": "arena",
        },
    )
    assert arena.status_code == 201
    assert arena.json()["source"] == "arena"

    game = client.post(
        "/api/feedback",
        json={
            "kind": "feature",
            "message": "Add a shot clock to Fast Hoops.",
            "player_name": "Riley",
            "platform": "web",
            "source": "game",
        },
    )
    assert game.status_code == 201
    assert game.json()["source"] == "game"

    listed = client.get("/api/feedback")
    assert listed.status_code == 200
    sources = {item["id"]: item["source"] for item in listed.json()}
    assert sources[arena.json()["id"]] == "arena"
    assert sources[game.json()["id"]] == "game"


def test_rejects_unknown_feedback_source(client: TestClient) -> None:
    response = client.post(
        "/api/feedback",
        json={
            "kind": "bug",
            "message": "Unknown source should be rejected.",
            "player_name": "Jayesh",
            "platform": "web",
            "source": "lobby",
        },
    )
    assert response.status_code == 422


def test_close_rejects_implementation_longer_than_five_sentences(client: TestClient, reviewer) -> None:
    client.headers["X-Feedback-Session"] = str(uuid4())
    created = client.post(
        "/api/feedback",
        json={
            "kind": "feature",
            "message": "Store how the feedback was addressed.",
            "player_name": "Jayesh",
            "platform": "web",
        },
    )
    feedback_id = created.json()["id"]
    rejected = client.post(
        f"/api/feedback/{feedback_id}/close",
        headers=reviewer,
        json={
            "status": "closed",
            "pr_details": "PR 12",
            "implementation": "One. Two. Three. Four. Five. Six.",
        },
    )
    assert rejected.status_code == 422
    listed = client.get("/api/feedback")
    assert listed.json()[0]["status"] == "open"
    assert listed.json()[0]["implementation"] is None

    accepted = client.post(
        f"/api/feedback/{feedback_id}/close",
        headers=reviewer,
        json={
            "status": "closed",
            "pr_details": "PR 12",
            "implementation": "The close endpoint now stores a short implementation summary.",
        },
    )
    assert accepted.status_code == 200
    assert accepted.json()["implementation"] == "The close endpoint now stores a short implementation summary."


def test_rejects_empty_feedback(client: TestClient) -> None:
    response = client.post(
        "/api/feedback",
        json={
            "kind": "bug",
            "message": "   ",
            "player_name": "Jayesh",
            "platform": "android",
        },
    )
    assert response.status_code == 422


def test_missing_score(client: TestClient) -> None:
    response = client.get("/api/scores/999")
    assert response.status_code == 404
    assert response.json()["detail"] == "Score not found"


def test_login_restores_returning_player(client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    from app import auth

    monkeypatch.setattr(
        auth,
        "verify_google",
        lambda _token: {"provider_user_id": "google-1", "display_name": "Jayesh"},
    )

    first = client.post("/api/auth/login", json={"provider": "google", "id_token": "token-1"})
    assert first.status_code == 200
    token = first.json()["token"]
    nickname = first.json()["player"]["display_name"]
    assert nickname != "Jayesh"
    assert nickname.startswith("Player-")
    assert len(nickname) == len("Player-XXXX")
    assert first.json()["player"]["games_played"] == 0

    saved = client.post(
        "/api/scores",
        headers={"Authorization": f"Bearer {token}"},
        json={
            "player_name": "Jayesh",
            "score": 8,
            "platform": "web",
            "shots_made": 8,
            "shots_taken": 10,
        },
    )
    assert saved.status_code == 201

    restored = single_connection_request(client, monkeypatch, "/api/me", {"Authorization": f"Bearer {token}"})
    assert restored.status_code == 200
    assert restored.json()["display_name"] == nickname
    assert restored.json()["best_score"] == 8
    assert restored.json()["games_played"] == 1

    again = client.post("/api/auth/login", json={"provider": "google", "id_token": "token-2"})
    assert again.status_code == 200
    assert again.json()["player"]["display_name"] == nickname
    assert again.json()["player"]["best_score"] == 8
    assert again.json()["player"]["games_played"] == 1


def test_me_requires_sign_in(client: TestClient) -> None:
    response = client.get("/api/me")
    assert response.status_code == 401


def test_google_login_without_setup_is_unavailable(client: TestClient) -> None:
    response = client.post("/api/auth/login", json={"provider": "google", "id_token": "token"})
    assert response.status_code == 503
    assert response.json()["detail"] == "Google sign-in is not set up yet."


GUEST_HEADERS = {"X-Guest-Id": "guest-preview-1"}


def test_guest_wallet_starts_at_zero(client: TestClient) -> None:
    response = client.get("/api/wallet", headers=GUEST_HEADERS)
    assert response.status_code == 200
    body = response.json()
    assert body["currency"] == "AC"
    assert body["currency_name"] == "Arena Currency"
    assert body["balance"] == 0
    assert body["badges"][0]["id"] == "three_in_a_row"
    assert body["badges"][0]["earned"] is False


def test_wallet_requires_identity(client: TestClient) -> None:
    response = client.get("/api/wallet")
    assert response.status_code == 401


def post_shot(client: TestClient, event_id: str, made: bool, finished: bool = False, headers: dict[str, str] = GUEST_HEADERS):
    return client.post(
        "/api/wallet/shot",
        headers=headers,
        json={"event_id": event_id, "made": made, "session_finished": finished},
    )


@pytest.mark.parametrize("account", [False, True], ids=["guest", "account"])
def test_concurrent_first_wallet_requests(client: TestClient, monkeypatch: pytest.MonkeyPatch, account: bool) -> None:
    from concurrent.futures import ThreadPoolExecutor
    from threading import Event

    from psycopg import Connection

    from app import auth

    headers = GUEST_HEADERS
    if account:
        monkeypatch.setattr(
            auth,
            "verify_google",
            lambda _: {"provider_user_id": "new-player", "display_name": "Sam"},
        )
        login = client.post("/api/auth/login", json={"provider": "google", "id_token": "wallet-test"})
        assert login.status_code == 200
        headers = {"Authorization": "Bearer " + login.json()["token"]}

    # Pause /play after its initial lookup misses. Let the wallet read create
    # the row and commit some progress before /play attempts its own insert.
    waiting, resume = Event(), Event()
    execute = Connection.execute

    def delay_first_insert(connection, query, *args, **kwargs):
        if not waiting.is_set() and str(query).lstrip().startswith("INSERT INTO wallets "):
            waiting.set()
            assert resume.wait(timeout=10)
        return execute(connection, query, *args, **kwargs)

    monkeypatch.setattr(Connection, "execute", delay_first_insert)
    with ThreadPoolExecutor(max_workers=1) as pool:
        play = pool.submit(client.post, "/api/wallet/play", headers=headers)
        try:
            assert waiting.wait(timeout=10)
            assert client.get("/api/wallet", headers=headers).status_code == 200
            assert post_shot(client, "first-shot", True, headers=headers).status_code == 200
            with db.get_connection() as connection:
                wallet = connection.execute(
                    "UPDATE wallets SET balance = 23, player_name = 'Sam' RETURNING id"
                ).fetchone()
        finally:
            resume.set()
        response = play.result()
    assert response.status_code == 200
    assert response.json()["balance"] == 23
    with db.get_connection() as connection:
        assert connection.execute("SELECT id, balance, player_name FROM wallets").fetchall() == [
            {"id": wallet["id"], "balance": 23, "player_name": "Sam"}
        ]
        progress = connection.execute(
            "SELECT wallet_id, shots_made FROM daily_challenge_progress WHERE shots_made > 0"
        ).fetchall()
        assert progress == [{"wallet_id": wallet["id"], "shots_made": 1}]


def set_today_challenge(challenge_id: str) -> None:
    with db.get_connection() as connection:
        connection.execute("UPDATE daily_challenge_progress SET challenge_id = %s", (challenge_id,))
        # Keep the extra quests from changing the balance checks in these tests.
        connection.execute("DELETE FROM daily_extra_challenge_sets")
        connection.execute(
            """
            INSERT INTO daily_extra_challenge_sets (wallet_id, day, challenge_id, position)
            SELECT wallet_id, day, extra.challenge_id, extra.position
            FROM daily_challenge_progress
            CROSS JOIN (VALUES ('shoot_15', 0), ('make_5', 1), ('games_1', 2)) AS extra(challenge_id, position)
            """
        )
        # Mark the extra quests as already claimed so earlier balance assertions stay about the main quest.
        connection.execute(
            """
            INSERT INTO daily_extra_challenge_claims (wallet_id, day, challenge_id, awarded_ac)
            SELECT wallet_id, day, challenge_id, 0 FROM daily_extra_challenge_sets
            ON CONFLICT DO NOTHING
            """
        )
        connection.commit()


def test_today_offers_four_challenges(client: TestClient) -> None:
    body = client.get("/api/wallet", headers=GUEST_HEADERS).json()
    challenges = body["challenges"]
    assert len(challenges) == 4
    assert challenges[0]["id"] == body["challenge"]["id"]
    assert len({challenge["id"] for challenge in challenges}) == 4
    extra_ids = {challenge["id"] for challenge in challenges[1:]}
    assert extra_ids <= {"shoot_10", "make_5", "streak_2", "games_1", "shoot_15"}


def test_badges_are_no_longer_awarded(client: TestClient) -> None:
    client.post("/api/wallet/play", headers=GUEST_HEADERS)
    client.post("/api/wallet/streak", headers=GUEST_HEADERS, json={"streak": 4})
    client.post(
        "/api/scores",
        headers=GUEST_HEADERS,
        json={"player_name": "Jayesh", "score": 10, "platform": "web", "shots_made": 10, "shots_taken": 10, "max_streak": 10},
    )
    wallet = client.get("/api/wallet", headers=GUEST_HEADERS)
    assert wallet.json()["balance"] == 0
    assert wallet.json()["challenge"] is not None


def test_shoot_20_challenge_counts_across_games_and_awards_once(client: TestClient) -> None:
    client.get("/api/wallet", headers=GUEST_HEADERS)
    set_today_challenge("shoot_20")
    for index in range(10):
        response = post_shot(client, f"game-one-shot-{index}", made=index % 2 == 0, finished=index == 9)
        assert response.status_code == 200
    body = client.get("/api/wallet", headers=GUEST_HEADERS).json()
    assert body["challenge"]["id"] == "shoot_20"
    assert body["challenge"]["progress"] == 10
    assert body["balance"] == 0

    # Retrying an already recorded shot does not count it twice.
    assert post_shot(client, "game-one-shot-3", made=False).json()["challenge"]["progress"] == 10

    for index in range(9):
        post_shot(client, f"game-two-shot-{index}", made=False)
    done = post_shot(client, "game-two-shot-9", made=False, finished=True).json()
    assert done["challenge"]["progress"] == 20
    assert done["challenge"]["claimed"] is True
    assert done["newly_completed"][0]["id"] == "shoot_20"
    assert done["balance"] == 20

    again = post_shot(client, "game-three-shot-0", made=True).json()
    assert again["balance"] == 20
    assert again["newly_completed"] == []
    stored = client.get("/api/wallet", headers=GUEST_HEADERS).json()
    assert stored["balance"] == 20
    assert stored["challenge"]["claimed"] is True


def test_streak_challenge_tracks_best_streak(client: TestClient) -> None:
    client.get("/api/wallet", headers=GUEST_HEADERS)
    set_today_challenge("streak_4")
    for index, made in enumerate([True, True, False, True, True, True]):
        body = post_shot(client, f"streak-shot-{index}", made=made).json()
    assert body["challenge"]["progress"] == 3
    done = post_shot(client, "streak-shot-final", made=True).json()
    assert done["balance"] == 20
    assert done["challenge"]["claimed"] is True


def test_extra_challenges_award_once(client: TestClient) -> None:
    client.get("/api/wallet", headers=GUEST_HEADERS)
    set_today_challenge("shoot_20")
    with db.get_connection() as connection:
        connection.execute("DELETE FROM daily_extra_challenge_claims")
        connection.commit()
    for index in range(10):
        body = post_shot(client, f"extra-shot-{index}", made=index % 2 == 0, finished=index == 9).json()
    extras = {challenge["id"]: challenge for challenge in body["challenges"][1:]}
    assert extras["make_5"]["claimed"] is True
    assert extras["games_1"]["claimed"] is True
    assert extras["shoot_15"]["claimed"] is False
    assert body["challenge"]["claimed"] is False
    assert body["balance"] == 20
    again = client.get("/api/wallet", headers=GUEST_HEADERS).json()
    assert again["balance"] == 20
    assert again["newly_completed"] == []


def test_challenge_shot_requires_identity(client: TestClient) -> None:
    response = client.post("/api/wallet/shot", json={"event_id": "no-identity-1", "made": True})
    assert response.status_code == 401


# Feedback #267: a shot left unsent on a shared browser must not count for the next player.
def test_challenge_shot_rejects_another_players_scope(client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    from app import auth

    def sign_in(name: str) -> tuple[dict[str, str], str]:
        monkeypatch.setattr(auth, "verify_google", lambda _token: {"provider_user_id": name, "display_name": name})
        body = client.post("/api/auth/login", json={"provider": "google", "id_token": name}).json()
        client.cookies.clear()
        return {"Authorization": f"Bearer {body['token']}"}, body["player"]["progress_scope"]

    first, first_scope = sign_in("shot-first")
    second, second_scope = sign_in("shot-second")
    guest, guest_scope = GUEST_HEADERS, "guest:" + GUEST_HEADERS["X-Guest-Id"]

    def send(headers: dict[str, str], scope: str):
        return client.post("/api/wallet/shot", headers=headers, json={
            "event_id": "scoped-shot-1", "made": True, "session_finished": False, "expected_scope": scope,
        })

    def recorded() -> list[int]:
        with db.get_connection() as connection:
            rows = connection.execute("SELECT wallet_id FROM daily_challenge_events").fetchall()
        return [row["wallet_id"] for row in rows]

    for headers, scope in ((second, first_scope), (guest, first_scope), (first, guest_scope)):
        refused = send(headers, scope)
        assert refused.status_code == 409
        assert refused.json()["detail"] == "The active wallet has changed."
    assert recorded() == []
    for headers, scope in ((first, first_scope), (second, second_scope), (guest, guest_scope)):
        assert send(headers, scope).status_code == 200
    assert len(recorded()) == len(set(recorded())) == 3


def test_signed_in_wallet_is_separate_from_guest(client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    from app import auth

    monkeypatch.setattr(
        auth,
        "verify_google",
        lambda _token: {"provider_user_id": "google-wallet", "display_name": "Jayesh"},
    )
    guest = client.get("/api/wallet", headers=GUEST_HEADERS)
    assert guest.json()["balance"] == 0
    client.post("/api/wallet/streak", headers=GUEST_HEADERS, json={"streak": 3})

    login = client.post("/api/auth/login", json={"provider": "google", "id_token": "token-wallet"})
    token = login.json()["token"]
    signed = single_connection_request(client, monkeypatch, "/api/wallet", {"Authorization": f"Bearer {token}"})
    assert signed.status_code == 200
    assert signed.json()["balance"] == 0
    assert signed.json()["currency"] == "AC"


def test_arena_feedback_does_not_award_ac(client: TestClient) -> None:
    created = client.post(
        "/api/feedback",
        headers=GUEST_HEADERS,
        json={
            "kind": "feature",
            "message": "Show Arena Currency on the home screen.",
            "player_name": "Jayesh",
            "platform": "web",
            "source": "arena",
        },
    )
    assert created.status_code == 201
    wallet = client.get("/api/wallet", headers=GUEST_HEADERS)
    assert wallet.json()["balance"] == 0


def test_galaxy_challenges_are_separate_and_award_once(client: TestClient) -> None:
    headers = {"X-Guest-Id": "galaxy-pilot-0001"}
    start = client.get("/api/wallet/galaxy", headers=headers)
    assert start.status_code == 200
    assert [item["id"] for item in start.json()["challenges"]] == [
        "galaxy_kills_40",
        "galaxy_game_1",
        "galaxy_boss_1",
        "galaxy_score_5000",
    ]
    report = {"event_id": "galaxy-event-1", "kills": 45, "bosses": 1, "game_finished": True, "game_score": 6200}
    first = client.post("/api/wallet/galaxy", json=report, headers=headers).json()
    assert first["balance"] == 50
    assert len(first["newly_completed"]) == 4
    again = client.post("/api/wallet/galaxy", json=report, headers=headers).json()
    assert again["balance"] == 50
    assert again["newly_completed"] == []
    bullseye = client.get("/api/wallet/bullseye", headers=headers).json()
    assert all(item["progress"] == 0 for item in bullseye["challenges"])


def test_turbo_challenges_are_separate_and_award_once(client: TestClient) -> None:
    headers = {"X-Guest-Id": "turbo-driver-0001"}
    start = client.get("/api/wallet/turbo", headers=headers)
    assert start.status_code == 200
    assert [item["id"] for item in start.json()["challenges"]] == [
        "turbo_distance_5000",
        "turbo_game_1",
        "turbo_near_15",
        "turbo_score_5000",
    ]
    report = {"event_id": "turbo-event-1", "distance": 5200, "near_misses": 16, "game_finished": True, "game_score": 6400}
    first = client.post("/api/wallet/turbo", json=report, headers=headers).json()
    assert len(first["newly_completed"]) == 4
    assert first["balance"] == start.json()["balance"] + 50
    again = client.post("/api/wallet/turbo", json=report, headers=headers).json()
    assert again["balance"] == first["balance"]
    assert again["newly_completed"] == []
    galaxy = client.get("/api/wallet/galaxy", headers=headers).json()
    assert all(item["id"].startswith("galaxy_") for item in galaxy["challenges"])
    assert not any(item["completed"] for item in galaxy["challenges"] if "completed" in item)


def test_feedback_triage(client: TestClient) -> None:
    client.headers["X-Feedback-Session"] = str(uuid4())
    payload = {"message": "Test layout", "source": "arena", "platform": "web"}
    for kind, priority in zip(
        ["ui", "gameplay", "performance", "accessibility"], ["P0", "P1", "P2", "P3"]
    ):
        response = client.post("/api/feedback", json={**payload, "kind": kind, "priority": priority})
        assert response.status_code == 201
        assert response.json()["priority"] == priority
    assert [item["priority"] for item in client.get("/api/feedback").json()] == ["P0", "P1", "P2", "P3"]
    for invalid in [{"kind": "unknown"}, {"kind": "bug", "priority": "P4"}]:
        assert client.post("/api/feedback", json={**payload, **invalid}).status_code == 422


@pytest.fixture()
def reviewer(monkeypatch):
    monkeypatch.setenv("FEEDBACK_REVIEW_TOKEN", "reviewer-test")
    return {"X-Feedback-Review-Token": "reviewer-test"}


def test_feedback_guest_isolation(client, reviewer, monkeypatch):
    client.headers["X-Feedback-Session"] = str(uuid4())
    url = "/api/feedback/private"
    payload = {"kind": "security", "message": "Private note", "platform": "web", "player_name": "Sam"}
    saved = client.post(url, json=payload)
    assert saved.status_code == 201
    assert "set-cookie" not in saved.headers
    path = f"/api/feedback/{saved.json()['id']}"
    patch = {"priority": "P1", "status": "in_progress"}
    resolution = {"status": "fixed", "pr_details": "PR 42", "implementation": "Added validation."}
    for bad in [{}, {"X-Feedback-Review-Token": "wrong"}]:
        assert client.get(url, headers=bad).status_code == 403
        assert client.post(path + "/triage", headers=bad, json=patch).status_code == 403
        assert client.post(path + "/close", headers=bad, json=resolution).status_code == 403
    assert client.post(path + "/triage", headers=reviewer, json=patch).json()["priority"] == "P1"
    assert client.post(path + "/close", headers=reviewer, json=resolution).status_code == 200
    mine = client.get("/api/feedback/mine")
    assert "no-store" in mine.headers["cache-control"]
    # The reviewer token names no person, so the fixer stays empty; in_progress_at is stamped.
    [mine_row] = mine.json()
    assert mine_row["in_progress_at"] is not None
    assert mine_row == {**saved.json(), **patch, **resolution, "in_progress_at": mine_row["in_progress_at"]}
    del client.headers["X-Feedback-Session"]
    for route in ["/api/feedback", "/api/feedback/mine"]:
        assert client.get(route, headers={"X-Guest-Id": "Sam"}).json() == []
    client.headers["X-Feedback-Session"] = str(uuid4())
    other = client.post("/api/feedback", json={**payload, "kind": "ui"}).json()
    assert client.get("/api/feedback").json() == [other]
    reviewed = client.get(url, headers=reviewer)
    assert "no-store" in reviewed.headers["cache-control"]
    assert reviewed.json() == [other, *mine.json()]
    monkeypatch.delenv("FEEDBACK_REVIEW_TOKEN")
    assert client.get(url, headers=reviewer).status_code == 403


def test_feedback_account_isolation(client, monkeypatch):
    from app import auth
    monkeypatch.setattr(auth, "verify_google", lambda token: {
        "provider_user_id": token, "display_name": "Sam",
    })

    def login(identity):
        client.cookies.clear()
        result = client.post("/api/auth/login", json={"provider": "google", "id_token": identity})
        return {"Authorization": "Bearer " + result.json()["token"]}

    first = login("token-one")
    saved = client.post("/api/feedback", headers=first, json={
        "kind": "feature", "message": "My suggestion", "platform": "web", "player_name": "Sam",
    })
    assert saved.status_code == 201
    assert client.get("/api/feedback/mine", headers=login("token-two")).json() == []
    assert client.get("/api/feedback/mine", headers=login("token-one")).json() == [saved.json()]


def test_version(client, reviewer, monkeypatch):
    from tools import feedback

    response = client.get("/api/version")
    assert response.status_code == 200
    assert response.headers["cache-control"] == "no-store"
    assert response.json()["protocol"] == 1
    assert "FEEDBACK_REVIEW_TOKEN" not in response.text
    path = "/api/version/upstream"
    assert client.get(path).status_code == 403
    monkeypatch.setitem(feedback.BUILD, "revision", "a" * 40)
    monkeypatch.setitem(feedback.BUILD, "dirty", False)

    def github(url, headers, timeout):
        assert "X-Feedback-Review-Token" not in headers
        return feedback.httpx.Response(200, text="a" * 40, request=feedback.httpx.Request("GET", url))

    monkeypatch.setattr(feedback.httpx, "get", github)
    assert client.get(path, headers=reviewer).json()["matches"] is True
    monkeypatch.setitem(feedback.BUILD, "dirty", True)
    assert client.get(path, headers=reviewer).json()["matches"] is False


def test_api_browser_policy(client):
    from app.api_security import DEV_MODE
    if not DEV_MODE:
        for path in ("/docs", "/openapi.json", "/redoc"):
            assert client.get(path).status_code == 404
        preflight = client.options("/api/me/name", headers={
            "Origin": "http://localhost:8081", "Access-Control-Request-Method": "POST",
        })
        assert "access-control-allow-origin" not in preflight.headers
    for origin in ["https://other.example", "null", "https://testserver.other.example"]:
        result = client.post("/api/feedback/private", headers={"Origin": origin}, json={})
        assert result.status_code == 403
        assert "no-store" in result.headers["cache-control"]
    assert client.post("/api/auth/logout", headers={"Sec-Fetch-Site": "cross-site"}).status_code == 403
    response = client.get("/api/me")
    assert response.status_code == 401
    assert "no-store" in response.headers["cache-control"]
    assert response.headers["x-content-type-options"] == "nosniff"
    assert "frame-ancestors 'none'" in response.headers["content-security-policy"]


def test_browser_cookie_login_and_guest_feedback(client, monkeypatch):
    from app import auth
    monkeypatch.setattr(auth, "verify_google", lambda token: {
        "provider_user_id": token, "display_name": "Sam",
    })
    origin = {"Origin": "https://testserver"}
    login = client.post("/api/auth/login", headers=origin, json={"provider": "google", "id_token": "browser"})
    assert login.json()["token"] == "cookie-session"
    assert "httponly" in login.headers["set-cookie"].lower()
    assert single_connection_request(client, monkeypatch, "/api/me").status_code == 200
    assert single_connection_request(client, monkeypatch, "/api/wallet").status_code == 200
    assert client.post("/api/auth/logout").status_code == 403
    assert client.post("/api/auth/logout", headers=origin).status_code == 200
    guest = {"Origin": "http://localhost:8000", "X-Feedback-Session": str(uuid4())}
    url = "http://localhost:8000/api/feedback"
    saved = client.post(url + "/private", headers=guest, json={
        "kind": "security", "message": "Guest test", "platform": "web", "source": "arena",
    })
    assert saved.status_code == 201
    assert client.get(url + "/mine", headers=guest).json() == [saved.json()]
    assert client.get(url + "/mine").json() == []
    assert client.get(url + "/private", headers=guest).status_code == 403


def test_login_throttle(client):
    from app.api_security import limit_login
    from starlette.requests import Request

    request = Request({"type": "http", "client": ("testclient", 50000)})
    for _ in range(30):
        limit_login(request)
    result = client.post("/api/auth/login", json={"provider": "google", "id_token": "test"})
    assert result.status_code == 429
    assert result.headers["retry-after"] == "60"
    with db.get_connection() as connection:
        connection.execute("TRUNCATE login_limits")


def test_feedback_read_only_access(client, reviewer, monkeypatch):
    token = "reader-test-" * 4
    reader = {"X-Feedback-Read-Token": token}
    url = "/api/feedback/private"
    monkeypatch.setenv("FEEDBACK_READ_TOKEN", token)
    for name in ("Sam", "Lee"):
        client.headers["X-Feedback-Session"] = str(uuid4())
        payload = {"kind": "bug", "message": "Private note", "platform": "web", "player_name": name}
        assert client.post(url, json=payload).status_code == 201
    response = client.get(url, headers=reader)
    assert response.status_code == 200
    assert "no-store" in response.headers["cache-control"]
    assert len(response.json()) == 2
    assert response.json() == client.get(url, headers=reviewer).json()
    path = f"/api/feedback/{response.json()[0]['id']}"
    for headers in [reader, {"X-Feedback-Review-Token": token}]:
        assert client.get("/api/version/upstream", headers=headers).status_code == 403
        assert client.post(path + "/triage", headers=headers, json={"priority": "P1"}).status_code == 403
        resolution = {"status": "fixed", "pr_details": "PR 42", "implementation": "Added validation."}
        assert client.post(path + "/close", headers=headers, json=resolution).status_code == 403
    monkeypatch.delenv("FEEDBACK_REVIEW_TOKEN")
    assert client.get(url, headers=reader).status_code == 200
    monkeypatch.delenv("FEEDBACK_READ_TOKEN")
    assert client.get(url, headers=reader).status_code == 403


def test_leaderboard_keeps_best_attempt_before_limit_and_preserves_history(client: TestClient) -> None:
    """The limit belongs to distinct ranked players, not raw attempts."""
    ids = []
    for name, score in [("GuestOne", 60), ("GuestOne", 55), ("GuestTwo", 52), ("GuestThree", 40)]:
        saved = client.post("/api/scores", json={"game": "arrow_legends", "player_name": name, "score": score, "platform": "web"})
        assert saved.status_code == 201, saved.text
        ids.append(saved.json()["id"])
    board = client.get("/api/leaderboard?game=arrow_legends&limit=2")
    assert board.status_code == 200
    assert [(row["rank"], row["player_name"], row["score"]) for row in board.json()] == [
        (1, "GuestOne", 60), (2, "GuestTwo", 52),
    ]
    assert client.get("/api/stats?game=arrow_legends").json() == {
        "games_played": 4, "best_score": 60, "average_score": 51.8,
    }
    assert [client.get(f"/api/scores/{score_id}").json()["id"] for score_id in ids] == ids


def test_leaderboard_ranks_accounts_by_id_and_does_not_merge_guest_names(client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    """An account's identity survives a rename; guest names cannot suppress a real account."""
    from app import auth

    monkeypatch.setattr(auth, "verify_google", lambda token: {"provider_user_id": token, "display_name": "Private Name"})
    login = client.post("/api/auth/login", json={"provider": "google", "id_token": "qe-board-account-one"})
    assert login.status_code == 200, login.text
    account = {"Authorization": "Bearer " + login.json()["token"]}
    first_name = client.post("/api/account/gamer-id", headers=account, json={"gamer_id": "SolarFox"})
    assert first_name.status_code == 200, first_name.text

    def save(name, score, headers=None):
        response = client.post("/api/scores", headers=headers, json={"game": "arrow_legends", "player_name": name, "score": score, "platform": "web"})
        assert response.status_code == 201, response.text
        return response.json()

    best = save("Ignored", 66, account)
    renamed = client.post("/api/account/gamer-id", headers=account, json={"gamer_id": "NeonLynx"})
    assert renamed.status_code == 200, renamed.text
    save("Ignored", 63, account)
    client.cookies.clear()
    # A distinct anonymous user can pick the same display name. Keep the signed-in
    # account's score separate rather than letting the guest suppress it.
    save("NeonLynx", 70)
    save("NeonLynx", 59)
    login = client.post("/api/auth/login", json={"provider": "google", "id_token": "qe-board-account-two"})
    assert login.status_code == 200, login.text
    other = {"Authorization": "Bearer " + login.json()["token"]}
    chosen = client.post("/api/account/gamer-id", headers=other, json={"gamer_id": "SolarOtter"})
    assert chosen.status_code == 200, chosen.text
    save("Ignored", 64, other)
    board = client.get("/api/leaderboard?game=arrow_legends")
    assert board.status_code == 200
    assert [(row["rank"], row["player_name"], row["score"]) for row in board.json()] == [
        (1, "NeonLynx", 70), (2, "NeonLynx", 66), (3, "SolarOtter", 64),
    ]
    assert all("user_id" not in row and "guest_id" not in row for row in board.json())
    assert client.get(f"/api/scores/{best['id']}").json()["player_name"] == "NeonLynx"


def test_cricket_leaderboard_best_row_metadata_and_deterministic_ties(client: TestClient) -> None:
    """Keep overs/result from the actual winning attempt and sort tied scores consistently."""
    records = []
    for name, score, overs, result in [
        ("CricketerOne", 40, 2, "won"),
        ("CricketerOne", 40, 4, "lost"),
        ("CricketerTwo", 40, 6, "tied"),
        ("CricketerOne", 30, 6, "lost"),
    ]:
        saved = client.post("/api/cricket/scores", json={"player_name": name, "score": score, "platform": "web", "overs": overs, "result": result})
        assert saved.status_code == 201, saved.text
        records.append(saved.json()["id"])
    # Exercise the exact same timestamp edge case in the disposable database.
    with db.get_connection() as connection:
        connection.execute("UPDATE scores SET created_at = TIMESTAMPTZ '2026-01-01 00:00:00+00' WHERE id = ANY(%s)", (records,))
        connection.commit()
    board = client.get("/api/cricket/leaderboard?limit=2")
    assert board.status_code == 200
    assert [(row["rank"], row["player_name"], row["score"], row["overs"], row["result"]) for row in board.json()] == [
        (1, "CricketerOne", 40, 2, "won"), (2, "CricketerTwo", 40, 6, "tied"),
    ]
    generic = client.get("/api/leaderboard?game=cricket&limit=2")
    assert generic.status_code == 200
    assert [(row["rank"], row["player_name"], row["score"]) for row in generic.json()] == [
        (1, "CricketerOne", 40), (2, "CricketerTwo", 40),
    ]
    assert client.get("/api/leaderboard?game=arrow_legends").json() == []
    assert client.get("/api/stats?game=cricket").json()["games_played"] == 4


def single_connection_request(client, monkeypatch, path, headers=None):
    """Count actual driver connections, not the number of helper invocations."""
    connect = db.psycopg.connect
    opened = []

    def counted_connect(*args, **kwargs):
        connection = connect(*args, **kwargs)
        opened.append(connection)
        return connection

    with monkeypatch.context() as patch:
        patch.setattr(db.psycopg, "connect", counted_connect)
        response = client.get(path, headers=headers)
    assert len(opened) == 1, f"{path} opened {len(opened)} database connections"
    assert all(connection.closed for connection in opened), "A request left a DB connection open"
    return response
