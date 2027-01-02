"""Two simultaneous first sign-ins for one account must both succeed (feedback #277)."""
from concurrent.futures import ThreadPoolExecutor
from threading import Event, Lock
from time import monotonic, sleep

import pytest
from fastapi.testclient import TestClient

from app import auth, db
from app.main import app

GUEST = "parallel-guest-0001"
PROVIDERS = ("google", "facebook", "apple")


@pytest.fixture()
def client(disposable_database, monkeypatch):
    db.init_db()
    with db.get_connection() as connection:
        connection.execute(
            "TRUNCATE login_limits, wallet_badges, wallets, sessions, user_identities, users RESTART IDENTITY CASCADE"
        )
        connection.commit()
    for provider in PROVIDERS:
        monkeypatch.setattr(auth, f"verify_{provider}", lambda token: {
            "provider_user_id": token, "display_name": f"Name {token}",
            "email": f"{token}@example.com", "email_verified": True,
        })
    with TestClient(app, raise_server_exceptions=False) as test_client:
        yield test_client


def sign_in(client, provider, identity, guest=None):
    field = "access_token" if provider == "facebook" else "id_token"
    return client.post("/api/auth/login", json={"provider": provider, field: identity},
                       headers={"X-Guest-Id": guest} if guest else {})


def rows(query, params=()):
    with db.get_connection() as connection:
        return connection.execute(query, params).fetchall()


def give_guest_ac(amount):
    with db.get_connection() as connection:
        connection.execute("INSERT INTO wallets (guest_id, balance) VALUES (%s, %s)", (GUEST, amount))
        connection.commit()


@pytest.fixture()
def hold_creation(monkeypatch):
    """Hold the first request just before it creates the account.

    It continues once another request is also about to create one (the race) or
    is waiting on a database lock (the fix).
    """
    state = {"creating": 0, "overlapped": False}
    first_ready, guard = Event(), Lock()
    real = auth._unused_neutral_display_name

    def held(connection):
        with guard:
            state["creating"] += 1
            first = state["creating"] == 1
        first_ready.set()
        deadline = monotonic() + 10
        with db.get_connection() as monitor:
            monitor.autocommit = True
            while first and monotonic() < deadline:
                waiting = monitor.execute(
                    "SELECT 1 FROM pg_stat_activity WHERE datname = current_database() "
                    "AND cardinality(pg_blocking_pids(pid)) > 0 LIMIT 1"
                ).fetchone()
                if state["creating"] > 1 or waiting:
                    state["overlapped"] = True
                    break
                sleep(0.01)
        return real(connection)

    monkeypatch.setattr(auth, "_unused_neutral_display_name", held)
    state["first_ready"] = first_ready
    return state


@pytest.mark.parametrize("provider", PROVIDERS)
def test_parallel_first_sign_ins_share_one_account(client, hold_creation, provider):
    give_guest_ac(70)
    with ThreadPoolExecutor(2) as pool:
        first = pool.submit(sign_in, client, provider, "same-person", GUEST)
        assert hold_creation["first_ready"].wait(10)
        second = pool.submit(sign_in, client, provider, "same-person", GUEST)
        responses = [first.result(30), second.result(30)]

    assert hold_creation["overlapped"], "the two sign-ins never overlapped"
    assert [response.status_code for response in responses] == [200, 200]
    bodies = [response.json() for response in responses]
    assert sorted(body["new_account"] for body in bodies) == [False, True]
    assert sorted(body["guest_ac_transferred"] for body in bodies) == [0, 70]

    # One account, and both sessions belong to it.
    assert len(rows("SELECT id FROM users")) == 1
    assert len(rows("SELECT id FROM user_identities")) == 1
    scopes = set()
    for body in bodies:
        me = client.get("/api/me", headers={"Authorization": f"Bearer {body['token']}"})
        assert me.status_code == 200
        scopes.add(me.json()["progress_scope"])
    assert len(scopes) == 1

    # Guest coins moved exactly once.
    assert rows("SELECT balance FROM wallets WHERE user_id IS NOT NULL")[0]["balance"] == 70
    assert rows("SELECT balance FROM wallets WHERE guest_id = %s", (GUEST,))[0]["balance"] == 0


def test_same_id_at_two_providers_stays_two_accounts(client):
    created = [sign_in(client, provider, "shared-id").json()["new_account"] for provider in PROVIDERS]
    assert created == [True, True, True]
    assert len(rows("SELECT id FROM users")) == 3


def test_returning_sign_in_does_not_wait_for_the_creation_lock(client):
    assert sign_in(client, "google", "returning").json()["new_account"] is True
    with db.get_connection() as holder, ThreadPoolExecutor(1) as pool:
        auth._lock_identity_creation(holder, "google", "returning")
        returning = pool.submit(sign_in, client, "google", "returning")
        try:
            response = returning.result(5)
        finally:
            holder.rollback()
    assert (response.status_code, response.json()["new_account"]) == (200, False)
