"""Self-service account information, data export and verified account deletion."""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Any

from fastapi import APIRouter, Header, HTTPException, Query, Response
from pydantic import BaseModel, Field

from app import gamer_id as gamer_ids
from app.auth import (
    SESSION_COOKIE, Provider, _profile_for_user, _token_from_authorization,
    choose_gamer_id, progress_scope, require_user,
)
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
        "turbo_garage_cars": _rows(
            connection,
            f"""
            SELECT cars.car, {_stamp("cars.bought_at")} AS bought_at, cars.car = choice.car AS driving
            FROM turbo_garage_cars cars
            LEFT JOIN turbo_garage_choice choice ON choice.wallet_id = cars.wallet_id
            WHERE cars.wallet_id = %s
            ORDER BY cars.bought_at, cars.car
            """,
            (wallet_id,),
        ),
        "boost_low_ac_taps": _rows(
            connection,
            f"""
            SELECT game, boost, cost_ac, balance, {_stamp("created_at")} AS created_at
            FROM boost_low_ac_taps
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
            SELECT id, display_name, oauth_name, gamer_id,
                   {_stamp("gamer_id_set_at")} AS gamer_id_set_at, {_stamp("created_at")} AS created_at
            FROM users
            WHERE id = %s
            """,
            (user_id,),
        ).fetchone()
        if account is None:
            raise HTTPException(status_code=401, detail="Sign in to restore your games.")
        # OAuth email stays private, available to its owner via account info or export.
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
        gamer_id_changes = _rows(
            connection,
            f"""
            SELECT old_gamer_id, new_gamer_id, {_stamp("changed_at")} AS changed_at
            FROM gamer_id_changes
            WHERE user_id = %s
            ORDER BY id
            """,
            (user_id,),
        )
        wallet = _export_wallet(connection, user_id)
    return {
        "exported_at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "retention_policy": retention_policy_summary(),
        "account": {
            "id": int(account["id"]),
            "display_name": account["display_name"],
            "oauth_name": account["oauth_name"],
            "gamer_id": account["gamer_id"],
            "gamer_id_set_at": account["gamer_id_set_at"],
            "created_at": account["created_at"],
        },
        "gamer_id_changes": gamer_id_changes,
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


class GamerIdChoice(BaseModel):
    gamer_id: str = Field(min_length=1, max_length=40)


def _private(response: Response) -> None:
    response.headers["Cache-Control"] = "private, no-store"


@router.get("/api/account/gamer-id/suggestions")
def gamer_id_suggestions(
    response: Response,
    count: int = Query(default=4, ge=1, le=gamer_ids.MAX_SUGGESTIONS),
    authorization: str | None = Header(default=None),
) -> dict[str, list[str]]:
    require_user(authorization)
    _private(response)
    with get_connection() as connection:
        return {"suggestions": gamer_ids.suggest(connection, count)}


@router.get("/api/account/gamer-id/check")
def check_gamer_id(
    response: Response,
    gamer_id: str = Query(max_length=40),
    authorization: str | None = Header(default=None),
) -> dict[str, Any]:
    user = require_user(authorization)
    _private(response)
    value = gamer_id.strip()
    reason = gamer_ids.problem(value)
    valid = not reason
    if valid:
        with get_connection() as connection:
            if gamer_ids.is_taken(connection, value, int(user["id"])):
                reason = gamer_ids.TAKEN_MESSAGE
    return {"gamer_id": value, "valid": valid, "available": not reason, "reason": reason}


@router.post("/api/account/gamer-id")
def save_gamer_id(
    payload: GamerIdChoice,
    response: Response,
    authorization: str | None = Header(default=None),
):
    user = require_user(authorization)
    refused = choose_gamer_id(int(user["id"]), payload.gamer_id)
    if refused:
        return refused
    _private(response)
    with get_connection() as connection:
        return {
            "player": _profile_for_user(connection, int(user["id"]), str(user["provider"])),
            **gamer_ids.change_quota(connection, int(user["id"])),
        }


class AccountInfo(BaseModel):
    gamer_id: str | None
    provider: Provider
    email: str | None
    member_since: str
    session_started_at: str
    gamer_id_changes_remaining: int
    gamer_id_next_change_at: str | None


@router.get("/api/account/info", response_model=AccountInfo)
def get_account_info(
    response: Response,
    authorization: str | None = Header(default=None),
) -> AccountInfo:
    # The authenticated session supplies both user and provider. Never accept an
    # account or provider identifier from the caller, even for developers.
    user = require_user(authorization)
    _private(response)
    with get_connection() as connection:
        row = connection.execute(
            f"""
            SELECT gamer_id, {_stamp("users.created_at")} AS member_since,
                   (
                       SELECT CASE WHEN COUNT(*) = 1 THEN MAX(email) ELSE NULL END
                       FROM user_identities
                       WHERE user_id = users.id AND provider = %s
                   ) AS email
            FROM users
            WHERE id = %s
            """,
            (user["provider"], user["id"]),
        ).fetchone()
        if row is None:
            raise HTTPException(status_code=401, detail="Sign in to restore your games.")
        # Multiple identities for one provider are not linked to a specific
        # session by the current schema. In that case the email is unavailable.
        quota = gamer_ids.change_quota(connection, int(user["id"]))
    return AccountInfo(
        gamer_id=row["gamer_id"],
        provider=user["provider"],
        email=row["email"],
        member_since=row["member_since"],
        session_started_at=user["session_created_at"].astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        gamer_id_changes_remaining=quota["changes_remaining"],
        gamer_id_next_change_at=quota["next_available_at"],
    )


def _require_expected_account(user_id: int, authorization: str | None, expected_account: str | None) -> None:
    # The profile scope is a non-secret precondition, never an authorization
    # credential. Cookie sessions can change across tabs; require explicit consent
    # bound to the displayed profile. Legacy explicit bearer callers are pinned
    # to their token, but an optional precondition must still match.
    if expected_account is None and _token_from_authorization(authorization):
        return
    if expected_account != progress_scope(user_id):
        raise HTTPException(status_code=409, detail="Your account changed or is not confirmed. Reload or sign in again.")


@router.get("/api/account/data")
def get_account_data(
    authorization: str | None = Header(default=None),
    expected_account: str | None = Header(default=None, alias="X-Expected-Account"),
) -> dict[str, Any]:
    user = require_user(authorization)
    _require_expected_account(int(user["id"]), authorization, expected_account)
    return export_account_data(int(user["id"]))


@router.post("/api/account/delete")
def delete_account(
    payload: AccountDeleteRequest,
    response: Response,
    authorization: str | None = Header(default=None),
    expected_account: str | None = Header(default=None, alias="X-Expected-Account"),
) -> dict[str, str]:
    user = require_user(authorization)
    _require_expected_account(int(user["id"]), authorization, expected_account)
    if payload.confirm != DELETE_CONFIRMATION:
        raise HTTPException(status_code=400, detail="Type DELETE to confirm account deletion.")
    delete_account_data(int(user["id"]))
    response.delete_cookie(SESSION_COOKIE, path="/")
    return {"status": "deleted"}
