"""Developer overrides for Arena Boost prices.

A row replaces the default price of one boost in one game; no row means the
default applies. Only developers can read or change overrides.
"""
from typing import Any

from psycopg.types.json import Jsonb
from fastapi import APIRouter, Header, HTTPException
from pydantic import BaseModel, ConfigDict, Field, StrictInt

from app.auth import require_developer
from app.db import get_connection, get_schema_connection

router = APIRouter()

MIN_PRICE_AC = 1
MAX_PRICE_AC = 200
PRICE_STEP_AC = 1
SAVES_PER_MINUTE = 30
# One-time data changes, recorded in boost_price_migrations so each runs once per database.
RESET_TO_ONE_AC = "reset-all-to-1-ac"


class PriceChange(BaseModel):
    model_config = ConfigDict(extra="forbid")

    game: str = Field(max_length=32)
    boost: str = Field(max_length=32)
    # Null restores the default price.
    cost: StrictInt | None = Field(ge=MIN_PRICE_AC, le=MAX_PRICE_AC)


class PriceChanges(BaseModel):
    model_config = ConfigDict(extra="forbid")

    changes: list[PriceChange] = Field(min_length=1, max_length=64)


def init_boost_prices() -> None:
    with get_schema_connection() as connection:
        # Servers can start together. Take turns, so tables are created and data changes run once.
        connection.execute("SELECT pg_advisory_xact_lock(4, 1)")
        connection.execute(
            f"""
            CREATE TABLE IF NOT EXISTS boost_price_overrides (
                game TEXT NOT NULL,
                boost TEXT NOT NULL,
                cost_ac INTEGER NOT NULL CHECK (cost_ac BETWEEN {MIN_PRICE_AC} AND {MAX_PRICE_AC}),
                updated_by INTEGER REFERENCES users (id) ON DELETE SET NULL,
                updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                PRIMARY KEY (game, boost)
            )
            """
        )
        connection.execute(
            """
            CREATE TABLE IF NOT EXISTS boost_price_saves (
                user_id INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
                saved_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
            )
            """
        )
        _reset_to_one_ac(connection)
        # One row for each save that changed a live price, for the AC Economy trend.
        connection.execute(
            """
            CREATE TABLE IF NOT EXISTS boost_cost_changes (
                id SERIAL PRIMARY KEY,
                changed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                changed_by INTEGER REFERENCES users (id) ON DELETE SET NULL,
                changes JSONB NOT NULL
            )
            """
        )
        connection.commit()


def _reset_to_one_ac(connection: Any) -> None:
    """Put every boost back to the 1 AC default, once. Prices developers save later are kept.

    Older databases also carry the former 5 AC minimum and 5 AC step in the table's
    check, so the check is replaced in the same transaction.
    """
    connection.execute(
        """
        CREATE TABLE IF NOT EXISTS boost_price_migrations (
            name TEXT PRIMARY KEY,
            applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
        """
    )
    first = connection.execute(
        "INSERT INTO boost_price_migrations (name) VALUES (%s) ON CONFLICT DO NOTHING RETURNING name",
        (RESET_TO_ONE_AC,),
    ).fetchone()
    if not first:
        return
    connection.execute("DELETE FROM boost_price_overrides")
    connection.execute(
        "ALTER TABLE boost_price_overrides DROP CONSTRAINT IF EXISTS boost_price_overrides_cost_ac_check"
    )
    connection.execute(
        f"""
        ALTER TABLE boost_price_overrides ADD CONSTRAINT boost_price_overrides_cost_ac_check
        CHECK (cost_ac BETWEEN {MIN_PRICE_AC} AND {MAX_PRICE_AC})
        """
    )


def effective_prices(connection: Any, defaults: dict[tuple[str, str], int]) -> dict[tuple[str, str], int]:
    """The defaults with any developer override applied."""
    prices = dict(defaults)
    for row in connection.execute("SELECT game, boost, cost_ac FROM boost_price_overrides").fetchall():
        key = (row["game"], row["boost"])
        if key in prices:
            prices[key] = int(row["cost_ac"])
    return prices


def _listing(connection: Any) -> dict[str, Any]:
    from app.boosts import default_prices

    defaults = default_prices()
    live = effective_prices(connection, defaults)
    return {
        "min": MIN_PRICE_AC,
        "max": MAX_PRICE_AC,
        "step": PRICE_STEP_AC,
        "boosts": [
            {"game": game, "boost": boost, "default_cost": cost, "cost": live[(game, boost)]}
            for (game, boost), cost in defaults.items()
        ],
    }


@router.get("/api/dev/boosts")
def list_boost_prices(authorization: str | None = Header(default=None)) -> dict[str, Any]:
    require_developer(authorization)
    with get_connection() as connection:
        listing = _listing(connection)
        connection.commit()
    return listing


def _limit_saves(connection: Any, user_id: int) -> None:
    connection.execute("SELECT pg_advisory_xact_lock(3, %s)", (user_id,))
    connection.execute("DELETE FROM boost_price_saves WHERE saved_at < NOW() - INTERVAL '1 minute'")
    recent = connection.execute(
        "SELECT COUNT(*) AS saves FROM boost_price_saves WHERE user_id = %s", (user_id,)
    ).fetchone()
    if int(recent["saves"]) >= SAVES_PER_MINUTE:
        raise HTTPException(429, "Too many price changes. Try again in a minute.", headers={"Retry-After": "60"})
    connection.execute("INSERT INTO boost_price_saves (user_id) VALUES (%s)", (user_id,))


@router.put("/api/dev/boosts")
def save_boost_prices(payload: PriceChanges, authorization: str | None = Header(default=None)) -> dict[str, Any]:
    developer = require_developer(authorization)
    from app.boosts import default_prices

    defaults = default_prices()
    # Check every change before writing any of them.
    if any((change.game, change.boost) not in defaults for change in payload.changes):
        raise HTTPException(400, "Unknown game or boost.")
    user_id = int(developer["id"])
    with get_connection() as connection:
        _limit_saves(connection, user_id)
        # One save at a time, so each logged old price is the one that was replaced.
        connection.execute("SELECT pg_advisory_xact_lock(4, 0)")
        before = effective_prices(connection, defaults)
        for change in payload.changes:
            if change.cost is None or change.cost == defaults[(change.game, change.boost)]:
                connection.execute(
                    "DELETE FROM boost_price_overrides WHERE game = %s AND boost = %s", (change.game, change.boost)
                )
                continue
            connection.execute(
                """
                INSERT INTO boost_price_overrides (game, boost, cost_ac, updated_by)
                VALUES (%s, %s, %s, %s)
                ON CONFLICT (game, boost) DO UPDATE
                SET cost_ac = EXCLUDED.cost_ac, updated_by = EXCLUDED.updated_by, updated_at = NOW()
                """,
                (change.game, change.boost, change.cost, user_id),
            )
        after = effective_prices(connection, defaults)
        changed = [{"game": game, "boost": boost, "old_cost": before[(game, boost)], "new_cost": cost}
                   for (game, boost), cost in after.items() if cost != before[(game, boost)]]
        if changed:
            connection.execute(
                "INSERT INTO boost_cost_changes (changed_by, changes) VALUES (%s, %s)", (user_id, Jsonb(changed))
            )
        listing = _listing(connection)
        connection.commit()
    return listing
