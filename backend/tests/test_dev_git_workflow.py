"""Developer-only workflow monitor: real DB/API plus deterministic GitHub fixtures."""
from datetime import datetime, timedelta, timezone
import json

import httpx
import pytest

from app import dev_git_workflow as workflow, pr_lifecycle
from app.db import get_connection
from tools.feedback import FeedbackClose, apply_close
from test_dev_mode import client, dev, _bearer, _sign_in  # noqa: F401 - shared real login fixtures
from test_pr_lifecycle import (  # noqa: F401 - shared disposable DB and fake clock fixtures
    ACTOR, CLOUD, OTHER_HEAD, POST_MERGE, READY, LOGIN,
    args, attempt, claim_db, clock, proof, report,
)

PATH = "/api/dev/git-workflow"
REPO = pr_lifecycle.REPOSITORY
NOW = datetime(2026, 1, 2, 3, 4, tzinfo=timezone.utc)


def pull(number, feedback_id, state="draft", login=LOGIN, actor=ACTOR, body=None):
    if body is None:
        body = f"Feedback: #{feedback_id}\nLifecycle-Owner: {login} ({actor})"
    return {
        "number": number, "body": body, "user": {"login": login},
        "base": {"ref": "main", "repo": {"full_name": REPO}},
        "state": "open" if state in ("ready", "draft") else "closed",
        "draft": state == "draft", "merged_at": NOW.isoformat() if state == "merged" else None,
    }


def snapshot(*raw, status="ok", complete=True):
    return workflow.PullSnapshot(status, NOW, complete, tuple(
        parsed for item in raw if (parsed := workflow._parse_pull(item)) is not None
    ))


@pytest.fixture
def monitor_db(client, monkeypatch):
    with get_connection() as conn:
        conn.execute("TRUNCATE pr_lifecycle_jobs")
    monkeypatch.setattr(workflow, "github_snapshot", lambda: snapshot())
    yield
    with get_connection() as conn:
        conn.execute("TRUNCATE pr_lifecycle_jobs")


def read(client, dev, **params):
    response = client.get(PATH, headers=dev, params=params)
    assert response.status_code == 200, response.text
    assert response.headers["cache-control"] == "private, no-store"
    return response.json()


def test_monitor_auth_checked_before_db_or_github(client, dev, monkeypatch, monitor_db):
    def forbidden():
        pytest.fail("Unauthorized request attempted GitHub read.")
    monkeypatch.setattr(workflow, "github_snapshot", forbidden)
    assert client.get(PATH).status_code == 401
    assert client.get(PATH, params={"active_only": True}).status_code == 401
    other = _bearer(_sign_in(client, monkeypatch, email="player@example.com"))
    assert client.get(PATH, headers=other).status_code == 403
    assert client.get(PATH, headers=other, params={"feedback_status": "fixed"}).status_code == 403
    # This also verifies existing sessions lose access on allowlist removal.
    monkeypatch.setenv("DEV_MODE_EMAILS", "different@example.test")
    assert client.get(PATH, headers=dev).status_code == 403


@pytest.mark.parametrize("params", [
    {"feedback_id": 0}, {"feedback_id": "invalid"}, {"feedback_id": 2_147_483_648},
    {"limit": 0}, {"limit": 201}, {"offset": -1}, {"offset": 2_147_483_648},
    {"active_only": "invalid"}, {"feedback_status": "open"}, {"feedback_status": "deployed"},
])
def test_monitor_rejects_invalid_queries(client, dev, monitor_db, params):
    assert client.get(PATH, headers=dev, params=params).status_code == 422


def test_all_stages_from_feedback_and_verified_github_state(client, dev, monitor_db, monkeypatch):
    opened = report(2100, status="open")
    working = report(2101)
    draft = report(2102)
    ready = report(2103)
    merged = report(2104, status="fixed")
    verifying = report(2105, status="fixed")
    closed = report(2106, status="fixed")
    rejected = report(2107)
    wrong_owner = report(2108)
    wrong_actor = report(2109)
    ambiguous = report(2110)
    apply_close(closed, FeedbackClose(status="closed", pr_details=f"https://github.com/{REPO}/pull/2106"),
                f"{LOGIN} (GitHub)")
    assert attempt(args(2105, verifying, job_type=POST_MERGE))["acquired"]
    monkeypatch.setattr(workflow, "github_snapshot", lambda: snapshot(
        pull(2102, draft, "draft"), pull(2103, ready, "ready"),
        pull(2104, merged, "merged"), pull(2105, verifying, "merged"),
        pull(2106, closed, "merged"), pull(2107, rejected, "closed"),
        pull(2108, wrong_owner, "ready", login="unrelated"), pull(2109, wrong_actor, actor="different"),
        pull(2110, ambiguous, "draft"), pull(2111, ambiguous, "ready"),
    ))
    body = read(client, dev)
    rows = {r["feedback_id"]: r for r in body["rows"]}
    assert body["github_status"] == "ok"
    assert body["github_complete"] is True
    assert datetime.fromisoformat(body["server_time"]).tzinfo is not None
    assert {i: rows[i]["stage"] for i in (opened, working, draft, ready, merged, verifying, closed,
                                          rejected, wrong_owner, wrong_actor, ambiguous)} == {
        opened: "open", working: "in_progress", draft: "pr_draft", ready: "pr_ready",
        merged: "merged", verifying: "post_merge", closed: "closed", rejected: "unknown",
        wrong_owner: "unknown", wrong_actor: "unknown", ambiguous: "unknown",
    }
    assert rows[wrong_owner]["pr_url"] is None
    assert rows[wrong_actor]["pr_url"] is None
    assert rows[ambiguous]["pr_url"] is None
    assert rows[draft]["pr_url"] == f"https://github.com/{REPO}/pull/2102"
    assert rows[rejected]["pr_state"] == "closed"
    assert read(client, dev, feedback_id=opened)["rows"][0]["feedback_id"] == opened



def test_active_work_filters_before_pagination_and_keeps_exact_search(client, dev, monitor_db, monkeypatch):
    older_work = report(2801)
    older_fixed = report(2802, status="fixed")
    newest_open = report(2803, status="open")
    closed_ids = [report(pr, status="open") for pr in (2804, 2805, 2806)]
    for pr, closed in enumerate(closed_ids, start=2804):
        apply_close(closed, FeedbackClose(status="closed", pr_details=f"https://github.com/{REPO}/pull/{pr}"),
                    f"{LOGIN} (GitHub)")
    monkeypatch.setattr(workflow, "github_snapshot", lambda: snapshot(
        pull(2801, older_work, "draft"), pull(2802, older_fixed, "merged"),
    ))

    # All three newest closed reports sort before the two older active reports.
    unfiltered = read(client, dev, limit=2)
    assert [r["feedback_id"] for r in unfiltered["rows"]] == closed_ids[:0:-1]
    assert unfiltered["total"] == unfiltered["all_total"] == 6

    # The active filter applies to the full database before LIMIT/OFFSET.
    # Both old reports survive even though neither appears on the first All page.
    active = read(client, dev, limit=2, active_only=True)
    assert [r["feedback_id"] for r in active["rows"]] == [older_fixed, older_work]
    assert [r["stage"] for r in active["rows"]] == ["merged", "pr_draft"]
    assert active["total"] == active["active_total"] == 2
    assert active["all_total"] == 6
    assert active["in_progress_total"] == active["fixed_total"] == 1
    assert active["stage_counts"] == unfiltered["stage_counts"]
    assert active["summary_counts"] == unfiltered["summary_counts"]
    assert active["stage_counts"]["closed"] == 2
    assert active["reference_count"] == 2
    second_page = read(client, dev, limit=1, offset=1, active_only=True)
    assert second_page["total"] == 2
    assert [r["feedback_id"] for r in second_page["rows"]] == [older_work]

    # Independent status selectors also apply before pagination and do not
    # infer status from a more detailed GitHub stage.
    working = read(client, dev, limit=1, feedback_status="in_progress")
    fixed = read(client, dev, limit=1, feedback_status="fixed", active_only=True)
    assert working["total"] == fixed["total"] == 1
    assert working["rows"][0]["stage"] == "pr_draft"
    assert fixed["rows"][0]["stage"] == "merged"

    # An explicit ID lookup supersedes any status filter, without opening
    # broader access to unauthorized callers.
    for feedback_id in [newest_open, *closed_ids]:
        exact = read(client, dev, feedback_id=feedback_id, active_only=True, feedback_status="fixed")
        assert exact["total"] == exact["all_total"] == 1
        assert exact["active_total"] == 0
        assert exact["rows"][0]["feedback_id"] == feedback_id


def test_monitor_shows_claims_all_actors_closed_report_recovery_and_redacts_invocation(
        client, dev, monitor_db, monkeypatch):
    # Older feedback sorts before newer feedback while it holds a lock/lease.
    resolving = report(2201, status="fixed", actor="claude", login="another-dev")
    active = report(2202)
    newest = report(2203, status="open")
    secret = "private-invocation-abcxyz"
    locked_request = args(2201, resolving, actor="claude", job_type=POST_MERGE, invocation=secret)
    locked = proof(locked_request, attempt(locked_request, "another-dev"))
    pr_lifecycle.dispatch("begin_pr_action", locked | {"action": "close_feedback",
                         "checkpoint": f"Do not expose {secret}."}, "another-dev")
    # A crash after the external write, before finish/complete, must still be visible.
    apply_close(resolving, FeedbackClose(status="closed", pr_details=f"https://github.com/{REPO}/pull/2201"),
                "another-dev (GitHub)")
    with get_connection() as conn:
        conn.execute("UPDATE pr_lifecycle_jobs SET lease_expires_at = clock_timestamp() - interval '1 second' "
                     "WHERE pr_number = 2201")
    assert attempt(args(2202, active, worker=CLOUD, invocation="separate-invocation"))["acquired"]
    monkeypatch.setattr(workflow, "github_snapshot", lambda: snapshot(
        pull(2201, resolving, "merged", login="another-dev", actor="claude"),
        pull(2202, active),
    ))
    body = read(client, dev, limit=2)
    assert body["total"] == 3
    assert [r["feedback_id"] for r in body["rows"]] == [resolving, active]
    assert [r["feedback_id"] for r in read(client, dev, limit=2, offset=2)["rows"]] == [newest]
    # Exact ID search is not constrained to the first page.
    assert read(client, dev, feedback_id=newest, limit=1)["total"] == 1
    assert read(client, dev, limit=2, offset=99)["total"] == 3
    closed = body["rows"][0]
    assert closed["stage"] == "closed"
    recovery = closed["claims"][0]
    assert recovery["status"] == "recovery_needed"
    assert recovery["actor"] == "claude" and recovery["owner_login"] == "another-dev"
    assert recovery["active_action"] == "close_feedback"
    assert recovery["recovery_eligible_at"] is not None
    assert recovery["checkpoint"] == "Do not expose [redacted]."
    assert recovery["pr_number"] == 2201
    assert secret not in json.dumps(body) and "invocation_id" not in json.dumps(body)
    active_view = body["rows"][1]["claims"][0]
    assert active_view["status"] == "active" and active_view["worker_id"] == CLOUD
    assert active_view["claimed_at"] is not None
    assert active_view["last_renewed_at"] is None
    # Monitor is read-only. It cannot finish, renew or release the lock.
    assert client.post(PATH, headers=dev, json={"pr_number": 2201}).status_code == 405
    with get_connection() as conn:
        job = conn.execute("SELECT invocation_id, active_action FROM pr_lifecycle_jobs WHERE pr_number = 2201").fetchone()
    assert job == {"invocation_id": secret, "active_action": "close_feedback"}


def test_unknown_stage_when_github_incomplete_or_stale(client, dev, monitor_db, monkeypatch):
    working = report(2301)
    verifying = report(2302, status="fixed")
    assert attempt(args(2302, verifying, job_type=POST_MERGE))["acquired"]
    monkeypatch.setattr(workflow, "github_snapshot", lambda: snapshot(complete=False))
    assert read(client, dev, feedback_id=working)["rows"][0]["stage"] == "unknown"
    monkeypatch.setattr(workflow, "github_snapshot", lambda: snapshot(
        pull(2302, verifying, "merged"), status="stale"
    ))
    stale = read(client, dev, feedback_id=verifying)
    assert stale["github_status"] == "stale"
    assert stale["rows"][0]["stage"] == "unknown"
    assert stale["rows"][0]["pr_state"] == "merged"  # last-observed evidence only
    assert stale["rows"][0]["claims"][0]["status"] == "active"
    monkeypatch.setattr(workflow, "github_snapshot",
                        lambda: workflow.PullSnapshot("unavailable", None, False, ()))
    unavailable = read(client, dev, feedback_id=verifying)
    assert unavailable["github_observed_at"] is None
    assert unavailable["rows"][0]["pr_state"] == "unknown"
    assert unavailable["rows"][0]["pr_url"] is None
    assert unavailable["rows"][0]["claims"][0]["pr_number"] == 2302


def test_claim_timestamps_track_acquisition_not_other_mutations(claim_db, clock):
    pr = 2401
    feedback = report(pr)
    params = args(pr, feedback)
    first = attempt(params)
    started = clock[0]
    assert first["job"]["claimed_at"] == started.isoformat()
    assert first["job"]["last_renewed_at"] is None
    current = proof(params, first)
    clock[0] += timedelta(seconds=10)
    again = attempt(params)
    assert again["job"]["claimed_at"] == started.isoformat()
    assert again["job"]["last_renewed_at"] is None
    renewal = pr_lifecycle.dispatch("renew_pr_claim", current, LOGIN)["job"]
    assert renewal["claimed_at"] == started.isoformat()
    assert renewal["last_renewed_at"] == clock[0].isoformat()
    clock[0] += timedelta(seconds=5)
    changed = params | {"head_sha": OTHER_HEAD, "eligible_at": clock[0].isoformat()}
    new_claim = attempt(changed)
    assert new_claim["job"]["generation"] == first["job"]["generation"] + 1
    assert new_claim["job"]["claimed_at"] == clock[0].isoformat()
    assert new_claim["job"]["last_renewed_at"] is None
    current = proof(changed, new_claim)
    # An old row migrated without timestamps stays unknown when renewed.
    with get_connection() as conn:
        conn.execute("UPDATE pr_lifecycle_jobs SET claimed_at = NULL WHERE pr_number = %s", (pr,))
    legacy = pr_lifecycle.dispatch("renew_pr_claim", current, LOGIN)["job"]
    assert legacy["claimed_at"] is None and legacy["last_renewed_at"] == clock[0].isoformat()
    released = pr_lifecycle.dispatch("release_pr_claim", current, LOGIN)["job"]
    assert released["claimed_at"] is None and released["last_renewed_at"] is None


def test_recovery_claim_has_new_start_and_preserves_action_time(claim_db, clock):
    pr = 2402
    feedback = report(pr)
    params = args(pr, feedback, eligible_at=(clock[0] - timedelta(minutes=6)).isoformat())
    current = proof(params, attempt(params))
    start = clock[0]
    pr_lifecycle.dispatch("begin_pr_action", current | {"action": "mark_ready"}, LOGIN)
    clock[0] += timedelta(minutes=5)
    recovered_params = params | {"worker_id": CLOUD, "invocation_id": "takeover"}
    recovered = attempt(recovered_params)
    assert recovered["reason"] == "reconcile_action"
    job = recovered["job"]
    assert job["claimed_at"] == clock[0].isoformat()
    assert job["action_started_at"] == start.isoformat()
    assert job["last_renewed_at"] is None
    assert workflow._claim_view({**job, **{
        field: datetime.fromisoformat(job[field])
        for field in ("claimed_at", "action_started_at", "eligible_at", "lease_expires_at")
    }}, clock[0])["status"] == "recovery_needed"
    clock[0] += timedelta(seconds=1)
    retry = pr_lifecycle.dispatch("retry_pr_action", proof(recovered_params, recovered) | {
        "action": "mark_ready", "verified_not_applied": True,
    }, LOGIN)["job"]
    assert retry["claimed_at"] == job["claimed_at"]
    assert retry["last_renewed_at"] == clock[0].isoformat()
    assert retry["action_started_at"] == clock[0].isoformat()


def test_parser_rejects_ambiguous_headers_and_wrong_repo():
    entry = pull(2501, 42, body="Feedback: #42\nFeedback: #43\nLifecycle-Owner: jayeshvenkat (chatgpt)")
    parsed = workflow._parse_pull(entry)
    assert parsed.has_feedback_header and parsed.feedback_id is None
    entry["base"]["repo"]["full_name"] = "other/project"
    assert workflow._parse_pull(entry) is None
    conflict = workflow._parse_pull(pull(2502, 42, body="Feedback: #42\nLifecycle-Owner: different (chatgpt)"))
    assert conflict.has_owner_header and conflict.actor is None
    assert workflow._parse_pull(pull(2503, 42, body="Feedback:\n#42")).feedback_id is None


def test_github_fixed_pagination_is_bounded_and_never_follows_remote_links(monkeypatch):
    seen = []
    def handler(request):
        seen.append(request)
        page = int(request.url.params["page"])
        assert request.url.host == "api.github.com"
        assert request.url.path == f"/repos/{REPO}/pulls"
        assert request.url.params["state"] == "all"
        assert "authorization" not in request.headers
        return httpx.Response(200, json=[pull(2600 + page, 1)], headers={
            # The monitor increments the page of its fixed upstream URL, never this link.
            "link": '<https://example.test/untrusted>; rel="next"'
        })
    original_client = httpx.Client
    monkeypatch.setattr(workflow.httpx, "Client", lambda **kwargs: original_client(
        transport=httpx.MockTransport(handler), **kwargs
    ))
    fetched = workflow._fetch_pulls()
    assert fetched.status == "ok" and fetched.complete is False
    assert len(fetched.pulls) == len(seen) == workflow.GITHUB_PAGE_LIMIT


def test_github_backoff_preserves_stale_snapshot(monkeypatch):
    now = [0.0]
    fetched = snapshot(pull(2701, 1))
    calls = []
    def fetch():
        calls.append(1)
        if len(calls) == 1:
            return fetched
        raise httpx.ConnectError("sensitive upstream error")
    monkeypatch.setattr(workflow, "_snapshot", workflow.PullSnapshot("unavailable", None, False, ()))
    monkeypatch.setattr(workflow, "_next_fetch", 0.0)
    monkeypatch.setattr(workflow, "monotonic", lambda: now[0])
    monkeypatch.setattr(workflow, "_fetch_pulls", fetch)
    assert workflow.github_snapshot() == fetched
    now[0] += workflow.GITHUB_CACHE_SECONDS - 1
    assert workflow.github_snapshot() == fetched
    assert len(calls) == 1
    now[0] += 1
    stale = workflow.github_snapshot()
    assert stale.status == "stale" and stale.pulls == fetched.pulls
    assert workflow.github_snapshot() == stale and len(calls) == 2


@pytest.mark.parametrize("transition", ["release", "complete", "takeover", "recovery"])
def test_monitor_redacts_checkpoint_across_claim_transitions(client, dev, monitor_db, clock, transition):
    feedback = report(2403)
    secret = "first-worker-private-id"
    params = args(2403, feedback, invocation=secret)
    current = proof(params, attempt(params))
    note = {"checkpoint": f"Checked {secret} twice {secret}"}
    action = current | {"action": "mark_ready"}
    if transition in ("complete", "recovery"):
        pr_lifecycle.dispatch("begin_pr_action", action | note, LOGIN)
    else:
        pr_lifecycle.dispatch("renew_pr_claim", current | note, LOGIN)
    if transition == "complete":
        pr_lifecycle.dispatch("finish_pr_action", action | {"verified": True}, LOGIN)
        pr_lifecycle.dispatch("complete_pr_job", current, LOGIN)
    elif transition == "release":
        pr_lifecycle.dispatch("release_pr_claim", current | note, LOGIN)
    else:
        clock[0] += timedelta(minutes=10)
        assert attempt(params | {"invocation_id": "second-worker-private-id"})["acquired"]
    body = read(client, dev, feedback_id=feedback)
    assert secret not in json.dumps(body)
    assert body["rows"][0]["claims"][0]["checkpoint"] == "Checked [redacted] twice [redacted]"


def test_monitor_withholds_legacy_checkpoint_without_original_proof(client, dev, monitor_db):
    feedback = report(2404)
    params = args(2404, feedback)
    current = proof(params, attempt(params))
    pr_lifecycle.dispatch("release_pr_claim", current, LOGIN)
    with get_connection() as conn:
        conn.execute("UPDATE pr_lifecycle_jobs SET checkpoint = 'lost-proof' WHERE pr_number = 2404")
    body = read(client, dev, feedback_id=feedback)
    assert "lost-proof" not in json.dumps(body)
    assert body["rows"][0]["claims"][0]["checkpoint"] == "[redacted]"
