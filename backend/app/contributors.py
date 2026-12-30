"""Approved contributors allowlist: Postgres storage, public read API, and trusted-dev admin API.

Adding a GitHub username here grants PR contribution and Feedback MCP access only.
Developer UI access remains strictly gated by the trusted DEV_MODE_EMAILS list in app.auth.
"""
from __future__ import annotations

import hashlib
import hmac
import logging
import os
import re
import threading
import time
from typing import Any, Literal

from fastapi import APIRouter, Header, HTTPException, Request, Response
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

from app.auth import require_developer
from app.db import get_connection

router = APIRouter()

NO_STORE = {"Cache-Control": "no-store", "Pragma": "no-cache"}
OWNER_LOGIN = "jayeshvenkat"
GITHUB_LOGIN_RE = re.compile(r"^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$")
MAX_DISPLAY_NAME = 80
MAX_NOTE = 240

SEED_CONTRIBUTORS: tuple[tuple[str, Literal["owner", "contributor"], bool], ...] = (
    ("jayeshVenkat", "owner", True),
    ("vsundramurthy", "contributor", True),
    ("y3shw8nth", "contributor", True),
)


def init_contributors() -> None:
    """Create the approved_contributors table and seed initial contributors idempotently."""
    with get_connection() as connection:
        connection.execute(
            """
            CREATE TABLE IF NOT EXISTS approved_contributors (
                id SERIAL PRIMARY KEY,
                github_login TEXT NOT NULL,
                github_login_lower TEXT NOT NULL UNIQUE,
                display_name TEXT,
                role TEXT NOT NULL DEFAULT 'contributor' CHECK (role IN ('owner', 'contributor')),
                auto_merge_enabled BOOLEAN NOT NULL DEFAULT TRUE,
                status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'revoked')),
                note TEXT,
                added_by TEXT NOT NULL,
                created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                revoked_at TIMESTAMPTZ
            )
            """
        )
        connection.execute(
            "CREATE INDEX IF NOT EXISTS idx_approved_contributors_status "
            "ON approved_contributors (status, github_login_lower)"
        )
        for login, role, auto_merge in SEED_CONTRIBUTORS:
            connection.execute(
                """
                INSERT INTO approved_contributors (
                    github_login, github_login_lower, role, auto_merge_enabled, status, added_by
                )
                VALUES (%s, %s, %s, %s, 'active', 'system')
                ON CONFLICT (github_login_lower) DO NOTHING
                """,
                (login, login.lower(), role, auto_merge),
            )
        # Keep the immutable GitHub account binding separate from the role.
        # Backfill only the original owner's known legacy ID; never grant a role
        # from configuration. Other owners bind on their first authenticated use.
        connection.execute(
            "ALTER TABLE approved_contributors ADD COLUMN IF NOT EXISTS mcp_github_user_id TEXT"
        )
        legacy_id = os.environ.get("BOT_COLLAB_MAINTAINER_GITHUB_ID", "").strip()
        if re.fullmatch(r"[1-9][0-9]{0,19}", legacy_id):
            connection.execute(
                """UPDATE approved_contributors SET mcp_github_user_id = %s
                   WHERE github_login_lower = %s AND role = 'owner'
                     AND status = 'active' AND mcp_github_user_id IS NULL""",
                (legacy_id, OWNER_LOGIN),
            )
        connection.commit()


def normalize_github_login(raw: str) -> str:
    cleaned = (raw or "").strip()
    if cleaned.startswith("@"):
        cleaned = cleaned[1:].strip()
    if not GITHUB_LOGIN_RE.fullmatch(cleaned):
        raise HTTPException(
            status_code=422,
            detail="Enter a valid GitHub username (1-39 letters, numbers, or single hyphens).",
        )
    return cleaned


def _clean_optional_text(value: str | None, max_len: int, field: str) -> str | None:
    if value is None:
        return None
    cleaned = " ".join(value.split()).strip()
    if not cleaned:
        return None
    if len(cleaned) > max_len:
        raise HTTPException(status_code=422, detail=f"{field} must be {max_len} characters or fewer.")
    return cleaned


def _iso(value: Any) -> str | None:
    if value is None:
        return None
    return value.isoformat()


def _is_protected(row: dict[str, Any]) -> bool:
    return row["role"] == "owner" or str(row["github_login_lower"]).lower() == OWNER_LOGIN


def _public_item(row: dict[str, Any]) -> dict[str, Any]:
    return {
        "github_login": row["github_login"],
        "role": row["role"],
        "auto_merge_enabled": bool(row["auto_merge_enabled"]),
        "updated_at": _iso(row["updated_at"]),
    }


def _admin_item(row: dict[str, Any]) -> dict[str, Any]:
    return {
        "id": int(row["id"]),
        "github_login": row["github_login"],
        "display_name": row["display_name"],
        "role": row["role"],
        "auto_merge_enabled": bool(row["auto_merge_enabled"]),
        "status": row["status"],
        "note": row["note"],
        "added_by": row["added_by"],
        "created_at": _iso(row["created_at"]),
        "updated_at": _iso(row["updated_at"]),
        "revoked_at": _iso(row["revoked_at"]),
        "is_protected": _is_protected(row),
    }


def is_approved_contributor(github_login: str) -> bool:
    """True only when github_login has an active row in approved_contributors."""
    lowered = (github_login or "").strip().lower()
    if not lowered:
        return False
    with get_connection() as connection:
        row = connection.execute(
            """
            SELECT 1 FROM approved_contributors
            WHERE github_login_lower = %s AND status = 'active'
            LIMIT 1
            """,
            (lowered,),
        ).fetchone()
    return row is not None


def _owner_role(connection, login: str, user_id: str) -> bool:
    # The role is looked up on each privileged call. A row lock serializes
    # the first account binding and protects the check within the transaction.
    row = connection.execute(
        """SELECT mcp_github_user_id FROM approved_contributors
           WHERE github_login_lower = %s AND role = 'owner' AND status = 'active'
           FOR UPDATE""",
        (login,),
    ).fetchone()
    if row is None:
        return False
    bound = row["mcp_github_user_id"]
    if bound is None:
        pinned = connection.execute(
            """UPDATE approved_contributors SET mcp_github_user_id = %s
               WHERE github_login_lower = %s AND role = 'owner' AND status = 'active'
                 AND mcp_github_user_id IS NULL RETURNING mcp_github_user_id""",
            (user_id, login),
        ).fetchone()
        return pinned is not None and pinned["mcp_github_user_id"] == user_id
    return bound == user_id


def is_mcp_owner(identity, *, connection=None) -> bool:
    """Authorize an authenticated OAuth writer, using the live active Owner row.

    The numeric ID and login come from the server-verified OAuth identity,
    never from tool arguments. First use pins the immutable ID to the row.
    No fallback to a static username, actor, or environment role.
    """
    from app.mcp_oauth import Identity, WRITE

    if (not isinstance(identity, Identity) or WRITE not in identity.scopes
            or not isinstance(identity.login, str) or not GITHUB_LOGIN_RE.fullmatch(identity.login)
            or not isinstance(identity.user_id, str)
            or not re.fullmatch(r"[1-9][0-9]{0,19}", identity.user_id)):
        return False
    try:
        if connection is not None:
            return _owner_role(connection, identity.login.lower(), identity.user_id)
        with get_connection() as conn:
            return _owner_role(conn, identity.login.lower(), identity.user_id)
    except Exception as error:
        # Database errors may contain credentials; fail closed without details.
        logging.getLogger("uvicorn.error").warning("MCP owner lookup failed: %s", type(error).__name__)
        return False


def has_active_mcp_owner(connection) -> bool:
    """Whether the mailbox has an active owner to handle new requests."""
    return connection.execute(
        "SELECT 1 FROM approved_contributors WHERE role = 'owner' AND status = 'active' LIMIT 1"
    ).fetchone() is not None


class ContributorCreate(BaseModel):
    github_login: str = Field(..., min_length=1, max_length=64)
    display_name: str | None = None
    # "maintainer" and the legacy alias "owner" map to the same stored role,
    # which preserves live authorization for every existing consumer.
    role: Literal["maintainer", "owner", "contributor"] = "contributor"
    auto_merge_enabled: bool = True
    note: str | None = None


class ContributorUpdate(BaseModel):
    status: Literal["active", "revoked"] | None = None
    auto_merge_enabled: bool | None = None
    display_name: str | None = None
    note: str | None = None
    role: Literal["maintainer", "owner", "contributor"] | None = None


def _stored_role(role: str) -> str:
    return "owner" if role == "maintainer" else role


@router.get("/api/contributors/approved")
def list_public_approved_contributors(response: Response) -> dict[str, Any]:
    """Public read-only allowlist of active contributors (no secrets or audit metadata)."""
    response.headers.update(NO_STORE)
    with get_connection() as connection:
        rows = connection.execute(
            """
            SELECT github_login, role, auto_merge_enabled, updated_at
            FROM approved_contributors
            WHERE status = 'active'
            ORDER BY CASE WHEN role = 'owner' THEN 0 ELSE 1 END, github_login_lower ASC
            """
        ).fetchall()
    return {"contributors": [_public_item(row) for row in rows]}


@router.get("/api/dev/contributors")
def list_dev_contributors(
    response: Response,
    authorization: str | None = Header(default=None),
) -> dict[str, Any]:
    require_developer(authorization)
    response.headers.update(NO_STORE)
    with get_connection() as connection:
        rows = connection.execute(
            """
            SELECT id, github_login, github_login_lower, display_name, role,
                   auto_merge_enabled, status, note, added_by,
                   created_at, updated_at, revoked_at
            FROM approved_contributors
            ORDER BY
                CASE WHEN status = 'active' THEN 0 ELSE 1 END,
                CASE WHEN role = 'owner' THEN 0 ELSE 1 END,
                github_login_lower ASC
            """
        ).fetchall()
    items = [_admin_item(row) for row in rows]
    active = sum(1 for item in items if item["status"] == "active")
    revoked = len(items) - active
    return {
        "contributors": items,
        "summary": {"total": len(items), "active": active, "revoked": revoked},
    }


@router.post("/api/dev/contributors")
def create_or_reactivate_contributor(
    payload: ContributorCreate,
    authorization: str | None = Header(default=None),
) -> JSONResponse:
    developer = require_developer(authorization)
    login = normalize_github_login(payload.github_login)
    lowered = login.lower()
    display_name = _clean_optional_text(payload.display_name, MAX_DISPLAY_NAME, "Display name")
    note = _clean_optional_text(payload.note, MAX_NOTE, "Note")
    added_by = str(developer.get("display_name") or f"user:{developer['id']}").strip()

    with get_connection() as connection:
        existing = connection.execute(
            """
            SELECT id, github_login, github_login_lower, display_name, role,
                   auto_merge_enabled, status, note, added_by,
                   created_at, updated_at, revoked_at
            FROM approved_contributors
            WHERE github_login_lower = %s
            FOR UPDATE
            """,
            (lowered,),
        ).fetchone()

        if existing is not None:
            if existing["status"] == "active":
                raise HTTPException(
                    status_code=409,
                    detail=f"@{existing['github_login']} is already an active contributor.",
                )
            next_role = "owner" if _is_protected(existing) else _stored_role(payload.role)
            row = connection.execute(
                """
                UPDATE approved_contributors
                SET github_login = %s,
                    display_name = COALESCE(%s, display_name),
                    role = %s,
                    auto_merge_enabled = %s,
                    status = 'active',
                    note = COALESCE(%s, note),
                    added_by = %s,
                    revoked_at = NULL,
                    updated_at = NOW()
                WHERE id = %s
                RETURNING id, github_login, github_login_lower, display_name, role,
                          auto_merge_enabled, status, note, added_by,
                          created_at, updated_at, revoked_at
                """,
                (login, display_name, next_role, payload.auto_merge_enabled, note, added_by, existing["id"]),
            ).fetchone()
            connection.commit()
            return JSONResponse(
                {"contributor": _admin_item(row), "reactivated": True},
                status_code=200,
                headers=NO_STORE,
            )

        role = "owner" if lowered == OWNER_LOGIN else _stored_role(payload.role)
        row = connection.execute(
            """
            INSERT INTO approved_contributors (
                github_login, github_login_lower, display_name, role,
                auto_merge_enabled, status, note, added_by
            )
            VALUES (%s, %s, %s, %s, %s, 'active', %s, %s)
            RETURNING id, github_login, github_login_lower, display_name, role,
                      auto_merge_enabled, status, note, added_by,
                      created_at, updated_at, revoked_at
            """,
            (login, lowered, display_name, role, payload.auto_merge_enabled, note, added_by),
        ).fetchone()
        connection.commit()
    return JSONResponse(
        {"contributor": _admin_item(row), "reactivated": False},
        status_code=201,
        headers=NO_STORE,
    )


@router.patch("/api/dev/contributors/{github_login}")
def update_contributor(
    github_login: str,
    payload: ContributorUpdate,
    response: Response,
    authorization: str | None = Header(default=None),
) -> dict[str, Any]:
    require_developer(authorization)
    response.headers.update(NO_STORE)
    lowered = (github_login or "").strip().lstrip("@").lower()
    if not lowered:
        raise HTTPException(status_code=404, detail="Contributor not found.")

    fields_set = payload.model_fields_set
    if not fields_set:
        raise HTTPException(status_code=422, detail="Provide at least one field to update.")

    with get_connection() as connection:
        existing = connection.execute(
            """
            SELECT id, github_login, github_login_lower, display_name, role,
                   auto_merge_enabled, status, note, added_by,
                   created_at, updated_at, revoked_at
            FROM approved_contributors
            WHERE github_login_lower = %s
            FOR UPDATE
            """,
            (lowered,),
        ).fetchone()
        if existing is None:
            raise HTTPException(status_code=404, detail="Contributor not found.")

        protected = _is_protected(existing)
        next_status = payload.status if "status" in fields_set and payload.status is not None else existing["status"]
        next_role = _stored_role(payload.role) if "role" in fields_set and payload.role is not None else existing["role"]
        if protected and next_status == "revoked":
            raise HTTPException(status_code=400, detail="A maintainer cannot be revoked.")
        if protected and next_role != "owner":
            raise HTTPException(status_code=400, detail="The maintainer role cannot be removed.")

        next_auto_merge = (
            payload.auto_merge_enabled
            if "auto_merge_enabled" in fields_set and payload.auto_merge_enabled is not None
            else bool(existing["auto_merge_enabled"])
        )
        next_display_name = (
            _clean_optional_text(payload.display_name, MAX_DISPLAY_NAME, "Display name")
            if "display_name" in fields_set
            else existing["display_name"]
        )
        next_note = (
            _clean_optional_text(payload.note, MAX_NOTE, "Note")
            if "note" in fields_set
            else existing["note"]
        )

        if next_status == "revoked" and existing["status"] != "revoked":
            revoked_clause = "NOW()"
        elif next_status == "active":
            revoked_clause = "NULL"
        else:
            revoked_clause = "revoked_at"

        row = connection.execute(
            f"""
            UPDATE approved_contributors
            SET status = %s,
                role = %s,
                auto_merge_enabled = %s,
                display_name = %s,
                note = %s,
                revoked_at = {revoked_clause},
                updated_at = NOW()
            WHERE id = %s
            RETURNING id, github_login, github_login_lower, display_name, role,
                      auto_merge_enabled, status, note, added_by,
                      created_at, updated_at, revoked_at
            """,
            (next_status, next_role, next_auto_merge, next_display_name, next_note, existing["id"]),
        ).fetchone()
        connection.commit()

    return {"contributor": _admin_item(row)}


# ---------------------------------------------------------------------------
# PR owner identity check (private contributor database)
# ---------------------------------------------------------------------------
#
# The PR owner labeler asks this endpoint whether a verified GitHub identity is
# an approved Private Contributor and whether the claimed actor is a maintainer
# agent. It answers with two booleans only: no logins, emails or other PII.
# It never reads or writes sessions and never grants Developer UI access.

OWNER_CHECK_PATH = "/api/contributors/owner-check"
OWNER_CHECK_TOKEN_ENV = "OWNER_CHECK_TOKEN"
MAINTAINER_ACTORS = frozenset({"grok-bot"})
OWNER_CHECK_RATE_LIMIT = 120
OWNER_CHECK_RATE_WINDOW_SECONDS = 60
ACTOR_SLUG_RE = re.compile(r"^[a-z0-9]+(?:-[a-z0-9]+)*$")
APP_LOGIN_RE = re.compile(r"^[A-Za-z0-9](?:[A-Za-z0-9-]{0,60}[A-Za-z0-9])?\[bot\]$")
_owner_check_hits: dict[str, list[float]] = {}
_owner_check_lock = threading.Lock()


def _owner_check_reply(status_code: int, body: dict[str, Any], extra: dict[str, str] | None = None) -> JSONResponse:
    return JSONResponse(body, status_code=status_code, headers={**NO_STORE, **(extra or {})})


def owner_check_token_matches(authorization: str | None, secret: str) -> bool:
    """Constant-time check for `Authorization: Bearer <OWNER_CHECK_TOKEN>`."""
    if not authorization or not secret:
        return False
    scheme, _, token = authorization.partition(" ")
    if scheme.lower() != "bearer" or not token.strip():
        return False
    given = hashlib.sha256(token.strip().encode("utf-8")).digest()
    expected = hashlib.sha256(secret.encode("utf-8")).digest()
    return hmac.compare_digest(given, expected)


def _owner_check_rate_limited(key: str, now: float | None = None) -> bool:
    now = time.monotonic() if now is None else now
    with _owner_check_lock:
        hits = [t for t in _owner_check_hits.get(key, []) if now - t < OWNER_CHECK_RATE_WINDOW_SECONDS]
        if len(hits) >= OWNER_CHECK_RATE_LIMIT:
            _owner_check_hits[key] = hits
            return True
        hits.append(now)
        _owner_check_hits[key] = hits
        if len(_owner_check_hits) > 10000:
            for k in [k for k, v in _owner_check_hits.items() if not v or now - v[-1] >= OWNER_CHECK_RATE_WINDOW_SECONDS]:
                _owner_check_hits.pop(k, None)
        return False


def owner_identity_status(github_login: str, actor: str) -> dict[str, bool]:
    """Return {approved, maintainer} for a GitHub login plus actor slug.

    approved: the login has an active approved_contributors row.
    maintainer: approved, the row has role 'owner' (the repository owner), and
    the actor is grok-bot, which every maintainer agent on the repository owner's account uses. The human repository
    owner with any other actor is approved but not a maintainer agent.
    """
    login = (github_login or "").strip()
    slug = (actor or "").strip().lower()
    if login.startswith("@"):
        login = login[1:]
    if not (GITHUB_LOGIN_RE.fullmatch(login) or APP_LOGIN_RE.fullmatch(login)) or not ACTOR_SLUG_RE.fullmatch(slug):
        return {"approved": False, "maintainer": False}
    with get_connection() as connection:
        row = connection.execute(
            """
            SELECT role FROM approved_contributors
            WHERE github_login_lower = %s AND status = 'active'
            LIMIT 1
            """,
            (login.lower(),),
        ).fetchone()
    approved = row is not None
    maintainer = bool(approved and row["role"] == "owner" and slug in MAINTAINER_ACTORS)
    return {"approved": approved, "maintainer": maintainer}


@router.get(OWNER_CHECK_PATH, include_in_schema=False)
def check_owner_identity(
    request: Request,
    login: str = "",
    actor: str = "",
    authorization: str | None = Header(default=None),
) -> JSONResponse:
    secret = os.environ.get(OWNER_CHECK_TOKEN_ENV, "").strip()
    client = request.client.host if request.client and request.client.host else "unknown"
    if _owner_check_rate_limited(client):
        return _owner_check_reply(429, {"detail": "Too many owner checks. Try again shortly."})
    if not secret or not owner_check_token_matches(authorization, secret):
        return _owner_check_reply(401, {"detail": "Unauthorized"}, {"WWW-Authenticate": "Bearer"})
    return _owner_check_reply(200, owner_identity_status(login, actor))
