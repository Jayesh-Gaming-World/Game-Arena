"""Optional Solo gameplay boosts bought with Arena Currency.

The server owns the catalog, the prices and the per-run limits. Clients name a
game, a boost, the run it belongs to and an idempotency key, and never set a price.
Developers can override the default prices here (see boost_prices.py).

Every boost costs 1 AC by default while automated token economy tuning is
built. Until then, developers adjust prices from Developer > Arena Boost.
"""
from typing import Any

from fastapi import APIRouter, Header, HTTPException
from pydantic import BaseModel, ConfigDict, Field

from app.boost_prices import effective_prices
from app.db import get_connection, get_schema_connection
from app.wallet import _ensure_wallet, require_wallet_owner

router = APIRouter()

PRICES_AC = {"aim_zoom": 1, "power_boost": 1, "retry_shot": 1, "extra_life": 1}
RUN_CAPS = {"aim_zoom": 1, "power_boost": 1, "retry_shot": 2, "extra_life": 1}

# Solo play only. Online 1v1 and shared-screen games never offer these.
CATALOG: dict[str, tuple[str, ...]] = {
    "basketball": ("retry_shot", "power_boost"),
    "bullseye": ("retry_shot", "aim_zoom"),
    "galaxy_blitz": ("extra_life", "power_boost"),
    "turbo_rush": ("extra_life", "power_boost"),
    "penalty_kings": ("retry_shot", "power_boost"),
    "strike_zone": ("retry_shot", "power_boost"),
    "cricket_smash": ("retry_shot", "power_boost"),
    "hyper_puck": ("extra_life",),
    "hyper_puck_v2": ("extra_life",),
    "pool_masters": ("retry_shot",),
    "spin_clash": ("extra_life",),
    "arrow_legends": ("retry_shot",),
    "mini_golf_paradise": ("retry_shot",),
}

# Far above honest play: the run limits allow at most a few purchases per run.
SPENDS_PER_MINUTE = 20
# A refused tap counts once a minute for each boost, and no wallet records more than this.
LOW_AC_TAPS_PER_MINUTE = 20
HISTORY_LIMIT = 20
ID_PATTERN = r"^[A-Za-z0-9_-]{8,64}$"


class SpendRequest(BaseModel):
    game: str = Field(max_length=32)
    boost: str = Field(max_length=32)
    run_id: str = Field(pattern=ID_PATTERN)
    key: str = Field(pattern=ID_PATTERN)
    # The price the player was shown. Never charged: a mismatch refuses the purchase.
    shown_cost: int | None = None


class SpendOut(BaseModel):
    balance: int
    cost: int
    uses: int
    cap: int
    replayed: bool


# The names players see, for developer reports. A test keeps them equal to the client's.
_NAMES = {"retry_shot": "Retry", "extra_life": "Extra Life", "aim_zoom": "Aim Zoom"}
_GAME_NAMES = {
    ("basketball", "power_boost"): "Hot Hand",
    ("galaxy_blitz", "power_boost"): "Overcharge",
    ("turbo_rush", "power_boost"): "Nitro",
    ("penalty_kings", "power_boost"): "Sweet Strike",
    ("strike_zone", "power_boost"): "Power Ball",
    ("cricket_smash", "power_boost"): "Power Bat",
    ("hyper_puck", "extra_life"): "Goal Save",
    ("hyper_puck_v2", "extra_life"): "Goal Save",
    ("spin_clash", "extra_life"): "Point Save",
}
BOOST_NAMES = {(game, boost): _GAME_NAMES.get((game, boost)) or _NAMES[boost]
               for game, boosts in CATALOG.items() for boost in boosts}


class LowAcTap(BaseModel):
    model_config = ConfigDict(extra="forbid")

    game: str = Field(max_length=32)
    boost: str = Field(max_length=32)


def default_prices() -> dict[tuple[str, str], int]:
    return {(game, boost): PRICES_AC[boost] for game, boosts in CATALOG.items() for boost in boosts}


def init_boosts() -> None:
    with get_schema_connection() as connection:
        # The AC spend ledger: one row for each charge.
        connection.execute(
            """
            CREATE TABLE IF NOT EXISTS boost_spends (
                id SERIAL PRIMARY KEY,
                wallet_id INTEGER NOT NULL REFERENCES wallets (id) ON DELETE CASCADE,
                idempotency_key TEXT NOT NULL,
                run_id TEXT NOT NULL,
                game TEXT NOT NULL,
                boost TEXT NOT NULL,
                reason TEXT NOT NULL,
                cost_ac INTEGER NOT NULL CHECK (cost_ac > 0),
                created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                UNIQUE (wallet_id, idempotency_key)
            )
            """
        )
        connection.execute(
            "CREATE INDEX IF NOT EXISTS boost_spends_wallet_time ON boost_spends (wallet_id, created_at)"
        )
        # Taps on a boost the wallet could not pay for: demand the price turned away.
        connection.execute(
            """
            CREATE TABLE IF NOT EXISTS boost_low_ac_taps (
                id SERIAL PRIMARY KEY,
                wallet_id INTEGER NOT NULL REFERENCES wallets (id) ON DELETE CASCADE,
                game TEXT NOT NULL,
                boost TEXT NOT NULL,
                cost_ac INTEGER NOT NULL,
                balance INTEGER NOT NULL,
                created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
            )
            """
        )
        connection.execute(
            "CREATE INDEX IF NOT EXISTS boost_low_ac_taps_wallet_time ON boost_low_ac_taps (wallet_id, created_at)"
        )
        connection.commit()


def _uses(connection: Any, wallet_id: int, run_id: str, boost: str) -> int:
    row = connection.execute(
        "SELECT COUNT(*) AS uses FROM boost_spends WHERE wallet_id = %s AND run_id = %s AND boost = %s",
        (wallet_id, run_id, boost),
    ).fetchone()
    return int(row["uses"])


def _record_low_ac_tap(connection: Any, wallet_id: int, game: str, boost: str, cost: int, balance: int) -> bool:
    """Record one refused tap. The caller holds the wallet row lock."""
    recent = connection.execute(
        """
        SELECT COUNT(*) AS total, COUNT(*) FILTER (WHERE game = %s AND boost = %s) AS same
        FROM boost_low_ac_taps WHERE wallet_id = %s AND created_at > NOW() - INTERVAL '60 seconds'
        """,
        (game, boost, wallet_id),
    ).fetchone()
    if int(recent["same"]) or int(recent["total"]) >= LOW_AC_TAPS_PER_MINUTE:
        return False
    connection.execute(
        "INSERT INTO boost_low_ac_taps (wallet_id, game, boost, cost_ac, balance) VALUES (%s, %s, %s, %s, %s)",
        (wallet_id, game, boost, cost, balance),
    )
    return True


def spend_boost(user_id: int | None, guest_id: str | None, request: SpendRequest) -> SpendOut:
    if request.boost not in CATALOG.get(request.game, ()):
        raise HTTPException(400, "That boost is not available for this game.")
    cap = RUN_CAPS[request.boost]
    with get_connection() as connection:
        wallet_id = int(_ensure_wallet(connection, user_id, guest_id)["id"])
        # One charge at a time per wallet: rapid taps queue here and then see each other.
        balance = int(connection.execute(
            "SELECT balance FROM wallets WHERE id = %s FOR UPDATE", (wallet_id,)
        ).fetchone()["balance"])
        previous = connection.execute(
            "SELECT game, boost, run_id, cost_ac FROM boost_spends WHERE wallet_id = %s AND idempotency_key = %s",
            (wallet_id, request.key),
        ).fetchone()
        if previous is not None:
            if (previous["game"], previous["boost"], previous["run_id"]) != (request.game, request.boost, request.run_id):
                raise HTTPException(409, "That purchase key was already used.")
            return SpendOut(balance=balance, cost=int(previous["cost_ac"]),
                            uses=_uses(connection, wallet_id, request.run_id, request.boost), cap=cap, replayed=True)
        recent = connection.execute(
            "SELECT COUNT(*) AS spends FROM boost_spends WHERE wallet_id = %s AND created_at > NOW() - INTERVAL '60 seconds'",
            (wallet_id,),
        ).fetchone()
        if int(recent["spends"]) >= SPENDS_PER_MINUTE:
            raise HTTPException(429, "Too many boosts. Try again in a minute.", headers={"Retry-After": "60"})
        price_key = (request.game, request.boost)
        cost = effective_prices(connection, {price_key: PRICES_AC[request.boost]})[price_key]
        if request.shown_cost is not None and request.shown_cost != cost:
            raise HTTPException(409, f"The price is now {cost} AC. Tap again to buy.")
        uses = _uses(connection, wallet_id, request.run_id, request.boost)
        if uses >= cap:
            raise HTTPException(409, "No uses of that boost are left this run.")
        updated = connection.execute(
            "UPDATE wallets SET balance = balance - %s WHERE id = %s AND balance >= %s RETURNING balance",
            (cost, wallet_id, cost),
        ).fetchone()
        if updated is None:
            _record_low_ac_tap(connection, wallet_id, request.game, request.boost, cost, balance)
            connection.commit()
            raise HTTPException(402, f"Not enough AC. This boost costs {cost} AC.")
        connection.execute(
            """
            INSERT INTO boost_spends (wallet_id, idempotency_key, run_id, game, boost, reason, cost_ac)
            VALUES (%s, %s, %s, %s, %s, %s, %s)
            """,
            (wallet_id, request.key, request.run_id, request.game, request.boost, f"boost_{request.boost}", cost),
        )
        connection.commit()
    return SpendOut(balance=int(updated["balance"]), cost=cost, uses=uses + 1, cap=cap, replayed=False)


@router.get("/api/wallet/boosts")
def boost_ledger(authorization: str | None = Header(default=None),
                 x_guest_id: str | None = Header(default=None, alias="X-Guest-Id")) -> dict[str, Any]:
    user_id, guest_id = require_wallet_owner(authorization, x_guest_id)
    with get_connection() as connection:
        wallet = _ensure_wallet(connection, user_id, guest_id)
        history = connection.execute(
            """
            SELECT game, boost, reason, cost_ac,
                   to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS created_at
            FROM boost_spends WHERE wallet_id = %s ORDER BY id DESC LIMIT %s
            """,
            (wallet["id"], HISTORY_LIMIT),
        ).fetchall()
        prices = effective_prices(connection, default_prices())
        connection.commit()
    return {
        "balance": int(wallet["balance"]),
        "catalog": {game: [{"boost": b, "cost": prices[(game, b)], "cap": RUN_CAPS[b]} for b in boosts]
                    for game, boosts in CATALOG.items()},
        "history": [dict(row) for row in history],
    }


@router.post("/api/wallet/boosts/spend", response_model=SpendOut)
def post_spend(payload: SpendRequest, authorization: str | None = Header(default=None),
               x_guest_id: str | None = Header(default=None, alias="X-Guest-Id")) -> SpendOut:
    user_id, guest_id = require_wallet_owner(authorization, x_guest_id)
    return spend_boost(user_id, guest_id, payload)


@router.post("/api/wallet/boosts/low-ac-tap")
def post_low_ac_tap(payload: LowAcTap, authorization: str | None = Header(default=None),
                    x_guest_id: str | None = Header(default=None, alias="X-Guest-Id")) -> dict[str, bool]:
    user_id, guest_id = require_wallet_owner(authorization, x_guest_id)
    if payload.boost not in CATALOG.get(payload.game, ()):
        raise HTTPException(400, "That boost is not available for this game.")
    with get_connection() as connection:
        wallet_id = int(_ensure_wallet(connection, user_id, guest_id)["id"])
        balance = int(connection.execute(
            "SELECT balance FROM wallets WHERE id = %s FOR UPDATE", (wallet_id,)
        ).fetchone()["balance"])
        key = (payload.game, payload.boost)
        cost = effective_prices(connection, {key: PRICES_AC[payload.boost]})[key]
        # The server decides whether the wallet was short; an affordable tap is not demand turned away.
        recorded = balance < cost and _record_low_ac_tap(
            connection, wallet_id, payload.game, payload.boost, cost, balance)
        connection.commit()
    return {"recorded": recorded}
