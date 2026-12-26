"""New signed-in OAuth accounts start with a neutral nickname, not the provider's real name."""
import re

import pytest
from fastapi.testclient import TestClient

from app import auth, db
from app.main import app
from app.schemas import clean_player_name

NEUTRAL = re.compile(r"^Player-[0-9A-F]{4}$")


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


def _mock_provider(monkeypatch: pytest.MonkeyPatch, provider: str, identity: dict) -> None:
    target = {"google": "verify_google", "facebook": "verify_facebook", "apple": "verify_apple"}[provider]
    monkeypatch.setattr(auth, target, lambda _token: dict(identity))


def _login(client: TestClient, provider: str, token: str) -> dict:
    client.cookies.clear()
    body = {"provider": provider}
    if provider == "facebook":
        body["access_token"] = token
    else:
        body["id_token"] = token
    response = client.post("/api/auth/login", json=body)
    assert response.status_code == 200, response.text
    return response.json()


def _assert_neutral(name: str, *forbidden: str) -> None:
    assert NEUTRAL.fullmatch(name), name
    assert clean_player_name(name) == name
    assert len(name) <= 24
    lowered = name.lower()
    for piece in forbidden:
        assert piece.lower() not in lowered, (name, piece)


@pytest.mark.parametrize(
    "provider,real_name",
    [
        ("google", "Jayesh Venkatesan"),
        ("facebook", "Sofia Realname"),
        ("apple", "private.person"),
    ],
)
def test_new_oauth_account_gets_neutral_nickname(
    client: TestClient, monkeypatch: pytest.MonkeyPatch, provider: str, real_name: str
) -> None:
    _mock_provider(
        monkeypatch,
        provider,
        {
            "provider_user_id": f"{provider}-new",
            "display_name": real_name,
            "email": "real.person@example.com",
            "email_verified": True,
        },
    )
    login = _login(client, provider, "token-new")
    assert login["new_account"] is True
    nickname = login["player"]["display_name"]
    _assert_neutral(nickname, real_name, "Jayesh", "Venkatesan", "Sofia", "Realname", "private", "person")
    assert "real.person@example.com" not in str(login).lower()

    headers = {"Authorization": "Bearer " + login["token"]}
    profile = client.get("/api/me", headers=headers)
    assert profile.status_code == 200
    assert profile.json()["display_name"] == nickname
    assert "real.person@example.com" not in profile.text.lower()

    saved = client.post(
        "/api/scores",
        headers=headers,
        json={"player_name": "Submitted Name", "score": 5, "platform": "web", "shots_made": 5, "shots_taken": 10},
    )
    assert saved.status_code == 201
    assert saved.json()["player_name"] == nickname
    board = client.get("/api/leaderboard")
    assert board.status_code == 200
    assert nickname in board.text
    assert real_name not in board.text
    assert "real.person@example.com" not in board.text.lower()

    with db.get_connection() as connection:
        stored = connection.execute("SELECT display_name FROM users").fetchone()["display_name"]
        email = connection.execute(
            "SELECT email FROM user_identities WHERE provider = %s AND provider_user_id = %s",
            (provider, f"{provider}-new"),
        ).fetchone()["email"]
    assert stored == nickname
    assert email == "real.person@example.com"


def test_existing_account_keeps_custom_name_across_logins(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    _mock_provider(
        monkeypatch,
        "google",
        {"provider_user_id": "google-keep", "display_name": "Original Real Name", "email": "keep@example.com", "email_verified": True},
    )
    first = _login(client, "google", "token-1")
    headers = {"Authorization": "Bearer " + first["token"]}
    renamed = client.post("/api/me/name", headers=headers, json={"display_name": "Court Ace"})
    assert renamed.status_code == 200
    assert renamed.json()["display_name"] == "Court Ace"

    _mock_provider(
        monkeypatch,
        "google",
        {"provider_user_id": "google-keep", "display_name": "Changed Provider Name", "email": "keep@example.com", "email_verified": True},
    )
    again = _login(client, "google", "token-2")
    assert again["new_account"] is False
    assert again["player"]["display_name"] == "Court Ace"
    restored = client.get("/api/me", headers={"Authorization": "Bearer " + again["token"]})
    assert restored.json()["display_name"] == "Court Ace"


def test_existing_account_keeps_original_saved_name_without_rename(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Accounts created before this change keep the name already stored on the row."""
    with db.get_connection() as connection:
        user = connection.execute(
            "INSERT INTO users (display_name) VALUES (%s) RETURNING id",
            ("Legacy Real Name",),
        ).fetchone()
        connection.execute(
            "INSERT INTO user_identities (user_id, provider, provider_user_id) VALUES (%s, 'google', 'google-legacy')",
            (user["id"],),
        )
        connection.commit()

    _mock_provider(
        monkeypatch,
        "google",
        {"provider_user_id": "google-legacy", "display_name": "Legacy Real Name"},
    )
    login = _login(client, "google", "token-legacy")
    assert login["new_account"] is False
    assert login["player"]["display_name"] == "Legacy Real Name"


def test_settings_rename_still_accepts_a_valid_display_name(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    _mock_provider(monkeypatch, "facebook", {"provider_user_id": "fb-rename", "display_name": "Facebook Real Name"})
    login = _login(client, "facebook", "fb-token")
    nickname = login["player"]["display_name"]
    _assert_neutral(nickname, "Facebook", "Real", "Name")
    headers = {"Authorization": "Bearer " + login["token"]}

    renamed = client.post("/api/me/name", headers=headers, json={"display_name": "Hoops Hero"})
    assert renamed.status_code == 200
    assert renamed.json()["display_name"] == "Hoops Hero"

    again = _login(client, "facebook", "fb-token-2")
    assert again["player"]["display_name"] == "Hoops Hero"

    rejected = client.post("/api/me/name", headers=headers, json={"display_name": "bad@name"})
    assert rejected.status_code == 422
    assert client.get("/api/me", headers=headers).json()["display_name"] == "Hoops Hero"


def test_neutral_nickname_helper_matches_display_name_rules() -> None:
    names = {auth._neutral_display_name() for _ in range(20)}
    assert names
    for name in names:
        _assert_neutral(name)
