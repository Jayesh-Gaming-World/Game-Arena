"""Turbo Rush garage: server prices, single charges, ownership, guest transfer and reports."""
from concurrent.futures import ThreadPoolExecutor

import pytest
from fastapi.testclient import TestClient

from app import db, garage
from app.main import app

GUEST = {"X-Guest-Id": "garage-guest-0001"}
OTHER = {"X-Guest-Id": "garage-guest-0002"}
URL = "/api/wallet/turbo/garage"


@pytest.fixture()
def client(disposable_database) -> TestClient:
    db.init_db()
    with db.get_connection() as connection:
        connection.execute(
            "TRUNCATE boost_spends, wallet_badges, wallets, login_limits, sessions, user_identities, users RESTART IDENTITY CASCADE"
        )
        connection.execute("DELETE FROM game_control WHERE game = 'turbo_rush'")
        connection.commit()
    with TestClient(app) as test_client:
        yield test_client
    with db.get_connection() as connection:
        connection.execute("DELETE FROM game_control WHERE game = 'turbo_rush'")
        connection.commit()


def fund(client: TestClient, amount: int, headers=GUEST) -> None:
    assert client.get(URL, headers=headers).status_code == 200
    with db.get_connection() as connection:
        connection.execute("UPDATE wallets SET balance = %s WHERE guest_id = %s", (amount, headers["X-Guest-Id"]))
        connection.commit()


def buy(client: TestClient, car="dune_gt", cost=75, headers=GUEST, **extra):
    return client.post(URL + "/buy", headers=headers, json={"car": car, "shown_cost": cost, **extra})


def drive(client: TestClient, car: str, headers=GUEST):
    return client.post(URL + "/drive", headers=headers, json={"car": car})


def state(client: TestClient, headers=GUEST):
    return client.get(URL, headers=headers).json()


def spends():
    with db.get_connection() as connection:
        return connection.execute("SELECT game, boost, reason, cost_ac FROM boost_spends ORDER BY id").fetchall()


def test_new_player_drives_the_free_starter_car(client):
    garage_state = state(client)
    assert garage_state["equipped"] == "coaster" and garage_state["owned"] == ["coaster"]
    assert [(car["id"], car["cost"], car["multiplier"]) for car in garage_state["cars"]] == [
        ("coaster", 0, 1.0), ("dune_gt", 75, 1.1), ("midnight_rs", 200, 1.25), ("solar_one", 500, 1.5)]


def test_buying_charges_once_equips_and_records_the_spend(client):
    fund(client, 100)
    bought = buy(client)
    assert bought.status_code == 200
    assert (bought.json()["balance"], bought.json()["equipped"]) == (25, "dune_gt")
    # A retry after a lost reply does not charge again.
    assert buy(client).json()["balance"] == 25
    assert [dict(row) for row in spends()] == [
        {"game": "turbo_rush", "boost": "car_dune_gt", "reason": "garage_car", "cost_ac": 75}]
    assert client.get("/api/wallet/boosts", headers=GUEST).json()["history"][0]["boost"] == "car_dune_gt"


def test_simultaneous_purchases_charge_once(client):
    fund(client, 1000)
    with ThreadPoolExecutor(8) as pool:
        codes = [response.status_code for response in pool.map(lambda _: buy(client), range(8))]
    assert codes == [200] * 8
    assert state(client)["balance"] == 925
    assert len(spends()) == 1


@pytest.mark.parametrize("balance,car,cost,status", [
    (74, "dune_gt", 75, 402),
    (1000, "dune_gt", 1, 409),
    (1000, "tank", 75, 400),
])
def test_refused_purchases_change_nothing(client, balance, car, cost, status):
    fund(client, balance)
    assert buy(client, car, cost).status_code == status
    after = state(client)
    assert (after["balance"], after["owned"], after["equipped"]) == (balance, ["coaster"], "coaster")
    assert spends() == []


def test_exact_balance_buys(client):
    fund(client, 75)
    assert buy(client).json()["balance"] == 0


def test_only_owned_cars_can_be_driven(client):
    fund(client, 75)
    assert drive(client, "solar_one").status_code == 403
    buy(client)
    assert drive(client, "coaster").json()["equipped"] == "coaster"
    assert drive(client, "dune_gt").json()["equipped"] == "dune_gt"
    # Another wallet owns nothing.
    assert drive(client, "dune_gt", OTHER).status_code == 403
    assert state(client, OTHER)["owned"] == ["coaster"]


def test_requests_need_an_owner_a_trusted_origin_and_known_fields(client):
    fund(client, 100)
    assert client.get(URL).status_code == 401
    assert buy(client, headers={}).status_code == 401
    assert drive(client, "coaster", {}).status_code == 401
    assert buy(client, headers={**GUEST, "Origin": "https://evil.example"}).status_code == 403
    assert buy(client, multiplier=99).status_code == 422
    assert client.post(URL + "/buy", headers=GUEST, json={"car": "dune_gt"}).status_code == 422
    assert state(client)["balance"] == 100


def test_a_suspended_game_sells_nothing(client):
    fund(client, 100)
    with db.get_connection() as connection:
        connection.execute("INSERT INTO game_control (game, status) VALUES ('turbo_rush', 'suspended') "
                           "ON CONFLICT (game) DO UPDATE SET status = 'suspended'")
        connection.commit()
    assert buy(client).status_code >= 400
    assert spends() == []


def sign_in(client: TestClient, monkeypatch, token: str, guest=GUEST) -> dict[str, str]:
    from app import auth

    monkeypatch.setattr(auth, "verify_google", lambda value: {"provider_user_id": value, "display_name": "Driver"})
    response = client.post("/api/auth/login", headers=guest, json={"provider": "google", "id_token": token})
    assert response.status_code == 200, response.text
    return {"Authorization": "Bearer " + response.json()["token"]}


def test_guest_cars_move_to_a_new_account_only_once(client, monkeypatch):
    # The guest spent everything, so there is no AC left to move with the car.
    fund(client, 75)
    buy(client)
    account = sign_in(client, monkeypatch, "driver-one")
    moved = state(client, account)
    assert (moved["owned"], moved["equipped"]) == (["coaster", "dune_gt"], "dune_gt")
    assert state(client)["owned"] == ["coaster"]
    assert state(client, sign_in(client, monkeypatch, "driver-two"))["owned"] == ["coaster"]
    # The guest can buy the same car again later.
    fund(client, 75)
    assert buy(client).status_code == 200

    exported = client.get("/api/account/data", headers=account)
    assert exported.status_code == 200
    [car] = exported.json()["wallet"]["turbo_garage_cars"]
    assert car["car"] == "dune_gt" and car["driving"] is True


def test_economy_counts_cars_as_spending_but_not_as_boosts(client):
    from datetime import datetime, timezone

    from app.ac_economy import build_report

    fund(client, 100)
    buy(client)
    with db.get_connection() as connection:
        kpis = build_report(connection, "7d", datetime.now(timezone.utc))["kpis"]
    assert (kpis["ac_spent"], kpis["boost_purchases"]) == (75, 0)


def test_better_cars_cost_more_and_score_more():
    cars = list(garage.CARS.values())
    assert cars == sorted(cars, key=lambda car: (car["cost"], car["multiplier"]))
    assert cars[0] == {"cost": 0, "multiplier": 1.0}
