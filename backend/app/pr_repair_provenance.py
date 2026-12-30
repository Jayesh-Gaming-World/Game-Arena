"""Minimal public CI lookup for a single, exact delegated repair candidate.

CI runs on the trusted workflow even for forks whose token is read-only. Do
not require a private MCP credential or disclose claim tokens or worker state.
"""
import re
from threading import Lock
from time import monotonic

from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse

from app import pr_lifecycle

router = APIRouter()
NO_STORE = {"Cache-Control": "no-store, no-cache, must-revalidate", "Pragma": "no-cache"}
PR_NUMBER = re.compile(r"[1-9][0-9]{0,9}")
HEAD_SHA = re.compile(r"[0-9a-f]{40}")
PUBLIC_FIELDS = (
    "repository", "pr_number", "head_sha", "owner_login", "owner_actor",
    "delegate_login", "delegate_github_user_id",
)

# Bound public database reads and memory per worker. The edge may impose
# additional limits; this is intentionally not a distributed rate limiter.
RATE_WINDOW_SECONDS = 60
RATE_PER_CLIENT = 60
RATE_PER_PROCESS = 300
_rate_lock = Lock()
_rate_window = -1
_rate_total = 0
_rate_clients: dict[str, int] = {}


def _allow_read(client: str) -> bool:
    global _rate_window, _rate_total
    window = int(monotonic() // RATE_WINDOW_SECONDS)
    with _rate_lock:
        if window != _rate_window:
            _rate_window = window
            _rate_total = 0
            _rate_clients.clear()
        count = _rate_clients.get(client, 0)
        if count >= RATE_PER_CLIENT or _rate_total >= RATE_PER_PROCESS:
            return False
        _rate_total += 1
        _rate_clients[client] = count + 1
        return True


def _not_found() -> JSONResponse:
    return JSONResponse({"detail": "Delegated repair provenance not found."}, status_code=404, headers=NO_STORE)


@router.get("/api/pr-repair-provenance/{pr_number}/{head_sha}")
def get_pr_repair_provenance(pr_number: str, head_sha: str, request: Request) -> JSONResponse:
    if not PR_NUMBER.fullmatch(pr_number) or not HEAD_SHA.fullmatch(head_sha):
        return _not_found()
    number = int(pr_number)
    if number > 2147483647:
        return _not_found()
    client = request.client.host if request.client and request.client.host else "unknown"
    if not _allow_read(client):
        return JSONResponse({"detail": "Too many provenance lookups. Try again shortly."}, status_code=429,
                            headers={**NO_STORE, "Retry-After": str(RATE_WINDOW_SECONDS)})
    evidence = pr_lifecycle.get_repair_provenance(number, head_sha)
    if evidence is None:
        return _not_found()
    # Do not serialize claim records or extra internal fields even if the
    # storage implementation grows. Reject an incomplete or mismatched result.
    if (not isinstance(evidence, dict) or any(field not in evidence for field in PUBLIC_FIELDS)
            or evidence["repository"] != pr_lifecycle.REPOSITORY
            or evidence["pr_number"] != number or evidence["head_sha"] != head_sha):
        return _not_found()
    return JSONResponse({field: evidence[field] for field in PUBLIC_FIELDS}, headers=NO_STORE)
