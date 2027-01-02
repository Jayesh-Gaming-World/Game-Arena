"""Per-game daily challenges for the newer games.

Each game (Cricket Smash, Strike Zone, and later Penalty Kings) keeps its own daily
challenges, separate from Fast Hoops, Bullseye, Galaxy Blitz and Turbo Rush.
Progress lives in shared tables keyed by game, so adding a game only needs:

1. a key in GAME_CHALLENGES with that game's four daily challenges,
2. a report model describing what the client sends,
3. GET and POST routes under /api/wallet/<game> that turn the report into counter changes.

Counter changes are {"add": {counter: amount}, "max": {counter: value}}. A challenge's
"metric" names the counter it measures.
"""

from typing import Any, Literal

from fastapi import Header, HTTPException
from pydantic import BaseModel, Field

from app.club import Club
from app.schemas import CLUB_LIMITS
from app.db import get_connection
from app.game_control import require_game_available
from app.wallet import (
    BADGES,
    CURRENCY_CODE,
    CURRENCY_NAME,
    ChallengeOut,
    WalletOut,
    _badge_out,
    _badge_rows,
    _challenge_out,
    _ensure_wallet,
    _today,
    QueuedReport,
    require_wallet_owner,
    router,
)

EVENT_ID = Field(min_length=8, max_length=80, pattern=r"^[A-Za-z0-9-]+$")

GAME_CHALLENGES: dict[str, list[dict[str, Any]]] = {
    "cricket": [
        {
            "id": "cricket_runs_30",
            "name": "Run Machine",
            "description": "Score 30 runs while batting in Cricket Smash today.",
            "metric": "runs",
            "target": 30,
            "reward_ac": 10,
        },
        {
            "id": "cricket_sixes_3",
            "name": "Big Hitter",
            "description": "Hit 3 sixes while batting in Cricket Smash today.",
            "metric": "sixes",
            "target": 3,
            "reward_ac": 10,
        },
        {
            "id": "cricket_wickets_3",
            "name": "Wicket Taker",
            "description": "Take 3 wickets while bowling in Cricket Smash today.",
            "metric": "wickets",
            "target": 3,
            "reward_ac": 15,
        },
        {
            "id": "cricket_win_1",
            "name": "Match Winner",
            "description": "Win 1 Cricket Smash match today.",
            "metric": "wins",
            "target": 1,
            "reward_ac": 15,
        },
    ],
    "strike_zone": [
        {
            "id": "bowling_game_1",
            "name": "Full Game",
            "description": "Finish 1 game of Strike Zone today.",
            "metric": "games_finished",
            "target": 1,
            "reward_ac": 10,
        },
        {
            "id": "bowling_strikes_3",
            "name": "Strike!",
            "description": "Bowl 3 strikes in Strike Zone today.",
            "metric": "strikes",
            "target": 3,
            "reward_ac": 15,
        },
        {
            "id": "bowling_spares_2",
            "name": "Spare Change",
            "description": "Convert 2 spares in Strike Zone today.",
            "metric": "spares",
            "target": 2,
            "reward_ac": 15,
        },
        {
            "id": "bowling_score_100",
            "name": "Century",
            "description": "Score 100 or more in one Strike Zone game today.",
            "metric": "best_score",
            "target": 100,
            "reward_ac": 20,
        },
    ],
    "penalty": [
        {
            "id": "penalty_kicks_10",
            "name": "Spot Practice",
            "description": "Take 10 kicks in Penalty Kings today.",
            "metric": "kicks",
            "target": 10,
            "reward_ac": 10,
        },
        {
            "id": "penalty_game_1",
            "name": "Full Shootout",
            "description": "Finish 1 Penalty Kings shootout today.",
            "metric": "games_finished",
            "target": 1,
            "reward_ac": 10,
        },
        {
            "id": "penalty_crown_2",
            "name": "Crown Hunter",
            "description": "Score through the crown ring 2 times in Penalty Kings today.",
            "metric": "crowns",
            "target": 2,
            "reward_ac": 15,
        },
        {
            "id": "penalty_score_1200",
            "name": "King of the Spot",
            "description": "Score 1200 or more in one Penalty Kings shootout today.",
            "metric": "best_score",
            "target": 1200,
            "reward_ac": 15,
        },
    ],
    "hyper_puck_v2": [
        {"id": "hyper_puck_v2_finish_1", "name": "Warm Up", "description": "Finish a Hyper Puck V2 match today.",
         "metric": "matches_finished", "target": 1, "reward_ac": 5},
        {"id": "hyper_puck_v2_goals_5", "name": "Find the Slot", "description": "Score 5 goals in Hyper Puck V2 today.",
         "metric": "goals", "target": 5, "reward_ac": 10},
        {"id": "hyper_puck_v2_win_1", "name": "Win a Match", "description": "Win 1 Hyper Puck V2 match today.",
         "metric": "matches_won", "target": 1, "reward_ac": 15},
        {"id": "hyper_puck_v2_goals_15", "name": "On a Roll", "description": "Score 15 goals in Hyper Puck V2 today.",
         "metric": "goals", "target": 15, "reward_ac": 20},
    ],
    "hyper_puck": [
        {
            "id": "hyper_puck_goals_5",
            "name": "Score Goals",
            "description": "Score 5 goals in Hyper Puck today.",
            "metric": "goals",
            "target": 5,
            "reward_ac": 10,
        },
        {
            "id": "hyper_puck_bank_2",
            "name": "Bank Shot Master",
            "description": "Score 2 bank shots off the rails in Hyper Puck today.",
            "metric": "bank_shots",
            "target": 2,
            "reward_ac": 15,
        },
        {
            "id": "hyper_puck_smash_3",
            "name": "Power Surge",
            "description": "Score 3 Power Smash goals in Hyper Puck today.",
            "metric": "power_smashes",
            "target": 3,
            "reward_ac": 15,
        },
        {
            "id": "hyper_puck_win_1",
            "name": "Win a Match",
            "description": "Win 1 Hyper Puck match today.",
            "metric": "matches_won",
            "target": 1,
            "reward_ac": 20,
        },
    ],
}


class CricketMatchReport(QueuedReport):
    """Sent once per finished Cricket Smash match."""

    event_id: str = EVENT_ID
    runs: int = Field(default=0, ge=0, le=1000)
    sixes: int = Field(default=0, ge=0, le=200)
    fours: int = Field(default=0, ge=0, le=200)
    wickets: int = Field(default=0, ge=0, le=20)
    won: bool = False
    tied: bool = False
    overs: Literal[2, 4, 6] | None = None
    batted_first: bool | None = None
    score: int = Field(default=0, ge=0, le=1000)


class BowlingRollReport(QueuedReport):
    """Sent once per Player 1 roll in Strike Zone."""

    event_id: str = EVENT_ID
    pins: int = Field(default=0, ge=0, le=10)
    strikes: int = Field(default=0, ge=0, le=1)
    spares: int = Field(default=0, ge=0, le=1)
    game_finished: bool = False
    game_score: int = Field(default=0, ge=0, le=300)


def init_game_challenges() -> None:
    with get_connection() as connection:
        connection.execute(
            """
            CREATE TABLE IF NOT EXISTS game_challenge_progress (
                wallet_id INTEGER NOT NULL REFERENCES wallets (id) ON DELETE CASCADE,
                game TEXT NOT NULL,
                day DATE NOT NULL,
                counters JSONB NOT NULL DEFAULT '{}'::jsonb,
                updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                PRIMARY KEY (wallet_id, game, day)
            )
            """
        )
        connection.execute(
            """
            CREATE TABLE IF NOT EXISTS game_challenge_claims (
                wallet_id INTEGER NOT NULL REFERENCES wallets (id) ON DELETE CASCADE,
                game TEXT NOT NULL,
                day DATE NOT NULL,
                challenge_id TEXT NOT NULL,
                awarded_ac INTEGER NOT NULL,
                claimed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                PRIMARY KEY (wallet_id, game, day, challenge_id)
            )
            """
        )
        connection.execute(
            """
            CREATE TABLE IF NOT EXISTS game_challenge_events (
                wallet_id INTEGER NOT NULL REFERENCES wallets (id) ON DELETE CASCADE,
                game TEXT NOT NULL,
                event_id TEXT NOT NULL,
                day DATE NOT NULL,
                created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                PRIMARY KEY (wallet_id, game, event_id)
            )
            """
        )
        connection.commit()


def _game_state(connection: Any, wallet_id: int, game: str) -> tuple[list[ChallengeOut], list[ChallengeOut]]:
    """Return today's challenges for one game and award each reward once when reached."""
    day, resets_at = _today(connection)
    # Lock the wallet before the progress row, as saving does. Opposite orders deadlock.
    connection.execute("SELECT id FROM wallets WHERE id = %s FOR UPDATE", (wallet_id,))
    connection.execute(
        """
        INSERT INTO game_challenge_progress (wallet_id, game, day)
        VALUES (%s, %s, %s)
        ON CONFLICT (wallet_id, game, day) DO NOTHING
        """,
        (wallet_id, game, day),
    )
    counters = dict(
        connection.execute(
            "SELECT counters FROM game_challenge_progress WHERE wallet_id = %s AND game = %s AND day = %s FOR UPDATE",
            (wallet_id, game, day),
        ).fetchone()["counters"]
        or {}
    )
    claimed_ids = {
        item["challenge_id"]
        for item in connection.execute(
            "SELECT challenge_id FROM game_challenge_claims WHERE wallet_id = %s AND game = %s AND day = %s",
            (wallet_id, game, day),
        ).fetchall()
    }
    challenges: list[ChallengeOut] = []
    newly: list[ChallengeOut] = []
    for challenge in GAME_CHALLENGES[game]:
        value = int(counters.get(challenge["metric"], 0))
        row = {challenge["metric"]: value}
        claimed = challenge["id"] in claimed_ids
        if not claimed and value >= int(challenge["target"]):
            inserted = connection.execute(
                """
                INSERT INTO game_challenge_claims (wallet_id, game, day, challenge_id, awarded_ac)
                VALUES (%s, %s, %s, %s, %s)
                ON CONFLICT (wallet_id, game, day, challenge_id) DO NOTHING
                RETURNING challenge_id
                """,
                (wallet_id, game, day, challenge["id"], challenge["reward_ac"]),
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


def _game_payload(connection: Any, wallet_id: int, game: str) -> WalletOut:
    earned = _badge_rows(connection, wallet_id)
    challenges, newly = _game_state(connection, wallet_id, game)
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


def load_game_wallet(game: str, user_id: int | None, guest_id: str | None) -> WalletOut:
    with get_connection() as connection:
        require_game_available(connection, game)
        wallet = _ensure_wallet(connection, user_id, guest_id)
        payload = _game_payload(connection, int(wallet["id"]), game)
        connection.commit()
    return payload


def record_game_progress(
    game: str,
    user_id: int | None,
    guest_id: str | None,
    event_id: str,
    add: dict[str, int] | None = None,
    maximum: dict[str, int] | None = None,
) -> WalletOut:
    """Apply one report's counter changes once per (wallet, game, event_id)."""
    with get_connection() as connection:
        require_game_available(connection, game)
        wallet = _ensure_wallet(connection, user_id, guest_id)
        wallet_id = int(wallet["id"])
        connection.execute("SELECT id FROM wallets WHERE id = %s FOR UPDATE", (wallet_id,))
        day, _resets_at = _today(connection)
        inserted = connection.execute(
            """
            INSERT INTO game_challenge_events (wallet_id, game, event_id, day)
            VALUES (%s, %s, %s, %s)
            ON CONFLICT (wallet_id, game, event_id) DO NOTHING
            RETURNING event_id
            """,
            (wallet_id, game, event_id, day),
        ).fetchone()
        if inserted is not None:
            connection.execute(
                """
                INSERT INTO game_challenge_progress (wallet_id, game, day)
                VALUES (%s, %s, %s)
                ON CONFLICT (wallet_id, game, day) DO NOTHING
                """,
                (wallet_id, game, day),
            )
            counters = dict(
                connection.execute(
                    "SELECT counters FROM game_challenge_progress WHERE wallet_id = %s AND game = %s AND day = %s FOR UPDATE",
                    (wallet_id, game, day),
                ).fetchone()["counters"]
                or {}
            )
            for key, amount in (add or {}).items():
                counters[key] = int(counters.get(key, 0)) + int(amount)
            for key, value in (maximum or {}).items():
                counters[key] = max(int(counters.get(key, 0)), int(value))
            from psycopg.types.json import Jsonb

            connection.execute(
                """
                UPDATE game_challenge_progress
                SET counters = %s, updated_at = NOW()
                WHERE wallet_id = %s AND game = %s AND day = %s
                """,
                (Jsonb(counters), wallet_id, game, day),
            )
        payload = _game_payload(connection, wallet_id, game)
        connection.commit()
    return payload


@router.get("/api/wallet/cricket", response_model=WalletOut)
def get_cricket_wallet(
    authorization: str | None = Header(default=None),
    x_guest_id: str | None = Header(default=None, alias="X-Guest-Id"),
) -> WalletOut:
    user_id, guest_id = require_wallet_owner(authorization, x_guest_id)
    return load_game_wallet("cricket", user_id, guest_id)


@router.post("/api/wallet/cricket", response_model=WalletOut)
def record_cricket(
    payload: CricketMatchReport,
    authorization: str | None = Header(default=None),
    x_guest_id: str | None = Header(default=None, alias="X-Guest-Id"),
) -> WalletOut:
    user_id, guest_id = require_wallet_owner(authorization, x_guest_id)
    payload.check_scope(user_id, guest_id)
    return record_game_progress(
        "cricket",
        user_id,
        guest_id,
        payload.event_id,
        add={
            "runs": payload.runs,
            "sixes": payload.sixes,
            "fours": payload.fours,
            "wickets": payload.wickets,
            "wins": 1 if payload.won else 0,
            "matches_finished": 1,
        },
        maximum={"best_score": payload.score},
    )


@router.get("/api/wallet/bowling", response_model=WalletOut)
def get_bowling_wallet(
    authorization: str | None = Header(default=None),
    x_guest_id: str | None = Header(default=None, alias="X-Guest-Id"),
) -> WalletOut:
    user_id, guest_id = require_wallet_owner(authorization, x_guest_id)
    return load_game_wallet("strike_zone", user_id, guest_id)


@router.post("/api/wallet/bowling", response_model=WalletOut)
def record_bowling(
    payload: BowlingRollReport,
    authorization: str | None = Header(default=None),
    x_guest_id: str | None = Header(default=None, alias="X-Guest-Id"),
) -> WalletOut:
    user_id, guest_id = require_wallet_owner(authorization, x_guest_id)
    payload.check_scope(user_id, guest_id)
    return record_game_progress(
        "strike_zone",
        user_id,
        guest_id,
        payload.event_id,
        add={
            "rolls": 1 if (payload.pins or payload.strikes or payload.spares or not payload.game_finished) else 0,
            "strikes": payload.strikes,
            "spares": payload.spares,
            "games_finished": 1 if payload.game_finished else 0,
        },
        maximum={"best_score": payload.game_score},
    )


class PenaltyKickReport(QueuedReport):
    """Sent once per kick in Penalty Kings."""

    event_id: str = EVENT_ID
    kicks: int = Field(default=0, ge=0, le=10)
    goals: int = Field(default=0, ge=0, le=10)
    crowns: int = Field(default=0, ge=0, le=10)
    game_score: int = Field(default=0, ge=0, le=4500)
    game_finished: bool = False


@router.get("/api/wallet/penalty", response_model=WalletOut)
def get_penalty_wallet(
    authorization: str | None = Header(default=None),
    x_guest_id: str | None = Header(default=None, alias="X-Guest-Id"),
) -> WalletOut:
    user_id, guest_id = require_wallet_owner(authorization, x_guest_id)
    return load_game_wallet("penalty", user_id, guest_id)


@router.post("/api/wallet/penalty", response_model=WalletOut)
def record_penalty(
    payload: PenaltyKickReport,
    authorization: str | None = Header(default=None),
    x_guest_id: str | None = Header(default=None, alias="X-Guest-Id"),
) -> WalletOut:
    user_id, guest_id = require_wallet_owner(authorization, x_guest_id)
    payload.check_scope(user_id, guest_id)
    return record_game_progress(
        "penalty",
        user_id,
        guest_id,
        payload.event_id,
        add={
            "kicks": payload.kicks,
            "goals": payload.goals,
            "crowns": payload.crowns,
            "games_finished": 1 if payload.game_finished else 0,
        },
        maximum={"best_score": payload.game_score},
    )


class HyperPuckReport(QueuedReport):
    """Sent after each goal you score in Hyper Puck, and once when a match ends."""

    event_id: str = EVENT_ID
    goals: int = Field(default=0, ge=0, le=7)
    bank_shots: int = Field(default=0, ge=0, le=7)
    power_smashes: int = Field(default=0, ge=0, le=7)
    matches_finished: int = Field(default=0, ge=0, le=1)
    matches_won: int = Field(default=0, ge=0, le=1)
    game_score: int = Field(default=0, ge=0, le=10000)


@router.get("/api/wallet/hyper_puck", response_model=WalletOut)
def get_hyper_puck_wallet(
    authorization: str | None = Header(default=None),
    x_guest_id: str | None = Header(default=None, alias="X-Guest-Id"),
) -> WalletOut:
    user_id, guest_id = require_wallet_owner(authorization, x_guest_id)
    return load_game_wallet("hyper_puck", user_id, guest_id)


@router.post("/api/wallet/hyper_puck", response_model=WalletOut)
def record_hyper_puck(
    payload: HyperPuckReport,
    authorization: str | None = Header(default=None),
    x_guest_id: str | None = Header(default=None, alias="X-Guest-Id"),
) -> WalletOut:
    user_id, guest_id = require_wallet_owner(authorization, x_guest_id)
    payload.check_scope(user_id, guest_id)
    return record_game_progress(
        "hyper_puck",
        user_id,
        guest_id,
        payload.event_id,
        add={
            "goals": payload.goals,
            "bank_shots": payload.bank_shots,
            "power_smashes": payload.power_smashes,
            "matches_finished": payload.matches_finished,
            "matches_won": payload.matches_won,
        },
        maximum={"best_score": payload.game_score},
    )



class HyperPuckV2Report(BaseModel):
    """Sent after each goal you score in Hyper Puck V2, and once when a match ends."""

    event_id: str = EVENT_ID
    goals: int = Field(default=0, ge=0, le=7)
    matches_finished: int = Field(default=0, ge=0, le=1)
    matches_won: int = Field(default=0, ge=0, le=1)
    game_score: int = Field(default=0, ge=0, le=2700)


@router.get("/api/wallet/hyper_puck_v2", response_model=WalletOut)
def get_hyper_puck_v2_wallet(
    authorization: str | None = Header(default=None),
    x_guest_id: str | None = Header(default=None, alias="X-Guest-Id"),
) -> WalletOut:
    user_id, guest_id = require_wallet_owner(authorization, x_guest_id)
    return load_game_wallet("hyper_puck_v2", user_id, guest_id)


@router.post("/api/wallet/hyper_puck_v2", response_model=WalletOut)
def record_hyper_puck_v2(
    payload: HyperPuckV2Report,
    authorization: str | None = Header(default=None),
    x_guest_id: str | None = Header(default=None, alias="X-Guest-Id"),
) -> WalletOut:
    user_id, guest_id = require_wallet_owner(authorization, x_guest_id)
    return record_game_progress(
        "hyper_puck_v2",
        user_id,
        guest_id,
        payload.event_id,
        add={
            "goals": payload.goals,
            "matches_finished": payload.matches_finished,
            "matches_won": payload.matches_won,
        },
        maximum={"best_score": payload.game_score},
    )


for key, goal in [("pool_masters", 300), ("spin_clash", 200), ("arrow_legends", 40), ("mini_golf_paradise", 250)]:
    GAME_CHALLENGES[key] = [
        {"id": f"{key}_{metric}_{target}", "name": title, "description": description,
         "metric": metric, "target": target, "reward_ac": reward}
        for metric, target, reward, title, description in [
            ("rounds", 1, 5, "Opening act", "Finish a solo round."),
            ("best_score", goal, 10, "On form", f"Score {goal} in one round."),
            ("points", goal * 3, 15, "On a roll", f"Collect {goal * 3} points today."),
            ("rounds", 4, 15, "Encore", "Finish four solo rounds."),
        ]
    ]


class ClubReport(QueuedReport):
    event_id: str = EVENT_ID
    score: int = Field(ge=0)


@router.get("/api/wallet/club/{game}", response_model=WalletOut)
def club_wallet(game: Club, authorization: str | None = Header(default=None),
                x_guest_id: str | None = Header(default=None, alias="X-Guest-Id")):
    return load_game_wallet(game, *require_wallet_owner(authorization, x_guest_id))


@router.post("/api/wallet/club/{game}", response_model=WalletOut)
def club_result(game: Club, payload: ClubReport, authorization: str | None = Header(default=None),
                x_guest_id: str | None = Header(default=None, alias="X-Guest-Id")):
    if payload.score > CLUB_LIMITS[game]:
        raise HTTPException(422, "Invalid score")
    user_id, guest_id = require_wallet_owner(authorization, x_guest_id)
    payload.check_scope(user_id, guest_id)
    return record_game_progress(game, user_id, guest_id, payload.event_id,
                                add={"rounds": 1, "points": payload.score}, maximum={"best_score": payload.score})
