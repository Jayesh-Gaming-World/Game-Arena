"""Real verifier with a controlled upstream. No live GitHub requests or secrets."""
import httpx
import pytest

from app import distributed_review as review, github_verification as github, workflow_evidence as evidence
from app.pr_lifecycle import LifecycleError


@pytest.fixture
def upstream(monkeypatch):
    monkeypatch.setattr(github, "_resume", {})
    monkeypatch.delenv("GITHUB_TOKEN", raising=False)
    client = httpx.Client
    calls = []
    replies = []

    def handle(request):
        calls.append(request)
        reply = replies.pop(0)
        if isinstance(reply, Exception):
            raise reply
        return reply

    monkeypatch.setattr(httpx, "Client", lambda **kw: client(transport=httpx.MockTransport(handle), **kw))
    return calls, replies


@pytest.mark.parametrize("failure", [httpx.Response(503), httpx.ConnectTimeout("private")])
def test_transient_read_recovers_once(upstream, failure):
    calls, replies = upstream
    replies.extend([failure, httpx.Response(200, json={"number": 448})])
    assert review._fetch_pr(448)["number"] == 448
    assert len(calls) == 2 and all("authorization" not in r.headers for r in calls)


@pytest.mark.parametrize("status", [401, 403, 404, 503])
def test_denial_has_no_fallback_or_sensitive_details(upstream, monkeypatch, caplog, status):
    calls, replies = upstream
    monkeypatch.setenv("GITHUB_TOKEN", "private")
    replies.append(httpx.Response(status, text="secret-body", headers={"Retry-After": "30"} if status == 503 else {}))
    with pytest.raises(LifecycleError, match=f"HTTP {status}") as err:
        evidence.observe(448)
    assert len(calls) == 1 and calls[0].headers["authorization"] == "Bearer private"
    for value in ("private", "secret-body"):
        assert value not in str(err.value) + caplog.text


@pytest.mark.parametrize("status,headers", [(429, {"Retry-After": "30"}),
                                           (403, {"X-RateLimit-Remaining": "0", "X-RateLimit-Reset": "130"})])
def test_throttle_blocks_metadata_until_reset_without_caching_evidence(upstream, monkeypatch, status, headers):
    calls, replies = upstream
    now = [100]
    class Clock:
        time = monotonic = staticmethod(lambda: now[0])
    monkeypatch.setattr(github, "time", Clock)
    replies.extend([httpx.Response(status, headers=headers), httpx.Response(404), httpx.Response(200, json={})])
    with pytest.raises(LifecycleError, match="anonymous.*30 seconds"):
        evidence.observe(448)
    with pytest.raises(LifecycleError, match="rate limit"):
        evidence._metadata("repos/org/repo")
    assert len(calls) == 1
    monkeypatch.setenv("GITHUB_TOKEN", "testing")
    assert evidence._metadata("repos/org/repo") == {}
    monkeypatch.delenv("GITHUB_TOKEN")
    now[0] += 31
    assert review._fetch_pr(448) == {}
    assert len(calls) == 3


def test_pr_size_limits_follow_live_managed_token(upstream, monkeypatch):
    from app import bot_collaboration, dev_secrets

    calls, replies = upstream
    settings = {}
    monkeypatch.setattr(dev_secrets, "read_override", settings.get)
    large = {"body": "a" * bot_collaboration.MAX_GITHUB_BYTES}
    replies.extend([httpx.Response(200, json=large), httpx.Response(200, json=large),
                    httpx.Response(200, content=b"a" * (review.MAX_BYTES + 1))])
    with pytest.raises(review.DistributedReviewError, match="size limit"):
        review._fetch_pr(448)
    settings["GITHUB_TOKEN"] = "managed-test-token"
    assert review._fetch_pr(448) == large
    with pytest.raises(review.DistributedReviewError, match="size limit"):
        review._fetch_pr(448)
    assert "authorization" not in calls[0].headers
    assert calls[1].headers["authorization"] == "Bearer managed-test-token"
    assert len(calls) == 3
