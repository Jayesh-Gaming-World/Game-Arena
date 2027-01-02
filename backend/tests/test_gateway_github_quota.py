import asyncio
import json
import time

from fastapi import HTTPException

from app import gateway_github_quota as quota


def test_quota_shares_sample_and_hides_invalid_results(monkeypatch):
    calls = []

    async def run(*args, **kwargs):
        calls.append((args, kwargs))
        return json.dumps(dict(remaining=70, limit=100, reset=int(time.time()) + 600))

    monkeypatch.setattr(quota, "_run", run)

    async def check():
        sampler = quota.GitHubQuota()
        results = await asyncio.gather(*(sampler.snapshot() for _ in range(8)))
        assert all(row["available"] and row["remaining"] == 70 for row in results)
        assert len(calls) == 1
        assert calls[0][0][:3] == ("gh", "api", "--hostname")
        assert calls[0][1]["timeout"] == 4
        assert "token" not in results[0]

    asyncio.run(check())


def test_quota_failure_is_cached_without_command_details(monkeypatch):
    calls = []

    async def fail(*args, **kwargs):
        calls.append(1)
        raise HTTPException(503, "private command output")

    monkeypatch.setattr(quota, "_run", fail)

    async def check():
        sampler = quota.GitHubQuota()
        first = await sampler.snapshot()
        assert first == await sampler.snapshot()
        assert not first["available"] and "private" not in str(first)
        assert len(calls) == 1

    asyncio.run(check())
