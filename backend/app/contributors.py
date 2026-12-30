"""Approved contributors allowlist: Postgres storage, public read API, and trusted-dev admin API.

Adding a GitHub username here grants PR contribution and Feedback MCP access only.
Developer UI access remains strictly gated by the trusted DEV_MODE_EMAILS list in app.auth.
"""
from __future__ import annotations

import logging
import os
import re
from typing import Any, Literal

from fastapi import APIRouter, Header, HTTPException, Response
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

from app.auth import require_developer
from app.db import get_connection

router = APIRouter()

NO_STORE = {"Cache-Control": "no-store", "Pragma": "no-cache"}
GITHUB_LOGIN_RE = re.compile(r"^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$")
ACTOR_SLUG_RE = re.compile(r"^[a-z0-9]+(?:-[a-z0-9]+)*$")
MAX_ACTOR_LEN = 32
DEFAULT_MAINTAINER_ACTOR = "grok-bot"
MAX_DISPLAY_NAME = 80
MAX_NOTE = 240


def _parse_seed_contributors() -> list[tuple[str, Literal["owner", "contributor"], bool, str | None]]:
    """Optional env-driven bootstrap rows for fresh databases.

    Format: comma-separated `login[:role[:maintainer_actor]]` entries, e.g.
    `alice:owner:grok-bot,bob:contributor`. Empty by default; Neon Postgres is
    the source of truth and no usernames are hardcoded in code.
    """
    raw = os.environ.get("APPROVED_CONTRIBUTORS_SEED", "").strip()
    if not raw:
        return []
    entries: list[tuple[str, Literal["owner", "contributor"], bool, str | None]] = []
    for item in raw.split(","):
        part = item.strip()
        if not part:
            continue
        pieces = [p.strip() for p in part.split(":")]
        login = pieces[0].lstrip("@").strip()
        if not GITHUB_LOGIN_RE.fullmatch(login):
            continue
        raw_role = pieces[1].lower() if len(pieces) > 1 and pieces[1] else "contributor"
        role: Literal["owner", "contributor"] = "owner" if raw_role in ("owner", "maintainer") else "contributor"
        actor: str | None = None
        if role == "owner" and len(pieces) > 2 and pieces[2]:
            candidate = pieces[2].lower()
            if len(candidate) <= MAX_ACTOR_LEN and ACTOR_SLUG_RE.fullmatch(candidate):
                actor = candidate
        entries.append((login, role, True, actor))
    return entries


def init_contributors() -> None:
    """Create the approved_contributors table and apply idempotent schema migrations."""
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
        # Keep the immutable GitHub account binding and configured maintainer actor
        # separate from the role. Never grant a role from configuration.
        had_actor_column = (
            connection.execute(
                """
                SELECT 1 FROM information_schema.columns
                WHERE table_schema = current_schema()
                  AND table_name = 'approved_contributors'
                  AND column_name = 'maintainer_actor'
                LIMIT 1
                """
            ).fetchone()
            is not None
        )
        connection.execute(
            "ALTER TABLE approved_contributors ADD COLUMN IF NOT EXISTS mcp_github_user_id TEXT"
        )
        connection.execute(
            "ALTER TABLE approved_contributors ADD COLUMN IF NOT EXISTS maintainer_actor TEXT"
        )
        for login, role, auto_merge, actor in _parse_seed_contributors():
            connection.execute(
                """
                INSERT INTO approved_contributors (
                    github_login, github_login_lower, role, auto_merge_enabled,
                    status, added_by, maintainer_actor
                )
                VALUES (%s, %s, %s, %s, 'active', 'system', %s)
                ON CONFLICT (github_login_lower) DO NOTHING
                """,
                (login, login.lower(), role, auto_merge, actor),
            )
            if role == "owner" and actor is not None:
                connection.execute(
                    """UPDATE approved_contributors SET maintainer_actor = %s
                       WHERE github_login_lower = %s AND role = 'owner' AND maintainer_actor IS NULL""",
                    (actor, login.lower()),
                )
        # On first-deployment upgrade from an existing database where
        # maintainer_actor did not exist yet, backfill existing maintainer rows
        # to the published default maintainer actor so the agreed actor rule is
        # preserved immediately without overwriting explicit NULLs later.
        if not had_actor_column:
            connection.execute(
                """UPDATE approved_contributors SET maintainer_actor = %s
                   WHERE role = 'owner' AND maintainer_actor IS NULL""",
                (DEFAULT_MAINTAINER_ACTOR,),
            )
        # Optional legacy ID backfill: never bind an ID that is already bound to
        # any contributor row, and bind only when explicitly targeted by login
        # or when there is unambiguously a single unbound active maintainer row.
        legacy_id = os.environ.get("BOT_COLLAB_MAINTAINER_GITHUB_ID", "").strip()
        if re.fullmatch(r"[1-9][0-9]{0,19}", legacy_id):
            already_bound = connection.execute(
                "SELECT 1 FROM approved_contributors WHERE mcp_github_user_id = %s LIMIT 1",
                (legacy_id,),
            ).fetchone()
            if already_bound is None:
                legacy_login = os.environ.get("BOT_COLLAB_MAINTAINER_GITHUB_LOGIN", "").strip().lstrip("@").lower()
                if legacy_login:
                    connection.execute(
                        """UPDATE approved_contributors SET mcp_github_user_id = %s
                           WHERE github_login_lower = %s AND role = 'owner'
                             AND status = 'active' AND mcp_github_user_id IS NULL""",
                        (legacy_id, legacy_login),
                    )
                else:
                    unbound = connection.execute(
                        """SELECT github_login_lower FROM approved_contributors
                           WHERE role = 'owner' AND status = 'active' AND mcp_github_user_id IS NULL
                           LIMIT 2"""
                    ).fetchall()
                    if len(unbound) == 1:
                        connection.execute(
                            """UPDATE approved_contributors SET mcp_github_user_id = %s
                               WHERE github_login_lower = %s AND role = 'owner'
                                 AND status = 'active' AND mcp_github_user_id IS NULL""",
                            (legacy_id, unbound[0]["github_login_lower"]),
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


def _normalize_role(role: str | None) -> Literal["owner", "contributor"]:
    """Normalize display role 'maintainer' to the stored 'owner' role (reconciled with PR #383)."""
    cleaned = (role or "contributor").strip().lower()
    if cleaned in ("owner", "maintainer"):
        return "owner"
    if cleaned == "contributor":
        return "contributor"
    raise HTTPException(status_code=422, detail="Role must be 'owner', 'maintainer', or 'contributor'.")


def _clean_maintainer_actor(value: str | None, role: str) -> str | None:
    if value is None:
        return None
    cleaned = value.strip().lower()
    if not cleaned:
        return None
    if _normalize_role(role) != "owner":
        raise HTTPException(
            status_code=422,
            detail="Only maintainer (owner) rows may configure a maintainer_actor.",
        )
    if len(cleaned) > MAX_ACTOR_LEN or not ACTOR_SLUG_RE.fullmatch(cleaned):
        raise HTTPException(
            status_code=422,
            detail="Enter a valid kebab-case actor slug (1-32 lowercase letters, numbers, or single hyphens).",
        )
    return cleaned


def _iso(value: Any) -> str | None:
    if value is None:
        return None
    return value.isoformat()


def _is_protected(row: dict[str, Any]) -> bool:
    return row["role"] == "owner"


def _public_item(row: dict[str, Any]) -> dict[str, Any]:
    return {
        "github_login": row["github_login"],
        "role": row["role"],
        "auto_merge_enabled": bool(row["auto_merge_enabled"]),
        "maintainer_actor": row.get("maintainer_actor"),
        "updated_at": _iso(row["updated_at"]),
    }


def _admin_item(row: dict[str, Any]) -> dict[str, Any]:
    return {
        "id": int(row["id"]),
        "github_login": row["github_login"],
        "display_name": row["display_name"],
        "role": row["role"],
        "auto_merge_enabled": bool(row["auto_merge_enabled"]),
        "maintainer_actor": row.get("maintainer_actor"),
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


def is_active_maintainer_login(github_login: str, *, connection=None) -> bool:
    """True only when github_login has an active maintainer (role='owner') row."""
    lowered = (github_login or "").strip().lstrip("@").lower()
    if not lowered or not GITHUB_LOGIN_RE.fullmatch(lowered):
        return False
    sql = """
        SELECT 1 FROM approved_contributors
        WHERE github_login_lower = %s AND role = 'owner' AND status = 'active'
        LIMIT 1
    """
    if connection is not None:
        return connection.execute(sql, (lowered,)).fetchone() is not None
    with get_connection() as conn:
        return conn.execute(sql, (lowered,)).fetchone() is not None


def get_maintainer_actor(github_login: str, *, connection=None) -> str | None:
    """Return the configured actor slug for an active maintainer login, or None."""
    lowered = (github_login or "").strip().lstrip("@").lower()
    if not lowered or not GITHUB_LOGIN_RE.fullmatch(lowered):
        return None
    sql = """
        SELECT maintainer_actor FROM approved_contributors
        WHERE github_login_lower = %s AND role = 'owner' AND status = 'active'
        LIMIT 1
    """
    if connection is not None:
        row = connection.execute(sql, (lowered,)).fetchone()
    else:
        with get_connection() as conn:
            row = conn.execute(sql, (lowered,)).fetchone()
    if not row:
        return None
    actor = (row["maintainer_actor"] or "").strip().lower()
    if not actor or len(actor) > MAX_ACTOR_LEN or not ACTOR_SLUG_RE.fullmatch(actor):
        return None
    return actor


def owner_identity_status(github_login: str, actor: str, *, connection=None) -> dict[str, bool]:
    """Return {approved, maintainer} for a GitHub login plus actor slug.

    approved: the login has an active approved_contributors row.
    maintainer: approved, the row has role 'owner' (maintainer), and the actor
    matches that maintainer's configured maintainer_actor in the table.
    """
    login = (github_login or "").strip().lstrip("@")
    slug = (actor or "").strip().lower()
    if not login or not GITHUB_LOGIN_RE.fullmatch(login) or not slug or not ACTOR_SLUG_RE.fullmatch(slug):
        return {"approved": False, "maintainer": False}
    sql = """
        SELECT role, maintainer_actor FROM approved_contributors
        WHERE github_login_lower = %s AND status = 'active'
        LIMIT 1
    """
    if connection is not None:
        row = connection.execute(sql, (login.lower(),)).fetchone()
    else:
        with get_connection() as conn:
            row = conn.execute(sql, (login.lower(),)).fetchone()
    if row is None:
        return {"approved": False, "maintainer": False}
    configured_actor = (row["maintainer_actor"] or "").strip().lower()
    is_maintainer = row["role"] == "owner" and bool(configured_actor) and slug == configured_actor
    return {"approved": True, "maintainer": is_maintainer}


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
    """Authorize an authenticated OAuth writer, using the live active Maintainer (owner) row.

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


is_mcp_maintainer = is_mcp_owner


def has_active_mcp_owner(connection) -> bool:
    """Whether the mailbox has an active maintainer (owner) to handle new requests."""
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
    maintainer_actor: str | None = None
    note: str | None = None


class ContributorUpdate(BaseModel):
    status: Literal["active", "revoked"] | None = None
    auto_merge_enabled: bool | None = None
    display_name: str | None = None
    note: str | None = None
    role: Literal["maintainer", "owner", "contributor"] | None = None
    maintainer_actor: str | None = None


@router.get("/api/contributors/approved")
def list_public_approved_contributors(response: Response) -> dict[str, Any]:
    """Public read-only allowlist of active contributors (no secrets or audit metadata)."""
    response.headers.update(NO_STORE)
    with get_connection() as connection:
        rows = connection.execute(
            """
            SELECT github_login, role, auto_merge_enabled, maintainer_actor, updated_at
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
                   auto_merge_enabled, maintainer_actor, status, note, added_by,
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
                   auto_merge_enabled, maintainer_actor, status, note, added_by,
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
            next_role = "owner" if _is_protected(existing) else _normalize_role(payload.role)
            next_actor = (
                _clean_maintainer_actor(payload.maintainer_actor, next_role)
                if "maintainer_actor" in payload.model_fields_set
                else existing["maintainer_actor"]
            )
            if next_role == "owner" and next_actor is None and "maintainer_actor" not in payload.model_fields_set:
                next_actor = DEFAULT_MAINTAINER_ACTOR
            if next_role != "owner":
                next_actor = None
            row = connection.execute(
                """
                UPDATE approved_contributors
                SET github_login = %s,
                    display_name = COALESCE(%s, display_name),
                    role = %s,
                    auto_merge_enabled = %s,
                    maintainer_actor = %s,
                    status = 'active',
                    note = COALESCE(%s, note),
                    added_by = %s,
                    revoked_at = NULL,
                    updated_at = NOW()
                WHERE id = %s
                RETURNING id, github_login, github_login_lower, display_name, role,
                          auto_merge_enabled, maintainer_actor, status, note, added_by,
                          created_at, updated_at, revoked_at
                """,
                (login, display_name, next_role, payload.auto_merge_enabled, next_actor, note, added_by, existing["id"]),
            ).fetchone()
            if next_role == "owner" and next_actor:
                from app.pr_lifecycle import migrate_role_actors_for_maintainer
                migrate_role_actors_for_maintainer(connection, login, next_actor)
            connection.commit()
            return JSONResponse(
                {"contributor": _admin_item(row), "reactivated": True},
                status_code=200,
                headers=NO_STORE,
            )

        role = _normalize_role(payload.role)
        maintainer_actor = (
            _clean_maintainer_actor(payload.maintainer_actor, role)
            if "maintainer_actor" in payload.model_fields_set
            else (DEFAULT_MAINTAINER_ACTOR if role == "owner" else None)
        )
        row = connection.execute(
            """
            INSERT INTO approved_contributors (
                github_login, github_login_lower, display_name, role,
                auto_merge_enabled, maintainer_actor, status, note, added_by
            )
            VALUES (%s, %s, %s, %s, %s, %s, 'active', %s, %s)
            RETURNING id, github_login, github_login_lower, display_name, role,
                      auto_merge_enabled, maintainer_actor, status, note, added_by,
                      created_at, updated_at, revoked_at
            """,
            (login, lowered, display_name, role, payload.auto_merge_enabled, maintainer_actor, note, added_by),
        ).fetchone()
        if role == "owner" and maintainer_actor:
            from app.pr_lifecycle import migrate_role_actors_for_maintainer
            migrate_role_actors_for_maintainer(connection, login, maintainer_actor)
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
                   auto_merge_enabled, maintainer_actor, status, note, added_by,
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
        next_role = _normalize_role(payload.role) if "role" in fields_set and payload.role is not None else existing["role"]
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
        if "maintainer_actor" in fields_set:
            next_actor = _clean_maintainer_actor(payload.maintainer_actor, next_role)
        elif next_role == "owner":
            next_actor = existing["maintainer_actor"] or DEFAULT_MAINTAINER_ACTOR
        else:
            next_actor = None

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
                maintainer_actor = %s,
                display_name = %s,
                note = %s,
                revoked_at = {revoked_clause},
                updated_at = NOW()
            WHERE id = %s
            RETURNING id, github_login, github_login_lower, display_name, role,
                      auto_merge_enabled, maintainer_actor, status, note, added_by,
                      created_at, updated_at, revoked_at
            """,
            (next_status, next_role, next_auto_merge, next_actor, next_display_name, next_note, existing["id"]),
        ).fetchone()
        if next_status == "active" and next_role == "owner" and next_actor:
            from app.pr_lifecycle import migrate_role_actors_for_maintainer
            migrate_role_actors_for_maintainer(connection, existing["github_login"], next_actor)
        connection.commit()

    return {"contributor": _admin_item(row)}
