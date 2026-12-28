"""Approved contributors allowlist: Postgres storage, public read API, and trusted-dev admin API.

Adding a GitHub username here grants PR contribution and Feedback MCP access only.
Developer UI access remains strictly gated by the trusted DEV_MODE_EMAILS list in app.auth.
"""
from __future__ import annotations

import re
from typing import Any, Literal

from fastapi import APIRouter, Header, HTTPException, Response
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

from app.auth import require_developer
from app.db import get_connection, get_schema_connection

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
    with get_schema_connection() as connection:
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


class ContributorCreate(BaseModel):
    github_login: str = Field(..., min_length=1, max_length=64)
    display_name: str | None = None
    role: Literal["owner", "contributor"] = "contributor"
    auto_merge_enabled: bool = True
    note: str | None = None


class ContributorUpdate(BaseModel):
    status: Literal["active", "revoked"] | None = None
    auto_merge_enabled: bool | None = None
    display_name: str | None = None
    note: str | None = None
    role: Literal["owner", "contributor"] | None = None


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
            next_role = "owner" if _is_protected(existing) else payload.role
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

        role = "owner" if lowered == OWNER_LOGIN else payload.role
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
        next_role = payload.role if "role" in fields_set and payload.role is not None else existing["role"]
        if protected and next_status == "revoked":
            raise HTTPException(status_code=400, detail="The owner cannot be revoked.")
        if protected and next_role != "owner":
            raise HTTPException(status_code=400, detail="The owner role cannot be removed.")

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
