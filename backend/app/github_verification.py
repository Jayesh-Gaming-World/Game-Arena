"""Live GitHub reads. Only advisory eligibility previews may reuse PR and CI data."""
from collections import OrderedDict
from contextlib import contextmanager
from contextvars import ContextVar
import hashlib
import json
import logging
import math
import threading
import time

import httpx

from app.runtime_config import getenv

_log = logging.getLogger(__name__)
_lock = threading.Lock()
_resume = {}  # Process-local, separate anonymous and authenticated quotas.


_preview = ContextVar("eligibility_preview", default=None)
_cache = OrderedDict()
_quota = {}
_cache_gates = [threading.Lock() for _ in range(32)]
_PREVIEW_TTL = 60
_MAX_BYTES = 8_000_000


@contextmanager
def advisory_preview(head):
    """Scope reuse to one synchronous observation, never a claim or mutation."""
    marker = _preview.set((head, set()))
    try:
        yield
    finally:
        _preview.reset(marker)


def _credential(token):
    return hashlib.sha256(token.encode()).digest()


def _record_quota(headers, token):
    try:
        remaining, limit, reset = (int(headers["x-ratelimit-" + name])
                                   for name in ("remaining", "limit", "reset"))
    except (KeyError, TypeError, ValueError):
        return
    if not (0 <= remaining <= limit and limit > 0 and reset > 0):
        return
    with _lock:
        _quota.clear()
        _quota[_credential(token)] = dict(authenticated=bool(token), remaining=remaining,
                                          limit=limit, reset=reset, checked_at=int(time.time()))


def quota_snapshot():
    credential = _credential(getenv("GITHUB_TOKEN", "").strip())
    with _lock:
        sample = _quota.get(credential)
        if sample and sample["reset"] > time.time():
            return sample.copy()
    return None


class VerificationError(Exception):
    """Safe to display through MCP."""


def _check_limit(authenticated, delay=0):
    with _lock:
        now = time.monotonic()
        until = _resume.get(authenticated, 0)
        if delay:
            until = _resume[authenticated] = max(until, now + delay)
        if until > now:
            mode = "authenticated" if authenticated else "anonymous"
            raise VerificationError(
                f"GitHub rate limit ({mode}). Retry in {math.ceil(until - now)} seconds.")


def _delay(response):
    headers = response.headers
    if response.status_code != 429 and not (
        response.status_code == 403 and
        ("retry-after" in headers or headers.get("x-ratelimit-remaining") == "0")
    ):
        return 0
    try:
        seconds = int(headers.get("retry-after", 0))
        if headers.get("x-ratelimit-remaining") == "0":
            seconds = max(seconds, int(headers.get("x-ratelimit-reset", 0)) - int(time.time()))
        return min(seconds, 3600) if seconds > 0 else 60
    except ValueError:
        return 60


def read(path, *, limit, params=None, missing_ok=False, anonymous_limit=None):
    """Only internal API paths, no redirects, no credential downgrade on error."""
    token = getenv("GITHUB_TOKEN", "").strip()
    scope = _preview.get()
    if not scope or path.split("/", 4)[3:4] not in (["pulls"], ["actions"]):
        return _fetch(path, token, limit, params, missing_ok, anonymous_limit)

    # Keep the second PR read at the end of an observation live to catch head races.
    head, seen = scope
    key = (_credential(token), head, path, str(httpx.QueryParams(params)), limit, missing_ok, anonymous_limit)
    if key in seen:
        return _fetch(path, token, limit, params, missing_ok, anonymous_limit)
    seen.add(key)
    # Coalesce simultaneous advisory reads without holding the global lock during I/O.
    with _cache_gates[hash(key) % len(_cache_gates)]:
        with _lock:
            hit = _cache.get(key)
        if hit and hit[0] > time.monotonic():
            return json.loads(hit[1])
        result = _fetch(path, token, limit, params, missing_ok, anonymous_limit)
        if result:
            raw = json.dumps(result, separators=(",", ":")).encode()
            with _lock:
                _cache[key] = (time.monotonic() + _PREVIEW_TTL, raw)
                _cache.move_to_end(key)
                while len(_cache) > 128 or sum(len(v[1]) for v in _cache.values()) > _MAX_BYTES:
                    _cache.popitem(last=False)
        return result


def _fetch(path, token, limit, params, missing_ok, anonymous_limit):
    headers = {"Accept": "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28",
               "User-Agent": "game-arena-distributed-review"}
    if token:
        headers["Authorization"] = f"Bearer {token}"
    elif anonymous_limit is not None:
        limit = min(limit, anonymous_limit)
    with httpx.Client(timeout=httpx.Timeout(5, connect=2), follow_redirects=False) as client:
        for attempt in range(2):
            _check_limit(bool(token))
            try:
                with client.stream("GET", "https://api.github.com/" + path, params=params,
                                   headers=headers) as response:
                    status = response.status_code
                    _record_quota(response.headers, token)
                    if status == 404 and missing_ok:
                        return {}
                    if status != 200:
                        _log.warning("GitHub verification HTTP %d authenticated=%s", status, bool(token))
                        _check_limit(bool(token), _delay(response))
                        if not attempt and status in (502, 503, 504) and "retry-after" not in response.headers:
                            continue
                        raise VerificationError(f"GitHub verification failed (HTTP {status}).")
                    data = bytearray()
                    for chunk in response.iter_bytes():
                        if len(data) + len(chunk) > limit:
                            raise VerificationError("GitHub verification response exceeded the size limit.")
                        data.extend(chunk)
                    return json.loads(data)
            except httpx.TransportError:
                if attempt:
                    raise VerificationError("GitHub connection failed. Retry later.") from None
            except (httpx.HTTPError, ValueError, TypeError):
                raise VerificationError("Invalid GitHub verification response.") from None
