"""Bounded diagnostic logging. These untrusted reports never control deployments."""
import json
import logging
import time
from typing import Literal
from urllib.parse import unquote

from fastapi import APIRouter, HTTPException, Request, Response
from pydantic import BaseModel, ConfigDict, Field, ValidationError

from app.version import BUILD

router = APIRouter()
logger = logging.getLogger("uvicorn.error")
_counts: dict[tuple, int] = {}
_minute = -1


class ClientError(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    kind: Literal["script_load", "exception", "rejection", "timeout"]
    phase: Literal["startup", "runtime"]
    retry: bool
    build: str = Field(min_length=1, max_length=160)


@router.post("/api/client-error", status_code=204)
async def client_error(request: Request) -> Response:
    if request.headers.get("content-type", "").split(";")[0] != "application/json":
        raise HTTPException(415)
    data = bytearray()
    async for chunk in request.stream():
        if len(data) + len(chunk) > 512:
            raise HTTPException(413)
        data.extend(chunk)
    try:
        event = ClientError.model_validate_json(bytes(data))
    except ValidationError:
        raise HTTPException(400) from None

    # Aggregate bursts per worker and minute. All dimensions have finite cardinality.
    current = unquote(event.build) == BUILD.get("id")
    global _minute
    minute = int(time.monotonic() // 60)
    if minute != _minute:
        _counts.clear()
        _minute = minute
    key = (event.kind, event.phase, event.retry, current)
    total = _counts[key] = _counts.get(key, 0) + 1
    if total in (1, 10, 100, 1000):
        logger.warning("arena_client_error %s", json.dumps({
            "kind": event.kind, "phase": event.phase, "retry": event.retry,
            "current_build": current, "server_revision": BUILD.get("revision"),
            "server_build": BUILD.get("id"), "count_this_minute": total,
        }))
    return Response(status_code=204)
