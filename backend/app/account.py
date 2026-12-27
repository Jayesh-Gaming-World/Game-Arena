"""Self-service account data export and verified account deletion."""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Any

from fastapi import APIRouter, Header, HTTPException, Response
from pydantic import BaseModel, Field

from app.auth import SESSION_COOKIE, require_user
from app.db import get_connection
from app.retention import (
    account_owner_key,
    apply_account_deletion_to_private_feedback,
    ensure_retention_schema,
    retention_policy_summary,
)

router = APIRouter()

CREATED_AT = "to_char({column} AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS\"Z\"')"
DELETE_CONFIRMATION = "DELETE"


class AccountDeleteRequest(BaseModel):
    confirm: str = Field(min_length=1, max_length=32)


def _stamp(column: str) -> str:
    return CREATED_AT.format(column=column)


def _rows(connection: Any, sql: str, params: tuple[Any, ...]) -> list[dict[str, Any]]:
    return [dict(row) for row in connection.execute(sql, params).fetchall()]


def _export_wallet(connection: Any, user_id: int) -> dict[str, Any] | None:
    wallet = connection.execute(
        f"""
        SELECT id, balance, player_name, {_stamp("created_at")} AS created_at
        FROM wallets
        WHERE user_id = %s
        """,
        (user_id,),
    ).fetchone()
    if wallet is None:
        return None
    wallet_id = int(wallet["id"])
    return {
        "currency": "AC",
        "currency_name": "Arena Currency",
        "balance": int(wallet["balance"]),
        "player_name": wallet["player_name"],
        "created_at": wallet["created_at"],
        "developer_ac_grants": _rows(
            connection,
            f"""
            SELECT amount_ac, {_stamp("created_at")} AS created_at
            FROM dev_ac_reloads
            WHERE target_wallet_id = %s
            ORDER BY id
            """,
            (wallet_id,),
        ),
        "boost_spends": _rows(
            connection,
            f"""
            SELECT game, boost, reason, cost_ac, {_stamp("created_at")} AS created_at
            FROM boost_spends
            WHERE wallet_id = %s
            ORDER BY id
            """,
            (wallet_id,),
        ),
        "badges": _rows(
            connection,
            f"""
            SELECT badge_id, awarded_ac, {_stamp("earned_at")} AS earned_at
            FROM wallet_badges
            WHERE wallet_id = %s
            ORDER BY id
            """,
            (wallet_id,),
        ),
        "daily_challenge_progress": _rows(
            connection,
            f"""
            SELECT day::text AS day, challenge_id, shots_taken, shots_made, current_streak,
                   best_streak, games_finished, claimed, awarded_ac,
                   {_stamp("claimed_at")} AS claimed_at, {_stamp("updated_at")} AS updated_at
            FROM daily_challenge_progress
            WHERE wallet_id = %s
            ORDER BY day
            """,
            (wallet_id,),
        ),
        "daily_extra_challenge_claims": _rows(
            connection,
            f"""
            SELECT day::text AS day, challenge_id, awarded_ac, {_stamp("claimed_at")} AS claimed_at
            FROM daily_extra_challenge_claims
            WHERE wallet_id = %s
            ORDER BY day, challenge_id
            """,
            (wallet_id,),
        ),
        "bullseye_challenge_progress": _rows(
            connection,
            f"""
            SELECT day::text AS day, darts_thrown, games_finished, bullseyes, best_score,
                   current_score, {_stamp("updated_at")} AS updated_at
            FROM bullseye_challenge_progress
            WHERE wallet_id = %s
            ORDER BY day
            """,
            (wallet_id,),
        ),
        "bullseye_challenge_claims": _rows(
            connection,
            f"""
            SELECT day::text AS day, challenge_id, awarded_ac, {_stamp("claimed_at")} AS claimed_at
            FROM bullseye_challenge_claims
            WHERE wallet_id = %s
            ORDER BY day, challenge_id
            """,
            (wallet_id,),
        ),
        "galaxy_challenge_progress": _rows(
            connection,
            f"""
            SELECT day::text AS day, kills, games_finished, bosses, best_score,
                   {_stamp("updated_at")} AS updated_at
            FROM galaxy_challenge_progress
            WHERE wallet_id = %s
            ORDER BY day
            """,
            (wallet_id,),
        ),
        "galaxy_challenge_claims": _rows(
            connection,
            f"""
            SELECT day::text AS day, challenge_id, awarded_ac, {_stamp("claimed_at")} AS claimed_at
            FROM galaxy_challenge_claims
            WHERE wallet_id = %s
            ORDER BY day, challenge_id
            """,
            (wallet_id,),
        ),
        "turbo_challenge_progress": _rows(
            connection,
            f"""
            SELECT day::text AS day, distance, games_finished, near_misses, best_score,
                   {_stamp("updated_at")} AS updated_at
            FROM turbo_challenge_progress
            WHERE wallet_id = %s
            ORDER BY day
            """,
            (wallet_id,),
        ),
        "turbo_challenge_claims": _rows(
            connection,
            f"""
            SELECT day::text AS day, challenge_id, awarded_ac, {_stamp("claimed_at")} AS claimed_at
            FROM turbo_challenge_claims
            WHERE wallet_id = %s
            ORDER BY day, challenge_id
            """,
            (wallet_id,),
        ),
        "game_challenge_progress": _rows(
            connection,
            f"""
            SELECT game, day::text AS day, counters, {_stamp("updated_at")} AS updated_at
            FROM game_challenge_progress
            WHERE wallet_id = %s
            ORDER BY game, day
            """,
            (wallet_id,),
        ),
        "game_challenge_claims": _rows(
            connection,
            f"""
            SELECT game, day::text AS day, challenge_id, awarded_ac, {_stamp("claimed_at")} AS claimed_at
            FROM game_challenge_claims
            WHERE wallet_id = %s
            ORDER BY game, day, challenge_id
            """,
            (wallet_id,),
        ),
        "game_play_segments": _rows(
            connection,
            f"""
            SELECT game, {_stamp("started_at")} AS started_at,
                   {_stamp("observed_until")} AS observed_until
            FROM game_play_segments
            WHERE wallet_id = %s
            ORDER BY started_at, id
            """,
            (wallet_id,),
        ),
    }


def export_account_data(user_id: int) -> dict[str, Any]:
    ensure_retention_schema()
    owner = account_owner_key(user_id)
    with get_connection() as connection:
        account = connection.execute(
            f"""
            SELECT id, display_name, {_stamp("created_at")} AS created_at
            FROM users
            WHERE id = %s
            """,
            (user_id,),
        ).fetchone()
        if account is None:
            raise HTTPException(status_code=401, detail="Sign in to restore your games.")
        # The signed-in player's own OAuth email is part of their data export only.
        # Public responses and other players' endpoints never include it.
        identities = _rows(
            connection,
            """
            SELECT provider, email, email_verified
            FROM user_identities
            WHERE user_id = %s
            ORDER BY provider
            """,
            (user_id,),
        )
        sessions = _rows(
            connection,
            f"""
            SELECT provider, {_stamp("created_at")} AS created_at, {_stamp("expires_at")} AS expires_at
            FROM sessions
            WHERE user_id = %s
              AND expires_at > NOW()
            ORDER BY created_at
            """,
            (user_id,),
        )
        scores = _rows(
            connection,
            f"""
            SELECT id, player_name, score, platform, shots_made, shots_taken, game, overs, result,
                   {_stamp("created_at")} AS created_at
            FROM scores
            WHERE user_id = %s
            ORDER BY id
            """,
            (user_id,),
        )
        feedback = _rows(
            connection,
            f"""
            SELECT id, kind, priority, message, reporter, platform,
                   COALESCE(NULLIF(source, ''), 'game') AS source, reported_game, status, pr_details,
                   implementation, client_build, server_build, retention_hold,
                   {_stamp("created_at")} AS created_at, {_stamp("closed_at")} AS closed_at
            FROM private_feedback
            WHERE owner_key = %s
            ORDER BY id
            """,
            (owner,),
        )
        wallet = _export_wallet(connection, user_id)
    return {
        "exported_at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "retention_policy": retention_policy_summary(),
        "account": {
            "id": int(account["id"]),
            "display_name": account["display_name"],
            "created_at": account["created_at"],
        },
        "identities": identities,
        "sessions": sessions,
        "wallet": wallet,
        "scores": scores,
        "private_feedback": feedback,
    }


# Short-lived multiplayer rows that can be keyed by the signed-in account as "user:{id}".
MULTIPLAYER_ACCOUNT_ROWS: tuple[tuple[str, tuple[str, ...]], ...] = (
    ("club_queue", ("owner",)),
    ("hyper_puck_queue", ("player_id", "session_key")),
    ("hyper_puck_matches", ("host_id", "guest_id")),
    ("hyper_puck_reward_claims", ("player_key",)),
)


def _existing_columns(connection: Any, table: str) -> set[str]:
    rows = connection.execute(
        """
        SELECT column_name
        FROM information_schema.columns
        WHERE table_schema = ANY (current_schemas(FALSE)) AND table_name = %s
        """,
        (table,),
    ).fetchall()
    return {row["column_name"] for row in rows}


def delete_account_multiplayer_rows(connection: Any, user_id: int) -> None:
    """Remove queue/match rows keyed ``user:{id}``; skip tables or columns that do not exist."""
    key = account_owner_key(user_id)
    for table, columns in MULTIPLAYER_ACCOUNT_ROWS:
        present = _existing_columns(connection, table)
        usable = [column for column in columns if column in present]
        if not usable:
            continue
        where = " OR ".join(f"{column} = %s" for column in usable)
        connection.execute(f"DELETE FROM {table} WHERE {where}", tuple(key for _ in usable))


def delete_account_data(user_id: int) -> None:
    """Remove the signed-in account and the records that belong only to it."""
    ensure_retention_schema()
    with get_connection() as connection:
        locked = connection.execute(
            "SELECT id FROM users WHERE id = %s FOR UPDATE",
            (user_id,),
        ).fetchone()
        if locked is None:
            raise HTTPException(status_code=401, detail="Sign in to restore your games.")
        apply_account_deletion_to_private_feedback(connection, user_id)
        delete_account_multiplayer_rows(connection, user_id)
        # The AC reload audit keeps amounts, but not this person's email or notes about them.
        connection.execute("UPDATE dev_ac_reloads SET admin_email = '' WHERE admin_user_id = %s", (user_id,))
        connection.execute("UPDATE dev_ac_reloads SET note = NULL WHERE target_user_id = %s", (user_id,))
        # scores.user_id has no ON DELETE CASCADE, so remove account scores first.
        connection.execute("DELETE FROM scores WHERE user_id = %s", (user_id,))
        connection.execute("DELETE FROM users WHERE id = %s", (user_id,))
        connection.commit()


@router.get("/api/account/data")
def get_account_data(authorization: str | None = Header(default=None)) -> dict[str, Any]:
    user = require_user(authorization)
    return export_account_data(int(user["id"]))


@router.post("/api/account/delete")
def delete_account(
    payload: AccountDeleteRequest,
    response: Response,
    authorization: str | None = Header(default=None),
) -> dict[str, str]:
    user = require_user(authorization)
    if payload.confirm != DELETE_CONFIRMATION:
        raise HTTPException(status_code=400, detail="Type DELETE to confirm account deletion.")
    delete_account_data(int(user["id"]))
    response.delete_cookie(SESSION_COOKIE, path="/")
    return {"status": "deleted"}
