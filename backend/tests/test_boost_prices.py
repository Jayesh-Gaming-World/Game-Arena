"""Developer overrides for Arena Boost prices: access, validation, persistence and spending."""
import uuid
from concurrent.futures import ThreadPoolExecutor

import pytest
from fastapi.testclient import TestClient

from app import auth, boost_prices, db
from app.boosts import default_prices
from app.main import app

DEV_EMAIL = "dev@example.com"
GUEST = {"X-Guest-Id": "price-guest-0001"}


def _clear():
    with db.get_connection() as connection:
        connection.execute(
            "TRUNCATE boost_price_overrides, boost_price_saves, boost_spends, wallet_badges, wallets, "
            "login_limits, sessions, user_identities, users RESTART IDENTITY CASCADE"
        )
        connection.commit()


@pytest.fixture
def client(disposable_database, monkeypatch):
    monkeypatch.setenv("DEV_MODE_EMAILS", DEV_EMAIL)
    monkeypatch.setattr(auth, "google_client_id", lambda: "google-test-id")
    db.init_db()
    _clear()
    with TestClient(app) as test_client:
        yield test_client
    _clear()


def _sign_in(client, monkeypatch, email):
    identity = {"provider_user_id": str(uuid.uuid4()), "display_name": "Tester", "email": email, "email_verified": True}
    monkeypatch.setattr(auth, "verify_google", lambda _token: identity)
    response = client.post("/api/auth/login", json={"provider": "google", "id_token": "t"})
    assert response.status_code == 200, response.text
    client.cookies.clear()
    return {"Authorization": "Bearer " + response.json()["token"]}


@pytest.fixture
def dev(client, monkeypatch):
    return _sign_in(client, monkeypatch, DEV_EMAIL)


def save(client, headers, *changes):
    return client.put("/api/dev/boosts", headers=headers, json={"changes": list(changes)})


def change(cost, game="basketball", boost="retry_shot"):
    return {"game": game, "boost": boost, "cost": cost}


def price(listing, game="basketball", boost="retry_shot"):
    return next(item for item in listing["boosts"] if (item["game"], item["boost"]) == (game, boost))


def catalog_cost(client, game="basketball", boost="retry_shot"):
    catalog = client.get("/api/wallet/boosts", headers=GUEST).json()["catalog"]
    return next(item["cost"] for item in catalog[game] if item["boost"] == boost)


def fund(client, amount):
    client.get("/api/wallet/boosts", headers=GUEST)
    with db.get_connection() as connection:
        connection.execute("UPDATE wallets SET balance = %s WHERE guest_id = %s", (amount, GUEST["X-Guest-Id"]))
        connection.commit()


def spend(client, key="price-key-0001", run="price-run-0001", **extra):
    return client.post("/api/wallet/boosts/spend", headers=GUEST,
                       json={"game": "basketball", "boost": "retry_shot", "run_id": run, "key": key, **extra})


def test_every_boost_is_listed_at_its_default(client, dev):
    listing = client.get("/api/dev/boosts", headers=dev).json()
    assert (listing["min"], listing["max"], listing["step"]) == (1, 200, 1)
    assert {(item["game"], item["boost"]): item["cost"] for item in listing["boosts"]} == default_prices()
    assert all(item["cost"] == item["default_cost"] == 1 for item in listing["boosts"])


@pytest.mark.parametrize("method", ["get", "put"])
def test_only_developers_can_read_or_write(client, monkeypatch, method):
    kwargs = {"json": {"changes": [change(5)]}} if method == "put" else {}
    assert getattr(client, method)("/api/dev/boosts", **kwargs).status_code == 401
    player = _sign_in(client, monkeypatch, "player@example.com")
    assert getattr(client, method)("/api/dev/boosts", headers=player, **kwargs).status_code == 403
    assert catalog_cost(client) == 1


def test_untrusted_origin_cannot_save(client, dev):
    assert save(client, {**dev, "Origin": "https://evil.example"}, change(5)).status_code == 403
    assert catalog_cost(client) == 1


def test_a_saved_price_persists_and_is_charged(client, dev):
    response = save(client, dev, change(60))
    assert response.status_code == 200
    assert price(response.json()) == {"game": "basketball", "boost": "retry_shot", "default_cost": 1, "cost": 60}
    db.init_db()  # A restart keeps the override.
    assert price(client.get("/api/dev/boosts", headers=dev).json())["cost"] == 60
    assert catalog_cost(client) == 60
    # Only that boost in that game changes.
    assert catalog_cost(client, "bullseye") == 1
    fund(client, 100)
    assert spend(client).json() == {"balance": 40, "cost": 60, "uses": 1, "cap": 2, "replayed": False}


def test_a_changed_price_is_not_charged_unseen(client, dev):
    fund(client, 200)
    assert save(client, dev, change(80)).status_code == 200
    stale = spend(client, shown_cost=1)
    assert stale.status_code == 409 and stale.json()["detail"] == "The price is now 80 AC. Tap again to buy."
    assert spend(client, shown_cost=80).json()["balance"] == 120
    # A retry of that charge replays it, even after another price change.
    assert save(client, dev, change(10)).status_code == 200
    again = spend(client, shown_cost=80).json()
    assert (again["replayed"], again["cost"], again["balance"]) == (True, 80, 120)


@pytest.mark.parametrize("cost", [None, 1])
def test_reset_and_saving_the_default_drop_the_override(client, dev, cost):
    save(client, dev, change(100))
    assert price(save(client, dev, change(cost)).json())["cost"] == 1
    with db.get_connection() as connection:
        assert connection.execute("SELECT COUNT(*) AS n FROM boost_price_overrides").fetchone()["n"] == 0


@pytest.mark.parametrize("cost", [0, -1, 201, "40", 40.5, True, "<script>"])
def test_bad_costs_are_rejected(client, dev, cost):
    assert save(client, dev, change(cost)).status_code == 422
    assert catalog_cost(client) == 1


@pytest.mark.parametrize("game,boost", [("chess", "retry_shot"), ("basketball", "extra_life"),
                                        ("x'; DROP TABLE wallets;--", "retry_shot")])
def test_one_unknown_boost_rejects_the_whole_save(client, dev, game, boost):
    assert save(client, dev, change(50), change(50, game, boost)).status_code == 400
    assert catalog_cost(client) == 1


def test_malformed_bodies_are_rejected(client, dev):
    assert save(client, dev).status_code == 422
    assert save(client, dev, *[change(50)] * 65).status_code == 422
    assert save(client, dev, {**change(50), "extra": 1}).status_code == 422
    assert save(client, dev, {"game": "basketball", "boost": "retry_shot"}).status_code == 422


def test_saves_are_rate_limited(client, dev, monkeypatch):
    monkeypatch.setattr(boost_prices, "SAVES_PER_MINUTE", 2)
    assert save(client, dev, change(40)).status_code == 200
    assert save(client, dev, change(45)).status_code == 200
    limited = save(client, dev, change(50))
    assert limited.status_code == 429 and limited.headers["retry-after"] == "60"
    assert catalog_cost(client) == 45


@pytest.mark.parametrize("cost", [1, 2, 7, 200])
def test_any_whole_price_from_one_is_accepted(client, dev, cost):
    assert price(save(client, dev, change(cost)).json())["cost"] == cost
    assert catalog_cost(client) == cost


def test_saving_every_default_resets_all_to_one_ac(client, dev):
    boosts = list(default_prices())
    assert save(client, dev, *[change(50, game, boost) for game, boost in boosts]).status_code == 200
    listing = save(client, dev, *[change(None, game, boost) for game, boost in boosts]).json()
    assert [item["cost"] for item in listing["boosts"]] == [1] * len(boosts)


def _as_before_the_reset():
    """A database from before the reset: the old 5 AC check, custom prices and no record of the reset."""
    with db.get_connection() as connection:
        connection.execute("DROP TABLE boost_price_migrations")
        connection.execute("ALTER TABLE boost_price_overrides DROP CONSTRAINT boost_price_overrides_cost_ac_check")
        connection.execute(
            "ALTER TABLE boost_price_overrides ADD CONSTRAINT boost_price_overrides_cost_ac_check "
            "CHECK (cost_ac BETWEEN 5 AND 200 AND cost_ac % 5 = 0)"
        )
        connection.execute(
            "INSERT INTO boost_price_overrides (game, boost, cost_ac) "
            "VALUES ('basketball', 'retry_shot', 60), ('bullseye', 'aim_zoom', 5)"
        )
        connection.commit()


def test_existing_prices_are_reset_to_one_ac_once(client, dev):
    _as_before_the_reset()
    db.init_db()
    listing = client.get("/api/dev/boosts", headers=dev).json()
    assert {item["cost"] for item in listing["boosts"]} == {1}
    # The old check is gone, so prices under 5 AC and off the old step can be saved.
    assert save(client, dev, change(7), change(2, "bullseye", "aim_zoom")).status_code == 200
    db.init_db()  # Later restarts leave developer prices alone.
    db.init_db()
    assert (catalog_cost(client), catalog_cost(client, "bullseye", "aim_zoom")) == (7, 2)
    with db.get_connection() as connection:
        assert connection.execute("SELECT COUNT(*) AS n FROM boost_price_migrations").fetchone()["n"] == 1


def test_servers_starting_together_reset_once(client):
    _as_before_the_reset()
    with ThreadPoolExecutor(4) as pool:
        list(pool.map(lambda _: boost_prices.init_boost_prices(), range(4)))
    assert catalog_cost(client) == 1

