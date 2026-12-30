"""Developer Agent Collaboration — private, read-only work and presence view.

The Developer session is not an MCP agent identity. This route must never
allow registration, claiming work, writing requests or impersonating an agent.
"""
from fastapi import APIRouter, Header
from fastapi.encoders import jsonable_encoder
from fastapi.responses import JSONResponse

from app.agent_work import developer_snapshot
from app.auth import require_developer

router = APIRouter(prefix="/api/dev/agent-collaboration", tags=["dev-agent-collaboration"])


@router.get("")
def agent_collaboration(authorization: str | None = Header(default=None)) -> JSONResponse:
    """Expose persisted collaboration status to allowlisted developer sessions only."""
    require_developer(authorization)
    return JSONResponse(jsonable_encoder(developer_snapshot()), headers={"Cache-Control": "no-store"})
