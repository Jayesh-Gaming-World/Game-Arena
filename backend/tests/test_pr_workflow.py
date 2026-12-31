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
    new = claim(live, jobs.DRAFT, run="recovery")
    with pytest.raises(jobs.LifecycleError):
        action(current, "mark_ready", done=True)
    with pytest.raises(jobs.LifecycleError):
        action(new, "mark_ready")
    action(new, "mark_ready", done=True)
    finish(new)
    assert state()["state"] == "review_requested"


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
        assert client.get(path, headers=headers).json()["checked"] == 1
        assert state()["reason"] is None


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
