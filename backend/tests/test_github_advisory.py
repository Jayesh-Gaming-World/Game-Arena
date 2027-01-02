"""Only discovery can share GitHub snapshots. Actions always verify live."""
from collections import OrderedDict
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
import threading
import time

import httpx
import pytest

from app import github_verification as gh, pr_eligibility
from test_github_verification import upstream  # noqa: F401


@pytest.fixture(autouse=True)
def isolate(monkeypatch):
    monkeypatch.setattr(gh, "_cache", OrderedDict())
    monkeypatch.setattr(gh, "_quota", {})
    monkeypatch.setattr(gh, "getenv", lambda *args: "test-only")


PR = "repos/org/repo/pulls/123"
CI = "repos/org/repo/actions/workflows/lobby-smoke.yml/runs"


def inspect(path=PR, head="a", **params):
    with gh.advisory_preview(head):
        return gh.read(path, limit=200, params=params)


def test_cache_isolated_by_head_query_credential_and_ttl(upstream, monkeypatch):
    calls, replies = upstream
    replies.extend(httpx.Response(200, json={"n": i}) for i in range(1, 10))
    inspect()["n"] = -1
    assert inspect()["n"] == 1
    assert inspect(head="b")["n"] == 2
    assert inspect(CI, page=1)["n"] == inspect(CI, page=1)["n"] == 3
    assert inspect(CI, page=2)["n"] == 4
    assert gh.read(CI, limit=200, params={"page": 2})["n"] == 5
    with gh.advisory_preview("a"):
        assert gh.read(PR, limit=200)["n"] == 1
        assert gh.read(PR, limit=200)["n"] == 6
    monkeypatch.setattr(gh, "getenv", lambda *args: "changed")
    assert inspect()["n"] == 7
    monkeypatch.setattr(gh, "_PREVIEW_TTL", 0)
    assert inspect(head="c")["n"] == 8
    assert inspect(head="c")["n"] == 9
    assert len(calls) == 9


def test_only_successful_pr_and_ci_reads_shared(upstream):
    _, replies = upstream
    replies.extend([httpx.Response(403), httpx.Response(200, json={"n": 1}),
                    httpx.Response(200, json={"n": 2}), httpx.Response(200, json={"n": 3})])
    with pytest.raises(gh.VerificationError):
        inspect()
    assert inspect()["n"] == 1
    path = "repos/org/repo/collaborators/user/permission"
    assert inspect(path)["n"] == 2
    assert inspect(path)["n"] == 3


def test_three_agents_coalesce_concurrent_reads(monkeypatch):
    barrier = threading.Barrier(3)
    calls = []

    def fetch(*args):
        calls.append(True)
        time.sleep(0.03)
        return {"ok": True}

    def lookup(actor):
        barrier.wait(timeout=3)
        return inspect(CI, page=1)

    monkeypatch.setattr(gh, "_fetch", fetch)
    with ThreadPoolExecutor(max_workers=3) as pool:
        assert list(pool.map(lookup, range(3))) == [{"ok": True}] * 3
    assert len(calls) == 1


def test_report_quota_on_throttle_without_extra_requests(upstream, monkeypatch):
    calls, replies = upstream
    now = int(time.time())
    replies.append(httpx.Response(403, headers={
        "X-RateLimit-Remaining": "0", "X-RateLimit-Reset": str(now + 300), "X-RateLimit-Limit": "5000"}))
    with pytest.raises(gh.VerificationError, match="rate limit"):
        inspect()
    sample = gh.quota_snapshot()
    assert sample.pop("checked_at") >= now
    assert sample == dict(authenticated=True, remaining=0, reset=now + 300, limit=5000)
    monkeypatch.setattr(gh, "getenv", lambda *args: "")
    assert gh.quota_snapshot() is None and len(calls) == 1


def test_three_minute_rotation_visits_all_nine_candidates(monkeypatch):
    def snapshot(identity, args):
        now = datetime.fromtimestamp(identity, timezone.utc)
        jobs = [dict(row={}, pr_number=n, stage="change", status="unverified") for n in range(9)]
        return ("login", "ryan", "maintainer"), now, jobs, False

    monkeypatch.setattr(pr_eligibility, "_snapshot", snapshot)
    monkeypatch.setattr(pr_eligibility, "_verify", lambda *args: None)
    seen = []
    for minute in (0, 3, 6):
        result = pr_eligibility.preview(60 * minute, {"environment": "local"})
        assert result["github_quota"] is None
        seen.extend(item["pr_number"] for item in result["jobs"] if item["status"] == "eligible")
    assert seen == list(range(9))
