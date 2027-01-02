from typing import Any, Literal

from fastapi import APIRouter, Header, HTTPException
from pydantic import BaseModel, Field

from app.auth import progress_scope, session_connection, user_from_authorization
from app.db import get_connection
from app.game_control import require_game_available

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
        "description": "Make 3 Fast Hoops shots in a row.",
        "reward_ac": BADGE_REWARD_AC["three_in_a_row"],
    },
    {
        "id": "first_play",
        "name": "First Play",
        "description": "Start a Fast Hoops session.",
        "reward_ac": BADGE_REWARD_AC["first_play"],
    },
    {
        "id": "hot_hand",
        "name": "Hot Hand",
        "description": "Score 5 or more in a Fast Hoops session.",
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

# Daily challenges replace badges as the way to earn AC by playing.
# Each Pacific-time day offers exactly one quest, picked deterministically from this rotation.
CHALLENGE_TIME_ZONE = "America/Los_Angeles"
DAILY_CHALLENGES: list[dict[str, Any]] = [
    {
        "id": "shoot_20",
        "name": "Take 20 Shots",
        "description": "Shoot 20 balls in total today, across all your games.",
        "metric": "shots_taken",
        "target": 20,
        "reward_ac": 20,
    },
    {
        "id": "make_10",
        "name": "Make 10",
        "description": "Make 10 shots in total today, across all your games.",
        "metric": "shots_made",
        "target": 10,
        "reward_ac": 15,
    },
    {
        "id": "streak_4",
        "name": "Hot Streak",
        "description": "Make 4 shots in a row today. Misses reset the streak, even between games.",
        "metric": "best_streak",
        "target": 4,
        "reward_ac": 20,
    },
    {
        "id": "games_2",
        "name": "Two Games",
        "description": "Finish 2 games of 10 shots today.",
        "metric": "games_finished",
        "target": 2,
        "reward_ac": 15,
    },
    {
        "id": "make_15",
        "name": "Sharpshooter",
        "description": "Make 15 shots in total today, across all your games.",
        "metric": "shots_made",
        "target": 15,
        "reward_ac": 25,
    },
]
CHALLENGE_BY_ID = {challenge["id"]: challenge for challenge in DAILY_CHALLENGES}

# Three additional quests are offered alongside the day's main challenge.
EXTRA_DAILY_CHALLENGES: list[dict[str, Any]] = [
    {
        "id": "shoot_10",
        "name": "Warm-Up",
        "description": "Shoot 10 balls in total today, across all your games.",
        "metric": "shots_taken",
        "target": 10,
        "reward_ac": 10,
    },
    {
        "id": "make_5",
        "name": "Find the Rim",
        "description": "Make 5 shots in total today, across all your games.",
        "metric": "shots_made",
        "target": 5,
        "reward_ac": 10,
    },
    {
        "id": "streak_2",
        "name": "Back-to-Back",
        "description": "Make 2 shots in a row today. Misses reset the streak, even between games.",
        "metric": "best_streak",
        "target": 2,
        "reward_ac": 10,
    },
    {
        "id": "games_1",
        "name": "Full Game",
        "description": "Finish 1 game of 10 shots today.",
        "metric": "games_finished",
        "target": 1,
        "reward_ac": 10,
    },
    {
        "id": "shoot_15",
        "name": "Keep Shooting",
        "description": "Shoot 15 balls in total today, across all your games.",
        "metric": "shots_taken",
        "target": 15,
        "reward_ac": 15,
    },
]
EXTRA_CHALLENGES_PER_DAY = 3


router = APIRouter()


class BadgeOut(BaseModel):
    id: BadgeId
    name: str
    description: str
    reward_ac: int
    earned: bool
    earned_at: str | None = None


class ChallengeOut(BaseModel):
    id: str
    name: str
    description: str
    metric: str
    reward_ac: int
    progress: int
    target: int
    completed: bool
    claimed: bool
    day: str
    resets_at: str


class QueuedReport(BaseModel):
    # Optional during rollout for clients that predate offline delivery.
    expected_scope: str | None = Field(default=None, max_length=80)

    def check_scope(self, user_id: int | None, guest_id: str | None) -> None:
        actual = progress_scope(user_id) if user_id is not None else f"guest:{guest_id}"
        if self.expected_scope is not None and self.expected_scope != actual:
            raise HTTPException(status_code=409, detail="The active wallet has changed.")


class ShotReport(QueuedReport):
    event_id: str = Field(min_length=8, max_length=80, pattern=r"^[A-Za-z0-9-]+$")
    made: bool
    session_finished: bool = False


class WalletOut(BaseModel):
    currency: str
    currency_name: str
    balance: int
    newly_earned: list[BadgeOut]
    badges: list[BadgeOut]
    challenge: ChallengeOut | None = None
    challenges: list[ChallengeOut] = []
    newly_completed: list[ChallengeOut] = []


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
        connection.execute(
            """
            CREATE TABLE IF NOT EXISTS daily_challenge_progress (
                id SERIAL PRIMARY KEY,
                wallet_id INTEGER NOT NULL REFERENCES wallets (id) ON DELETE CASCADE,
                day DATE NOT NULL,
                challenge_id TEXT NOT NULL,
                shots_taken INTEGER NOT NULL DEFAULT 0,
                shots_made INTEGER NOT NULL DEFAULT 0,
                current_streak INTEGER NOT NULL DEFAULT 0,
                best_streak INTEGER NOT NULL DEFAULT 0,
                games_finished INTEGER NOT NULL DEFAULT 0,
                claimed BOOLEAN NOT NULL DEFAULT FALSE,
                awarded_ac INTEGER NOT NULL DEFAULT 0,
                claimed_at TIMESTAMPTZ,
                updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                UNIQUE (wallet_id, day)
            )
            """
        )
        connection.execute(
            """
            CREATE TABLE IF NOT EXISTS daily_extra_challenge_claims (
                wallet_id INTEGER NOT NULL REFERENCES wallets (id) ON DELETE CASCADE,
                day DATE NOT NULL,
                challenge_id TEXT NOT NULL,
                awarded_ac INTEGER NOT NULL,
                claimed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                PRIMARY KEY (wallet_id, day, challenge_id)
            )
            """
        )
        connection.execute(
            """
            CREATE TABLE IF NOT EXISTS daily_extra_challenge_sets (
                wallet_id INTEGER NOT NULL REFERENCES wallets (id) ON DELETE CASCADE,
                day DATE NOT NULL,
                challenge_id TEXT NOT NULL,
                position INTEGER NOT NULL,
                PRIMARY KEY (wallet_id, day, challenge_id)
            )
            """
        )
        connection.execute(
            """
            CREATE TABLE IF NOT EXISTS daily_challenge_events (
                wallet_id INTEGER NOT NULL REFERENCES wallets (id) ON DELETE CASCADE,
                event_id TEXT NOT NULL,
                day DATE NOT NULL,
                created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                PRIMARY KEY (wallet_id, event_id)
            )
            """
        )
        connection.execute(
            """
            CREATE TABLE IF NOT EXISTS bullseye_challenge_progress (
                wallet_id INTEGER NOT NULL REFERENCES wallets (id) ON DELETE CASCADE,
                day DATE NOT NULL,
                darts_thrown INTEGER NOT NULL DEFAULT 0,
                games_finished INTEGER NOT NULL DEFAULT 0,
                bullseyes INTEGER NOT NULL DEFAULT 0,
                best_score INTEGER NOT NULL DEFAULT 0,
                current_score INTEGER NOT NULL DEFAULT 0,
                updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                PRIMARY KEY (wallet_id, day)
            )
            """
        )
        connection.execute(
            """
            CREATE TABLE IF NOT EXISTS bullseye_challenge_claims (
                wallet_id INTEGER NOT NULL REFERENCES wallets (id) ON DELETE CASCADE,
                day DATE NOT NULL,
                challenge_id TEXT NOT NULL,
                awarded_ac INTEGER NOT NULL,
                claimed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                PRIMARY KEY (wallet_id, day, challenge_id)
            )
            """
        )
        connection.execute(
            """
            CREATE TABLE IF NOT EXISTS bullseye_challenge_events (
                wallet_id INTEGER NOT NULL REFERENCES wallets (id) ON DELETE CASCADE,
                event_id TEXT NOT NULL,
                day DATE NOT NULL,
                created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                PRIMARY KEY (wallet_id, event_id)
            )
            """
        )
        connection.execute(
            """
            CREATE TABLE IF NOT EXISTS galaxy_challenge_progress (
                wallet_id INTEGER NOT NULL REFERENCES wallets (id) ON DELETE CASCADE,
                day DATE NOT NULL,
                kills INTEGER NOT NULL DEFAULT 0,
                games_finished INTEGER NOT NULL DEFAULT 0,
                bosses INTEGER NOT NULL DEFAULT 0,
                best_score INTEGER NOT NULL DEFAULT 0,
                updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                PRIMARY KEY (wallet_id, day)
            )
            """
        )
        connection.execute(
            """
            CREATE TABLE IF NOT EXISTS galaxy_challenge_claims (
                wallet_id INTEGER NOT NULL REFERENCES wallets (id) ON DELETE CASCADE,
                day DATE NOT NULL,
                challenge_id TEXT NOT NULL,
                awarded_ac INTEGER NOT NULL,
                claimed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                PRIMARY KEY (wallet_id, day, challenge_id)
            )
            """
        )
        connection.execute(
            """
            CREATE TABLE IF NOT EXISTS galaxy_challenge_events (
                wallet_id INTEGER NOT NULL REFERENCES wallets (id) ON DELETE CASCADE,
                event_id TEXT NOT NULL,
                day DATE NOT NULL,
                created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                PRIMARY KEY (wallet_id, event_id)
            )
            """
        )
        connection.execute(
            """
            CREATE TABLE IF NOT EXISTS turbo_challenge_progress (
                wallet_id INTEGER NOT NULL REFERENCES wallets (id) ON DELETE CASCADE,
                day DATE NOT NULL,
                distance INTEGER NOT NULL DEFAULT 0,
                games_finished INTEGER NOT NULL DEFAULT 0,
                near_misses INTEGER NOT NULL DEFAULT 0,
                best_score INTEGER NOT NULL DEFAULT 0,
                updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                PRIMARY KEY (wallet_id, day)
            )
            """
        )
        connection.execute(
            """
            CREATE TABLE IF NOT EXISTS turbo_challenge_claims (
                wallet_id INTEGER NOT NULL REFERENCES wallets (id) ON DELETE CASCADE,
                day DATE NOT NULL,
                challenge_id TEXT NOT NULL,
                awarded_ac INTEGER NOT NULL,
                claimed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                PRIMARY KEY (wallet_id, day, challenge_id)
            )
            """
        )
        connection.execute(
            """
            CREATE TABLE IF NOT EXISTS turbo_challenge_events (
                wallet_id INTEGER NOT NULL REFERENCES wallets (id) ON DELETE CASCADE,
                event_id TEXT NOT NULL,
                day DATE NOT NULL,
                created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                PRIMARY KEY (wallet_id, event_id)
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
    return _wallet_owner_from_user(user_from_authorization(authorization), guest_id)


def _wallet_owner_from_user(
    user: dict[str, Any] | None,
    guest_id: str | None,
) -> tuple[int | None, str | None]:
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
    return _require_resolved_wallet_owner(*resolve_wallet_owner(authorization, guest_id))


def _require_resolved_wallet_owner(
    user_id: int | None, cleaned_guest: str | None,
) -> tuple[int | None, str | None]:
    if user_id is None and cleaned_guest is None:
        raise HTTPException(status_code=401, detail="Sign in or continue as a guest to load Arena Currency.")
    return user_id, cleaned_guest


def transfer_guest_ac_to_new_account(connection: Any, user_id: int, guest_id: str | None) -> int:
    """Move a guest wallet's AC into an account that was just created by this sign-in.

    Only call this for a brand-new account, inside the transaction that created it.
    The guest balance moves (it is not copied), so the same guest AC can never be
    transferred twice, and the guest wallet keeps its row for later guest play.
    Returns the amount of AC moved.
    """
    if not guest_id:
        return 0
    guest = connection.execute(
        "SELECT id, balance FROM wallets WHERE guest_id = %s FOR UPDATE",
        (guest_id,),
    ).fetchone()
    if guest is None:
        return 0
    # Cars move even when the guest spent every AC on them.
    from app.garage import transfer_guest_garage

    transfer_guest_garage(connection, user_id, int(guest["id"]))
    amount = int(guest["balance"])
    if amount <= 0 and connection.execute(
        "SELECT 1 FROM game_play_segments WHERE wallet_id = %s LIMIT 1", (guest["id"],),
    ).fetchone() is None:
        return 0
    account = _ensure_wallet(connection, user_id, None)
    from app.game_metrics import transfer_guest_play

    transfer_guest_play(connection, int(guest["id"]), int(account["id"]))
    if amount <= 0:
        return 0
    connection.execute(
        "UPDATE wallets SET balance = balance + %s WHERE id = %s",
        (amount, account["id"]),
    )
    connection.execute(
        "UPDATE wallets SET balance = 0 WHERE id = %s",
        (guest["id"],),
    )
    return amount


def _earned_at_sql() -> str:
    return "to_char(earned_at AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')"


def _ensure_wallet(
    connection: Any,
    user_id: int | None,
    guest_id: str | None,
    player_name: str | None = None,
) -> dict[str, Any]:
    # Keep established wallets read-only on lookup. Two first requests may
    # both miss the row, so let the unique owner key arbitrate creation.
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
                ON CONFLICT (user_id) DO UPDATE
                SET player_name = COALESCE(NULLIF(EXCLUDED.player_name, ''), wallets.player_name)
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
            ON CONFLICT (guest_id) DO UPDATE
            SET player_name = COALESCE(NULLIF(EXCLUDED.player_name, ''), wallets.player_name)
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
    challenges, newly_completed = _challenge_state(connection, int(wallet["id"]))
    challenge = challenges[0]
    if newly_completed:
        balance_row = connection.execute(
            "SELECT balance FROM wallets WHERE id = %s", (wallet["id"],)
        ).fetchone()
        wallet = {"id": wallet["id"], "balance": int(balance_row["balance"])}
    return WalletOut(
        currency=CURRENCY_CODE,
        currency_name=CURRENCY_NAME,
        balance=int(wallet["balance"]),
        newly_earned=newly_earned or [],
        badges=[_badge_out(badge, earned.get(badge["id"])) for badge in BADGES],
        challenge=challenge,
        challenges=challenges,
        newly_completed=newly_completed,
    )


def _today(connection: Any) -> tuple[Any, str]:
    row = connection.execute(
        f"""
        SELECT
            (NOW() AT TIME ZONE '{CHALLENGE_TIME_ZONE}')::date AS day,
            to_char(
                ((((NOW() AT TIME ZONE '{CHALLENGE_TIME_ZONE}')::date + 1)::timestamp
                    AT TIME ZONE '{CHALLENGE_TIME_ZONE}') AT TIME ZONE 'UTC'),
                'YYYY-MM-DD"T"HH24:MI:SS"Z"'
            ) AS resets_at
        """
    ).fetchone()
    return row["day"], row["resets_at"]


def _challenge_for_day(day: Any) -> dict[str, Any]:
    return DAILY_CHALLENGES[day.toordinal() % len(DAILY_CHALLENGES)]


def _ensure_progress(connection: Any, wallet_id: int, day: Any) -> dict[str, Any]:
    connection.execute(
        """
        INSERT INTO daily_challenge_progress (wallet_id, day, challenge_id)
        VALUES (%s, %s, %s)
        ON CONFLICT (wallet_id, day) DO NOTHING
        """,
        (wallet_id, day, _challenge_for_day(day)["id"]),
    )
    return connection.execute(
        """
        SELECT * FROM daily_challenge_progress
        WHERE wallet_id = %s AND day = %s
        FOR UPDATE
        """,
        (wallet_id, day),
    ).fetchone()


def _extra_challenges_for_day(day: Any, primary_id: str) -> list[dict[str, Any]]:
    pool = [challenge for challenge in EXTRA_DAILY_CHALLENGES if challenge["id"] != primary_id]
    start = day.toordinal() % len(pool)
    return [pool[(start + offset) % len(pool)] for offset in range(EXTRA_CHALLENGES_PER_DAY)]


def _extra_challenges(connection: Any, wallet_id: int, day: Any, primary_id: str) -> list[dict[str, Any]]:
    existing = connection.execute(
        """
        SELECT challenge_id FROM daily_extra_challenge_sets
        WHERE wallet_id = %s AND day = %s
        ORDER BY position
        """,
        (wallet_id, day),
    ).fetchall()
    if not existing:
        for position, challenge in enumerate(_extra_challenges_for_day(day, primary_id)):
            connection.execute(
                """
                INSERT INTO daily_extra_challenge_sets (wallet_id, day, challenge_id, position)
                VALUES (%s, %s, %s, %s)
                ON CONFLICT (wallet_id, day, challenge_id) DO NOTHING
                """,
                (wallet_id, day, challenge["id"], position),
            )
        existing = connection.execute(
            """
            SELECT challenge_id FROM daily_extra_challenge_sets
            WHERE wallet_id = %s AND day = %s
            ORDER BY position
            """,
            (wallet_id, day),
        ).fetchall()
    extras = {challenge["id"]: challenge for challenge in EXTRA_DAILY_CHALLENGES}
    return [extras[row["challenge_id"]] for row in existing if row["challenge_id"] in extras]


def _challenge_out(
    challenge: dict[str, Any],
    row: dict[str, Any],
    day: Any,
    resets_at: str,
    claimed: bool | None = None,
) -> ChallengeOut:
    target = int(challenge["target"])
    progress = min(int(row[challenge["metric"]]), target)
    claimed = bool(row["claimed"]) if claimed is None else claimed
    return ChallengeOut(
        id=challenge["id"],
        name=challenge["name"],
        description=challenge["description"],
        metric=challenge["metric"],
        reward_ac=int(challenge["reward_ac"]),
        progress=progress,
        target=target,
        completed=claimed or int(row[challenge["metric"]]) >= target,
        claimed=claimed,
        day=day.isoformat(),
        resets_at=resets_at,
    )


def _challenge_state(
    connection: Any,
    wallet_id: int,
) -> tuple[list[ChallengeOut], list[ChallengeOut]]:
    """Return today's challenges and award each reward once if its target has been reached."""
    day, resets_at = _today(connection)
    connection.execute("SELECT id FROM wallets WHERE id = %s FOR UPDATE", (wallet_id,))
    row = dict(_ensure_progress(connection, wallet_id, day))
    challenge = CHALLENGE_BY_ID.get(row["challenge_id"]) or _challenge_for_day(day)
    newly: list[ChallengeOut] = []
    if not row["claimed"] and int(row[challenge["metric"]]) >= int(challenge["target"]):
        claimed = connection.execute(
            """
            UPDATE daily_challenge_progress
            SET claimed = TRUE, claimed_at = NOW(), awarded_ac = %s, updated_at = NOW()
            WHERE id = %s AND claimed = FALSE
            RETURNING id
            """,
            (challenge["reward_ac"], row["id"]),
        ).fetchone()
        if claimed is not None:
            connection.execute(
                "UPDATE wallets SET balance = balance + %s WHERE id = %s",
                (challenge["reward_ac"], wallet_id),
            )
            row["claimed"] = True
            newly.append(_challenge_out(challenge, row, day, resets_at))
    challenges = [_challenge_out(challenge, row, day, resets_at)]

    extras = _extra_challenges(connection, wallet_id, day, challenge["id"])
    claimed_extras = {
        item["challenge_id"]
        for item in connection.execute(
            """
            SELECT challenge_id FROM daily_extra_challenge_claims
            WHERE wallet_id = %s AND day = %s
            """,
            (wallet_id, day),
        ).fetchall()
    }
    for extra in extras:
        already = extra["id"] in claimed_extras
        if not already and int(row[extra["metric"]]) >= int(extra["target"]):
            claimed = connection.execute(
                """
                INSERT INTO daily_extra_challenge_claims (wallet_id, day, challenge_id, awarded_ac)
                VALUES (%s, %s, %s, %s)
                ON CONFLICT (wallet_id, day, challenge_id) DO NOTHING
                RETURNING challenge_id
                """,
                (wallet_id, day, extra["id"], extra["reward_ac"]),
            ).fetchone()
            if claimed is not None:
                connection.execute(
                    "UPDATE wallets SET balance = balance + %s WHERE id = %s",
                    (extra["reward_ac"], wallet_id),
                )
                already = True
                newly.append(_challenge_out(extra, row, day, resets_at, claimed=True))
        challenges.append(_challenge_out(extra, row, day, resets_at, claimed=already))
    return challenges, newly


def record_shot(
    user_id: int | None,
    guest_id: str | None,
    event_id: str,
    made: bool,
    session_finished: bool,
) -> WalletOut:
    with get_connection() as connection:
        require_game_available(connection, "basketball")
        wallet = _ensure_wallet(connection, user_id, guest_id)
        wallet_id = int(wallet["id"])
        connection.execute("SELECT id FROM wallets WHERE id = %s FOR UPDATE", (wallet_id,))
        day, _resets_at = _today(connection)
        inserted = connection.execute(
            """
            INSERT INTO daily_challenge_events (wallet_id, event_id, day)
            VALUES (%s, %s, %s)
            ON CONFLICT (wallet_id, event_id) DO NOTHING
            RETURNING event_id
            """,
            (wallet_id, event_id, day),
        ).fetchone()
        if inserted is not None:
            row = _ensure_progress(connection, wallet_id, day)
            streak = int(row["current_streak"]) + 1 if made else 0
            connection.execute(
                """
                UPDATE daily_challenge_progress
                SET shots_taken = shots_taken + 1,
                    shots_made = shots_made + %s,
                    current_streak = %s,
                    best_streak = GREATEST(best_streak, %s),
                    games_finished = games_finished + %s,
                    updated_at = NOW()
                WHERE id = %s
                """,
                (1 if made else 0, streak, streak, 1 if session_finished else 0, row["id"]),
            )
        wallet = connection.execute(
            "SELECT id, balance FROM wallets WHERE id = %s", (wallet_id,)
        ).fetchone()
        payload = _wallet_payload(connection, wallet)
        connection.commit()
    return payload


def load_wallet(
    user_id: int | None,
    guest_id: str | None,
    player_name: str | None = None,
    *,
    game: str | None = None,
) -> WalletOut:
    with get_connection() as connection:
        return _load_wallet_on(connection, user_id, guest_id, player_name, game=game)


def _load_wallet_on(
    connection: Any,
    user_id: int | None,
    guest_id: str | None,
    player_name: str | None = None,
    *,
    game: str | None = None,
) -> WalletOut:
    if game is not None:
        require_game_available(connection, game)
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
    with session_connection(authorization) as (user, connection):
        user_id, guest_id = _require_resolved_wallet_owner(*_wallet_owner_from_user(user, x_guest_id))
        if connection is None:
            # Unauthenticated guests still use the normal wallet transaction;
            # a rejected request never opens a connection unnecessarily.
            return load_wallet(user_id, guest_id)
        return _load_wallet_on(connection, user_id, guest_id)


@router.post("/api/wallet/play", response_model=WalletOut)
def record_play(
    authorization: str | None = Header(default=None),
    x_guest_id: str | None = Header(default=None, alias="X-Guest-Id"),
) -> WalletOut:
    user_id, guest_id = require_wallet_owner(authorization, x_guest_id)
    return load_wallet(user_id, guest_id, game="basketball")


@router.post("/api/wallet/streak", response_model=WalletOut)
def record_streak(
    payload: StreakReport,
    authorization: str | None = Header(default=None),
    x_guest_id: str | None = Header(default=None, alias="X-Guest-Id"),
) -> WalletOut:
    user_id, guest_id = require_wallet_owner(authorization, x_guest_id)
    return load_wallet(user_id, guest_id, game="basketball")


@router.post("/api/wallet/shot", response_model=WalletOut)
def record_challenge_shot(
    payload: ShotReport,
    authorization: str | None = Header(default=None),
    x_guest_id: str | None = Header(default=None, alias="X-Guest-Id"),
) -> WalletOut:
    user_id, guest_id = require_wallet_owner(authorization, x_guest_id)
    payload.check_scope(user_id, guest_id)
    return record_shot(user_id, guest_id, payload.event_id, payload.made, payload.session_finished)

# Bullseye has its own daily challenges, tracked separately from Fast Hoops.
BULLSEYE_CHALLENGES: list[dict[str, Any]] = [
    {
        "id": "bullseye_throw_10",
        "name": "Warm-Up Throws",
        "description": "Throw 10 darts in Bullseye today.",
        "metric": "darts_thrown",
        "target": 10,
        "reward_ac": 10,
    },
    {
        "id": "bullseye_game_1",
        "name": "Full Game",
        "description": "Finish 1 game of 5 darts in Bullseye today.",
        "metric": "games_finished",
        "target": 1,
        "reward_ac": 10,
    },
    {
        "id": "bullseye_hit_1",
        "name": "Hit the Bull",
        "description": "Land 1 bullseye in Bullseye today.",
        "metric": "bullseyes",
        "target": 1,
        "reward_ac": 15,
    },
    {
        "id": "bullseye_score_180",
        "name": "Score 180",
        "description": "Score 180 points or higher in one Bullseye game today.",
        "metric": "best_score",
        "target": 180,
        "reward_ac": 15,
    },
]


class BullseyeDartReport(QueuedReport):
    event_id: str = Field(min_length=8, max_length=80, pattern=r"^[A-Za-z0-9-]+$")
    score: int = Field(ge=0, le=50)
    bullseye: bool = False
    game_finished: bool = False
    game_score: int | None = Field(default=None, ge=0, le=250)


def _bullseye_state(connection: Any, wallet_id: int) -> tuple[list[ChallengeOut], list[ChallengeOut]]:
    day, resets_at = _today(connection)
    connection.execute("SELECT id FROM wallets WHERE id = %s FOR UPDATE", (wallet_id,))
    connection.execute(
        """
        INSERT INTO bullseye_challenge_progress (wallet_id, day)
        VALUES (%s, %s)
        ON CONFLICT (wallet_id, day) DO NOTHING
        """,
        (wallet_id, day),
    )
    row = dict(
        connection.execute(
            "SELECT * FROM bullseye_challenge_progress WHERE wallet_id = %s AND day = %s FOR UPDATE",
            (wallet_id, day),
        ).fetchone()
    )
    claimed_ids = {
        item["challenge_id"]
        for item in connection.execute(
            "SELECT challenge_id FROM bullseye_challenge_claims WHERE wallet_id = %s AND day = %s",
            (wallet_id, day),
        ).fetchall()
    }
    challenges: list[ChallengeOut] = []
    newly: list[ChallengeOut] = []
    for challenge in BULLSEYE_CHALLENGES:
        claimed = challenge["id"] in claimed_ids
        if not claimed and int(row[challenge["metric"]]) >= int(challenge["target"]):
            inserted = connection.execute(
                """
                INSERT INTO bullseye_challenge_claims (wallet_id, day, challenge_id, awarded_ac)
                VALUES (%s, %s, %s, %s)
                ON CONFLICT (wallet_id, day, challenge_id) DO NOTHING
                RETURNING challenge_id
                """,
                (wallet_id, day, challenge["id"], challenge["reward_ac"]),
            ).fetchone()
            if inserted is not None:
                connection.execute(
                    "UPDATE wallets SET balance = balance + %s WHERE id = %s",
                    (challenge["reward_ac"], wallet_id),
                )
                claimed = True
                newly.append(_challenge_out(challenge, row, day, resets_at, claimed=True))
        challenges.append(_challenge_out(challenge, row, day, resets_at, claimed=claimed))
    return challenges, newly


def _bullseye_payload(connection: Any, wallet_id: int) -> WalletOut:
    earned = _badge_rows(connection, wallet_id)
    challenges, newly = _bullseye_state(connection, wallet_id)
    balance = connection.execute("SELECT balance FROM wallets WHERE id = %s", (wallet_id,)).fetchone()
    return WalletOut(
        currency=CURRENCY_CODE,
        currency_name=CURRENCY_NAME,
        balance=int(balance["balance"]),
        newly_earned=[],
        badges=[_badge_out(badge, earned.get(badge["id"])) for badge in BADGES],
        challenge=challenges[0],
        challenges=challenges,
        newly_completed=newly,
    )


def load_bullseye_wallet(user_id: int | None, guest_id: str | None) -> WalletOut:
    with get_connection() as connection:
        require_game_available(connection, "bullseye")
        wallet = _ensure_wallet(connection, user_id, guest_id)
        payload = _bullseye_payload(connection, int(wallet["id"]))
        connection.commit()
    return payload


def record_bullseye_dart(
    user_id: int | None,
    guest_id: str | None,
    event_id: str,
    score: int,
    bullseye: bool,
    game_finished: bool,
    game_score: int | None = None,
) -> WalletOut:
    with get_connection() as connection:
        require_game_available(connection, "bullseye")
        wallet = _ensure_wallet(connection, user_id, guest_id)
        wallet_id = int(wallet["id"])
        connection.execute("SELECT id FROM wallets WHERE id = %s FOR UPDATE", (wallet_id,))
        day, _resets_at = _today(connection)
        inserted = connection.execute(
            """
            INSERT INTO bullseye_challenge_events (wallet_id, event_id, day)
            VALUES (%s, %s, %s)
            ON CONFLICT (wallet_id, event_id) DO NOTHING
            RETURNING event_id
            """,
            (wallet_id, event_id, day),
        ).fetchone()
        if inserted is not None:
            connection.execute(
                """
                INSERT INTO bullseye_challenge_progress (wallet_id, day)
                VALUES (%s, %s)
                ON CONFLICT (wallet_id, day) DO NOTHING
                """,
                (wallet_id, day),
            )
            # The game score comes from the client, so an abandoned game never carries into the next one.
            connection.execute(
                """
                UPDATE bullseye_challenge_progress
                SET darts_thrown = darts_thrown + 1,
                    bullseyes = bullseyes + %s,
                    best_score = GREATEST(best_score, %s),
                    games_finished = games_finished + %s,
                    updated_at = NOW()
                WHERE wallet_id = %s AND day = %s
                """,
                (
                    1 if bullseye else 0,
                    score if game_score is None else game_score,
                    1 if game_finished else 0,
                    wallet_id,
                    day,
                ),
            )
        payload = _bullseye_payload(connection, wallet_id)
        connection.commit()
    return payload


@router.get("/api/wallet/bullseye", response_model=WalletOut)
def get_bullseye_wallet(
    authorization: str | None = Header(default=None),
    x_guest_id: str | None = Header(default=None, alias="X-Guest-Id"),
) -> WalletOut:
    user_id, guest_id = require_wallet_owner(authorization, x_guest_id)
    return load_bullseye_wallet(user_id, guest_id)


@router.post("/api/wallet/bullseye", response_model=WalletOut)
def record_bullseye(
    payload: BullseyeDartReport,
    authorization: str | None = Header(default=None),
    x_guest_id: str | None = Header(default=None, alias="X-Guest-Id"),
) -> WalletOut:
    user_id, guest_id = require_wallet_owner(authorization, x_guest_id)
    payload.check_scope(user_id, guest_id)
    return record_bullseye_dart(
        user_id,
        guest_id,
        payload.event_id,
        payload.score,
        payload.bullseye,
        payload.game_finished,
        payload.game_score,
    )


# Galaxy Blitz also keeps its own daily challenges.
GALAXY_CHALLENGES: list[dict[str, Any]] = [
    {
        "id": "galaxy_kills_40",
        "name": "Target Practice",
        "description": "Destroy 40 asteroids or ships in Galaxy Blitz today.",
        "metric": "kills",
        "target": 40,
        "reward_ac": 10,
    },
    {
        "id": "galaxy_game_1",
        "name": "First Mission",
        "description": "Finish 1 game of Galaxy Blitz today.",
        "metric": "games_finished",
        "target": 1,
        "reward_ac": 10,
    },
    {
        "id": "galaxy_boss_1",
        "name": "Mothership Down",
        "description": "Destroy 1 mothership in Galaxy Blitz today.",
        "metric": "bosses",
        "target": 1,
        "reward_ac": 15,
    },
    {
        "id": "galaxy_score_5000",
        "name": "Ace Pilot",
        "description": "Score 5000 points or higher in one Galaxy Blitz game today.",
        "metric": "best_score",
        "target": 5000,
        "reward_ac": 15,
    },
]


class GalaxyReport(QueuedReport):
    event_id: str = Field(min_length=8, max_length=80, pattern=r"^[A-Za-z0-9-]+$")
    kills: int = Field(default=0, ge=0, le=1000)
    bosses: int = Field(default=0, ge=0, le=50)
    game_finished: bool = False
    game_score: int = Field(default=0, ge=0, le=10_000_000)


def _galaxy_state(connection: Any, wallet_id: int) -> tuple[list[ChallengeOut], list[ChallengeOut]]:
    day, resets_at = _today(connection)
    connection.execute("SELECT id FROM wallets WHERE id = %s FOR UPDATE", (wallet_id,))
    connection.execute(
        """
        INSERT INTO galaxy_challenge_progress (wallet_id, day)
        VALUES (%s, %s)
        ON CONFLICT (wallet_id, day) DO NOTHING
        """,
        (wallet_id, day),
    )
    row = dict(
        connection.execute(
            "SELECT * FROM galaxy_challenge_progress WHERE wallet_id = %s AND day = %s FOR UPDATE",
            (wallet_id, day),
        ).fetchone()
    )
    claimed_ids = {
        item["challenge_id"]
        for item in connection.execute(
            "SELECT challenge_id FROM galaxy_challenge_claims WHERE wallet_id = %s AND day = %s",
            (wallet_id, day),
        ).fetchall()
    }
    challenges: list[ChallengeOut] = []
    newly: list[ChallengeOut] = []
    for challenge in GALAXY_CHALLENGES:
        claimed = challenge["id"] in claimed_ids
        if not claimed and int(row[challenge["metric"]]) >= int(challenge["target"]):
            inserted = connection.execute(
                """
                INSERT INTO galaxy_challenge_claims (wallet_id, day, challenge_id, awarded_ac)
                VALUES (%s, %s, %s, %s)
                ON CONFLICT (wallet_id, day, challenge_id) DO NOTHING
                RETURNING challenge_id
                """,
                (wallet_id, day, challenge["id"], challenge["reward_ac"]),
            ).fetchone()
            if inserted is not None:
                connection.execute(
                    "UPDATE wallets SET balance = balance + %s WHERE id = %s",
                    (challenge["reward_ac"], wallet_id),
                )
                claimed = True
                newly.append(_challenge_out(challenge, row, day, resets_at, claimed=True))
        challenges.append(_challenge_out(challenge, row, day, resets_at, claimed=claimed))
    return challenges, newly


def _galaxy_payload(connection: Any, wallet_id: int) -> WalletOut:
    earned = _badge_rows(connection, wallet_id)
    challenges, newly = _galaxy_state(connection, wallet_id)
    balance = connection.execute("SELECT balance FROM wallets WHERE id = %s", (wallet_id,)).fetchone()
    return WalletOut(
        currency=CURRENCY_CODE,
        currency_name=CURRENCY_NAME,
        balance=int(balance["balance"]),
        newly_earned=[],
        badges=[_badge_out(badge, earned.get(badge["id"])) for badge in BADGES],
        challenge=challenges[0],
        challenges=challenges,
        newly_completed=newly,
    )


def load_galaxy_wallet(user_id: int | None, guest_id: str | None) -> WalletOut:
    with get_connection() as connection:
        require_game_available(connection, "galaxy_blitz")
        wallet = _ensure_wallet(connection, user_id, guest_id)
        payload = _galaxy_payload(connection, int(wallet["id"]))
        connection.commit()
    return payload


def record_galaxy_progress(user_id: int | None, guest_id: str | None, report: GalaxyReport) -> WalletOut:
    with get_connection() as connection:
        require_game_available(connection, "galaxy_blitz")
        wallet = _ensure_wallet(connection, user_id, guest_id)
        wallet_id = int(wallet["id"])
        connection.execute("SELECT id FROM wallets WHERE id = %s FOR UPDATE", (wallet_id,))
        day, _resets_at = _today(connection)
        inserted = connection.execute(
            """
            INSERT INTO galaxy_challenge_events (wallet_id, event_id, day)
            VALUES (%s, %s, %s)
            ON CONFLICT (wallet_id, event_id) DO NOTHING
            RETURNING event_id
            """,
            (wallet_id, report.event_id, day),
        ).fetchone()
        if inserted is not None:
            connection.execute(
                """
                INSERT INTO galaxy_challenge_progress (wallet_id, day)
                VALUES (%s, %s)
                ON CONFLICT (wallet_id, day) DO NOTHING
                """,
                (wallet_id, day),
            )
            connection.execute(
                """
                UPDATE galaxy_challenge_progress
                SET kills = kills + %s,
                    bosses = bosses + %s,
                    best_score = GREATEST(best_score, %s),
                    games_finished = games_finished + %s,
                    updated_at = NOW()
                WHERE wallet_id = %s AND day = %s
                """,
                (report.kills, report.bosses, report.game_score, 1 if report.game_finished else 0, wallet_id, day),
            )
        payload = _galaxy_payload(connection, wallet_id)
        connection.commit()
    return payload


@router.get("/api/wallet/galaxy", response_model=WalletOut)
def get_galaxy_wallet(
    authorization: str | None = Header(default=None),
    x_guest_id: str | None = Header(default=None, alias="X-Guest-Id"),
) -> WalletOut:
    user_id, guest_id = require_wallet_owner(authorization, x_guest_id)
    return load_galaxy_wallet(user_id, guest_id)


@router.post("/api/wallet/galaxy", response_model=WalletOut)
def record_galaxy(
    payload: GalaxyReport,
    authorization: str | None = Header(default=None),
    x_guest_id: str | None = Header(default=None, alias="X-Guest-Id"),
) -> WalletOut:
    user_id, guest_id = require_wallet_owner(authorization, x_guest_id)
    payload.check_scope(user_id, guest_id)
    return record_galaxy_progress(user_id, guest_id, payload)


# Turbo Rush has its own daily challenges too.
TURBO_CHALLENGES: list[dict[str, Any]] = [
    {
        "id": "turbo_distance_5000",
        "name": "Coast Cruiser",
        "description": "Drive 5,000 metres in Turbo Rush today.",
        "metric": "distance",
        "target": 5000,
        "reward_ac": 10,
    },
    {
        "id": "turbo_game_1",
        "name": "First Lap",
        "description": "Finish 1 run of Turbo Rush today.",
        "metric": "games_finished",
        "target": 1,
        "reward_ac": 10,
    },
    {
        "id": "turbo_near_15",
        "name": "Close Shave",
        "description": "Make 15 near misses in Turbo Rush today.",
        "metric": "near_misses",
        "target": 15,
        "reward_ac": 15,
    },
    {
        "id": "turbo_score_5000",
        "name": "Speed Demon",
        "description": "Score 5000 points or higher in one Turbo Rush run today.",
        "metric": "best_score",
        "target": 5000,
        "reward_ac": 15,
    },
]


class TurboReport(QueuedReport):
    event_id: str = Field(min_length=8, max_length=80, pattern=r"^[A-Za-z0-9-]+$")
    distance: int = Field(default=0, ge=0, le=100_000)
    near_misses: int = Field(default=0, ge=0, le=1000)
    game_finished: bool = False
    game_score: int = Field(default=0, ge=0, le=10_000_000)


def _turbo_state(connection: Any, wallet_id: int) -> tuple[list[ChallengeOut], list[ChallengeOut]]:
    day, resets_at = _today(connection)
    connection.execute("SELECT id FROM wallets WHERE id = %s FOR UPDATE", (wallet_id,))
    connection.execute(
        """
        INSERT INTO turbo_challenge_progress (wallet_id, day)
        VALUES (%s, %s)
        ON CONFLICT (wallet_id, day) DO NOTHING
        """,
        (wallet_id, day),
    )
    row = dict(
        connection.execute(
            "SELECT * FROM turbo_challenge_progress WHERE wallet_id = %s AND day = %s FOR UPDATE",
            (wallet_id, day),
        ).fetchone()
    )
    claimed_ids = {
        item["challenge_id"]
        for item in connection.execute(
            "SELECT challenge_id FROM turbo_challenge_claims WHERE wallet_id = %s AND day = %s",
            (wallet_id, day),
        ).fetchall()
    }
    challenges: list[ChallengeOut] = []
    newly: list[ChallengeOut] = []
    for challenge in TURBO_CHALLENGES:
        claimed = challenge["id"] in claimed_ids
        if not claimed and int(row[challenge["metric"]]) >= int(challenge["target"]):
            inserted = connection.execute(
                """
                INSERT INTO turbo_challenge_claims (wallet_id, day, challenge_id, awarded_ac)
                VALUES (%s, %s, %s, %s)
                ON CONFLICT (wallet_id, day, challenge_id) DO NOTHING
                RETURNING challenge_id
                """,
                (wallet_id, day, challenge["id"], challenge["reward_ac"]),
            ).fetchone()
            if inserted is not None:
                connection.execute(
                    "UPDATE wallets SET balance = balance + %s WHERE id = %s",
                    (challenge["reward_ac"], wallet_id),
                )
                claimed = True
                newly.append(_challenge_out(challenge, row, day, resets_at, claimed=True))
        challenges.append(_challenge_out(challenge, row, day, resets_at, claimed=claimed))
    return challenges, newly


def _turbo_payload(connection: Any, wallet_id: int) -> WalletOut:
    earned = _badge_rows(connection, wallet_id)
    challenges, newly = _turbo_state(connection, wallet_id)
    balance = connection.execute("SELECT balance FROM wallets WHERE id = %s", (wallet_id,)).fetchone()
    return WalletOut(
        currency=CURRENCY_CODE,
        currency_name=CURRENCY_NAME,
        balance=int(balance["balance"]),
        newly_earned=[],
        badges=[_badge_out(badge, earned.get(badge["id"])) for badge in BADGES],
        challenge=challenges[0],
        challenges=challenges,
        newly_completed=newly,
    )


def load_turbo_wallet(user_id: int | None, guest_id: str | None) -> WalletOut:
    with get_connection() as connection:
        require_game_available(connection, "turbo_rush")
        wallet = _ensure_wallet(connection, user_id, guest_id)
        payload = _turbo_payload(connection, int(wallet["id"]))
        connection.commit()
    return payload


def record_turbo_progress(user_id: int | None, guest_id: str | None, report: TurboReport) -> WalletOut:
    with get_connection() as connection:
        require_game_available(connection, "turbo_rush")
        wallet = _ensure_wallet(connection, user_id, guest_id)
        wallet_id = int(wallet["id"])
        connection.execute("SELECT id FROM wallets WHERE id = %s FOR UPDATE", (wallet_id,))
        day, _resets_at = _today(connection)
        inserted = connection.execute(
            """
            INSERT INTO turbo_challenge_events (wallet_id, event_id, day)
            VALUES (%s, %s, %s)
            ON CONFLICT (wallet_id, event_id) DO NOTHING
            RETURNING event_id
            """,
            (wallet_id, report.event_id, day),
        ).fetchone()
        if inserted is not None:
            connection.execute(
                """
                INSERT INTO turbo_challenge_progress (wallet_id, day)
                VALUES (%s, %s)
                ON CONFLICT (wallet_id, day) DO NOTHING
                """,
                (wallet_id, day),
            )
            connection.execute(
                """
                UPDATE turbo_challenge_progress
                SET distance = distance + %s,
                    near_misses = near_misses + %s,
                    best_score = GREATEST(best_score, %s),
                    games_finished = games_finished + %s,
                    updated_at = NOW()
                WHERE wallet_id = %s AND day = %s
                """,
                (report.distance, report.near_misses, report.game_score, 1 if report.game_finished else 0, wallet_id, day),
            )
        payload = _turbo_payload(connection, wallet_id)
        connection.commit()
    return payload


@router.get("/api/wallet/turbo", response_model=WalletOut)
def get_turbo_wallet(
    authorization: str | None = Header(default=None),
    x_guest_id: str | None = Header(default=None, alias="X-Guest-Id"),
) -> WalletOut:
    user_id, guest_id = require_wallet_owner(authorization, x_guest_id)
    return load_turbo_wallet(user_id, guest_id)


@router.post("/api/wallet/turbo", response_model=WalletOut)
def record_turbo(
    payload: TurboReport,
    authorization: str | None = Header(default=None),
    x_guest_id: str | None = Header(default=None, alias="X-Guest-Id"),
) -> WalletOut:
    user_id, guest_id = require_wallet_owner(authorization, x_guest_id)
    payload.check_scope(user_id, guest_id)
    return record_turbo_progress(user_id, guest_id, payload)
