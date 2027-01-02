"""Gamer ID onboarding, availability, monthly edit limit and privacy."""
from concurrent.futures import ThreadPoolExecutor

import pytest
from fastapi.testclient import TestClient

from app import auth, db, gamer_id
from app.main import app

pytestmark = pytest.mark.reuse_schema

EMAIL = "real.person@example.com"


@pytest.fixture()
def client(disposable_database, api_database, monkeypatch: pytest.MonkeyPatch) -> TestClient:
    monkeypatch.setattr(
        auth,
        "verify_google",
        lambda token: {
            "provider_user_id": token,
            "display_name": "Jordan Realname",
            "email": EMAIL,
            "email_verified": True,
        },
    )
    with api_database() as connection:
        connection.execute(
            "TRUNCATE login_limits, scores, score_posts, wallets, wallet_badges, sessions, "
            "user_identities, users RESTART IDENTITY CASCADE"
        )
    with TestClient(app) as test_client:
        yield test_client


def sign_in(client: TestClient, subject: str) -> tuple[dict[str, str], dict]:
    client.cookies.clear()
    response = client.post("/api/auth/login", json={"provider": "google", "id_token": subject})
    assert response.status_code == 200, response.text
    body = response.json()
    return {"Authorization": "Bearer " + body["token"]}, body["player"]


def choose(client: TestClient, headers: dict[str, str], value: str):
    return client.post("/api/account/gamer-id", headers=headers, json={"gamer_id": value})


def query(sql: str, *params) -> list:
    with db.get_connection() as connection:
        return connection.execute(sql, params).fetchall()


def test_first_sign_in_asks_for_a_gamer_id_and_keeps_name_and_email_private(client: TestClient) -> None:
    headers, player = sign_in(client, "one")
    assert player["needs_gamer_id"] is True
    assert player["gamer_id"] is None
    assert player["gamer_id_changes_remaining"] == 5
    assert player["gamer_id_next_change_at"] is None
    assert "Jordan" not in str(player) and EMAIL not in str(player)
    assert query("SELECT oauth_name FROM users")[0]["oauth_name"] == "Jordan Realname"
    assert query("SELECT email FROM user_identities")[0]["email"] == EMAIL


@pytest.mark.parametrize("method,path", [
    ("get", "/api/account/gamer-id/suggestions"),
    ("get", "/api/account/gamer-id/check?gamer_id=SolarFox"),
    ("post", "/api/account/gamer-id"),
])
def test_endpoints_need_a_session(client: TestClient, method: str, path: str) -> None:
    kwargs = {"json": {"gamer_id": "SolarFox"}} if method == "post" else {}
    assert getattr(client, method)(path, **kwargs).status_code == 401


def test_suggestions_are_neutral_available_and_private(client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    headers, _ = sign_in(client, "one")
    response = client.get("/api/account/gamer-id/suggestions?count=6", headers=headers)
    assert response.headers["cache-control"] == "private, no-store"
    names = response.json()["suggestions"]
    assert len(names) == len({name.lower() for name in names}) == 6
    for name in names:
        assert gamer_id.problem(name) == ""
        assert any(name.startswith(word) for word in gamer_id.ADJECTIVES)
    for bad in ("0", "7"):
        assert client.get("/api/account/gamer-id/suggestions?count=" + bad, headers=headers).status_code == 422

    # With one possible pair and that pair taken, suggestions add digits instead of colliding.
    monkeypatch.setattr(gamer_id, "ADJECTIVES", ("Solar",))
    monkeypatch.setattr(gamer_id, "NOUNS", ("Fox",))
    assert choose(client, headers, "solarfox").status_code == 200
    other, _ = sign_in(client, "two")
    offered = client.get("/api/account/gamer-id/suggestions", headers=other).json()["suggestions"]
    assert len(offered) == 4
    assert all(name.startswith("SolarFox") and name != "SolarFox" for name in offered)


def test_every_generated_word_pair_is_allowed() -> None:
    for adjective in gamer_id.ADJECTIVES:
        for noun in gamer_id.NOUNS:
            assert gamer_id.problem(adjective + noun) == ""
            assert gamer_id.problem(adjective + noun + "999") == ""


@pytest.mark.parametrize("value", [
    "ab", "a" * 21, "_Solar", "Solar_", "-Fox", "Solar__Fox", "Solar-_Fox", "Solar Fox", "Sol@r", "Zo\u00eb",
    "admin", "Guest", "game_arena", "Player-1A2B", "sh1t_happens", "xxFUCKxx", "Big_Ass", "CoolAss",
])
def test_invalid_reserved_and_offensive_ids_are_refused(client: TestClient, value: str) -> None:
    headers, _ = sign_in(client, "one")
    check = client.get("/api/account/gamer-id/check", headers=headers, params={"gamer_id": value}).json()
    assert check["valid"] is False and check["available"] is False and check["reason"]
    assert choose(client, headers, value).status_code == 422
    assert query("SELECT gamer_id FROM users")[0]["gamer_id"] is None


@pytest.mark.parametrize("value", ["Sol", "a" * 20, "Solar_Fox-7", "7Comets", "Sussex", "GrapeKite", "Classic"])
def test_ordinary_ids_are_allowed(value: str) -> None:
    assert gamer_id.problem(value) == ""


def test_taken_is_case_insensitive_and_reveals_nothing_else(client: TestClient) -> None:
    first, _ = sign_in(client, "one")
    assert choose(client, first, "SolarFox").status_code == 200
    second, _ = sign_in(client, "two")
    check = client.get("/api/account/gamer-id/check?gamer_id=solarfox", headers=second)
    assert check.json() == {
        "gamer_id": "solarfox", "valid": True, "available": False, "reason": "That Gamer ID is already taken",
    }
    taken = choose(client, second, "SOLARFOX")
    assert taken.status_code == 409
    assert taken.json() == {"detail": "That Gamer ID is already taken"}
    # The owner sees their own ID as available.
    assert client.get("/api/account/gamer-id/check?gamer_id=SolarFox", headers=first).json()["available"] is True
    # Another player's not-yet-confirmed public name is protected too.
    third, player = sign_in(client, "three")
    client.post("/api/me/name", headers=third, json={"display_name": "CourtAce"})
    assert choose(client, second, "courtace").status_code == 409
    assert choose(client, third, "CourtAce").status_code == 200
    # An older rename route cannot copy a chosen Gamer ID.
    assert client.post("/api/me/name", headers=second, json={"display_name": "solarfox"}).status_code == 409


def test_racing_claims_give_one_winner_and_a_clean_409(client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    first, _ = sign_in(client, "one")
    second, _ = sign_in(client, "two")
    # Skip the friendly pre-check so the database index alone decides the race.
    monkeypatch.setattr(gamer_id, "is_taken", lambda *_: False)
    with ThreadPoolExecutor(2) as pool:
        results = list(pool.map(lambda pair: choose(client, *pair), [(first, "TurboOtter"), (second, "turbootter")]))
    assert sorted(result.status_code for result in results) == [200, 409]
    assert len(query("SELECT 1 FROM users WHERE gamer_id IS NOT NULL")) == 1


def test_first_choice_is_free_and_updates_public_names(client: TestClient) -> None:
    headers, player = sign_in(client, "one")
    client.get("/api/wallet", headers=headers)
    saved_score = client.post("/api/scores", headers=headers, json={
        "player_name": "x", "score": 3, "platform": "web", "shots_made": 3, "shots_taken": 5,
    })
    assert saved_score.json()["player_name"] == player["display_name"]

    result = choose(client, headers, "NeonLynx")
    assert result.status_code == 200
    assert result.headers["cache-control"] == "private, no-store"
    body = result.json()
    assert (body["changes_used"], body["changes_remaining"], body["max_changes"], body["next_available_at"]) == (0, 5, 5, None)
    assert body["player"]["display_name"] == body["player"]["gamer_id"] == "NeonLynx"
    assert body["player"]["needs_gamer_id"] is False
    assert query("SELECT 1 FROM gamer_id_changes") == []
    assert [row["player_name"] for row in client.get("/api/leaderboard").json()] == ["NeonLynx"]
    assert query("SELECT player_name FROM wallets")[0]["player_name"] == "NeonLynx"
    row = query("SELECT oauth_name, display_name FROM users")[0]
    assert (row["oauth_name"], row["display_name"]) == ("Jordan Realname", "NeonLynx")

    _, again = sign_in(client, "one")
    assert again["display_name"] == "NeonLynx" and again["needs_gamer_id"] is False


def test_five_changes_in_thirty_days_then_a_slot_returns(client: TestClient) -> None:
    headers, _ = sign_in(client, "one")
    assert choose(client, headers, "Comet0").status_code == 200
    # Saving the same ID again costs nothing.
    assert choose(client, headers, "Comet0").json()["changes_used"] == 0
    for index in range(1, 6):
        body = choose(client, headers, f"Comet{index}").json()
        assert (body["changes_used"], body["changes_remaining"]) == (index, 5 - index)
    assert body["next_available_at"]

    sixth = choose(client, headers, "Comet6")
    assert sixth.status_code == 429
    assert sixth.json()["changes_remaining"] == 0
    assert sixth.json()["next_available_at"] == body["next_available_at"]
    profile = client.get("/api/me", headers=headers).json()
    assert profile["display_name"] == "Comet5"
    assert profile["gamer_id_changes_remaining"] == 0
    assert profile["gamer_id_next_change_at"] == body["next_available_at"]
    # The old rename route shares the limit, and an unchanged save still succeeds.
    assert client.post("/api/me/name", headers=headers, json={"display_name": "Comet7"}).status_code == 429
    assert choose(client, headers, "Comet5").status_code == 200

    with db.get_connection() as connection:
        connection.execute(
            "UPDATE gamer_id_changes SET changed_at = NOW() - INTERVAL '30 days 1 minute' "
            "WHERE new_gamer_id = 'Comet1'"
        )
        connection.commit()
    assert client.get("/api/me", headers=headers).json()["gamer_id_changes_remaining"] == 1
    assert choose(client, headers, "Comet6").status_code == 200
    assert choose(client, headers, "Comet7").status_code == 429


def test_parallel_edits_cannot_pass_the_limit(client: TestClient) -> None:
    headers, _ = sign_in(client, "one")
    for index in range(5):
        assert choose(client, headers, f"Kite{index}").status_code == 200
    with ThreadPoolExecutor(4) as pool:
        codes = sorted(pool.map(lambda i: choose(client, headers, f"Wave{i}").status_code, range(4)))
    assert codes == [200, 429, 429, 429]


def test_export_includes_gamer_id_history_and_deletion_removes_it(client: TestClient) -> None:
    headers, _ = sign_in(client, "one")
    choose(client, headers, "MistyCedar")
    choose(client, headers, "MistyFinch")
    data = client.get("/api/account/data", headers=headers).json()
    assert data["account"]["oauth_name"] == "Jordan Realname"
    assert data["account"]["gamer_id"] == "MistyFinch"
    assert data["account"]["gamer_id_set_at"]
    assert data["identities"][0]["email"] == EMAIL
    [change] = data["gamer_id_changes"]
    assert (change["old_gamer_id"], change["new_gamer_id"]) == ("MistyCedar", "MistyFinch")

    assert client.post("/api/account/delete", headers=headers, json={"confirm": "DELETE"}).status_code == 200
    assert query("SELECT 1 FROM users") == [] and query("SELECT 1 FROM gamer_id_changes") == []
    other, _ = sign_in(client, "two")
    assert choose(client, other, "MistyFinch").status_code == 200
