"""Developer-only agent policy settings; separate from MCP identity and GitHub permissions."""
import logging
from typing import Literal

from fastapi import APIRouter, Header, HTTPException
from fastapi.encoders import jsonable_encoder
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field, StrictBool, StrictInt, StrictStr

from app import agent_management as management
from app import tool_policy
from app.auth import require_developer

router = APIRouter(prefix="/api/dev/agent-management", tags=["dev-agent-management"])


class AgentConfig(BaseModel):
    model_config = ConfigDict(extra="forbid")
    roles: list[StrictStr]
    enabled: StrictBool
    concurrency_limit: StrictInt = Field(ge=1,le=management.MAX_CONCURRENCY)
    revision: StrictInt = Field(ge=0,lt=2**63-1)


class CIConfig(BaseModel):
    model_config = ConfigDict(extra="forbid")
    paused: StrictBool
    max_running: StrictInt = Field(ge=1,le=management.MAX_CI_RUNNING)
    revision: StrictInt = Field(ge=0,lt=2**63-1)
    review_policy: Literal["shadow_only", "distributed_enforced"] | None = None


def _response(data: dict) -> JSONResponse:
    # Read review history after the policy transaction is fully committed.
    from app.distributed_review import developer_review_snapshot
    try:
        history = developer_review_snapshot()
    except Exception as error:  # Read-only history cannot make a committed edit look rolled back.
        logging.getLogger("uvicorn.error").warning("Agent review history unavailable: %s",type(error).__name__)
        history = {"mode":"shadow_only", "review_currency":"unavailable", "reviews":[],
                   "notice":"Review history unavailable; no review authorization is implied."}
    data = {**data, "review_history": history}
    return JSONResponse(jsonable_encoder(data), headers={"Cache-Control": "no-store"})


@router.get("")
def agent_management(authorization: str | None = Header(default=None)) -> JSONResponse:
    require_developer(authorization)
    return _response(management.developer_snapshot())


@router.put("/agents/{agent_id}")
def configure_agent(agent_id: int, payload: AgentConfig,
                    authorization: str | None = Header(default=None)) -> JSONResponse:
    developer = require_developer(authorization)
    try:
        return _response(management.update_agent(agent_id,**payload.model_dump(),admin_user_id=str(developer["id"])))
    except management.AgentManagementConflict as error:
        raise HTTPException(status_code=409,detail=str(error)) from error
    except management.AgentManagementError as error:
        raise HTTPException(status_code=422,detail=str(error)) from error


@router.put("/ci-settings")
def configure_ci(payload: CIConfig, authorization: str | None = Header(default=None)) -> JSONResponse:
    developer = require_developer(authorization)
    try:
        return _response(management.update_ci_policy(**payload.model_dump(),admin_user_id=str(developer["id"])))
    except management.AgentManagementConflict as error:
        raise HTTPException(status_code=409,detail=str(error)) from error
    except management.AgentManagementError as error:
        raise HTTPException(status_code=422,detail=str(error)) from error


def _policy_response(**kwargs):
    return JSONResponse(jsonable_encoder(tool_policy.snapshot(**kwargs)), headers={"Cache-Control": "no-store"})


@router.get("/tool-policy")
def read_tool_policy(authorization: str | None = Header(default=None)):
    return _policy_response(developer=require_developer(authorization))


@router.put("/tool-policy")
def edit_tool_policy(payload: tool_policy.Update, authorization: str | None = Header(default=None)):
    return _policy_response(developer=require_developer(authorization), update=payload)
