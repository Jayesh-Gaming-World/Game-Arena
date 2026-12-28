"""Developer > Agent Communication: read-only bot action catalog and request log.

Feedback #299. Every route requires require_developer. Reads never run DDL and
never call GitHub.
"""
from fastapi import APIRouter, Header, Query, Response

from app.auth import require_developer
from app.bot_actions import catalog_snapshot

router = APIRouter(prefix="/api/dev/agent-communication", tags=["dev-bot-actions"])


@router.get("/actions")
def get_bot_action_catalog(
    response: Response,
    limit: int = Query(default=100, ge=1, le=200),
    authorization: str | None = Header(default=None),
):
    require_developer(authorization)
    response.headers["Cache-Control"] = "no-store"
    return catalog_snapshot(limit)
