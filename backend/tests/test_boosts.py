"""Solo AC boosts: server prices, atomic spend, idempotency, limits and the ledger."""
from concurrent.futures import ThreadPoolExecutor

import pytest
from fastapi.testclient import TestClient

from app import boosts, db
from app.main import app

GUEST = {"X-Guest-Id": "boost-guest-0001"}


@pytest.fixture()
def client(disposable_database) -> TestClient:
    db.init_db()
    boosts.init_boosts()
    with db.get_connection() as connection:
        connection.execute("TRUNCATE boost_spends, wallet_badges, wallets, sessions, user_identities, users RESTART IDENTITY CASCADE")
        connection.commit()
    with TestClient(app) as test_client:
        yield test_client


def fund(client: TestClient, amount: int, headers=GUEST) -> None:
    assert client.get("/api/wallet/boosts", headers=headers).status_code == 200
    with db.get_connection() as connection:
        connection.execute("UPDATE wallets SET balance = %s WHERE guest_id = %s", (amount, headers["X-Guest-Id"]))
        connection.commit()


def spend(client: TestClient, game="basketball", boost="retry_shot", run="run-00000001", key="key-00000001", headers=GUEST, **extra):
    return client.post("/api/wallet/boosts/spend", headers=headers,
                       json={"game": game, "boost": boost, "run_id": run, "key": key, **extra})


def ledger(client: TestClient):
    return client.get("/api/wallet/boosts", headers=GUEST).json()


def test_spend_deducts_server_price_and_records_ledger(client):
    fund(client, 100)
    # A client-supplied price is ignored.
    response = spend(client, cost=1, cost_ac=1)
    assert response.status_code == 200
    assert response.json() == {"balance": 65, "cost": 35, "uses": 1, "cap": 2, "replayed": False}
    assert client.get("/api/wallet", headers=GUEST).json()["balance"] >= 65
    [row] = ledger(client)["history"]
    assert (row["game"], row["boost"], row["reason"], row["cost_ac"]) == ("basketball", "retry_shot", "boost_retry_shot", 35)


def test_catalog_prices_are_in_step_with_challenge_rewards(client):
    catalog = ledger(client)["catalog"]
    assert set(catalog) == set(boosts.CATALOG)
    prices = {item["boost"]: item["cost"] for items in catalog.values() for item in items}
    assert prices == {"aim_zoom": 25, "power_boost": 30, "retry_shot": 35, "extra_life": 40}


def test_insufficient_balance_changes_nothing(client):
    fund(client, 34)
    assert spend(client).status_code == 402
    assert ledger(client)["balance"] == 34
    assert ledger(client)["history"] == []


@pytest.mark.parametrize("game,boost", [("basketball", "extra_life"), ("chess", "retry_shot"), ("basketball", "free_win")])
def test_invalid_game_or_boost_is_rejected(client, game, boost):
    fund(client, 100)
    assert spend(client, game=game, boost=boost).status_code == 400
    assert ledger(client)["balance"] == 100


def test_malformed_ids_and_missing_owner_are_rejected(client):
    assert spend(client, run="x").status_code == 422
    assert spend(client, key="bad key!").status_code == 422
    assert spend(client, headers={}).status_code == 401


def test_untrusted_origin_cannot_spend(client):
    fund(client, 100)
    assert spend(client, headers={**GUEST, "Origin": "https://evil.example"}).status_code == 403
    assert ledger(client)["balance"] == 100


def test_same_key_is_charged_once(client):
    fund(client, 100)
    assert spend(client).status_code == 200
    again = spend(client).json()
    assert again["replayed"] is True and again["balance"] == 65 and again["uses"] == 1
    assert spend(client, run="run-00000002").status_code == 409
    assert len(ledger(client)["history"]) == 1


def test_concurrent_requests_never_double_charge_or_overdraw(client):
    fund(client, 100)
    with ThreadPoolExecutor(6) as pool:
        same = list(pool.map(lambda _: spend(client), range(6)))
    assert [r.status_code for r in same] == [200] * 6
    assert ledger(client)["balance"] == 65
    with ThreadPoolExecutor(6) as pool:
        different = list(pool.map(lambda i: spend(client, run=f"run-other-{i}", key=f"key-other-{i}"), range(6)))
    assert sorted(r.status_code for r in different) == [200, 402, 402, 402, 402, 402]
    assert ledger(client)["balance"] == 30


def test_run_cap(client):
    fund(client, 500)
    assert spend(client, key="key-cap-0001").status_code == 200
    assert spend(client, key="key-cap-0002").json()["uses"] == 2
    assert spend(client, key="key-cap-0003").status_code == 409
    assert spend(client, run="run-00000002", key="key-cap-0004").status_code == 200
    assert ledger(client)["balance"] == 500 - 3 * 35


def test_rate_limit(client, monkeypatch):
    monkeypatch.setattr(boosts, "SPENDS_PER_MINUTE", 2)
    fund(client, 500)
    for i in range(2):
        assert spend(client, run=f"run-rate-000{i}", key=f"key-rate-000{i}").status_code == 200
    limited = spend(client, run="run-rate-0009", key="key-rate-0009")
    assert limited.status_code == 429 and limited.headers["retry-after"] == "60"
    # A retry of a charge already made still succeeds.
    assert spend(client, run="run-rate-0000", key="key-rate-0000").json()["replayed"] is True
