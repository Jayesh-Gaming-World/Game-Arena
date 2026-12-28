"""Developer mode: grant AC to signed-in accounts for production testing.

Every route requires require_ac_reload_developer: a developer whose verified Google
email is also in DEV_AC_RELOAD_EMAILS. Grants are recorded in dev_ac_reloads and never
in the challenge or badge tables, so they do not count as AC earned by players.
"""

from typing import Any

from fastapi import APIRouter, Header, HTTPException, Query
from pydantic import BaseModel, ConfigDict, Field, StrictInt, field_validator

from app.auth import require_ac_reload_developer
from app.db import get_connection, get_schema_connection

router = APIRouter()

MAX_RELOAD_AC = 10_000
MAX_NOTE_LENGTH = 160
MAX_ID = 2_147_483_647


def init_dev_ac_reload() -> None:
    with get_schema_connection() as connection:
        # The rows outlive either account: deleting one only unlinks it. The keys are deferred because one
        # account deletion nulls several of them on the same row, and Postgres rechecks a row it has just
        # changed while the other referenced rows are already gone.
        connection.execute(
            f"""
            CREATE TABLE IF NOT EXISTS dev_ac_reloads (
                id SERIAL PRIMARY KEY,
                admin_user_id INTEGER REFERENCES users (id) ON DELETE SET NULL
                    DEFERRABLE INITIALLY DEFERRED,
                admin_email TEXT NOT NULL,
                target_user_id INTEGER REFERENCES users (id) ON DELETE SET NULL
                    DEFERRABLE INITIALLY DEFERRED,
                target_wallet_id INTEGER REFERENCES wallets (id) ON DELETE SET NULL
                    DEFERRABLE INITIALLY DEFERRED,
                amount_ac INTEGER NOT NULL CHECK (amount_ac BETWEEN 1 AND {MAX_RELOAD_AC}),
                balance_after INTEGER NOT NULL,
                note TEXT,
                created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
            )
            """
        )
        connection.commit()


class ReloadRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    target_user_id: StrictInt = Field(ge=1, le=MAX_ID)
    amount_ac: StrictInt = Field(ge=1, le=MAX_RELOAD_AC)
    note: str | None = None

    @field_validator("note")
    @classmethod
    def clean_note(cls, value: str | None) -> str | None:
        # Collapse whitespace and drop control characters, including NUL, which Postgres rejects.
        cleaned = " ".join("".join(c if c.isprintable() else " " for c in value or "").split())
        if len(cleaned) > MAX_NOTE_LENGTH:
            raise ValueError(f"Keep the note to {MAX_NOTE_LENGTH} characters.")
        return cleaned or None


# Email and providers are only ever returned to AC reload developers.
USERS_SQL = """
    SELECT
        users.id,
        users.display_name,
        wallets.balance,
        (
            SELECT email FROM user_identities
            WHERE user_id = users.id AND email IS NOT NULL
            ORDER BY email_verified DESC, id
            LIMIT 1
        ) AS email,
        ARRAY(
            SELECT provider FROM user_identities WHERE user_id = users.id ORDER BY provider
        ) AS providers
    FROM users
    LEFT JOIN wallets ON wallets.user_id = users.id
    WHERE %(q)s::text = ''
        OR users.id = %(id)s::integer
        OR strpos(lower(users.display_name), lower(%(q)s::text)) > 0
        OR EXISTS (
            SELECT 1 FROM user_identities
            WHERE user_id = users.id AND strpos(lower(email), lower(%(q)s::text)) > 0
        )
    ORDER BY
        COALESCE(users.id = %(id)s::integer, FALSE) DESC,
        GREATEST(
            users.created_at,
            (SELECT MAX(created_at) FROM sessions WHERE user_id = users.id),
            (SELECT MAX(observed_until) FROM game_play_segments WHERE wallet_id = wallets.id)
        ) DESC,
        users.id DESC
    LIMIT %(limit)s
"""

RELOADS_SQL = """
    SELECT
        r.id, r.admin_email, r.target_user_id, r.amount_ac, r.balance_after, r.note,
        to_char(r.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS created_at,
        users.display_name AS target_name,
        (
            SELECT email FROM user_identities
            WHERE user_id = r.target_user_id AND email IS NOT NULL
            ORDER BY email_verified DESC, id
            LIMIT 1
        ) AS target_email
    FROM dev_ac_reloads AS r
    LEFT JOIN users ON users.id = r.target_user_id
"""


def _search_id(q: str) -> int | None:
    if q.isascii() and q.isdigit() and len(q) <= 10 and int(q) <= MAX_ID:
        return int(q)
    return None


@router.get("/api/dev/ac-reload/users")
def search_users(
    q: str = Query(default="", max_length=120),
    limit: int = Query(default=20, ge=1, le=50),
    authorization: str | None = Header(default=None),
) -> dict[str, Any]:
    developer = require_ac_reload_developer(authorization)
    term = q.replace("\x00", "").strip()
    with get_connection() as connection:
        rows = connection.execute(USERS_SQL, {"q": term, "id": _search_id(term), "limit": limit}).fetchall()
    return {
        "users": [
            {
                "user_id": int(row["id"]),
                "display_name": row["display_name"],
                "email": row["email"],
                "providers": list(row["providers"]),
                "balance": int(row["balance"] or 0),
                "is_self": int(row["id"]) == int(developer["id"]),
            }
            for row in rows
        ]
    }


@router.post("/api/dev/ac-reload")
def reload_ac(payload: ReloadRequest, authorization: str | None = Header(default=None)) -> dict[str, Any]:
    developer = require_ac_reload_developer(authorization)
    from app.wallet import _ensure_wallet

    target_id = payload.target_user_id
    with get_connection() as connection:
        # Hold the account so it cannot be deleted halfway through the grant.
        if connection.execute("SELECT id FROM users WHERE id = %s FOR SHARE", (target_id,)).fetchone() is None:
            raise HTTPException(404, "That player account no longer exists.")
        wallet_id = int(_ensure_wallet(connection, target_id, None)["id"])
        balance = int(
            connection.execute(
                "UPDATE wallets SET balance = balance + %s WHERE id = %s RETURNING balance",
                (payload.amount_ac, wallet_id),
            ).fetchone()["balance"]
        )
        reload_id = connection.execute(
            """
            INSERT INTO dev_ac_reloads
                (admin_user_id, admin_email, target_user_id, target_wallet_id, amount_ac, balance_after, note)
            VALUES (%s, %s, %s, %s, %s, %s, %s)
            RETURNING id
            """,
            (int(developer["id"]), developer["email"], target_id, wallet_id, payload.amount_ac, balance, payload.note),
        ).fetchone()["id"]
        entry = connection.execute(RELOADS_SQL + " WHERE r.id = %s", (reload_id,)).fetchone()
        connection.commit()
    return {
        "target_user_id": target_id,
        "wallet_id": wallet_id,
        "balance": balance,
        "amount_ac": payload.amount_ac,
        "is_self": target_id == int(developer["id"]),
        "reload": dict(entry),
    }


@router.get("/api/dev/ac-reload/history")
def reload_history(
    limit: int = Query(default=25, ge=1, le=100),
    authorization: str | None = Header(default=None),
) -> dict[str, Any]:
    require_ac_reload_developer(authorization)
    with get_connection() as connection:
        rows = connection.execute(RELOADS_SQL + " ORDER BY r.id DESC LIMIT %s", (limit,)).fetchall()
    return {"reloads": [dict(row) for row in rows]}
