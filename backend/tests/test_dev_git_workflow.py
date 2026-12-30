"""Developer-only workflow monitor: real DB/API plus deterministic GitHub fixtures."""
from datetime import datetime, timedelta, timezone
import json
from pathlib import Path
from threading import Thread
from time import monotonic

import httpx
import pytest

from app import dev_code_review, dev_git_workflow as workflow, pr_lifecycle
from psycopg.types.json import Jsonb
from app.db import get_connection
from app.mcp_oauth import Identity, READ, WRITE
from app.retention import ensure_retention_schema
from tools.feedback import FeedbackClose, apply_close, init_feedback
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
        conn.execute("TRUNCATE pr_lifecycle_jobs, workflow_pr_observations")
    monkeypatch.setattr(workflow, "github_snapshot", lambda: snapshot())
    yield
    with get_connection() as conn:
        conn.execute("TRUNCATE pr_lifecycle_jobs, workflow_pr_observations")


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
    assert client.get("/api/dev/code-review").status_code == 401
    assert client.get(PATH, params={"active_only": True}).status_code == 401
    other = _bearer(_sign_in(client, monkeypatch, email="player@example.com"))
    assert client.get(PATH, headers=other).status_code == 403
    assert client.get("/api/dev/code-review", headers=other).status_code == 403
    assert client.get(PATH, headers=other, params={"feedback_status": "fixed"}).status_code == 403
    _verify_ci_queue_control_plane(client, dev, other, monkeypatch)
    # This also verifies existing sessions lose access on allowlist removal.
    monkeypatch.setenv("DEV_MODE_EMAILS", "different@example.test")
    assert client.get(PATH, headers=dev).status_code == 403


def test_repair_delegation_uses_trusted_developer_control_plane(client, dev, monkeypatch, monitor_db):
    """A Google developer administrator can control policy, not claim a GitHub repair lease."""
    owner = "repair-policy-owner"
    pr = 39201
    second_pr = 39202
    feedback_id = report(pr, login=owner)
    second_feedback = report(second_pr, login=owner)

    def repair_pull(number, feedback):
        return pull(number, feedback, "ready", login=owner,
                    body=f"Feedback: `#{feedback}`\nLifecycle-Owner: {owner} ({ACTOR})") | {
            "user": {"login": owner, "id": 72392, "type": "User"},
            "head": {"sha": "a" * 40, "ref": "repair-policy", "repo": {"full_name": REPO}},
        }

    raw = repair_pull(pr, feedback_id)
    second = repair_pull(second_pr, second_feedback)
    target = {"raw": raw}
    fetched = []
    with get_connection() as conn:
        conn.execute("TRUNCATE pr_repair_delegations")
        conn.execute(
            """INSERT INTO approved_contributors (github_login, github_login_lower, role, status, added_by, mcp_github_user_id)
               VALUES (%s, %s, 'owner', 'active', 'test', '72392')""", (owner, owner)
        )
        developer_id = conn.execute("SELECT id FROM users").fetchone()["id"]

    def fetch(number):
        fetched.append(number)
        assert number == pr
        return target["raw"]

    monkeypatch.setattr(pr_lifecycle, "_fetch_repair_pr", fetch)
    monkeypatch.setattr(workflow, "github_snapshot", lambda: snapshot(raw, second))
    endpoint = f"{PATH}/{pr}/repair-delegation"

    def persisted():
        with get_connection() as conn:
            return conn.execute("SELECT * FROM pr_repair_delegations ORDER BY pr_number").fetchall()

    try:
        assert client.put(endpoint, json={"enabled": True}).status_code == 401
        other = _bearer(_sign_in(client, monkeypatch, email="player@example.com"))
        assert client.put(endpoint, headers=other, json={"enabled": True}).status_code == 403
        for payload in ({}, {"enabled": None}, {"enabled": 1}, {"enabled": "true"},
                        {"enabled": True, "actor": owner}):
            assert client.put(endpoint, headers=dev, json=payload).status_code == 422
        assert fetched == []
        assert persisted() == []
        rows = {r["pr_number"]: r for r in read(client, dev)["rows"]}
        assert rows[pr]["repair_delegation_enabled"] is False
        assert rows[second_pr]["repair_delegation_enabled"] is False

        response = client.put(endpoint, headers=dev, json={"enabled": True})
        assert response.status_code == 200, response.text
        assert response.json()["pr_number"] == pr and response.json()["enabled"] is True
        assert response.headers["cache-control"] == "private, no-store"
        assert len(persisted()) == 1
        assert persisted()[0]["enabled"] is True
        assert persisted()[0]["changed_by"] == f"developer:{developer_id}"
        rows = {r["pr_number"]: r for r in read(client, dev)["rows"]}
        assert rows[pr]["repair_delegation_enabled"] is True
        assert rows[second_pr]["repair_delegation_enabled"] is False

        # The monitor distinguishes the immutable owner from the lease executor.
        # The lifecycle suite covers the authenticated delegation transition;
        # this inserts a synthetic claim solely to exercise monitor projection.
        assert attempt(args(pr, feedback_id), login=owner)["acquired"]
        with get_connection() as conn:
            conn.execute("""UPDATE pr_lifecycle_jobs SET executor_login = 'other-maintainer',
                         executor_actor = 'claude', executor_github_user_id = '72393'
                         WHERE pr_number = %s""", (pr,))
        claim = read(client, dev, feedback_id=feedback_id)["rows"][0]["claims"][0]
        assert claim["owner_login"] == owner
        assert claim["executor_login"] == "other-maintainer"
        assert claim["executor_actor"] == "claude"
        assert "executor_github_user_id" not in claim

        # A cached ready PR is not sufficient for a mutation; verify the live PR.
        target["raw"] = raw | {"state": "closed"}
        assert client.put(endpoint, headers=dev, json={"enabled": True}).status_code == 409
        assert persisted()[0]["enabled"] is True
        # Revoking permission is safe even when the PR has since closed.
        assert client.put(endpoint, headers=dev, json={"enabled": False}).json()["enabled"] is False
        assert persisted()[0]["enabled"] is False

        monkeypatch.setattr(workflow, "github_snapshot", lambda: snapshot(raw, status="stale"))
        assert read(client, dev, feedback_id=feedback_id)["rows"][0]["repair_delegation_enabled"] is None
        monkeypatch.setenv("DEV_MODE_EMAILS", "different@example.test")
        assert client.put(endpoint, headers=dev, json={"enabled": True}).status_code == 403
        assert persisted()[0]["enabled"] is False
    finally:
        with get_connection() as conn:
            conn.execute("TRUNCATE pr_repair_delegations")
            conn.execute("DELETE FROM approved_contributors WHERE github_login_lower = %s", (owner,))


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


def instant(value):
    # The database session's time zone only changes the offset a timestamp is written with.
    return datetime.fromisoformat(value)


def test_claim_timestamps_track_acquisition_not_other_mutations(claim_db, clock):
    pr = 2401
    feedback = report(pr)
    params = args(pr, feedback)
    first = attempt(params)
    started = clock[0]
    assert instant(first["job"]["claimed_at"]) == started
    assert first["job"]["last_renewed_at"] is None
    current = proof(params, first)
    clock[0] += timedelta(seconds=10)
    again = attempt(params)
    assert instant(again["job"]["claimed_at"]) == started
    assert again["job"]["last_renewed_at"] is None
    renewal = pr_lifecycle.dispatch("renew_pr_claim", current, LOGIN)["job"]
    assert instant(renewal["claimed_at"]) == started
    assert instant(renewal["last_renewed_at"]) == clock[0]
    clock[0] += timedelta(seconds=5)
    changed = params | {"head_sha": OTHER_HEAD, "eligible_at": clock[0].isoformat()}
    new_claim = attempt(changed)
    assert new_claim["job"]["generation"] == first["job"]["generation"] + 1
    assert instant(new_claim["job"]["claimed_at"]) == clock[0]
    assert new_claim["job"]["last_renewed_at"] is None
    current = proof(changed, new_claim)
    # An old row migrated without timestamps stays unknown when renewed.
    with get_connection() as conn:
        conn.execute("UPDATE pr_lifecycle_jobs SET claimed_at = NULL WHERE pr_number = %s", (pr,))
    legacy = pr_lifecycle.dispatch("renew_pr_claim", current, LOGIN)["job"]
    assert legacy["claimed_at"] is None and instant(legacy["last_renewed_at"]) == clock[0]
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
    assert instant(job["claimed_at"]) == clock[0]
    assert instant(job["action_started_at"]) == start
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
    assert instant(retry["last_renewed_at"]) == clock[0]
    assert instant(retry["action_started_at"]) == clock[0]


def test_parser_rejects_ambiguous_headers_and_wrong_repo():
    entry = pull(2501, 42, body="Feedback: #42\nFeedback: #43\nLifecycle-Owner: jayeshvenkat (chatgpt)")
    parsed = workflow._parse_pull(entry)
    assert parsed.has_feedback_header and parsed.feedback_id is None
    entry["base"]["repo"]["full_name"] = "other/project"
    assert workflow._parse_pull(entry) is None
    conflict = workflow._parse_pull(pull(2502, 42, body="Feedback: #42\nLifecycle-Owner: different (chatgpt)"))
    assert conflict.has_owner_header and conflict.actor is None
    assert workflow._parse_pull(pull(2503, 42, body="Feedback:\n#42")).feedback_id is None


def template_body(feedback_id, login=LOGIN, actor=ACTOR, template=None):
    """The repository's own PR template, filled in with its hidden guidance left in place."""
    text = template if template is not None else (
        Path(__file__).parents[2] / ".github" / "PULL_REQUEST_TEMPLATE.md"
    ).read_text()
    # Match whole header lines wherever they are, including the first line.
    lines = text.splitlines(keepends=True)
    counts = {"feedback": 0, "owner": 0}
    for index, line in enumerate(lines):
        content = line.rstrip("\r\n")
        ending = line[len(content):]
        if content in ("Feedback: #<id>", "Feedback: `#<id>`"):
            lines[index] = content.replace("#<id>", f"#{feedback_id}") + ending
            counts["feedback"] += 1
        elif content == "Lifecycle-Owner: <github_login> (<actor>)":
            lines[index] = f"Lifecycle-Owner: {login} ({actor}){ending}"
            counts["owner"] += 1
        elif content == "Rules: <sha>":
            lines[index] = "Rules: " + "a" * 40 + ending
    assert counts == {"feedback": 1, "owner": 1}, counts
    return "".join(lines)


@pytest.mark.parametrize("body", [
    "- Feedback: #42\n- Lifecycle-Owner: {login} ({actor})",
    "* Feedback: #42\r\n* Lifecycle-Owner: {login} ({actor})\r\n",
    "  + Feedback: #42\n  + Lifecycle owner: {login} ({actor})",
    "- Feedback: #42\nLifecycle-Owner: {login} ({actor})\n<!-- Lifecycle-Owner: other (human) -->",
    None,
])
def test_parser_accepts_template_list_headers(body):
    body = template_body(42) if body is None else body.format(login=LOGIN, actor=ACTOR)
    parsed = workflow._parse_pull(pull(2504, 42, body=body))
    assert (parsed.feedback_id, parsed.actor) == (42, ACTOR)
    assert parsed.has_feedback_header and parsed.has_owner_header


@pytest.mark.parametrize("body", [
    "- Feedback: #42\n- Feedback: #43", "- Feedback: #42\nFeedback: #43", "- Feedback: #42 and #43",
    "- Feedback: #<id>", "- Feedback:\n  #42",
])
def test_parser_still_rejects_ambiguous_list_headers(body):
    parsed = workflow._parse_pull(pull(2505, 42, body=body))
    assert parsed.has_feedback_header and parsed.feedback_id is None


def test_parser_accepts_repeated_headers_only_when_they_agree():
    # Some PRs state the ID plainly at the top and again in the template checklist.
    owner = f"Lifecycle-Owner: {LOGIN} ({ACTOR})"
    parsed = workflow._parse_pull(pull(2508, 42, body=f"Feedback: #42\n{owner}\n\n- Feedback: #42\n- {owner}"))
    assert (parsed.feedback_id, parsed.actor) == (42, ACTOR)
    malformed = workflow._parse_pull(pull(2509, 42, body=f"Feedback: #42\n- Feedback: #<id>\n{owner}\n- Lifecycle-Owner: me"))
    assert malformed.has_feedback_header and malformed.feedback_id is None
    assert malformed.has_owner_header and malformed.actor is None


def test_parser_ignores_quoted_hidden_and_inline_headers():
    for body in ("See - Feedback: #42", "`- Feedback: #42`", "> Feedback: #42", "-Feedback: #42",
                 "<!-- \n- Feedback: #42\n-->", "<!-- unfinished\n- Feedback: #42"):
        parsed = workflow._parse_pull(pull(2506, 42, body=body))
        assert not parsed.has_feedback_header and parsed.feedback_id is None, body
    for owner in ("- Lifecycle-Owner: different (chatgpt)", "- Lifecycle-Owner: <github_login> (<actor>)",
                  f"- Lifecycle-Owner: {LOGIN} ({ACTOR})\n- Lifecycle-Owner: {LOGIN} (human)"):
        parsed = workflow._parse_pull(pull(2507, 42, body="- Feedback: #42\n" + owner))
        assert parsed.has_owner_header and parsed.actor is None, owner


@pytest.mark.parametrize("intro", [
    "Skip `<!--` markers.", "Skip ``<!-- `x` `` markers.", "```html\n<!-- example\n```", "~~~\r\n<!--\r\n~~~",
    "- Item\n  ```\n  <!--\n  ```",
])
def test_parser_keeps_headers_after_a_comment_marker_in_code(intro):
    body = f"{intro}\n\n- Feedback: #42\n- Lifecycle-Owner: {LOGIN} ({ACTOR})\n<!-- Lifecycle-Owner: other (human) -->"
    parsed = workflow._parse_pull(pull(2513, 42, body=body))
    assert (parsed.feedback_id, parsed.actor) == (42, ACTOR)


@pytest.mark.parametrize("body", [
    "<!-- use `code` here\n- Feedback: #42\n-->", "<!--\n```\n- Feedback: #42\n```\n-->",
    "A stray ` tick\n<!-- `\n- Feedback: #42\n-->", "`code` <!--\n- Feedback: #42\n-->",
])
def test_parser_still_hides_comments_that_contain_or_follow_code(body):
    parsed = workflow._parse_pull(pull(2514, 42, body=body))
    assert not parsed.has_feedback_header and parsed.feedback_id is None


@pytest.mark.parametrize("body", [
    "**Feedback:** #42\n**Lifecycle-Owner:** {login} ({actor})",
    "- **Feedback**: #42\n- **Lifecycle-Owner**: @{login} ({actor})",
    "**Feedback: #42**\r\n__Lifecycle owner: @{login} ({actor})__\r\n",
    "* _Feedback:_ **#42**\n* ***Lifecycle-Owner:*** **@{login} ({actor})**",
    "Feedback: #42\nLifecycle-Owner: @{login} ({actor})\n\n- **Feedback:** #42\n- Lifecycle-Owner: {login} ({actor})",
])
def test_parser_accepts_bold_headers_and_at_logins(body):
    parsed = workflow._parse_pull(pull(2515, 42, body=body.format(login=LOGIN, actor=ACTOR)))
    assert (parsed.feedback_id, parsed.actor) == (42, ACTOR)


def test_parser_rejects_conflicting_or_malformed_bold_headers():
    for feedback in ("**Feedback:** #42\nFeedback: #43", "**Feedback:** #<id>", "**Feedback:** #42 and #43"):
        parsed = workflow._parse_pull(pull(2516, 42, body=feedback))
        assert parsed.has_feedback_header and parsed.feedback_id is None, feedback
    for owner in ("@different (chatgpt)", "@@" + LOGIN + f" ({ACTOR})", "@<github_login> (<actor>)", "@" + LOGIN):
        parsed = workflow._parse_pull(pull(2517, 42, body="Feedback: #42\n**Lifecycle-Owner:** " + owner))
        assert parsed.has_owner_header and parsed.actor is None, owner
    for inline in ("See **Feedback:** #42", "> **Feedback:** #42", "`**Feedback:** #42`"):
        assert not workflow._parse_pull(pull(2518, 42, body=inline)).has_feedback_header, inline


def test_template_pr_keeps_its_stage_once_claimed(client, dev, monitor_db, monkeypatch):
    # A claim names the PR, so an unreadable header used to turn the report's stage to unknown.
    ready, draft, unreadable = report(2510), report(2511), report(2512)
    for number, feedback_id in ((2510, ready), (2511, draft), (2512, unreadable)):
        assert attempt(args(number, feedback_id, job_type=READY))["acquired"]
    monkeypatch.setattr(workflow, "github_snapshot", lambda: snapshot(
        pull(2510, ready, "ready", body=template_body(ready)),
        pull(2511, draft, "draft", body=template_body(draft)),
        pull(2512, unreadable, "ready", body=template_body(unreadable) + "\n- Feedback: #1"),
    ))
    rows = {row["feedback_id"]: row for row in read(client, dev)["rows"]}
    assert (rows[ready]["stage"], rows[ready]["pr_state"], rows[ready]["pr_number"]) == ("pr_ready", "ready", 2510)
    assert rows[draft]["stage"] == "pr_draft"
    assert rows[unreadable]["stage"] == "unknown" and rows[unreadable]["pr_url"] is None


def test_github_fixed_pagination_is_bounded_and_never_follows_remote_links(monkeypatch):
    seen = []
    def handler(request):
        if request.url.path.endswith("/actions/runs"):
            return httpx.Response(200, json={"workflow_runs": []})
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


@pytest.fixture
def workflow_cache(client, monkeypatch):
    """Shared cache is isolated from every test and only enabled explicitly."""
    monkeypatch.setenv("GIT_WORKFLOW_WEBHOOK_SECRET", "test-only-workflow-secret")
    def reset():
        with get_connection() as conn:
            conn.execute("DELETE FROM workflow_github_cache")
            conn.execute("INSERT INTO workflow_github_cache (singleton) VALUES (TRUE)")
    reset()
    yield
    reset()


WEBHOOK_PATH = "/api/github/workflow-webhook"


def webhook_payload(at=NOW, action="ready_for_review"):
    return {"repository": {"full_name": REPO}, "action": action,
            "pull_request": pull(2601, 1, "ready") | {"updated_at": at.isoformat()}}


def send_webhook(client, payload, *, event="pull_request", secret="test-only-workflow-secret"):
    import hashlib
    import hmac
    body = json.dumps(payload).encode()
    signature = hmac.new(secret.encode(), body, hashlib.sha256).hexdigest()
    return client.post(WEBHOOK_PATH, content=body, headers={
        "X-GitHub-Event": event, "X-Hub-Signature-256": "sha256=" + signature,
        "Content-Type": "application/json",
    })


def cache_row():
    with get_connection() as conn:
        return conn.execute("SELECT * FROM workflow_github_cache WHERE singleton").fetchone()


def test_signed_webhook_is_only_an_invalidation_hint(client, workflow_cache, monkeypatch):
    payload = webhook_payload()
    monkeypatch.delenv("GIT_WORKFLOW_WEBHOOK_SECRET")
    assert send_webhook(client, payload).status_code == 404
    monkeypatch.setenv("GIT_WORKFLOW_WEBHOOK_SECRET", "test-only-workflow-secret")
    assert client.post(WEBHOOK_PATH, json=payload).status_code == 403
    assert send_webhook(client, payload, secret="incorrect").status_code == 403
    assert send_webhook(client, payload, event="issue_comment").status_code == 204
    assert send_webhook(client, payload | {"repository": {"full_name": "another/repo"}}).status_code == 204
    assert send_webhook(client, payload | {"action": ["ready_for_review"]}).status_code == 204
    assert send_webhook(client, webhook_payload(datetime.now(timezone.utc) + timedelta(days=1))).status_code == 204
    assert client.post(WEBHOOK_PATH, content=b"x" * (workflow.WEBHOOK_MAX_BYTES + 1), headers={
        "X-Hub-Signature-256": "sha256=" + "0" * 64,
    }).status_code == 413
    assert cache_row()["event_version"] == 0
    assert send_webhook(client, payload).status_code == 204
    assert send_webhook(client, payload).status_code == 204  # replay
    assert send_webhook(client, webhook_payload(NOW - timedelta(seconds=1))).status_code == 204
    assert send_webhook(client, webhook_payload(NOW + timedelta(seconds=1))).status_code == 204
    row = cache_row()
    assert row["event_version"] == 2
    assert row["pulls"] == [] and row["observed_at"] is None and row["observed_version"] == -1


def test_shared_cache_event_refresh_coalesces_and_fences_observation(client, workflow_cache, monkeypatch):
    first = snapshot(pull(2601, 1, "draft"))
    second = snapshot(pull(2601, 1, "ready"))
    calls = []
    def fetch():
        calls.append(1)
        # Another request sees last observation without duplicate HTTP calls.
        concurrent = workflow.github_snapshot()
        assert concurrent.status in ("stale", "unavailable")
        if len(calls) == 2:
            workflow._record_webhook_hint(NOW + timedelta(seconds=2))
            return second
        return first
    monkeypatch.setattr(workflow, "_fetch_pulls", fetch)
    assert workflow.github_snapshot() == first
    assert workflow.github_snapshot() == first and len(calls) == 1
    assert send_webhook(client, webhook_payload()).status_code == 204
    assert workflow.github_snapshot().status == "stale" and len(calls) == 1
    with get_connection() as conn:
        conn.execute("UPDATE workflow_github_cache SET next_allowed_at = clock_timestamp()")
    pending = workflow.github_snapshot()
    assert pending.status == "stale" and pending.pulls == second.pulls
    row = cache_row()
    assert row["event_version"] == 2 and row["observed_version"] == 1
    assert len(row["attempts"]) == 2 and len(calls) == 2


def test_shared_cache_budget_backoff_and_periodic_recovery(client, workflow_cache, monkeypatch):
    fetched = snapshot(pull(2601, 1, "draft"))
    calls = []
    def fetch():
        calls.append(1)
        if len(calls) == 2:
            raise httpx.ConnectError("private upstream details")
        return fetched
    monkeypatch.setattr(workflow, "_fetch_pulls", fetch)
    assert workflow.github_snapshot() == fetched
    # Global rolling budget cannot be bypassed by another event/process.
    with get_connection() as conn:
        conn.execute("""
            UPDATE workflow_github_cache SET event_version = 1,
            next_allowed_at = clock_timestamp(),
            attempts = array_fill(clock_timestamp(), ARRAY[%s])
        """, (workflow.GITHUB_REFRESHES_PER_HOUR,))
    assert workflow.github_snapshot().status == "stale" and len(calls) == 1
    with get_connection() as conn:
        conn.execute("UPDATE workflow_github_cache SET attempts = ARRAY[clock_timestamp() - interval '61 minutes']")
    stale = workflow.github_snapshot()
    assert stale.status == "stale" and stale.pulls == fetched.pulls
    assert workflow.github_snapshot() == stale and len(calls) == 2
    with get_connection() as conn:
        conn.execute("UPDATE workflow_github_cache SET next_allowed_at = clock_timestamp(), next_periodic_at = clock_timestamp()")
    assert workflow.github_snapshot() == fetched
    assert cache_row()["observed_version"] == 1 and len(calls) == 3


def test_fixed_feedback_does_not_regress_to_cached_pr_draft(client, dev, monitor_db, monkeypatch):
    merged_waiting = report(2901, status="fixed")
    verifying = report(2902, status="fixed")
    still_draft = report(2903)
    claimed_early = report(2904)
    assert attempt(args(2902, verifying, job_type=POST_MERGE))["acquired"]
    assert attempt(args(2904, claimed_early, job_type=POST_MERGE))["acquired"]
    monkeypatch.setattr(workflow, "github_snapshot", lambda: snapshot(
        pull(2901, merged_waiting, "draft"),
        pull(2902, verifying, "draft"),
        pull(2903, still_draft, "draft"),
        pull(2904, claimed_early, "ready"),
    ))
    rows = {row["feedback_id"]: row for row in read(client, dev)["rows"]}
    assert rows[merged_waiting]["stage"] == "merged"
    assert rows[merged_waiting]["pr_state"] == "draft"
    assert rows[verifying]["stage"] == "post_merge"
    assert rows[verifying]["pr_state"] == "draft"
    assert rows[still_draft]["stage"] == "pr_draft"
    assert rows[claimed_early]["feedback_status"] == "in_progress"
    assert rows[claimed_early]["stage"] == "post_merge"
    assert rows[claimed_early]["pr_state"] == "ready"


def test_stale_cached_draft_does_not_hide_fixed_lifecycle(client, dev, monitor_db, monkeypatch):
    fixed = report(2911, status="fixed")
    verifying = report(2912, status="fixed")
    assert attempt(args(2912, verifying, job_type=POST_MERGE))["acquired"]
    monkeypatch.setattr(workflow, "github_snapshot", lambda: snapshot(
        pull(2911, fixed, "draft"), pull(2912, verifying, "ready"), status="stale",
    ))
    body = read(client, dev)
    rows = {row["feedback_id"]: row for row in body["rows"]}
    assert body["github_status"] == "stale"
    assert rows[fixed]["stage"] == "merged"
    assert rows[fixed]["pr_state"] == "draft"
    assert rows[verifying]["stage"] == "post_merge"
    assert rows[verifying]["pr_state"] == "ready"


def test_close_feedback_marks_github_pr_cache_dirty(client, workflow_cache):
    item = report(2921)
    with get_connection() as conn:
        conn.execute("UPDATE workflow_github_cache SET observed_version = event_version WHERE singleton")
    before = cache_row()["event_version"]
    apply_close(item, FeedbackClose(status="fixed", pr_details=f"https://github.com/{REPO}/pull/2921"),
                f"{LOGIN} (GitHub)")
    after_fixed = cache_row()["event_version"]
    assert after_fixed == before + 1
    apply_close(item, FeedbackClose(status="closed", pr_details=f"https://github.com/{REPO}/pull/2921"),
                f"{LOGIN} (GitHub)")
    # Already dirty: do not keep bumping the shared observation version.
    assert cache_row()["event_version"] == after_fixed
    assert workflow._local_dirty is True


def test_monitor_refreshes_lagging_cached_draft_when_allowed(client, dev, monitor_db, monkeypatch):
    fixed = report(2931, status="fixed")
    calls = []
    def fake_snapshot():
        calls.append(1)
        if len(calls) == 1:
            return snapshot(pull(2931, fixed, "draft"))
        return snapshot(pull(2931, fixed, "merged"))
    monkeypatch.setattr(workflow, "github_snapshot", fake_snapshot)
    row = read(client, dev, feedback_id=fixed)["rows"][0]
    assert len(calls) == 2
    assert row["stage"] == "merged"
    assert row["pr_state"] == "merged"


def test_local_invalidation_refreshes_after_coalesce_not_during_backoff(monkeypatch):
    now = [100.0]
    draft = snapshot(pull(2941, 1, "draft"))
    merged = snapshot(pull(2941, 1, "merged"))
    calls = []
    def fetch():
        calls.append(1)
        if len(calls) == 1:
            return draft
        if len(calls) == 3:
            raise httpx.ConnectError("private upstream details")
        return merged
    monkeypatch.delenv("GIT_WORKFLOW_WEBHOOK_SECRET", raising=False)
    monkeypatch.setattr(workflow, "_snapshot", workflow.PullSnapshot("unavailable", None, False, ()))
    monkeypatch.setattr(workflow, "_next_fetch", 0.0)
    monkeypatch.setattr(workflow, "_local_dirty", False)
    monkeypatch.setattr(workflow, "_local_failed", False)
    monkeypatch.setattr(workflow, "_local_last_attempt", 0.0)
    monkeypatch.setattr(workflow, "monotonic", lambda: now[0])
    monkeypatch.setattr(workflow, "_fetch_pulls", fetch)
    assert workflow.github_snapshot() == draft
    workflow._local_dirty = True
    now[0] += workflow.EVENT_COALESCE_SECONDS - 1
    waiting = workflow.github_snapshot()
    assert waiting.status == "stale" and waiting.pulls == draft.pulls and len(calls) == 1
    now[0] += 1
    refreshed = workflow.github_snapshot()
    assert refreshed == merged and len(calls) == 2
    assert workflow._local_dirty is False
    workflow._local_dirty = True
    now[0] += workflow.EVENT_COALESCE_SECONDS
    failed = workflow.github_snapshot()
    assert failed.status == "stale" and len(calls) == 3
    now[0] += workflow.EVENT_COALESCE_SECONDS
    still = workflow.github_snapshot()
    assert still.status == "stale" and len(calls) == 3


def edited_payload(at, changes, state="ready"):
    payload = webhook_payload(at, action="edited")
    payload["pull_request"] = pull(2601, 1, state) | {"updated_at": at.isoformat()}
    if changes is not None:
        payload["changes"] = changes
    return payload


def test_title_only_edits_do_not_dirty_cache_but_body_edits_do(client, workflow_cache):
    assert send_webhook(client, edited_payload(NOW, {"title": {"from": "Old title"}})).status_code == 204
    assert cache_row()["event_version"] == 0
    # Title edits on merged PRs were the burst that exhausted the refresh budget.
    assert send_webhook(client, edited_payload(NOW + timedelta(seconds=1), {"title": {"from": "Old"}}, "merged")).status_code == 204
    assert send_webhook(client, edited_payload(NOW + timedelta(seconds=2), {"base": {"ref": {"from": "main"}}}, "closed")).status_code == 204
    # A closed/merged edit without a changes object cannot show a body change.
    assert send_webhook(client, edited_payload(NOW + timedelta(seconds=3), None, "merged")).status_code == 204
    assert cache_row()["event_version"] == 0 and cache_row()["last_event_at"] is None
    # Body edits carry Feedback / Lifecycle-Owner headers and still invalidate.
    assert send_webhook(client, edited_payload(NOW + timedelta(seconds=4), {"body": {"from": "old"}}, "merged")).status_code == 204
    assert cache_row()["event_version"] == 1
    assert send_webhook(client, edited_payload(NOW + timedelta(seconds=5), {"title": {"from": "x"}, "body": {"from": "y"}})).status_code == 204
    assert cache_row()["event_version"] == 2
    # An open PR edit without changes keeps the previous conservative hint.
    assert send_webhook(client, edited_payload(NOW + timedelta(seconds=6), None)).status_code == 204
    assert cache_row()["event_version"] == 3
    # Other actions are unaffected.
    assert send_webhook(client, webhook_payload(NOW + timedelta(seconds=7), action="closed")).status_code == 204
    assert cache_row()["event_version"] == 4


def test_burst_waits_for_quiet_and_keeps_a_reserved_catch_up_refresh(client, workflow_cache, monkeypatch):
    fetched = snapshot(pull(2601, 1, "draft"))
    calls = []
    monkeypatch.setattr(workflow, "_fetch_pulls", lambda: calls.append(1) or fetched)
    assert workflow.github_snapshot() == fetched and len(calls) == 1
    with get_connection() as conn:
        conn.execute("""
            UPDATE workflow_github_cache SET event_version = observed_version + 1,
                last_event_at = clock_timestamp(), next_allowed_at = clock_timestamp(),
                next_periodic_at = clock_timestamp()
        """)
    # Events are still arriving: neither the dirty refresh nor the periodic one runs.
    burst = workflow.github_snapshot()
    assert burst.status == "stale" and len(calls) == 1
    with get_connection() as conn:
        conn.execute("UPDATE workflow_github_cache SET last_event_at = clock_timestamp() - interval '16 seconds'")
        # Spend every slot except the reserved catch-up slot.
        conn.execute("""
            UPDATE workflow_github_cache SET event_version = observed_version,
                attempts = array_fill(clock_timestamp(), ARRAY[%s])
        """, (workflow.GITHUB_REFRESHES_PER_HOUR - workflow.GITHUB_RESERVED_CATCH_UP_REFRESHES,))
    # A periodic refresh cannot take the reserved slot.
    workflow.github_snapshot()
    assert len(calls) == 1
    with get_connection() as conn:
        conn.execute("UPDATE workflow_github_cache SET event_version = observed_version + 1")
    # The settled catch-up may use the reserved slot.
    workflow.github_snapshot()
    assert len(calls) == 2
    row = cache_row()
    assert row["observed_version"] == row["event_version"] and len(row["attempts"]) == workflow.GITHUB_REFRESHES_PER_HOUR


def mock_github(monkeypatch, handler):
    original_client = httpx.Client
    monkeypatch.setattr(workflow.httpx, "Client", lambda **kwargs: original_client(
        transport=httpx.MockTransport(handler), **kwargs
    ))


def test_unchanged_first_page_reuses_cached_pulls_on_304(client, workflow_cache, monkeypatch):
    seen = []
    def handler(request):
        if "/actions/" in request.url.path:
            return httpx.Response(200, json={"workflow_runs": []})
        seen.append(request.headers.get("if-none-match"))
        assert "authorization" not in request.headers
        if request.headers.get("if-none-match") == 'W/"inventory-1"':
            return httpx.Response(304)
        return httpx.Response(200, json=[pull(2601, 1, "ready")], headers={"etag": 'W/"inventory-1"'})
    mock_github(monkeypatch, handler)
    first = workflow.github_snapshot()
    assert first.status == "ok" and [p.number for p in first.pulls] == [2601]
    assert seen == [None] and cache_row()["etag"] == 'W/"inventory-1"'
    with get_connection() as conn:
        conn.execute("""
            UPDATE workflow_github_cache SET event_version = observed_version + 1,
                last_event_at = clock_timestamp() - interval '16 seconds',
                next_allowed_at = clock_timestamp()
        """)
    second = workflow.github_snapshot()
    assert seen == [None, 'W/"inventory-1"']
    assert second.status == "ok" and second.pulls == first.pulls
    row = cache_row()
    assert row["observed_version"] == row["event_version"] and row["etag"] == 'W/"inventory-1"'


def test_refresh_failures_log_status_code_without_upstream_details(client, workflow_cache, monkeypatch, caplog):
    def handler(request):
        return httpx.Response(403, json={"message": "secret-rate-limit-body"},
                              headers={"x-ratelimit-remaining": "0"})
    mock_github(monkeypatch, handler)
    with caplog.at_level("WARNING", logger=workflow.logger.name):
        failed = workflow.github_snapshot()
    assert failed.status == "unavailable"
    messages = [record.getMessage() for record in caplog.records if record.name == workflow.logger.name]
    assert any("HTTP 403" in message and "rate-limit remaining 0" in message for message in messages)
    assert not any("secret-rate-limit-body" in message for message in messages)

    monkeypatch.setattr(workflow, "_snapshot", workflow.PullSnapshot("unavailable", None, False, ()))
    monkeypatch.setattr(workflow, "_next_fetch", 0.0)
    def timeout():
        raise httpx.ConnectTimeout("private upstream details")
    monkeypatch.setattr(workflow, "_fetch_pulls", timeout)
    caplog.clear()
    with caplog.at_level("WARNING", logger=workflow.logger.name):
        workflow._local_github_snapshot()
    messages = [record.getMessage() for record in caplog.records if record.name == workflow.logger.name]
    assert any("ConnectTimeout" in message for message in messages)
    assert not any("private upstream details" in message for message in messages)


def test_rows_carry_feedback_status_when_pr_state_is_unknown(client, dev, monitor_db, monkeypatch):
    item = report(2961, status="fixed")
    monkeypatch.setattr(workflow, "github_snapshot", lambda: workflow.PullSnapshot("unavailable", None, False, ()))
    row = read(client, dev, feedback_id=item)["rows"][0]
    assert row["pr_state"] == "unknown"
    assert row["feedback_status"] == "fixed"


def test_not_modified_does_not_consume_rolling_hour_attempt(client, workflow_cache, monkeypatch):
    seen = []

    def handler(request):
        if "/actions/" in request.url.path:
            return httpx.Response(200, json={"workflow_runs": []})
        seen.append(request.headers.get("if-none-match"))
        if request.headers.get("if-none-match") == 'W/"inventory-1"':
            return httpx.Response(304)
        return httpx.Response(200, json=[pull(2601, 1, "ready")], headers={"etag": 'W/"inventory-1"'})

    mock_github(monkeypatch, handler)
    first = workflow.github_snapshot()
    assert first.status == "ok" and len(cache_row()["attempts"]) == 1
    with get_connection() as conn:
        conn.execute("""
            UPDATE workflow_github_cache SET event_version = observed_version + 1,
                last_event_at = clock_timestamp() - interval '16 seconds',
                next_allowed_at = clock_timestamp()
        """)
    second = workflow.github_snapshot()
    assert seen == [None, 'W/"inventory-1"']
    assert second.status == "ok" and second.pulls == first.pulls
    row = cache_row()
    # The 304 is refunded, so only the original full refresh still occupies a slot.
    assert len(row["attempts"]) == 1
    # Backoff stays in place so a 304 cannot tight-loop the next refresh.
    assert row["next_allowed_at"] is not None and row["next_periodic_at"] is not None
    assert row["next_periodic_at"] > row["next_allowed_at"]

    # Fill the budget except the slot the refunded 304 would have taken, then
    # prove a later real change can still refresh.
    with get_connection() as conn:
        conn.execute("""
            UPDATE workflow_github_cache SET
                attempts = array_fill(clock_timestamp(), ARRAY[%s]),
                event_version = observed_version + 1,
                last_event_at = clock_timestamp() - interval '16 seconds',
                next_allowed_at = clock_timestamp(),
                etag = NULL
        """, (workflow.GITHUB_REFRESHES_PER_HOUR - 1,))
    third = workflow.github_snapshot()
    assert third.status == "ok"
    assert len(seen) == 3 and seen[-1] is None
    assert len(cache_row()["attempts"]) == workflow.GITHUB_REFRESHES_PER_HOUR


def test_synchronize_webhook_does_not_dirty_cache(client, workflow_cache):
    before = cache_row()
    assert send_webhook(client, webhook_payload(NOW, action="synchronize")).status_code == 204
    after = cache_row()
    assert after["event_version"] == before["event_version"] == 0
    assert after["last_event_at"] is None
    assert "synchronize" not in workflow.WEBHOOK_ACTIONS
    for action in ("opened", "reopened", "edited", "ready_for_review", "converted_to_draft", "closed"):
        assert action in workflow.WEBHOOK_ACTIONS


def test_shared_webhook_periodic_fallback_is_fifteen_minutes(client, workflow_cache, monkeypatch):
    fetched = snapshot(pull(2601, 1, "draft"))
    monkeypatch.setattr(workflow, "_fetch_pulls", lambda: fetched)
    assert workflow.GITHUB_WEBHOOK_PERIODIC_SECONDS == 900
    assert workflow.GITHUB_CACHE_SECONDS == 300
    assert workflow.github_snapshot() == fetched
    row = cache_row()
    gap = (row["next_periodic_at"] - row["next_allowed_at"]).total_seconds()
    # next_allowed_at is the 15s coalesce window; next_periodic_at is 900s out.
    assert 870 <= gap <= 900
    periodic = (row["next_periodic_at"] - row["attempts"][-1]).total_seconds()
    assert 890 <= periodic <= 910

def test_monitor_exposes_pr_review_outcome_rounds_and_safe_review_url(client, dev, monitor_db, monkeypatch):
    feedback = report(2301)
    ready = args(2301, feedback)
    ready_proof = proof(ready, attempt(ready))
    pr_lifecycle.dispatch("begin_pr_action", ready_proof | {"action": "mark_ready"}, LOGIN)
    pr_lifecycle.dispatch("finish_pr_action", ready_proof | {"action": "mark_ready", "verified": True}, LOGIN)
    pr_lifecycle.dispatch("complete_pr_job", ready_proof, LOGIN)
    review = args(2301, feedback, job_type="pr_review", actor="grok-bot", invocation="review-run-1")
    # A login string alone cannot authorize a privileged review action.
    with pytest.raises(pr_lifecycle.LifecycleError, match="authenticated active Owner"):
        attempt(review)
    reviewer = Identity(LOGIN, "101", frozenset({READ, WRITE}))
    claimed = pr_lifecycle.dispatch("claim_pr_job", review, LOGIN, identity=reviewer)
    assert claimed["acquired"] is True
    review_proof = proof(review, claimed)
    url = f"https://github.com/{REPO}/pull/2301#pullrequestreview-42"
    pr_lifecycle.dispatch("complete_pr_job", review_proof | {
        "outcome": "changes_requested", "review_url": url}, LOGIN, identity=reviewer)
    monkeypatch.setattr(workflow, "github_snapshot", lambda: snapshot(pull(2301, feedback, "draft")))
    view = read(client, dev, feedback_id=feedback)["rows"][0]
    claims = {claim["job_type"]: claim for claim in view["claims"]}
    assert set(claims) == {"address_ci_failures", "pr_review"}
    seen = claims["pr_review"]
    assert seen["actor"] == "grok-bot"
    assert seen["status"] == "completed"
    assert seen["review_outcome"] == "changes_requested"
    assert seen["review_send_backs"] == 1
    assert seen["generation"] == 1
    assert seen["review_url"] == url
    assert view["actor"] == ACTOR
    assert view["stage"] == "pr_draft"
    # A stored unsafe URL is withheld from the monitor.
    with get_connection() as conn:
        conn.execute("UPDATE pr_lifecycle_jobs SET review_url = 'javascript:alert(1)' WHERE job_type = 'pr_review'")
    view = read(client, dev, feedback_id=feedback)["rows"][0]
    assert next(c for c in view["claims"] if c["job_type"] == "pr_review")["review_url"] is None

    # Developer Code Review read-only route: exact-head GitHub observation,
    # review URL normalized from numeric PR/review IDs, conversion evidence,
    # comments that do not change decisions, then stale/superseded approvals.
    path = "/api/dev/code-review"
    head = "a" * 40
    now = datetime.now(timezone.utc)
    candidate = pull(2301, feedback, "draft") | {
        "title": "Review candidate", "head": {"sha": head}, "labels": [{"name": "priority:high"}]}
    monkeypatch.setattr(workflow, "github_snapshot", lambda: snapshot(candidate))
    monkeypatch.setattr(dev_code_review, "_refresh", lambda _: None)
    normalized = dev_code_review._review({"id": 42, "state": "CHANGES_REQUESTED", "commit_id": head,
        "submitted_at": now.isoformat(), "user": {"login": "jayeshVenkat", "type": "User"},
        "html_url": "javascript:alert(1)", "body": "<script>danger</script>"}, 2301)
    comment = dev_code_review._review({"id": 43, "state": "COMMENTED", "commit_id": head,
        "submitted_at": now.isoformat(), "user": {"login": "jayeshVenkat", "type": "User"},
        "body": "Additional comment"}, 2301)
    # GitHub responses are bounded; a provider's next link is never followed.
    requests = []
    def upstream(request):
        requests.append(str(request.url))
        if request.url.path.endswith("/reviews"):
            return httpx.Response(200, request=request, headers={"Link": '<https://evil.test/page2>; rel="next"'},
                                  json=[{"id": 42, "state": "APPROVED", "commit_id": head,
                                         "submitted_at": now.isoformat(), "user": {"login": "jayeshVenkat"}}])
        return httpx.Response(200, request=request, json=[{"event": "ready_for_review", "created_at": now.isoformat()}])
    with httpx.Client(transport=httpx.MockTransport(upstream), follow_redirects=False) as github:
        fetched = dev_code_review._fetch_detail(github, workflow._parse_pull(candidate), "")
    assert len(requests) == 2 and all(request.startswith(dev_code_review.API + "/") for request in requests)
    assert not fetched["reviews_complete"] and fetched["timeline_complete"]
    assert fetched["events"][0]["event"] == "ready_for_review"
    payload = {"reviews": [normalized, comment], "reviews_complete": True, "timeline_complete": True,
               "events": [{"event": "converted_to_draft", "occurred_at": now.isoformat()}]}
    with get_connection() as conn:
        conn.execute("DELETE FROM code_review_cache WHERE pr_number=2301")
        conn.execute("INSERT INTO code_review_cache(pr_number, head_sha, observed_at, payload) VALUES (%s,%s,%s,%s)",
                     (2301, head, now, Jsonb(payload)))
    try:
        response = client.get(path, headers=dev)
        assert response.status_code == 200 and response.headers["cache-control"] == "private, no-store"
        data = response.json()["rows"][0]
        assert data["review_state"] == "changes_requested" and data["converted_to_draft"] is True
        assert data["current_head_sha"] == head and data["title"] == "Review candidate"
        assert data["priority"] == "high" and data["actor"] == ACTOR
        assert data["latest_review"]["review_id"] == 43
        assert data["rounds"][0]["review_url"] == url
        assert data["rounds"][0]["reviewed_head_sha"] == head
        assert data["rounds"][0]["reviewer_actor"] is None
        # Optional knowledge evidence includes actor even when an approval cites no rule.
        from types import SimpleNamespace
        cached = {2301: {"payload": {"reviews": [normalized]}}}
        evidence = {"pr_number":2301, "review_id":42, "reviewed_sha":head,
                    "reviewer_login":"jayeshvenkat", "reviewer_actor":"grok-bot", "rule_id":None, "rule":None}
        class KnowledgeConnection:
            def execute(self, sql, params):
                if "to_regclass" in sql:
                    return SimpleNamespace(fetchone=lambda: {"name":"table"})
                assert "LEFT JOIN review_knowledge_round_hits" in sql
                return SimpleNamespace(fetchall=lambda: [evidence])
        pulls = [workflow._parse_pull(candidate)]
        assert dev_code_review._rules(KnowledgeConnection(), pulls, cached) == {
            (2301,42): {"reviewer_actor":"grok-bot", "rules_applied":[]}}
        evidence["reviewed_sha"] = "b" * 40
        assert dev_code_review._rules(KnowledgeConnection(), pulls, cached) == {}
        assert data["rounds"][0]["summary"] == "<script>danger</script>"  # plain text payload, not markup
        assert data["checks"]["expected"] is None and data["checks"]["completed"] is None
        approved = dict(normalized, review_state="approved")
        with get_connection() as conn:
            conn.execute("UPDATE code_review_cache SET payload=%s WHERE pr_number=2301",
                         (Jsonb(dict(payload, reviews=[approved])),))
        assert client.get(path, headers=dev).json()["rows"][0]["review_state"] == "approved"
        candidate["head"]["sha"] = "b" * 40
        data = client.get(path, headers=dev).json()["rows"][0]
        assert data["review_stale"] and data["review_state"] == "unknown"
        assert data["latest_review"]["reviewed_head_sha"] == head
        with get_connection() as conn:
            conn.execute("UPDATE code_review_cache SET payload=%s,head_sha=%s WHERE pr_number=2301",
                         (Jsonb(dict(payload, reviews_complete=False, events=[], timeline_complete=False)), "b" * 40))
        data = client.get(path, headers=dev).json()["rows"][0]
        assert not data["review_complete"] and data["review_state"] == "unknown"
        assert data["latest_review"] is None and data["converted_to_draft"] is None
    finally:
        with get_connection() as conn:
            conn.execute("DELETE FROM code_review_cache WHERE pr_number=2301")


@pytest.mark.parametrize("job_type", ["address_ci_failures", "ready_for_review"])
def test_pre_ready_counts_current_and_legacy_stage_four_claims(job_type):
    claim = {"job_type": job_type, "generation": 3, "status": "active"}
    p = workflow.Pull(number=3202, feedback_id=1, has_feedback_header=True, state="draft",
                      login=LOGIN, actor=ACTOR, has_owner_header=True)
    view = workflow._pre_ready_view({"status": "in_progress"}, p, "pr_draft", [claim])
    assert view["fix_iterations"] == 2
    assert view["pass_count"] == 3
    assert {s["key"]: s for s in view["steps"]}["ready"]["status"] == "active"
    claim["status"] = "completed"
    view = workflow._pre_ready_view({"status": "in_progress"}, p, "pr_draft", [claim])
    assert {s["key"]: s for s in view["steps"]}["ready"]["status"] == "completed"


def test_schema_init_does_not_deadlock_feedback_close(client, workflow_cache):
    """Repeated startup DDL must not deadlock a close that locks the row, then updates it.

    apply_close does SELECT ... FOR UPDATE and then UPDATE on private_feedback.
    TestClient starts lifespan init_db in the background, and account export/deletion
    rerun ensure_retention_schema. No-op ALTER TABLE / CREATE INDEX / DROP TRIGGER
    used to take AccessExclusiveLock or ShareLock and deadlock that close.
    """
    def trigger_oid() -> int:
        with get_connection() as conn:
            row = conn.execute(
                """
                SELECT t.oid
                FROM pg_trigger t
                JOIN pg_class c ON c.oid = t.tgrelid
                JOIN pg_namespace n ON n.oid = c.relnamespace
                WHERE n.nspname = current_schema()
                  AND c.relname = 'private_feedback'
                  AND t.tgname = 'trg_private_feedback_closed_at'
                  AND NOT t.tgisinternal
                """
            ).fetchone()
            assert row is not None
            return row["oid"]

    item = report(2922)
    oid_before = trigger_oid()
    holder = get_connection()
    errors: list[BaseException] = []

    def rerun_schema() -> None:
        try:
            init_feedback()
            ensure_retention_schema()
        except BaseException as error:  # noqa: BLE001 - surfaced by the assertion below
            errors.append(error)

    try:
        holder.execute(
            "SELECT id FROM private_feedback WHERE id = %s FOR UPDATE",
            (item,),
        )
        worker = Thread(target=rerun_schema)
        worker.start()
        deadline = monotonic() + 5
        while worker.is_alive() and monotonic() < deadline:
            with get_connection() as conn:
                blocked = conn.execute(
                    """
                    SELECT 1 FROM pg_locks
                    WHERE NOT granted
                      AND relation = 'private_feedback'::regclass
                    LIMIT 1
                    """
                ).fetchone()
            if blocked:
                break
            worker.join(0.01)
        holder.execute(
            "UPDATE private_feedback SET status = 'closed', pr_details = %s WHERE id = %s",
            (f"https://github.com/{REPO}/pull/2922", item),
        )
        holder.commit()
        worker.join(5)
        assert not worker.is_alive()
        assert errors == []
    finally:
        holder.close()

    assert trigger_oid() == oid_before
    ensure_retention_schema()
    assert trigger_oid() == oid_before

    apply_close(
        item,
        FeedbackClose(status="closed", pr_details=f"https://github.com/{REPO}/pull/2922"),
        f"{LOGIN} (GitHub)",
    )


def _verify_ci_queue_control_plane(client, dev, other, monkeypatch):
    """Exercise authenticated queue operations with the same real Postgres fixture."""
    from app import ci_queue
    from app.mcp_oauth import Identity, READ, WRITE
    monkeypatch.setenv("BOT_COLLAB_MAINTAINER_GITHUB_ID", "101")
    monkeypatch.setenv("CI_QUEUE_TEAM_LOGINS", "vsundramurthy")
    owner = Identity("jayeshvenkat", "101", frozenset({READ, WRITE}))
    team = Identity("vsundramurthy", "102", frozenset({READ, WRITE}))
    contributor = Identity("y3shw8nth", "103", frozenset({READ, WRITE}))
    path = "/api/dev/ci-queue"
    head = "a" * 40
    first = 9901
    second = 9902
    def current_sha(sha):
        return snapshot(
            {**pull(first, 1, "ready"), "head": {"sha": sha}, "title": "First"},
            {**pull(second, 2, "ready"), "head": {"sha": head}, "title": "Second"},
        )
    def clear():
        with get_connection() as conn:
            conn.execute("TRUNCATE bot_heartbeats,ci_queue_overrides,ci_queue_work_orders,ci_queue_decisions,ci_queue_check_expectations")
            conn.execute("UPDATE ci_queue_observations SET entries='[]'::jsonb, observed_at=NULL, runner_active=NULL")
    clear()
    try:
        def forbidden():
            pytest.fail("Unauthorized queue request attempted GitHub read.")
        monkeypatch.setattr(ci_queue, "github_snapshot", forbidden)
        assert client.get(path).status_code == 401
        assert client.get(path, headers=other).status_code == 403
        assert client.put(f"{path}/overrides/{first}", headers=other, json={"tier":"critical","reason":"Denied"}).status_code == 403
        monkeypatch.setattr(ci_queue, "github_snapshot", lambda: current_sha(head))
        state = client.get(path, headers=dev).json()
        assert state["runner_active"] is None
        assert [e["pr_number"] for e in state["entries"]] == [first, second]
        assert state["entries"][0]["expected_checks"] is None
        ci_queue.heartbeat(owner, {"bot_slug":"owner-test","accepting_tasks":True,"is_queue_owner":True})
        ci_queue.heartbeat(owner, {"bot_slug":"owner-test","accepting_tasks":True})
        ci_queue.heartbeat(team, {"bot_slug":"team-test","accepting_tasks":True})
        ci_queue.heartbeat(contributor, {"bot_slug":"contributor-test","accepting_tasks":True})
        assert ci_queue.queue_role(contributor) == "contributor"
        assert ci_queue.queue_role(team) == "team_member"
        with pytest.raises(ci_queue.CIQueueError):
            ci_queue.heartbeat(contributor, {"bot_slug":"contributor-test","accepting_tasks":True,"is_queue_owner":True})
        with pytest.raises(ci_queue.CIQueueError):
            ci_queue.claim_work_order(contributor, {"bot_slug":"contributor-test"})
        observation={"bot_slug":"owner-test","runner_active":7,"entries":[
            {"pr_number":first,"head_sha":head,"tier":"high","expected_checks":10,"completed_checks":3,"active_checks":2}
        ]}
        ci_queue.publish_queue_observation(owner, observation)
        assert client.get(path, headers=dev).json()["runner_active"] == 7
        assert client.get(path, headers=dev).json()["entries"][0]["expected_checks"] == 10
        changed = {**observation,"entries":[{**observation["entries"][0],"expected_checks":11}]}
        with pytest.raises(ci_queue.CIQueueError):
            ci_queue.publish_queue_observation(owner, changed)
        monkeypatch.setattr(ci_queue, "github_snapshot", lambda: current_sha("b"*40))
        assert client.get(path, headers=dev).json()["entries"][0]["expected_checks"] is None
        monkeypatch.setattr(ci_queue, "github_snapshot", lambda: current_sha(head))
        def override(**fields):
            response=client.put(f"{path}/overrides/{first}", headers=dev,json={"reason":"QA verification",**fields})
            assert response.status_code == 200, response.text
            return response.json()["work_order"]
        first_order = override(tier="critical", target_bot_slug="team-test")
        coalesced = override(tier="high", target_bot_slug="team-test")
        override(move="up", target_bot_slug="team-test")
        override(move="down", target_bot_slug="team-test")
        assert coalesced["id"] == first_order["id"]
        assert [e["pr_number"] for e in client.get(path, headers=dev).json()["entries"]] == [second, first]
        assert not ci_queue.claim_work_order(owner, {"bot_slug":"owner-test"})["claimed"]
        claim = ci_queue.claim_work_order(team, {"bot_slug":"team-test"})["work_order"]
        assert claim["generation"] == 1
        successor=override(tier="paused")
        assert successor["id"] != claim["id"]
        assert not ci_queue.claim_work_order(owner, {"bot_slug":"owner-test"})["claimed"]
        finish={"bot_slug":"team-test","work_order_id":claim["id"],"generation":claim["generation"],"status":"applied","reason":"Verified external state"}
        with pytest.raises(ci_queue.CIQueueError):
            ci_queue.finish_work_order(team, {**finish,"generation":2})
        ci_queue.finish_work_order(team, finish)
        next_claim=ci_queue.claim_work_order(owner, {"bot_slug":"owner-test"})["work_order"]
        assert next_claim["id"] == successor["id"]
        with get_connection() as conn:
            conn.execute("UPDATE ci_queue_work_orders SET lease_expires_at=clock_timestamp()-interval '1 second' WHERE id=%s",(successor["id"],))
        reclaimed=ci_queue.claim_work_order(team, {"bot_slug":"team-test"})["work_order"]
        assert reclaimed["generation"] == next_claim["generation"]+1
        with pytest.raises(ci_queue.CIQueueError):
            ci_queue.finish_work_order(owner, {**finish,"bot_slug":"owner-test","work_order_id":successor["id"],"generation":next_claim["generation"]})
        ci_queue.finish_work_order(team, {**finish,"work_order_id":successor["id"],"generation":reclaimed["generation"]})
        override(reset=True)
        assert client.get(path, headers=dev).json()["decisions"]
        with get_connection() as conn:
            conn.execute("UPDATE ci_queue_observations SET observed_at=clock_timestamp()-interval '3 minutes'")
        assert client.get(path, headers=dev).json()["runner_active"] is None
    finally:
        clear()


def test_pre_ready_optional_author_phase_and_triage_validation(client, dev, monitor_db, monkeypatch):
    from tools.feedback import FeedbackUpdate, apply_triage

    fb_id = report("in_progress")
    # Without optional author_phase, Build & Verify stays quiet/optional.
    monkeypatch.setattr(workflow, "github_snapshot", lambda: snapshot())
    row = read(client, dev, feedback_id=fb_id)["rows"][0]
    assert row["pre_ready"]["summary_key"] == "claimed"
    assert row["pre_ready"]["summary_label"] == "Claimed"
    steps = {s["key"]: s for s in row["pre_ready"]["steps"]}
    assert steps["feedback"]["status"] == "completed"
    assert steps["build_verify"]["status"] == "optional"

    # Reporting implementing + branch updates summary pill to Coding.
    updated = apply_triage(
        fb_id,
        FeedbackUpdate(author_phase="implementing", author_branch="feat/253-pre-ready", author_note="Wiring backend"),
    )
    assert updated.author_phase == "implementing"
    assert updated.author_branch == "feat/253-pre-ready"
    assert updated.author_phase_at is not None
    row = read(client, dev, feedback_id=fb_id)["rows"][0]
    assert row["pre_ready"]["summary_key"] == "coding"
    assert row["pre_ready"]["summary_label"] == "Coding"
    assert row["pre_ready"]["head_ref"] == "feat/253-pre-ready"
    assert row["pre_ready"]["author_note"] == "Wiring backend"

    # Reporting local_verification updates summary pill to Local check.
    apply_triage(fb_id, FeedbackUpdate(author_phase="local_verification", author_note="pytest 142/142"))
    row = read(client, dev, feedback_id=fb_id)["rows"][0]
    assert row["pre_ready"]["summary_key"] == "local_check"
    assert row["pre_ready"]["summary_label"] == "Local check"

    # Explicit null clears author_phase back to optional.
    cleared = apply_triage(fb_id, FeedbackUpdate(author_phase=None, author_note=None))
    assert cleared.author_phase is None
    assert cleared.author_phase_at is None

    with pytest.raises(ValueError):
        FeedbackUpdate(author_phase="invalid_phase")
    with pytest.raises(ValueError):
        FeedbackUpdate(author_branch="bad..branch")


def test_pre_ready_draft_ci_check_runs_and_rate_limit_fallback(monkeypatch):
    sha_ok = "a" * 40
    sha_fail = "b" * 40
    raw_pulls = [
        {**pull(3101, 1, state="draft"), "created_at": NOW.isoformat(),
         "head": {"ref": "feat/ok", "sha": sha_ok}},
        {**pull(3102, 2, state="draft"), "created_at": NOW.isoformat(),
         "head": {"ref": "feat/fail", "sha": sha_fail}},
    ]
    def handler(request):
        if request.url.path == f"/repos/{REPO}/pulls":
            return httpx.Response(200, json=raw_pulls)
        if request.url.path.endswith(f"/{sha_ok}/check-runs"):
            return httpx.Response(200, json={"check_runs": [
                {"status": "completed", "conclusion": "success"},
                {"status": "completed", "conclusion": "success"},
                {"status": "in_progress", "conclusion": None},
            ]})
        if request.url.path.endswith(f"/{sha_fail}/check-runs"):
            return httpx.Response(403, json={"message": "API rate limit exceeded"})
        if request.url.path == f"/repos/{REPO}/actions/runs":
            assert "authorization" not in request.headers
            return httpx.Response(200, json={"workflow_runs": [{
                "id": 79, "workflow_id": 1, "head_sha": sha_ok, "status": "completed",
                "conclusion": "success", "created_at": NOW.isoformat(),
            }]})
        raise AssertionError(f"Unexpected URL {request.url}")

    original_client = httpx.Client
    monkeypatch.setattr(workflow.httpx, "Client", lambda **kwargs: original_client(
        transport=httpx.MockTransport(handler), **kwargs
    ))
    fetched = workflow._fetch_pulls()
    assert fetched.status == "ok"
    by_num = {p.number: p for p in fetched.pulls}
    assert by_num[3101].head_ref == "feat/ok"
    assert (by_num[3101].ci_total, by_num[3101].ci_passed, by_num[3101].ci_failed, by_num[3101].ci_pending) == (3, 2, 0, 1)
    assert (by_num[3101].total_checks, by_num[3101].passed_checks) == (1, 1)
    # 403 on check-runs degrades gracefully without failing the PR snapshot.
    assert by_num[3102].ci_total is None


def test_304_refreshes_pending_and_missing_draft_check_runs_with_cap(client, workflow_cache, monkeypatch):
    def item(number, state="draft"):
        return {**pull(number, number, state=state),
                "head": {"ref": f"feat/{number}", "sha": f"{number:040x}"}}

    # Most recently updated first, as GitHub returns the inventory.
    inventory = [item(3300), item(3301, "ready"), *[item(n) for n in range(3302, 3307)], item(3307, "closed")]
    by_sha = {f"{n:040x}": n for n in range(3300, 3308)}
    phase = 1
    check_calls = []

    def handler(request):
        assert "authorization" not in request.headers
        path = request.url.path
        if path == f"/repos/{REPO}/pulls":
            if request.headers.get("if-none-match") == 'W/"inventory-1"':
                return httpx.Response(304)
            return httpx.Response(200, json=inventory, headers={"etag": 'W/"inventory-1"'})
        if path == f"/repos/{REPO}/actions/runs":
            return httpx.Response(200, json={"workflow_runs": []})
        if path.endswith("/check-runs"):
            number = by_sha[path.split("/")[-2]]
            check_calls.append(number)
            if phase == 1:
                if number == 3300:
                    return httpx.Response(200, json={"check_runs": [
                        {"status": "completed", "conclusion": "success"},
                    ]})
                if number == 3302:
                    return httpx.Response(200, json={"check_runs": [
                        {"status": "completed", "conclusion": "success"},
                        {"status": "in_progress", "conclusion": None},
                    ]})
                return httpx.Response(403, json={"message": "API rate limit exceeded"})
            if number == 3302:
                return httpx.Response(200, json={"check_runs": [
                    {"status": "completed", "conclusion": "success"},
                    {"status": "completed", "conclusion": "failure"},
                ]})
            return httpx.Response(200, json={"check_runs": [
                {"status": "completed", "conclusion": "success"},
            ]})
        raise AssertionError(f"Unexpected URL {request.url}")

    def refresh():
        with get_connection() as conn:
            conn.execute("""
                UPDATE workflow_github_cache SET event_version = observed_version + 1,
                    last_event_at = clock_timestamp() - interval '16 seconds',
                    next_allowed_at = clock_timestamp()
            """)
        check_calls.clear()
        result = workflow.github_snapshot()
        assert result.status == "ok"
        return {p.number: p for p in result.pulls}

    def counts(found, number):
        p = found[number]
        return (p.ci_total, p.ci_passed, p.ci_failed, p.ci_pending)

    mock_github(monkeypatch, handler)
    first = {p.number: p for p in workflow.github_snapshot().pulls}
    assert check_calls == [3300, 3302, 3303]
    assert counts(first, 3300) == (1, 1, 0, 0)
    assert counts(first, 3302) == (2, 1, 0, 1)
    assert all(first[n].ci_total is None for n in range(3303, 3307))

    phase = 2
    second = refresh()
    assert check_calls == [3302, 3303, 3304, 3305]
    assert len(check_calls) == workflow.GITHUB_DRAFT_CHECK_RUN_CAP
    assert counts(second, 3300) == (1, 1, 0, 0)
    assert counts(second, 3302) == (2, 1, 1, 0)
    assert all(counts(second, n) == (1, 1, 0, 0) for n in (3303, 3304, 3305))
    assert second[3306].ci_total is None
    assert second[3301].ci_total is None and second[3307].ci_total is None
    saved = {p["number"]: p for p in cache_row()["pulls"]}
    assert saved[3302]["ci_pending"] == 0 and saved[3302]["ci_failed"] == 1
    assert cache_row()["etag"] == 'W/"inventory-1"'

    third = refresh()
    assert check_calls == [3306]
    assert counts(third, 3306) == (1, 1, 0, 0)

    refresh()
    assert check_calls == []


def test_pre_ready_tracks_draft_ci_and_fix_iterations(client, dev, monitor_db, monkeypatch):
    fb_id = report("in_progress")
    sha1, sha2 = "1" * 40, "2" * 40
    p1 = workflow.Pull(
        number=3201, feedback_id=fb_id, has_feedback_header=True, state="draft",
        login=LOGIN, actor=ACTOR, has_owner_header=True, created_at=NOW.isoformat(),
        head_ref="feat/fix-loop", head_sha=sha1, ci_total=7, ci_passed=5, ci_failed=0, ci_pending=2,
    )
    monkeypatch.setattr(workflow, "github_snapshot", lambda: workflow.PullSnapshot("ok", NOW, True, (p1,)))
    row = read(client, dev, feedback_id=fb_id)["rows"][0]
    assert row["pre_ready"]["summary_key"] == "draft_ci"
    assert row["pre_ready"]["summary_label"] == "Draft · CI 5/7"
    assert row["pre_ready"]["pass_count"] == 1
    assert {s["key"]: s for s in row["pre_ready"]["steps"]}["draft_ci"]["badge"] is None

    # Record a SHA change in workflow_pr_observations -> Fixing · pass 2 with ×2 badge.
    with get_connection() as conn:
        workflow._record_pr_observations(conn, (p1,))
        p2 = workflow.Pull(**{**p1.__dict__, "head_sha": sha2, "ci_passed": 7, "ci_pending": 0})
        workflow._record_pr_observations(conn, (p2,))
        conn.commit()
    monkeypatch.setattr(workflow, "github_snapshot", lambda: workflow.PullSnapshot("ok", NOW, True, (p2,)))
    row2 = read(client, dev, feedback_id=fb_id)["rows"][0]
    assert row2["pre_ready"]["summary_key"] == "fixing"
    assert row2["pre_ready"]["summary_label"] == "Fixing · pass 2"
    assert row2["pre_ready"]["pass_count"] == 2
    assert {s["key"]: s for s in row2["pre_ready"]["steps"]}["draft_ci"]["badge"] == "×2"


def test_open_pull_exposes_priority_labels_and_ci_counts(client, dev, monitor_db, monkeypatch):
    item = report(2810, status="in_progress")
    raw = pull(2810, item, "draft")
    raw["labels"] = [{"name": "actor:grok-bot"}, {"name": "priority:high"}]
    raw["updated_at"] = NOW.isoformat()
    raw["head"] = {"sha": "b" * 40}
    parsed = workflow._parse_pull(raw)
    assert parsed is not None
    assert parsed.labels == ("actor:grok-bot", "priority:high")
    assert workflow.priority_tier(parsed.labels) == "high"
    critical = workflow._parse_pull({**raw, "labels": [{"name": "priority:high"}, {"name": "priority:critical"}]})
    assert workflow.priority_tier(critical.labels) == "critical"
    enriched = workflow.replace(parsed, running_checks=5, queued_checks=2, passed_checks=7, failed_checks=1, total_checks=15)
    monkeypatch.setattr(workflow, "github_snapshot", lambda: workflow.PullSnapshot("ok", NOW, True, (enriched,)))
    row = next(row for row in read(client, dev, feedback_id=item)["rows"] if row["feedback_id"] == item)
    assert row["labels"] == ["actor:grok-bot", "priority:high"]
    assert row["priority_tier"] == "high"
    assert row["pr_updated_at"] == NOW.isoformat()
    assert (row["running_checks"], row["queued_checks"], row["passed_checks"], row["failed_checks"], row["total_checks"]) == (5, 2, 7, 1, 15)


def test_rows_expose_pr_created_and_merged_times_for_agent_log(client, dev, monitor_db, monkeypatch):
    # Feedback #336: the Agent Log shows when the draft PR opened and when it merged.
    item = report(2811, status="fixed")
    raw = pull(2811, item, "merged")
    raw["created_at"] = (NOW - timedelta(hours=2)).isoformat()
    parsed = workflow._parse_pull(raw)
    assert parsed is not None
    assert parsed.merged_at == NOW.isoformat()
    assert workflow._parse_pull(pull(2812, item, "draft")).merged_at is None
    monkeypatch.setattr(workflow, "github_snapshot", lambda: workflow.PullSnapshot("ok", NOW, True, (parsed,)))
    row = next(row for row in read(client, dev, feedback_id=item)["rows"] if row["feedback_id"] == item)
    assert row["pr_created_at"] == (NOW - timedelta(hours=2)).isoformat()
    assert row["pr_merged_at"] == NOW.isoformat()


def test_ci_counts_use_active_run_jobs_without_per_pull_storm(monkeypatch):
    sha = "c" * 40
    raw = pull(2901, 1, "draft")
    raw["head"] = {"sha": sha}
    raw["labels"] = [{"name": "priority:critical"}]
    calls = []

    def handler(request):
        calls.append(request.url.path)
        assert "authorization" not in request.headers
        if request.url.path == f"/repos/{REPO}/pulls":
            return httpx.Response(200, json=[raw])
        if request.url.path == f"/repos/{REPO}/actions/runs":
            return httpx.Response(200, json={"workflow_runs": [{
                "id": 77, "workflow_id": 1, "head_sha": sha, "status": "in_progress",
                "conclusion": None, "created_at": NOW.isoformat(),
            }, {
                "id": 78, "workflow_id": 2, "head_sha": sha, "status": "completed",
                "conclusion": "success", "created_at": NOW.isoformat(),
            }]})
        if request.url.path == f"/repos/{REPO}/actions/runs/77/jobs":
            return httpx.Response(200, json={"jobs": [
                {"status": "in_progress", "conclusion": None},
                {"status": "in_progress", "conclusion": None},
                {"status": "queued", "conclusion": None},
                {"status": "completed", "conclusion": "success"},
                {"status": "completed", "conclusion": "failure"},
            ]})
        if request.url.path == f"/repos/{REPO}/commits/{sha}/check-runs":
            return httpx.Response(200, json={"check_runs": [
                {"status": "completed", "conclusion": "success"},
                {"status": "in_progress", "conclusion": None},
            ]})
        raise AssertionError(request.url.path)

    mock_github(monkeypatch, handler)
    fetched = workflow._fetch_pulls()
    found = fetched.pulls[0]
    assert (found.ci_total, found.ci_passed, found.ci_pending) == (2, 1, 1)
    assert found.priority_tier if hasattr(found, "priority_tier") else workflow.priority_tier(found.labels) == "critical"
    assert workflow.priority_tier(found.labels) == "critical"
    assert found.running_checks == 2
    assert found.queued_checks == 1
    assert found.passed_checks == 2  # one job success plus one completed successful workflow
    assert found.failed_checks == 1
    assert found.total_checks == 6
    assert calls.count(f"/repos/{REPO}/actions/runs") == 1
    assert sum(path.endswith("/jobs") for path in calls) == 1


def test_template_body_fills_headers_in_any_position():
    template = (Path(__file__).parents[2] / ".github" / "PULL_REQUEST_TEMPLATE.md").read_text()
    owner = "Lifecycle-Owner: <github_login> (<actor>)"
    filled_owner = f"Lifecycle-Owner: {LOGIN} ({ACTOR})"
    known = {"Feedback: #<id>", "Feedback: `#<id>`", owner, "Rules: <sha>"}
    rest = "".join(line for line in template.splitlines(keepends=True) if line.rstrip("\r\n") not in known)
    for placeholder, filled in (("Feedback: #<id>", "Feedback: #42"),
                                ("Feedback: `#<id>`", "Feedback: `#42`")):
        for with_rules in (False, True):
            headers = [placeholder, owner] + (["Rules: <sha>"] if with_rules else [])
            expected = [filled, filled_owner] + (["Rules: " + "a" * 40] if with_rules else [])
            for prefix, suffix in (("", "\n\n" + rest), ("## Intro\n\n", "\n\n" + rest), ("## Intro\n\n", "")):
                fake = prefix + "\n".join(headers) + suffix
                want = prefix + "\n".join(expected) + suffix
                body = template_body(42, template=fake)
                assert body == want
                parsed = workflow._parse_pull(pull(2504, 42, body=body))
                assert (parsed.feedback_id, parsed.actor) == (42, ACTOR)
    for invalid in (rest, "Feedback: #<id>\nFeedback: #<id>\n" + owner + "\n"):
        with pytest.raises(AssertionError):
            template_body(42, template=invalid)
