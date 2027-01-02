"""Read-only lookup of registered maintainer agent GitHub Apps (feedback #377).

The private maintainer_apps table is created by
backend/migrations/377_maintainer_apps.sql. CI and the Feedback MCP tool
list_maintainer_apps share this lookup. The endpoint is authenticated by a
dedicated secret, MAINTAINER_APPS_CI_TOKEN, which grants nothing else.
"""
from __future__ import annotations

import hmac
import logging
from typing import Any

from fastapi import APIRouter, Header, HTTPException
from fastapi.responses import JSONResponse

from app.db import get_connection
from app.runtime_config import getenv

router = APIRouter()
log = logging.getLogger("uvicorn.error")
NO_STORE = {"Cache-Control": "no-store", "Pragma": "no-cache"}
MIN_TOKEN_LENGTH = 32


class LookupUnavailable(Exception):
    pass


def list_active_maintainer_apps() -> list[dict[str, Any]]:
    """Active Apps whose maintainer is still an active maintainer."""
    try:
        with get_connection() as connection:
            connection.execute("SET TRANSACTION READ ONLY")
            rows = connection.execute(
                """
                SELECT m.app_id, m.bot_user_id, m.slug, m.maintainer_login, m.ai_tool, m.active
                FROM maintainer_apps m
                JOIN approved_contributors c
                  ON c.github_login_lower = lower(m.maintainer_login)
                WHERE m.active = TRUE
                  AND c.role = 'owner'
                  AND c.status = 'active'
                ORDER BY m.app_id
                """
            ).fetchall()
    except Exception as error:
        # Never return database details to the caller.
        log.warning("maintainer_apps lookup failed: %s", type(error).__name__)
        raise LookupUnavailable("The maintainer Apps registry is unavailable.") from error
    return [
        {
            "app_id": int(row["app_id"]),
            "bot_user_id": int(row["bot_user_id"]),
            "slug": row["slug"],
            "maintainer_login": row["maintainer_login"],
            "ai_tool": row["ai_tool"],
            "active": bool(row["active"]),
        }
        for row in rows
    ]


def _authorize(authorization: str | None) -> None:
    configured = getenv("MAINTAINER_APPS_CI_TOKEN", "")
    if len(configured) < MIN_TOKEN_LENGTH:
        raise HTTPException(status_code=503, detail="The maintainer Apps registry is unavailable.", headers=NO_STORE)
    scheme, _, candidate = (authorization or "").partition(" ")
    valid = hmac.compare_digest(candidate.encode("utf-8"), configured.encode("utf-8"))
    if scheme.lower() != "bearer" or not candidate or not valid:
        raise HTTPException(
            status_code=401,
            detail="Unauthorized.",
            headers={**NO_STORE, "WWW-Authenticate": "Bearer"},
        )


@router.get("/api/ci/maintainer-apps")
def ci_maintainer_apps(authorization: str | None = Header(default=None)) -> JSONResponse:
    _authorize(authorization)
    try:
        apps = list_active_maintainer_apps()
    except LookupUnavailable as error:
        raise HTTPException(status_code=503, detail=str(error), headers=NO_STORE) from error
    return JSONResponse(
        {"apps": [
            {"bot_user_id": app["bot_user_id"], "maintainer_login": app["maintainer_login"]}
            for app in apps
        ]},
        headers=NO_STORE,
    )
