"""Turbo Rush cars bought with Arena Currency.

The server owns the catalog and the prices, and remembers which cars a wallet owns and drives.
A car multiplies the score of a Solo run. Online races score every car the same, so AC never
buys an advantage over another player. Each purchase is charged once, because a wallet can own
a car only once, and is recorded in the AC spend ledger (boost_spends).
"""
from typing import Any
from uuid import uuid4

from fastapi import APIRouter, Header, HTTPException
from pydantic import BaseModel, ConfigDict, Field

from app.db import get_connection, get_schema_connection
from app.game_control import require_game_available
from app.wallet import _ensure_wallet, require_wallet_owner

router = APIRouter()

STARTER = "coaster"
# In order of price. The client copy (client/src/garage/catalog.ts) is checked against this.
CARS: dict[str, dict[str, Any]] = {
    STARTER: {"cost": 0, "multiplier": 1.0},
    "dune_gt": {"cost": 75, "multiplier": 1.1},
    "midnight_rs": {"cost": 200, "multiplier": 1.25},
    "solar_one": {"cost": 500, "multiplier": 1.5},
}
SPEND_REASON = "garage_car"


class CarRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    car: str = Field(max_length=32)


class BuyRequest(CarRequest):
    # The price the player was shown. Never charged: a mismatch refuses the purchase.
    shown_cost: int


class CarOut(BaseModel):
    id: str
    cost: int
    multiplier: float


class GarageOut(BaseModel):
    balance: int
    equipped: str
    owned: list[str]
    cars: list[CarOut]


def init_garage() -> None:
    with get_schema_connection() as connection:
        connection.execute(
            """
            CREATE TABLE IF NOT EXISTS turbo_garage_cars (
                wallet_id INTEGER NOT NULL REFERENCES wallets (id) ON DELETE CASCADE,
                car TEXT NOT NULL,
                bought_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                PRIMARY KEY (wallet_id, car)
            )
            """
        )
        # The car a wallet drives. No row means the starter car.
        connection.execute(
            """
            CREATE TABLE IF NOT EXISTS turbo_garage_choice (
                wallet_id INTEGER PRIMARY KEY REFERENCES wallets (id) ON DELETE CASCADE,
                car TEXT NOT NULL,
                updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
            )
            """
        )
        connection.commit()


def _owned(connection: Any, wallet_id: int) -> list[str]:
    bought = {row["car"] for row in connection.execute(
        "SELECT car FROM turbo_garage_cars WHERE wallet_id = %s", (wallet_id,)
    ).fetchall()}
    return [car for car in CARS if car == STARTER or car in bought]


def _drive(connection: Any, wallet_id: int, car: str) -> None:
    connection.execute(
        """
        INSERT INTO turbo_garage_choice (wallet_id, car) VALUES (%s, %s)
        ON CONFLICT (wallet_id) DO UPDATE SET car = EXCLUDED.car, updated_at = NOW()
        """,
        (wallet_id, car),
    )


def _state(connection: Any, wallet_id: int) -> GarageOut:
    owned = _owned(connection, wallet_id)
    balance = connection.execute("SELECT balance FROM wallets WHERE id = %s", (wallet_id,)).fetchone()["balance"]
    choice = connection.execute(
        "SELECT car FROM turbo_garage_choice WHERE wallet_id = %s", (wallet_id,)
    ).fetchone()
    return GarageOut(
        balance=int(balance),
        equipped=choice["car"] if choice and choice["car"] in owned else STARTER,
        owned=owned,
        cars=[CarOut(id=car, **details) for car, details in CARS.items()],
    )


def _lock_wallet(connection: Any, user_id: int | None, guest_id: str | None) -> int:
    """One garage change at a time per wallet: rapid taps queue here and then see each other."""
    wallet_id = int(_ensure_wallet(connection, user_id, guest_id)["id"])
    connection.execute("SELECT 1 FROM wallets WHERE id = %s FOR UPDATE", (wallet_id,))
    return wallet_id


def buy_car(user_id: int | None, guest_id: str | None, request: BuyRequest) -> GarageOut:
    if request.car not in CARS:
        raise HTTPException(400, "That car is not in the garage.")
    with get_connection() as connection:
        require_game_available(connection, "turbo_rush")
        wallet_id = _lock_wallet(connection, user_id, guest_id)
        # A repeated request, such as a retry after a lost reply, finds the car and is not charged.
        if request.car not in _owned(connection, wallet_id):
            cost = CARS[request.car]["cost"]
            if request.shown_cost != cost:
                raise HTTPException(409, f"The price is now {cost} AC. Tap again to buy.")
            paid = connection.execute(
                "UPDATE wallets SET balance = balance - %s WHERE id = %s AND balance >= %s RETURNING balance",
                (cost, wallet_id, cost),
            ).fetchone()
            if paid is None:
                raise HTTPException(402, f"Not enough AC. This car costs {cost} AC.")
            connection.execute(
                "INSERT INTO turbo_garage_cars (wallet_id, car) VALUES (%s, %s)", (wallet_id, request.car)
            )
            connection.execute(
                """
                INSERT INTO boost_spends (wallet_id, idempotency_key, run_id, game, boost, reason, cost_ac)
                VALUES (%s, %s, 'garage', 'turbo_rush', %s, %s, %s)
                """,
                (wallet_id, f"garage-{uuid4().hex}", f"car_{request.car}", SPEND_REASON, cost),
            )
        _drive(connection, wallet_id, request.car)
        state = _state(connection, wallet_id)
        connection.commit()
    return state


def transfer_guest_garage(connection: Any, user_id: int, guest_wallet_id: int) -> None:
    """Move a guest's cars into a brand-new account, in the transaction that creates it."""
    if len(_owned(connection, guest_wallet_id)) == 1:
        return
    account_id = int(_ensure_wallet(connection, user_id, None)["id"])
    for table in ("turbo_garage_cars", "turbo_garage_choice"):
        connection.execute(f"UPDATE {table} SET wallet_id = %s WHERE wallet_id = %s", (account_id, guest_wallet_id))


@router.get("/api/wallet/turbo/garage", response_model=GarageOut)
def get_garage(authorization: str | None = Header(default=None),
               x_guest_id: str | None = Header(default=None, alias="X-Guest-Id")) -> GarageOut:
    user_id, guest_id = require_wallet_owner(authorization, x_guest_id)
    with get_connection() as connection:
        state = _state(connection, int(_ensure_wallet(connection, user_id, guest_id)["id"]))
        connection.commit()
    return state


@router.post("/api/wallet/turbo/garage/buy", response_model=GarageOut)
def post_buy(payload: BuyRequest, authorization: str | None = Header(default=None),
             x_guest_id: str | None = Header(default=None, alias="X-Guest-Id")) -> GarageOut:
    user_id, guest_id = require_wallet_owner(authorization, x_guest_id)
    return buy_car(user_id, guest_id, payload)


@router.post("/api/wallet/turbo/garage/drive", response_model=GarageOut)
def post_drive(payload: CarRequest, authorization: str | None = Header(default=None),
               x_guest_id: str | None = Header(default=None, alias="X-Guest-Id")) -> GarageOut:
    user_id, guest_id = require_wallet_owner(authorization, x_guest_id)
    with get_connection() as connection:
        wallet_id = _lock_wallet(connection, user_id, guest_id)
        if payload.car not in _owned(connection, wallet_id):
            raise HTTPException(403, "Buy that car before you drive it.")
        _drive(connection, wallet_id, payload.car)
        state = _state(connection, wallet_id)
        connection.commit()
    return state
