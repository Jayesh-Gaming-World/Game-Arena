from typing import Any, Literal

from fastapi import APIRouter, Header, HTTPException
from pydantic import BaseModel, Field

from app.auth import user_from_authorization
from app.db import get_connection

CURRENCY_CODE = "AC"
CURRENCY_NAME = "Arena Currency"
STREAK_BADGE_LENGTH = 3

# Placeholder rewards until Arena Currency amounts are decided.
# Change only these values later; award logic reads this map.
BADGE_REWARD_AC: dict[str, int] = {
    "three_in_a_row": 15,
    "first_play": 10,
    "hot_hand": 25,
    "perfect_session": 50,
    "arena_voice": 20,
}

BadgeId = Literal["three_in_a_row", "first_play", "hot_hand", "perfect_session", "arena_voice"]

BADGES: list[dict[str, Any]] = [
    {
        "id": "three_in_a_row",
        "name": "Three in a Row",
        "description": "Make 3 Mini Basketball shots in a row.",
        "reward_ac": BADGE_REWARD_AC["three_in_a_row"],
    },
    {
        "id": "first_play",
        "name": "First Play",
        "description": "Start a Mini Basketball session.",
        "reward_ac": BADGE_REWARD_AC["first_play"],
    },
    {
        "id": "hot_hand",
        "name": "Hot Hand",
        "description": "Score 5 or more in a Mini Basketball session.",
        "reward_ac": BADGE_REWARD_AC["hot_hand"],
    },
    {
        "id": "perfect_session",
        "name": "Perfect Session",
        "description": "Make all 10 free throws in one session.",
        "reward_ac": BADGE_REWARD_AC["perfect_session"],
    },
    {
        "id": "arena_voice",
        "name": "Arena Voice",
        "description": "Send the first Game Arena feedback item.",
        "reward_ac": BADGE_REWARD_AC["arena_voice"],
    },
]

BADGE_BY_ID = {badge["id"]: badge for badge in BADGES}

router = APIRouter()


class BadgeOut(BaseModel):
    id: BadgeId
    name: str
    description: str
    reward_ac: int
    earned: bool
    earned_at: str | None = None


class WalletOut(BaseModel):
    currency: str
    currency_name: str
    balance: int
    newly_earned: list[BadgeOut]
    badges: list[BadgeOut]


class StreakReport(BaseModel):
    streak: int = Field(ge=0, le=10)


def init_wallet() -> None:
    with get_connection() as connection:
        connection.execute(
            """
            CREATE TABLE IF NOT EXISTS wallets (
                id SERIAL PRIMARY KEY,
                user_id INTEGER UNIQUE REFERENCES users (id) ON DELETE CASCADE,
                guest_id TEXT UNIQUE,
                player_name TEXT,
                balance INTEGER NOT NULL DEFAULT 0 CHECK (balance >= 0),
                created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                CHECK (
                    (user_id IS NOT NULL AND guest_id IS NULL)
                    OR (user_id IS NULL AND guest_id IS NOT NULL)
                )
            )
            """
        )
        connection.execute(
            """
            CREATE TABLE IF NOT EXISTS wallet_badges (
                id SERIAL PRIMARY KEY,
                wallet_id INTEGER NOT NULL REFERENCES wallets (id) ON DELETE CASCADE,
                badge_id TEXT NOT NULL,
                awarded_ac INTEGER NOT NULL,
                earned_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                UNIQUE (wallet_id, badge_id)
            )
            """
        )
        connection.commit()


def clean_guest_id(value: str | None) -> str | None:
    if value is None:
        return None
    cleaned = value.strip()
    if not cleaned:
        return None
    if len(cleaned) < 8 or len(cleaned) > 64:
        raise HTTPException(status_code=422, detail="Guest identity is not valid.")
    allowed = set("abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-")
    if any(char not in allowed for char in cleaned):
        raise HTTPException(status_code=422, detail="Guest identity is not valid.")
    return cleaned


def resolve_wallet_owner(
    authorization: str | None,
    guest_id: str | None,
) -> tuple[int | None, str | None]:
    user = user_from_authorization(authorization)
    if user is not None:
        return int(user["id"]), None
    cleaned = clean_guest_id(guest_id)
    if cleaned is None:
        return None, None
    return None, cleaned


def require_wallet_owner(
    authorization: str | None,
    guest_id: str | None,
) -> tuple[int | None, str | None]:
    user_id, cleaned_guest = resolve_wallet_owner(authorization, guest_id)
    if user_id is None and cleaned_guest is None:
        raise HTTPException(status_code=401, detail="Sign in or continue as a guest to load Arena Currency.")
    return user_id, cleaned_guest


def _earned_at_sql() -> str:
    return "to_char(earned_at AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')"


def _ensure_wallet(
    connection: Any,
    user_id: int | None,
    guest_id: str | None,
    player_name: str | None = None,
) -> dict[str, Any]:
    if user_id is not None:
        row = connection.execute(
            "SELECT id, balance FROM wallets WHERE user_id = %s",
            (user_id,),
        ).fetchone()
        if row is None:
            row = connection.execute(
                """
                INSERT INTO wallets (user_id, player_name, balance)
                VALUES (%s, %s, 0)
                RETURNING id, balance
                """,
                (user_id, player_name),
            ).fetchone()
        elif player_name:
            connection.execute(
                "UPDATE wallets SET player_name = %s WHERE id = %s",
                (player_name, row["id"]),
            )
        return row
    row = connection.execute(
        "SELECT id, balance FROM wallets WHERE guest_id = %s",
        (guest_id,),
    ).fetchone()
    if row is None:
        row = connection.execute(
            """
            INSERT INTO wallets (guest_id, player_name, balance)
            VALUES (%s, %s, 0)
            RETURNING id, balance
            """,
            (guest_id, player_name),
        ).fetchone()
    elif player_name:
        connection.execute(
            "UPDATE wallets SET player_name = %s WHERE id = %s",
            (player_name, row["id"]),
        )
    return row


def _badge_rows(connection: Any, wallet_id: int) -> dict[str, str]:
    rows = connection.execute(
        f"""
        SELECT badge_id, {_earned_at_sql()} AS earned_at
        FROM wallet_badges
        WHERE wallet_id = %s
        """,
        (wallet_id,),
    ).fetchall()
    return {row["badge_id"]: row["earned_at"] for row in rows}


def _badge_out(badge: dict[str, Any], earned_at: str | None) -> BadgeOut:
    return BadgeOut(
        id=badge["id"],
        name=badge["name"],
        description=badge["description"],
        reward_ac=int(badge["reward_ac"]),
        earned=earned_at is not None,
        earned_at=earned_at,
    )


def _wallet_payload(
    connection: Any,
    wallet: dict[str, Any],
    newly_earned: list[BadgeOut] | None = None,
) -> WalletOut:
    earned = _badge_rows(connection, int(wallet["id"]))
    return WalletOut(
        currency=CURRENCY_CODE,
        currency_name=CURRENCY_NAME,
        balance=int(wallet["balance"]),
        newly_earned=newly_earned or [],
        badges=[_badge_out(badge, earned.get(badge["id"])) for badge in BADGES],
    )


def load_wallet(
    user_id: int | None,
    guest_id: str | None,
    player_name: str | None = None,
) -> WalletOut:
    with get_connection() as connection:
        wallet = _ensure_wallet(connection, user_id, guest_id, player_name)
        payload = _wallet_payload(connection, wallet)
        connection.commit()
    return payload


def award_badges(
    user_id: int | None,
    guest_id: str | None,
    badge_ids: list[str],
    player_name: str | None = None,
) -> WalletOut | None:
    if user_id is None and guest_id is None:
        return None
    newly: list[BadgeOut] = []
    with get_connection() as connection:
        wallet = _ensure_wallet(connection, user_id, guest_id, player_name)
        locked = connection.execute(
            "SELECT id, balance FROM wallets WHERE id = %s FOR UPDATE",
            (wallet["id"],),
        ).fetchone()
        balance = int(locked["balance"])
        for badge_id in badge_ids:
            badge = BADGE_BY_ID.get(badge_id)
            if badge is None:
                continue
            inserted = connection.execute(
                f"""
                INSERT INTO wallet_badges (wallet_id, badge_id, awarded_ac)
                VALUES (%s, %s, %s)
                ON CONFLICT (wallet_id, badge_id) DO NOTHING
                RETURNING badge_id, awarded_ac, {_earned_at_sql()} AS earned_at
                """,
                (locked["id"], badge_id, badge["reward_ac"]),
            ).fetchone()
            if inserted is None:
                continue
            balance += int(inserted["awarded_ac"])
            newly.append(_badge_out(badge, inserted["earned_at"]))
        if newly:
            connection.execute(
                "UPDATE wallets SET balance = %s WHERE id = %s",
                (balance, locked["id"]),
            )
        wallet = {"id": locked["id"], "balance": balance}
        payload = _wallet_payload(connection, wallet, newly)
        connection.commit()
    return payload


def award_play_badges(
    authorization: str | None,
    guest_id: str | None,
    player_name: str | None = None,
) -> WalletOut | None:
    user_id, cleaned_guest = resolve_wallet_owner(authorization, guest_id)
    return award_badges(user_id, cleaned_guest, ["first_play"], player_name)


def award_streak_badge(
    authorization: str | None,
    guest_id: str | None,
    streak: int,
    player_name: str | None = None,
) -> WalletOut | None:
    user_id, cleaned_guest = resolve_wallet_owner(authorization, guest_id)
    if streak < STREAK_BADGE_LENGTH:
        if user_id is None and cleaned_guest is None:
            return None
        return load_wallet(user_id, cleaned_guest, player_name)
    return award_badges(user_id, cleaned_guest, ["three_in_a_row"], player_name)


def award_score_badges(
    authorization: str | None,
    guest_id: str | None,
    shots_made: int,
    shots_taken: int,
    score: int,
    max_streak: int = 0,
    player_name: str | None = None,
) -> WalletOut | None:
    user_id, cleaned_guest = resolve_wallet_owner(authorization, guest_id)
    badge_ids = ["first_play"]
    if max_streak >= STREAK_BADGE_LENGTH:
        badge_ids.append("three_in_a_row")
    if score >= 5:
        badge_ids.append("hot_hand")
    if score >= 10 and shots_taken >= 10 and shots_made >= 10:
        badge_ids.append("perfect_session")
    return award_badges(user_id, cleaned_guest, badge_ids, player_name)


def award_arena_feedback_badge(
    authorization: str | None,
    guest_id: str | None,
    player_name: str | None = None,
) -> WalletOut | None:
    user_id, cleaned_guest = resolve_wallet_owner(authorization, guest_id)
    return award_badges(user_id, cleaned_guest, ["arena_voice"], player_name)


@router.get("/api/wallet", response_model=WalletOut)
def get_wallet(
    authorization: str | None = Header(default=None),
    x_guest_id: str | None = Header(default=None, alias="X-Guest-Id"),
) -> WalletOut:
    user_id, guest_id = require_wallet_owner(authorization, x_guest_id)
    return load_wallet(user_id, guest_id)


@router.post("/api/wallet/play", response_model=WalletOut)
def record_play(
    authorization: str | None = Header(default=None),
    x_guest_id: str | None = Header(default=None, alias="X-Guest-Id"),
) -> WalletOut:
    user_id, guest_id = require_wallet_owner(authorization, x_guest_id)
    awarded = award_badges(user_id, guest_id, ["first_play"])
    if awarded is None:
        raise HTTPException(status_code=401, detail="Sign in or continue as a guest to load Arena Currency.")
    return awarded


@router.post("/api/wallet/streak", response_model=WalletOut)
def record_streak(
    payload: StreakReport,
    authorization: str | None = Header(default=None),
    x_guest_id: str | None = Header(default=None, alias="X-Guest-Id"),
) -> WalletOut:
    user_id, guest_id = require_wallet_owner(authorization, x_guest_id)
    awarded = award_streak_badge(authorization, x_guest_id, payload.streak)
    if awarded is None:
        raise HTTPException(status_code=401, detail="Sign in or continue as a guest to load Arena Currency.")
    return awarded
