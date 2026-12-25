"""Guest AC transfers only when a sign-in creates a brand-new account for the first time."""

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


@pytest.fixture()
def providers(monkeypatch: pytest.MonkeyPatch) -> None:
    from app import auth

    # The token string doubles as the provider user id, so each token is one Google/Facebook identity.
    monkeypatch.setattr(
        auth,
        "verify_google",
        lambda token: {"provider_user_id": "google-" + token, "display_name": "Google " + token},
    )
    monkeypatch.setattr(
        auth,
        "verify_facebook",
        lambda token: {"provider_user_id": "facebook-" + token, "display_name": "Facebook " + token},
    )


def give_guest_ac(guest_id: str, amount: int) -> None:
    with db.get_connection() as connection:
        connection.execute(
            """
            INSERT INTO wallets (guest_id, player_name, balance) VALUES (%s, 'Guest', %s)
            ON CONFLICT (guest_id) DO UPDATE SET balance = EXCLUDED.balance
            """,
            (guest_id, amount),
        )
        connection.commit()


def give_account_ac(provider: str, provider_user_id: str, amount: int) -> None:
    with db.get_connection() as connection:
        user = connection.execute(
            "SELECT user_id FROM user_identities WHERE provider = %s AND provider_user_id = %s",
            (provider, provider_user_id),
        ).fetchone()
        connection.execute(
            """
            INSERT INTO wallets (user_id, player_name, balance) VALUES (%s, 'Player', %s)
            ON CONFLICT (user_id) DO UPDATE SET balance = EXCLUDED.balance
            """,
            (user["user_id"], amount),
        )
        connection.commit()


def guest_balance(client: TestClient, guest_id: str) -> int:
    response = client.get("/api/wallet", headers={"X-Guest-Id": guest_id})
    assert response.status_code == 200
    return int(response.json()["balance"])


def account_balance(client: TestClient, token: str, extra: dict[str, str] | None = None) -> int:
    headers = {"Authorization": f"Bearer {token}", **(extra or {})}
    response = client.get("/api/wallet", headers=headers)
    assert response.status_code == 200
    return int(response.json()["balance"])


def sign_in(client: TestClient, provider: str, identity: str, guest_id: str | None = None, browser: bool = False):
    headers: dict[str, str] = {}
    if guest_id is not None:
        headers["X-Guest-Id"] = guest_id
    if browser:
        headers["Origin"] = "https://testserver"
    body = (
        {"provider": "facebook", "access_token": identity}
        if provider == "facebook"
        else {"provider": "google", "id_token": identity}
    )
    response = client.post("/api/auth/login", headers=headers, json=body)
    assert response.status_code == 200, response.text
    return response


@pytest.mark.parametrize("provider", ["google", "facebook"])
def test_guest_creating_new_account_transfers_guest_ac(client: TestClient, providers: None, provider: str) -> None:
    guest = "guest-first-time-" + provider
    give_guest_ac(guest, 45)

    login = sign_in(client, provider, "new-" + provider, guest)
    body = login.json()
    assert body["new_account"] is True
    assert body["guest_ac_transferred"] == 45
    assert account_balance(client, body["token"]) == 45
    # Moved, not copied: the guest wallet no longer holds the transferred AC.
    assert guest_balance(client, guest) == 0


def test_browser_cookie_sign_up_transfers_guest_ac(client: TestClient, providers: None) -> None:
    guest = "guest-browser-signup"
    give_guest_ac(guest, 30)
    login = sign_in(client, "google", "browser-new", guest, browser=True)
    assert login.json()["token"] == "cookie-session"
    assert login.json()["guest_ac_transferred"] == 30
    wallet = client.get("/api/wallet")
    assert wallet.status_code == 200
    assert wallet.json()["balance"] == 30


@pytest.mark.parametrize("provider", ["google", "facebook"])
def test_existing_account_signing_back_in_after_guest_play_keeps_its_own_ac(
    client: TestClient, providers: None, provider: str
) -> None:
    identity = "returning-" + provider
    first = sign_in(client, provider, identity)
    assert first.json()["new_account"] is True
    give_account_ac(provider, provider + "-" + identity, 70)
    client.post("/api/auth/logout", headers={"Authorization": "Bearer " + first.json()["token"]})

    # The same person plays as a guest and earns AC, then continues with Google/Facebook.
    guest = "guest-returning-" + provider
    give_guest_ac(guest, 25)
    again = sign_in(client, provider, identity, guest)
    body = again.json()
    assert body["new_account"] is False
    assert body["guest_ac_transferred"] == 0
    assert account_balance(client, body["token"]) == 70
    assert guest_balance(client, guest) == 25

    # Signing in again, and wallet calls that also carry the guest ID, still do not merge.
    third = sign_in(client, provider, identity, guest)
    assert third.json()["guest_ac_transferred"] == 0
    assert account_balance(client, third.json()["token"], {"X-Guest-Id": guest}) == 70
    assert guest_balance(client, guest) == 25


def test_existing_account_with_no_wallet_yet_does_not_receive_guest_ac(client: TestClient, providers: None) -> None:
    sign_in(client, "google", "never-played")
    guest = "guest-existing-empty"
    give_guest_ac(guest, 15)
    again = sign_in(client, "google", "never-played", guest)
    assert again.json()["new_account"] is False
    assert account_balance(client, again.json()["token"]) == 0
    assert guest_balance(client, guest) == 15


def test_no_wallet_or_sync_call_moves_guest_ac_into_an_existing_account(client: TestClient, providers: None) -> None:
    token = sign_in(client, "google", "sync-user").json()["token"]
    give_account_ac("google", "google-sync-user", 10)
    guest = "guest-sync-attempt"
    give_guest_ac(guest, 40)
    both = {"Authorization": f"Bearer {token}", "X-Guest-Id": guest}

    for method, path, payload in [
        ("GET", "/api/wallet", None),
        ("POST", "/api/wallet/play", None),
        ("POST", "/api/wallet/streak", {"streak": 3}),
        ("GET", "/api/wallet/bullseye", None),
        ("GET", "/api/wallet/galaxy", None),
        ("GET", "/api/wallet/turbo", None),
        ("GET", "/api/me", None),
    ]:
        response = client.request(method, path, headers=both, json=payload)
        assert response.status_code == 200, (path, response.text)

    # There is no migration endpoint a client could call after signing in.
    for path in ["/api/wallet/migrate", "/api/wallet/transfer", "/api/wallet/merge", "/api/auth/migrate-guest"]:
        assert client.post(path, headers=both, json={"guest_id": guest, "balance": 40}).status_code in (404, 405)

    assert account_balance(client, token) == 10
    assert guest_balance(client, guest) == 40


def test_transferred_guest_ac_cannot_be_transferred_again(client: TestClient, providers: None) -> None:
    guest = "guest-once-only"
    give_guest_ac(guest, 20)
    first = sign_in(client, "google", "once-a", guest)
    assert first.json()["guest_ac_transferred"] == 20

    # A different brand-new account on the same device does not get the already-moved AC again.
    second = sign_in(client, "facebook", "once-b", guest)
    assert second.json()["new_account"] is True
    assert second.json()["guest_ac_transferred"] == 0
    assert account_balance(client, second.json()["token"]) == 0
    assert account_balance(client, first.json()["token"]) == 20


def test_sign_in_without_or_with_invalid_guest_id_still_works(client: TestClient, providers: None) -> None:
    plain = sign_in(client, "google", "no-guest")
    assert plain.json()["new_account"] is True
    assert plain.json()["guest_ac_transferred"] == 0

    bad = sign_in(client, "google", "bad-guest", "!!")
    assert bad.json()["new_account"] is True
    assert bad.json()["guest_ac_transferred"] == 0

    unknown = sign_in(client, "facebook", "unknown-guest", "guest-never-played")
    assert unknown.json()["guest_ac_transferred"] == 0
    assert account_balance(client, unknown.json()["token"]) == 0
