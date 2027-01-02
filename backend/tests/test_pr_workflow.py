"""Exercise the authenticated queue against PostgreSQL, with controlled live PR observations."""
from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta
from threading import Barrier

import pytest

from app import agent_management, agent_work, db, pr_lifecycle as jobs, pr_workflow as flow
from app.mcp_oauth import Identity, READ, WRITE
from tools.feedback import FeedbackClose, apply_close
from test_pr_lifecycle import args, proof, report, clock, claim_db, HEAD, OTHER_HEAD, LOGIN  # noqa: F401

AUTHOR = Identity("builder", "891", frozenset({READ, WRITE}))
OTHER = Identity("other", "892", AUTHOR.scopes)
OWNER = Identity(LOGIN, "101", AUTHOR.scopes)
PR = 43202


def register_builder(identity=AUTHOR, actor="chatgpt", environment="local", docker=True):
    return agent_work.dispatch("register_agent", dict(actor=actor, environment=environment,
                               repo_access=True, workspace_write=True, docker_access=docker), identity)["agent"]


@pytest.fixture
def builders(claim_db):
    with db.get_connection() as conn:
        conn.execute("TRUNCATE agent_work_events, agent_work_requests, agent_work_agents, agent_management_config")
        for person, role in [(AUTHOR, "contributor"), (OWNER, "owner")]:
            conn.execute("""INSERT INTO approved_contributors
                (github_login,github_login_lower,role,status,added_by) VALUES (%s,%s,%s,'active','workflow433')
                ON CONFLICT (github_login_lower) DO NOTHING""", (person.login, person.login, role))
    register_builder()
    register_builder(OWNER, "astra")
    register_builder(OWNER)
    yield
    with db.get_connection() as conn:
        conn.execute("TRUNCATE agent_work_events, agent_work_requests, agent_work_agents, agent_management_config")
        conn.execute("DELETE FROM approved_contributors WHERE added_by='workflow433'")


@pytest.fixture
def live(builders, clock, monkeypatch):
    with db.get_connection() as conn:
        conn.execute("TRUNCATE pr_workflow, dev_lifecycle_log, pr_workflow_hints")
        conn.execute("UPDATE agent_management_ci SET review_policy='shadow_only', paused=false")
        monkeypatch.setattr(flow, "is_mcp_owner", lambda who, **kw: who == OWNER)
        monkeypatch.setattr(jobs, "is_mcp_owner", flow.is_mcp_owner)
    value = dict(pr_number=PR, feedback_id=report(PR, login=AUTHOR.login), head_sha=HEAD,
                 owner_login=AUTHOR.login, author_login=AUTHOR.login, owner_actor="chatgpt",
                 mergeable=True, state="draft", can_push=True, main_green=True, approvals=True,
                 ci="green", verdict=None, merge_sha=None, review_policy="shadow_only")
    monkeypatch.setattr(flow, "_observe", lambda *args: value.copy())
    return value


def state():
    with db.get_connection() as conn:
        return flow._get(conn, PR)


def claim(live, kind, who=AUTHOR, run="first", **kwargs):
    params = args(PR, live["feedback_id"], invocation=run, job_type=kind,
                  head=live["merge_sha"] or live["head_sha"]) | kwargs
    result = flow.dispatch("claim_pr_job", params, who)
    return proof(params, result) if result["acquired"] else result["reason"]


def sync(who=OWNER):
    return flow.dispatch("sync_pr_workflow", dict(pr_number=PR, actor="chatgpt"), who)["workflow"]


def finish(current, who=AUTHOR, **kwargs):
    return flow.dispatch("complete_pr_job", current | kwargs, who)


def action(current, name, who=AUTHOR, *, done=False):
    if done:
        return flow.dispatch("finish_pr_action", dict(current, action=name, verified=True), who)
    return flow.dispatch("begin_pr_action", dict(current, action=name), who)


def log():
    return flow.dispatch("list_dev_lifecycle_log", dict(pr_number=PR, actor="chatgpt"), OWNER)["events"]


def test_first_repair_claim_is_exclusive_across_maintainer_actors(live, clock, monkeypatch):
    # GitHub still shows a conflicting Draft. Nobody has claimed its repair.
    live["mergeable"] = False
    assert live["state"] == "draft" and sync()["state"] == "change_requested"
    original = state()
    assert original["generation"] is original["lease_expires_at"] is None
    with db.get_connection() as conn:
        assert not jobs._get(conn, PR, jobs.READY)

    # Sharing the GitHub login does not give a contributor another actor's work.
    with pytest.raises(jobs.LifecycleError, match="Contributor"):
        claim(live, jobs.READY, AUTHOR, actor="grok-bot")
    monkeypatch.setattr(flow, "is_mcp_owner", lambda who, **kw: who in (AUTHOR, OWNER))
    monkeypatch.setattr(jobs, "is_mcp_owner", flow.is_mcp_owner)
    live["can_push"] = False
    with pytest.raises(jobs.LifecycleError, match="branch access"):
        claim(live, jobs.READY, AUTHOR, actor="claude")
    assert state() == original
    with db.get_connection() as conn:
        assert jobs._feedback(conn, live["feedback_id"], AUTHOR.login, "chatgpt") == "in_progress"
        assert not jobs._get(conn, PR, jobs.READY)

    # Both contenders read the same unclaimed revision before either can commit.
    live["can_push"] = True
    clock[0] += timedelta(seconds=1)
    barrier = Barrier(2)

    def observe(number, stage, login):
        assert (number, stage, login) == (PR, "change", AUTHOR.login)
        barrier.wait(timeout=5)
        return live.copy()

    workers = {"grok-bot": "local-primary", "claude": "cloud-standby"}

    def compete(actor):
        return claim(live, jobs.READY, AUTHOR, actor=actor, worker_id=workers[actor], run=f"repair-{actor}")

    with monkeypatch.context() as patch, ThreadPoolExecutor(max_workers=2) as pool:
        patch.setattr(flow, "_observe", observe)
        results = list(pool.map(compete, workers))
    winner, = [r for r in results if isinstance(r, dict)]
    denial, = [r for r in results if isinstance(r, str)]
    assert denial in ("busy", "workflow_changed")
    actor = winner["actor"]
    current = state()
    assert current["state"] == "change_in_progress"
    assert (current["owner_login"], current["owner_actor"]) == (AUTHOR.login, "chatgpt")
    assert current["fixer_login"] == current["github_login"] == AUTHOR.login
    assert current["fixer_actor"] == current["actor"] == actor
    assert current["worker_id"] == winner["worker_id"] == workers[actor]
    assert current["generation"] == winner["generation"] == 1
    assert current["lease_expires_at"] == clock[0] + timedelta(minutes=5)
    with db.get_connection() as conn:
        assert jobs._feedback(conn, live["feedback_id"], AUTHOR.login, actor) == "in_progress"
        active, = conn.execute("""
            SELECT * FROM pr_lifecycle_jobs WHERE pr_number=%s AND lease_expires_at>%s
        """, (PR, clock[0])).fetchall()
        assert active["job_type"] == jobs.READY and active["lease_expires_at"] == current["lease_expires_at"]
        assert all(active[k] == winner[k] for k in ("worker_id", "actor", "generation", "invocation_id", "head_sha"))
    events = log()
    assert [e["actor"] for e in events if e["action"] == "fixer_changed"] == [actor]
    assert [e["actor"] for e in events if e["action"] in ("claimed", "takeover")] == [actor]


def test_concurrent_renew_expire_and_handoff_preserves_attempts(live, clock):
    barrier = Barrier(2)

    def compete(run):
        barrier.wait()
        return claim(live, jobs.DRAFT, run=run)
    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(compete, ["one", "two"]))
    first, = [entry for entry in results if isinstance(entry, dict)]
    assert state()["state"] == "draft_in_progress"
    clock[0] += timedelta(minutes=2)
    flow.dispatch("renew_pr_claim", first, AUTHOR)
    clock[0] += timedelta(minutes=5)
    assert claim(live, jobs.DRAFT, OWNER) == "cooldown"
    flow.hint("pull_request", {"repository": {"full_name": jobs.REPOSITORY}, "pull_request": {"number": PR}})
    clock[0] += timedelta(seconds=179)
    assert claim(live, jobs.DRAFT, OWNER) == "cooldown"
    clock[0] += timedelta(seconds=1)
    with pytest.raises(jobs.LifecycleError):
        claim(live, jobs.DRAFT, OTHER)
    live["can_push"] = False
    with pytest.raises(jobs.LifecycleError):
        claim(live, jobs.DRAFT, OWNER)
    live["can_push"] = True
    second = claim(live, jobs.DRAFT, OWNER, actor="astra")
    assert second["generation"] > first["generation"]
    assert state()["fixer_login"] == LOGIN
    with db.get_connection() as conn:
        assert jobs._feedback(conn, live["feedback_id"], LOGIN, "astra") == "in_progress"
    with pytest.raises(jobs.LifecycleError):
        flow.dispatch("renew_pr_claim", first, AUTHOR)
    events = log()
    assert events[0]["performer_role"] == "maintainer"
    dropped, = [e for e in events if e["outcome"] == "dropped"]
    assert dropped["performer_role"] == "contributor" and dropped["duration_seconds"] == 420
    assert dropped["finished_at"] is None and dropped["expired_at"]
    assert "invocation_id" not in str(events)


def test_handoff_through_independent_merge_and_validation(live, clock):
    current = claim(live, jobs.DRAFT)
    live["head_sha"] = OTHER_HEAD
    with pytest.raises(jobs.LifecycleError):
        action(current, "mark_ready")
    current = claim(live, jobs.DRAFT)
    action(current, "mark_ready")
    live["state"] = "ready"
    action(current, "mark_ready", done=True)
    finish(current)
    assert state()["state"] == "review_requested"
    with pytest.raises(jobs.LifecycleError):
        claim(live, jobs.REVIEW)
    review = claim(live, jobs.REVIEW, OWNER)
    with pytest.raises(jobs.LifecycleError):
        finish(review, OWNER, outcome="approved")
    live["verdict"] = "approved"
    finish(review, OWNER, outcome="approved")
    assert state()["state"] == "merge_requested"
    live["main_green"] = False
    assert claim(live, jobs.MERGE, OWNER) == "merge_prerequisites"
    clock[0] += timedelta(minutes=3)
    live["main_green"] = True
    merge = claim(live, jobs.MERGE, OWNER)
    action(merge, "merge", OWNER)
    live.update(state="merged", merge_sha="c"*40)
    action(merge, "merge", OWNER, done=True)
    finish(merge, OWNER)
    assert state()["state"] == "validation_requested"
    validate = claim(live, jobs.POST_MERGE)
    assert validate["head_sha"] == "c"*40
    for operation, status in [("mark_fixed", "fixed"), ("close_feedback", "closed")]:
        action(validate, operation)
        apply_close(live["feedback_id"], FeedbackClose(status=status, pr_details=f"PR #{PR}"),
                    f"{AUTHOR.login} (GitHub)")
        action(validate, operation, done=True)
    finish(validate)
    assert state()["state"] == "closed"
    assert [e["stage"] for e in log() if e["outcome"] == "completed"] == ["validation","merge","review","draft"]


def _maintained_by_author(monkeypatch):
    monkeypatch.setattr(flow, "is_mcp_owner", lambda who, **kw: who in (AUTHOR, OWNER))
    monkeypatch.setattr(jobs, "is_mcp_owner", flow.is_mcp_owner)


def test_maintainer_merges_own_pr_only_after_independent_review_and_green_main(live, clock, monkeypatch):
    _maintained_by_author(monkeypatch)
    live.update(state="ready")
    with pytest.raises(jobs.LifecycleError, match="independent maintainer"):
        claim(live, jobs.REVIEW)
    assert claim(live, jobs.MERGE) == "review_requested"
    review = claim(live, jobs.REVIEW, OWNER)
    live["verdict"] = "approved"
    finish(review, OWNER, outcome="approved")

    live["main_green"] = False
    assert claim(live, jobs.MERGE) == "merge_prerequisites"
    clock[0] += timedelta(minutes=3)
    live["main_green"] = True
    merge = claim(live, jobs.MERGE)
    live["main_green"] = False
    with pytest.raises(jobs.LifecycleError, match="green main"):
        action(merge, "merge")
    live.update(main_green=True, ci="failed")
    with pytest.raises(jobs.LifecycleError, match="green"):
        action(merge, "merge")
    live["ci"] = "green"
    for unsafe in (None, False):  # unknown or conflicting
        live["mergeable"] = unsafe
        with pytest.raises(jobs.LifecycleError, match="mergeable"):
            action(merge, "merge")
    live["mergeable"] = True
    action(merge, "merge")
    live.update(state="merged", merge_sha="c"*40)
    action(merge, "merge", done=True)
    finish(merge)
    assert state()["state"] == "validation_requested"


def test_contributor_cannot_merge_own_or_other_pr(live):
    live.update(state="ready")
    review = claim(live, jobs.REVIEW, OWNER)
    live["verdict"] = "approved"
    finish(review, OWNER, outcome="approved")
    for who, reason in ((AUTHOR, "Only maintainers may merge"), (OTHER, "Contributor access")):
        with pytest.raises(jobs.LifecycleError, match=reason):
            claim(live, jobs.MERGE, who)
    assert state()["state"] == "merge_requested"


def test_pending_wakeup_and_failed_ci_goes_to_own_build(live, clock):
    live.update(state="ready", ci="pending")
    assert claim(live, jobs.REVIEW, OWNER) == "prerequisites"
    row = state()
    assert row["next_check_at"] - row["last_checked_at"] == timedelta(minutes=3)
    live["ci"] = "failed"
    flow.hint("workflow_run", dict(repository={"full_name": jobs.REPOSITORY},
                                   workflow_run={"pull_requests": [{"number": PR}]}))
    assert sync()["state"] == "change_requested"
    live["state"] = "draft"
    flow.hint("pull_request", dict(repository={"full_name": jobs.REPOSITORY}, pull_request={"number":PR}))
    sync()
    assert not flow.dispatch("list_pr_workflow", {"actor":"chatgpt","stage":"change"}, OTHER)["jobs"]
    with pytest.raises(jobs.LifecycleError):
        claim(live, jobs.READY, OTHER)
    assert claim(live, jobs.READY)["generation"] == 1


def test_new_commit_invalidates_verdict(live):
    live.update(state="ready", verdict="approved")
    review = claim(live, jobs.REVIEW, OWNER)
    finish(review, OWNER, outcome="approved")
    live.update(head_sha=OTHER_HEAD, verdict=None)
    assert claim(live, jobs.MERGE, OWNER) == "review_requested"
    assert state()["head_sha"] == OTHER_HEAD


def test_interrupted_ready_requires_observation_and_new_generation(live, clock):
    current = claim(live, jobs.DRAFT)
    action(current, "mark_ready")
    live["state"] = "ready"
    clock[0] += timedelta(minutes=8)
    register_builder(docker=False)
    new = claim(live, jobs.DRAFT, run="recovery")
    with pytest.raises(jobs.LifecycleError):
        action(current, "mark_ready", done=True)
    with pytest.raises(jobs.LifecycleError):
        action(new, "mark_ready")
    action(new, "mark_ready", done=True)
    finish(new)
    assert state()["state"] == "review_requested"


@pytest.mark.parametrize("same_account", [False, True])
def test_maintainer_validation_preserves_fixer_and_fences_writes(live, clock, monkeypatch, same_account):
    from app import feedback_mcp as mcp

    validator = AUTHOR if same_account else OWNER
    if same_account:
        monkeypatch.setattr(flow, "is_mcp_owner", lambda who, **kw: who in (AUTHOR, OWNER))
        monkeypatch.setattr(jobs, "is_mcp_owner", flow.is_mcp_owner)
    live.update(state="merged", merge_sha="d"*40)
    with pytest.raises(jobs.LifecycleError, match="Contributor"):
        claim(live, jobs.POST_MERGE, OTHER)
    with pytest.raises(jobs.LifecycleError, match="merge commit"):
        claim(live, jobs.POST_MERGE, validator, actor="claude", head_sha=HEAD)
    current = claim(live, jobs.POST_MERGE, validator, actor="claude")
    assert claim(live, jobs.POST_MERGE, AUTHOR, run="rival") == "busy"
    assert state()["fixer_actor"] == "chatgpt"
    assert state()["github_login"] == validator.login
    read = dict(actor="claude", pr_number=PR, job_type=jobs.POST_MERGE)
    assert flow.dispatch("get_pr_job", read, validator)["job"]["executor_actor"] == "claude"
    listed = flow.dispatch("list_pr_jobs", {"actor": "claude"}, validator)["jobs"]
    assert [j["pr_number"] for j in listed] == [PR]
    flow.dispatch("renew_pr_claim", current, validator)
    for operation, status in [("mark_fixed", "fixed"), ("close_feedback", "closed")]:
        updates = dict(id=live["feedback_id"], status=status, pr_details=f"PR #{PR}",
                       validator_actor="claude", claim_id=current["generation"])
        with pytest.raises(mcp.ToolError):
            mcp._call("close_feedback", updates, validator)
        action(current, operation, validator)
        for wrong in (dict(validator_actor="chatgpt"), dict(claim_id=99),
                      dict(fixer_actor="claude"), dict(pr_details="PR #777")):
            with pytest.raises(mcp.ToolError):
                mcp._call("close_feedback", updates | wrong, validator)
        with pytest.raises(mcp.ToolError):
            mcp._call("close_feedback", updates, OTHER)
        saved = mcp._call("close_feedback", updates, validator)
        assert saved["status"] == status and saved["fixer_actor"] == "chatgpt"
        assert saved["fixer"] == f"{AUTHOR.login} (GitHub)"
        action(current, operation, validator, done=True)
    finish(current, validator)
    assert state()["state"] == "closed"
    assert any(e["action"] == "completed" and e["actor"] == "claude"
               and e["github_login"] == validator.login and e["performer_role"] == "maintainer"
               for e in log())


def test_maintainer_validation_takeover_respects_cooldown(live, clock):
    live.update(state="merged", merge_sha="e"*40)
    first = claim(live, jobs.POST_MERGE, OWNER, actor="claude")
    clock[0] += timedelta(minutes=5, seconds=1)
    assert isinstance(claim(live, jobs.POST_MERGE, OWNER, run="early"), str)
    clock[0] += timedelta(minutes=3)
    second = claim(live, jobs.POST_MERGE, OWNER, run="next")
    assert second["generation"] > first["generation"]
    with pytest.raises(jobs.LifecycleError):
        flow.dispatch("renew_pr_claim", first, OWNER)
    assert state()["fixer_login"] == AUTHOR.login


def test_validation_race_has_one_executor(live, clock):
    live.update(state="merged", merge_sha="a"*40)
    assert sync()["state"] == "validation_requested"
    barrier = Barrier(2)

    def compete(actor):
        barrier.wait()
        return claim(live, jobs.POST_MERGE, OWNER, run=actor, actor=actor)

    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(compete, ["claude", "grok-bot"]))
    winner, = [result for result in results if isinstance(result, dict)]
    assert state()["actor"] == winner["actor"]
    assert [event["actor"] for event in log() if event["action"] == "claimed"] == [winner["actor"]]


def test_validation_recovery_requires_explicit_retry_and_current_role(live, clock, monkeypatch):
    from app import feedback_mcp as mcp

    live.update(state="merged", merge_sha="d"*40)
    first = claim(live, jobs.POST_MERGE)
    action(first, "mark_fixed")
    clock[0] += timedelta(minutes=9)
    current = claim(live, jobs.POST_MERGE, OWNER, "takeover", actor="claude")
    updates = dict(id=live["feedback_id"], status="fixed", pr_details=f"PR #{PR}",
                   validator_actor="claude", claim_id=current["generation"])
    with pytest.raises(mcp.ToolError):
        mcp._call("close_feedback", updates, OWNER)
    flow.dispatch("retry_pr_action", dict(current, action="mark_fixed", verified_not_applied=True), OWNER)
    with monkeypatch.context() as patch:
        patch.setattr(jobs, "is_mcp_owner", lambda *a, **kw: False)
        with pytest.raises(mcp.ToolError):
            mcp._call("close_feedback", updates, OWNER)
    assert mcp._call("close_feedback", updates, OWNER)["fixer_actor"] == "chatgpt"
    with pytest.raises(mcp.ToolError):
        mcp._call("close_feedback", updates, OWNER)
    action(current, "mark_fixed", OWNER, done=True)


def test_validation_failure_does_not_reopen_merged_pr(live, clock):
    live.update(state="merged", merge_sha="d"*40)
    current = claim(live, jobs.POST_MERGE)
    apply_close(live["feedback_id"], FeedbackClose(status="fixed", pr_details=f"PR #{PR}"),
                f"{AUTHOR.login} (GitHub)")
    finish(current, outcome="retry")
    assert state()["state"] == "validation_requested"
    clock[0] += timedelta(minutes=3)
    current = claim(live, jobs.POST_MERGE, run="resumed")
    finish(current, outcome="validation_failed")
    assert sync()["state"] == "follow_up_required"
    with db.get_connection() as conn:
        assert jobs._feedback_row(conn, live["feedback_id"])["status"] == "fixed"



def discover(stage, who=OWNER):
    return flow.dispatch("list_pr_workflow", {"actor": "chatgpt", "stage": stage}, who)["jobs"]


def test_discovery_retries_overdue_checks_without_delivery_or_cron(live, clock):
    live.update(state="ready", ci="pending")
    sync()
    live.update(ci="failed")
    clock[0] += timedelta(seconds=179)
    assert not discover("review")
    assert state()["reason"] == "prerequisites"
    clock[0] += timedelta(seconds=1)
    assert not discover("review")
    assert state()["state"] == "change_requested"


def test_discovery_scopes_event_reads_to_current_fixer(live, clock):
    sync()
    live.update(state="ready", ci="failed")
    flow.hint("pull_request", {"repository": {"full_name": jobs.REPOSITORY}, "pull_request": {"number": PR}})
    assert not discover("change", OTHER)
    assert state()["state"] == "draft_requested"
    assert [row["pr_number"] for row in discover("change", AUTHOR)] == [PR]


def test_main_push_wakes_merge_without_waiting_for_retry(live, clock):
    live.update(state="ready", verdict="approved")
    finish(claim(live, jobs.REVIEW, OWNER), OWNER, outcome="approved")
    live.update(main_green=False)
    assert sync()["reason"] == "merge_prerequisites"
    assert log()[0]["details"] == "Main CI has not been verified."
    live.update(main_green=True)
    clock[0] += timedelta(seconds=1)
    assert not discover("merge")
    flow.hint("push", {"repository": {"full_name": jobs.REPOSITORY}, "ref": "refs/heads/main"})
    assert [row["pr_number"] for row in discover("merge")] == [PR]


def test_failed_read_preserves_hint_until_retry(live, clock, monkeypatch):
    live.update(state="ready", ci="pending")
    sync()
    clock[0] += timedelta(minutes=3)
    reads = []

    def observe(*args):
        reads.append(args)
        if len(reads) == 1:
            raise jobs.LifecycleError("unavailable")
        return dict(live, ci="green")

    monkeypatch.setattr(flow, "_observe", observe)
    assert not discover("review")
    assert not discover("review")
    assert len(reads) == 1
    assert log()[0]["details"] == "unavailable"
    clock[0] += timedelta(minutes=3)
    assert [row["pr_number"] for row in discover("review")] == [PR]
    assert len(reads) == 2


def test_daily_fallback_prefers_recent_missing_pr_in_large_inventory(live):
    from app.dev_git_workflow import Pull, PullSnapshot

    inventory = PullSnapshot("ok", None, True, tuple(
        Pull(n, live["feedback_id"], True, "merged" if n != PR else "draft", AUTHOR.login, "chatgpt")
        for n in range(PR - 6, PR + 7)))
    assert flow.reconcile_due(inventory, limit=1)["checked"] == 1
    with db.get_connection() as conn:
        assert not conn.execute("SELECT 1 FROM pr_workflow_hints").fetchone()
    assert state()["state"] == "draft_requested"


def test_daily_fallback_recovers_missed_ready_transition(live, clock):
    from app.dev_git_workflow import PullSnapshot

    assert sync()["state"] == "draft_requested"
    live.update(state="ready")
    clock[0] += timedelta(days=1)
    assert flow.reconcile_due(PullSnapshot("unavailable", None, False, ()))["checked"] == 1
    assert state()["state"] == "review_requested"


def test_new_event_during_discovery_survives_old_read(live, clock, monkeypatch):
    live.update(state="ready", ci="pending")
    sync()
    clock[0] += timedelta(minutes=3)
    reads = []

    def observe(*args):
        reads.append(args)
        if len(reads) == 1:
            clock[0] += timedelta(seconds=1)
            flow.hint("pull_request", {"repository": {"full_name": jobs.REPOSITORY}, "pull_request": {"number": PR}})
            return live.copy()
        return dict(live, ci="green")

    monkeypatch.setattr(flow, "_observe", observe)
    assert not discover("review")
    assert [row["pr_number"] for row in discover("review")] == [PR]
    assert len(reads) == 2


def test_cron_discovery_signature_and_webhook_recovery(live, monkeypatch):
    from fastapi.testclient import TestClient
    from app.main import app
    from app import dev_git_workflow as monitor
    import json
    import hmac

    inventory = monitor.PullSnapshot("ok", None, True, (
        monitor.Pull(PR, live["feedback_id"], True, "draft", AUTHOR.login, "chatgpt"),))
    monkeypatch.setattr(monitor, "github_snapshot", lambda: inventory)
    monkeypatch.setenv("CRON_SECRET", "test-only")
    monkeypatch.setenv("GIT_WORKFLOW_WEBHOOK_SECRET", "test-only")
    path = "/api/internal/reconcile-pr-workflow"
    headers = {"Authorization": "Bearer test-only"}
    with TestClient(app) as client:
        assert client.get(path).status_code == 401
        assert client.get(path, headers=headers).json()["checked"] == 1
        assert state()["state"] == "draft_requested"
        live.update(state="ready", ci="pending")
        sync()
        payload = json.dumps({"repository":{"full_name":jobs.REPOSITORY},
                              "workflow_run":{"pull_requests":[{"number":PR}]}}).encode()
        endpoint = "/api/github/workflow-webhook"
        event = {"x-github-event":"workflow_run"}
        assert client.post(endpoint, content=payload, headers=event).status_code == 403
        assert state()["next_check_at"] > state()["last_checked_at"]
        event["x-hub-signature-256"] = "sha256=" + hmac.digest(b"test-only", payload, "sha256").hex()
        assert client.post(endpoint, content=payload, headers=event).status_code == 204
        live.update(ci="green")
        assert [row["pr_number"] for row in discover("review")] == [PR]
        assert state()["reason"] is None
        assert client.get(path, headers=headers).json()["checked"] == 0


def test_in_progress_review_is_fenced_on_new_head(live):
    live.update(state="ready")
    reviewing = claim(live, jobs.REVIEW, OWNER)
    live["head_sha"] = OTHER_HEAD
    assert sync()["state"] == "review_requested"
    with pytest.raises(jobs.LifecycleError):
        finish(reviewing, OWNER, outcome="approved")
    again = claim(live, jobs.REVIEW, OWNER, run="next")
    assert again["generation"] > reviewing["generation"]



def test_maintainer_repair_becomes_fixer_and_cannot_review_own_work(live):
    live.update(state="ready", mergeable=False)
    assert sync()["state"] == "change_requested"
    live.update(state="draft", mergeable=True)
    flow.hint("pull_request", dict(repository={"full_name": jobs.REPOSITORY}, pull_request={"number":PR}))
    current = claim(live, jobs.READY, OWNER, actor="astra")
    assert state()["fixer_actor"] == "astra"
    assert state()["owner_login"] == AUTHOR.login
    action(current, "mark_ready", OWNER)
    live["state"] = "ready"
    action(current, "mark_ready", OWNER, done=True)
    finish(current, OWNER)
    with pytest.raises(jobs.LifecycleError, match="independent"):
        claim(live, jobs.REVIEW, OWNER)


def test_interrupted_merge_recovers_without_second_write(live, clock):
    live.update(state="ready", verdict="approved")
    finish(claim(live, jobs.REVIEW, OWNER), OWNER, outcome="approved")
    merge = claim(live, jobs.MERGE, OWNER)
    action(merge, "merge", OWNER)
    live.update(state="merged", merge_sha="e"*40)
    clock[0] += timedelta(minutes=8)
    assert sync()["state"] == "merge_requested"
    new = claim(live, jobs.MERGE, OWNER, run="recovery", head_sha=HEAD)
    with pytest.raises(jobs.LifecycleError):
        action(merge, "merge", OWNER, done=True)
    action(new, "merge", OWNER, done=True)
    finish(new, OWNER)
    assert state()["head_sha"] == live["merge_sha"]
    assert state()["state"] == "validation_requested"


@pytest.mark.parametrize("new_head", [False, True])
def test_ready_change_claim_converts_before_fix_and_requests_review(live, new_head):
    live.update(state="ready", ci="failed")
    assert sync()["state"] == "change_requested"
    current = claim(live, jobs.READY)
    assert state()["state"] == "change_in_progress"
    with pytest.raises(jobs.LifecycleError):
        action(current, "mark_ready")
    action(current, "convert_to_draft")
    with pytest.raises(jobs.LifecycleError):
        action(current, "convert_to_draft", done=True)
    live.update(state="draft")
    action(current, "convert_to_draft", done=True)
    if new_head:
        live.update(head_sha=OTHER_HEAD)
        current = claim(live, jobs.READY)
    action(current, "mark_ready")
    live.update(state="ready", ci="pending")
    action(current, "mark_ready", done=True)
    finish(current)
    assert state()["state"] == "review_requested"
    assert state()["head_sha"] == live["head_sha"]
    assert sync()["state"] == "review_requested"


def test_draft_checks_docker_in_exact_worker_environment(live):
    register_builder(docker=False)
    register_builder(environment="cloud")
    with pytest.raises(jobs.LifecycleError, match="Docker"):
        claim(live, jobs.DRAFT)
    assert state() is None
    current = claim(live, jobs.DRAFT, worker_id="cloud-standby")
    assert state()["worker_id"] == "cloud-standby"
    register_builder(environment="cloud", docker=False)
    with pytest.raises(jobs.LifecycleError, match="Docker"):
        flow.dispatch("renew_pr_claim", current, AUTHOR)
    with pytest.raises(jobs.LifecycleError, match="Docker"):
        action(current, "mark_ready")
    flow.dispatch("release_pr_claim", current, AUTHOR)
    register_builder()
    assert claim(live, jobs.DRAFT, run="restored")["generation"] > current["generation"]


def test_draft_revalidates_registration_after_live_lookup(live, monkeypatch):
    def lose_docker(*args):
        register_builder(docker=False)
        return live.copy()

    monkeypatch.setattr(flow, "_observe", lose_docker)
    with pytest.raises(jobs.LifecycleError, match="Docker"):
        claim(live, jobs.DRAFT)
    assert state() is None


def test_draft_rejects_inactive_or_disabled_build_role(live):
    with db.get_connection() as conn:
        conn.execute("UPDATE agent_work_agents SET last_active_at=now()-interval '4 minutes'")
    with pytest.raises(jobs.LifecycleError, match="presence"):
        claim(live, jobs.DRAFT)
    agent = register_builder()
    agent_management.update_agent(agent["agent_id"], roles=["fix"], enabled=True, concurrency_limit=1,
                                  revision=0, admin_user_id="123")
    with pytest.raises(jobs.LifecycleError, match="qualified build"):
        claim(live, jobs.DRAFT)
    with pytest.raises(jobs.LifecycleError, match="authenticated PR workflow"):
        jobs.dispatch("claim_pr_job", args(PR, live["feedback_id"], job_type=jobs.DRAFT), AUTHOR.login, identity=AUTHOR)
    assert state() is None


def test_first_repair_claim_cannot_take_untracked_fresh_draft(live):
    assert state() is None
    assert claim(live, jobs.READY, OWNER, actor="grok-bot") == "draft_requested"
    assert state() is None
    with db.get_connection() as conn:
        assert not jobs._get(conn, PR, jobs.READY)
        assert jobs._feedback(conn, live["feedback_id"], AUTHOR.login, "chatgpt") == "in_progress"
    assert sync()["state"] == "draft_requested"
    assert claim(live, jobs.READY, OWNER, actor="claude") == "draft_requested"
    register_builder(OWNER, "claude")
    with pytest.raises(jobs.LifecycleError, match="abandoned work"):
        claim(live, jobs.DRAFT, OWNER, actor="claude")
    assert claim(live, jobs.DRAFT)["generation"] == 1


@pytest.mark.parametrize("kind", [jobs.DRAFT, jobs.READY])
def test_merged_ready_recovery_only_after_expiry_and_same_head(live, clock, kind):
    if kind == jobs.READY:
        live.update(mergeable=False)
        sync()
    current = claim(live, kind)
    action(current, "mark_ready")
    live.update(state="merged", merge_sha=OTHER_HEAD)
    assert sync()["state"] == flow.STAGES[kind] + "_in_progress"
    clock[0] += timedelta(minutes=6)
    assert sync()["reason"] == "cooldown"
    clock[0] += timedelta(minutes=3)
    live["head_sha"] = "c" * 40
    assert sync()["state"] == flow.STAGES[kind] + "_requested"
    live["head_sha"] = HEAD
    assert sync()["state"] == "validation_requested"
    assert state()["head_sha"] == OTHER_HEAD
    with db.get_connection() as conn:
        job = jobs._get(conn, PR, kind)
        assert job["completed_at"] and not job["active_action"] and not job["last_verified_action"]
    assert [e["action"] for e in log()].count("ready_superseded_by_merge") == 1
    with pytest.raises(jobs.LifecycleError):
        finish(current)


def test_missed_push_rechecks_convert_to_draft_after_retry(live, clock):
    live.update(state="ready", mergeable=False)
    assert sync()["reason"] == "convert_to_draft"
    live.update(head_sha=OTHER_HEAD, mergeable=True)
    assert not discover("review")
    clock[0] += flow.RETRY
    assert [job["head_sha"] for job in discover("review")] == [OTHER_HEAD]


def test_dashboard_reports_current_blocker_and_clears_after_success(live, clock):
    from app.dev_git_workflow import dashboard

    live.update(state="ready", ci="pending", ci_blocker="Missing current-head PR owner labels check.")
    assert sync()["reason"] == "prerequisites"
    def blocker():
        return next(r for r in dashboard("review_requested", 50, 0)["rows"] if r["pr_number"] == PR)["blocker"]
    assert blocker() == live["ci_blocker"] == log()[0]["details"]
    clock[0] += flow.RETRY
    live["mergeable"] = None
    sync()
    assert "mergeability" in blocker()
    clock[0] += flow.RETRY
    live.update(mergeable=True, ci="green")
    sync()
    assert blocker() is None


def test_reconcile_after_verified_feedback_closure(live, clock):
    live.update(state="merged", merge_sha=OTHER_HEAD)
    current = claim(live, jobs.POST_MERGE)
    for operation, status in [("mark_fixed", "fixed"), ("close_feedback", "closed")]:
        action(current, operation)
        apply_close(live["feedback_id"], FeedbackClose(status=status, pr_details=f"PR #{PR}"),
                    f"{AUTHOR.login} (GitHub)")
        action(current, operation, done=True)
    assert sync()["state"] == "validation_in_progress"
    clock[0] += timedelta(minutes=9)
    live["merge_sha"] = "c" * 40
    assert sync()["state"] == "validation_requested"
    live["merge_sha"] = OTHER_HEAD
    assert sync()["state"] == "closed"
    assert sync()["state"] == "closed"
    assert [e["action"] for e in log()].count("closure_reconciled") == 1
    with db.get_connection() as conn:
        assert jobs._get(conn, PR, jobs.POST_MERGE)["completed_at"]


def test_same_account_review_through_the_app_needs_role_and_independence(live, clock, monkeypatch):
    from app import agent_management
    account = flow.MERGE_APP_OWNER_LOGIN
    who = Identity(account, "893", AUTHOR.scopes)
    with db.get_connection() as conn:
        conn.execute("UPDATE private_feedback SET fixer=%s WHERE id=%s", (f"{account} (GitHub)", live["feedback_id"]))
    monkeypatch.setattr(flow, "is_mcp_owner", lambda identity, **kw: identity in (who, OWNER))
    monkeypatch.setattr(jobs, "is_mcp_owner", flow.is_mcp_owner)
    live.update(state="ready", owner_login=account, author_login=account)
    roles = {"claude"}
    asked = []

    def require_role(conn, identity, actor, environment, role):
        asked.append((identity, environment, role))
        if actor not in roles:
            raise agent_management.AgentManagementError("no role")

    monkeypatch.setattr(agent_management, "require_role", require_role)
    with pytest.raises(jobs.LifecycleError, match="Review role"):
        claim(live, jobs.REVIEW, who, actor="gemini")
    roles.add("chatgpt")
    with pytest.raises(jobs.LifecycleError, match="own fix"):
        claim(live, jobs.REVIEW, who, actor="chatgpt")

    current = claim(live, jobs.REVIEW, who, actor="claude")
    assert set(asked) == {(who, "local", "review")}
    # The claim alone never approves. GitHub must show the independent verdict.
    with pytest.raises(jobs.LifecycleError, match="GitHub verdict"):
        finish(current, who, outcome="approved")
    # Losing the role while reviewing stops the verdict.
    live["verdict"] = "approved"
    roles.remove("claude")
    with pytest.raises(jobs.LifecycleError, match="Review role"):
        finish(current, who, outcome="approved")
    roles.add("claude")
    finish(current, who, outcome="approved")
    assert state()["state"] == "merge_requested"
    # Once independently approved, a maintainer on the same account may merge (feedback #485).
    assert claim(live, jobs.MERGE, who, actor="claude")["actor"] == "claude"
    assert state()["state"] == "merge_in_progress"


def test_same_account_exception_is_limited_to_the_app_owner(live):
    live["state"] = "ready"
    performer = (AUTHOR.login, "claude", "maintainer")
    assert flow._review_app(live, performer, "review") is None
    account = flow.MERGE_APP_OWNER_LOGIN
    live.update(owner_login=account, author_login=account)
    assert flow._review_app(live, (account, "claude", "maintainer"), "review") == flow.MERGE_APP_LOGIN
    assert flow._review_app(live, (account, "claude", "maintainer"), "merge") is None
    assert flow._review_app(live, (LOGIN, "grok-bot", "maintainer"), "review") is None


def test_review_claim_mcp_reports_presence_and_role_without_leaking_details(live, monkeypatch):
    from datetime import datetime, timezone
    from app import agent_management as management, feedback_mcp as mcp

    account = flow.MERGE_APP_OWNER_LOGIN
    who = Identity(account, "893", AUTHOR.scopes)
    live.update(state="ready", owner_login=account, author_login=account)
    monkeypatch.setattr(flow, "is_mcp_owner", lambda identity, **kw: identity == who)
    params = args(PR, live["feedback_id"], job_type=jobs.REVIEW, actor="claude")
    last = datetime(2026, 12, 31, tzinfo=timezone.utc)
    for failure, code, action in (
        (management.InactiveAgent(last), "AGENT_INACTIVE", "agent_heartbeat"),
        (management.RoleUnavailable("private details"), "REVIEW_ROLE_REQUIRED", "get_agent_management_policy"),
        (management.AgentManagementError("private details"), "REVIEW_ACCESS_REQUIRED", "registration"),
    ):
        def deny(*args):
            raise failure

        monkeypatch.setattr(management, "require_role", deny)
        result = mcp._tool_result("claim_pr_job", params, who, "https://testserver")
        assert result["isError"] and "private details" not in str(result)
        data, text = result["structuredContent"], result["content"][0]["text"]
        assert data["error_code"] == code and code in text
        assert action in data["next_action"] and data["next_action"] in text
        if code == "AGENT_INACTIVE":
            assert data["last_active_at"] == last.isoformat() and last.isoformat() in text
        else:
            assert "last_active_at" not in data
    assert state() is None
    with db.get_connection() as conn:
        assert jobs._get(conn, PR, jobs.REVIEW) is None


def test_review_claim_mcp_retry_uses_existing_deadline(live):
    from app import feedback_mcp as mcp

    live.update(state="ready", ci="pending")
    params = args(PR, live["feedback_id"], job_type=jobs.REVIEW)
    for _ in range(2):
        result = mcp._tool_result("claim_pr_job", params, OWNER, "https://testserver")
        assert not result["isError"], result
        data = result["structuredContent"]
        assert not data["acquired"] and data["reason"] == "prerequisites"
        assert data["error_code"] == "REVIEW_PREREQUISITES"
        assert data["retry_at"] == state()["next_check_at"].isoformat()
        assert data["retry_at"] in result["content"][0]["text"]
        assert data["next_action"] in result["content"][0]["text"]
    assert state()["lease_expires_at"] is None


def test_review_mcp_stale_head_and_competing_claim(live):
    from app import feedback_mcp as mcp

    live.update(state="ready")
    params = args(PR, live["feedback_id"], job_type=jobs.REVIEW, head=OTHER_HEAD)
    stale = mcp._tool_result("claim_pr_job", params, OWNER, "https://testserver")
    assert stale["isError"] and stale["structuredContent"]["error_code"] == "REVIEW_HEAD_CHANGED"
    assert state() is None
    claim(live, jobs.REVIEW, OWNER, run="winner")
    params.update(head_sha=HEAD, invocation_id="second")
    busy = mcp._tool_result("claim_pr_job", params, OWNER, "https://testserver")
    assert not busy["isError"] and not busy["structuredContent"]["acquired"]
    assert busy["structuredContent"]["error_code"] == "REVIEW_BUSY"
    assert "winner" not in str(busy)
    with db.get_connection() as conn:
        assert jobs._get(conn, PR, jobs.REVIEW)["invocation_id"] == "winner"
