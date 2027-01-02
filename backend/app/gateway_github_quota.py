"""Cached local GitHub REST quota for the gateway health panel."""
import asyncio
import json
import time

from fastapi import HTTPException

from app.gateway_workspace import _run


class GitHubQuota:
    def __init__(self):
        self._lock = asyncio.Lock()
        self._next = 0
        self._value = {"available": False, "checked_at": None}

    async def snapshot(self):
        async with self._lock:
            if time.monotonic() < self._next:
                return self._value.copy()
            value = {"available": False, "checked_at": int(time.time())}
            try:
                raw = await _run("gh", "api", "--hostname", "github.com", "rate_limit",
                                 "--jq", ".resources.core", timeout=4)
                data = json.loads(raw)
                quota = {key: data[key] for key in ("remaining", "limit", "reset")}
                if (all(type(number) is int for number in quota.values())
                        and 0 <= quota["remaining"] <= quota["limit"] and quota["limit"] > 0
                        and quota["reset"] > time.time()):
                    value.update(quota, available=True)
            except (HTTPException, ValueError, TypeError, KeyError):
                pass
            self._value = value
            self._next = time.monotonic() + 60
            return value.copy()
