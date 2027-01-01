"""Daily production retention cleanup endpoint for Vercel Cron.

Vercel Cron calls `GET /api/internal/cleanup-retention` once a day (see the `crons`
entry in `vercel.json`). When the project defines `CRON_SECRET`, Vercel sends
`Authorization: Bearer <CRON_SECRET>` with the request.

The endpoint fails closed: if `CRON_SECRET` is unset or blank every request gets
`503`, and a missing or wrong bearer token gets `401`. Only an authorized request
runs `run_retention_cleanup`, the same helper used by
`python -m tools.cleanup_retention`, and the response is the same redacted count
summary the CLI prints. No tokens, report text, or player names are returned.

See docs/data-retention.md for the schedule, auth guard, manual fallback and checks.
"""

from __future__ import annotations

import hmac
import logging

from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse

from app.retention import RetentionConfigError, run_retention_cleanup
from app.runtime_config import getenv

router = APIRouter()

CRON_SECRET_ENV = "CRON_SECRET"
CLEANUP_PATH = "/api/internal/cleanup-retention"
NO_STORE = {"Cache-Control": "no-store"}


def _reply(status_code: int, body: dict, extra_headers: dict | None = None) -> JSONResponse:
    return JSONResponse(body, status_code=status_code, headers={**NO_STORE, **(extra_headers or {})})


def cron_secret_matches(authorization: str | None, secret: str) -> bool:
    """Constant-time check for `Authorization: Bearer <secret>`."""
    if not authorization:
        return False
    scheme, _, token = authorization.partition(" ")
    if scheme.lower() != "bearer" or not token:
        return False
    return hmac.compare_digest(token.strip().encode("utf-8"), secret.encode("utf-8"))


@router.get(CLEANUP_PATH, include_in_schema=False)
def scheduled_retention_cleanup(request: Request) -> JSONResponse:
    secret = getenv(CRON_SECRET_ENV, "").strip()
    if not secret:
        return _reply(503, {"detail": "Scheduled cleanup is not configured"})
    if not cron_secret_matches(request.headers.get("authorization"), secret):
        return _reply(401, {"detail": "Unauthorized"}, {"WWW-Authenticate": "Bearer"})
    try:
        result = run_retention_cleanup()
    except RetentionConfigError:
        logging.getLogger("uvicorn.error").error("Scheduled retention cleanup: invalid retention configuration")
        return _reply(500, {"detail": "Retention cleanup failed"})
    except Exception as error:  # noqa: BLE001 - never echo database details to the caller
        logging.getLogger("uvicorn.error").error("Scheduled retention cleanup failed: %s", type(error).__name__)
        return _reply(500, {"detail": "Retention cleanup failed"})
    return _reply(200, {"status": "ok", **result.as_dict()})
