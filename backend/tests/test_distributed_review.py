"""Independent shadow review evidence using isolated PostgreSQL and synthetic GitHub data."""
from concurrent.futures import ThreadPoolExecutor
from threading import Barrier
import copy

import pytest

from app import agent_management, agent_work, db, distributed_review as review, pr_lifecycle
from app.mcp_oauth import Identity, READ, WRITE
from tools.feedback import FeedbackMcpCreate, FeedbackUpdate, apply_triage, create_report

OWNER = Identity("shadow-review-owner", "919001", frozenset((READ, WRITE)))
REVIEWER = Identity("shadow-review-alice", "919002", frozenset((READ, WRITE)))
OTHER = Identity("shadow-review-bob", "919003", frozenset((READ, WRITE)))
CONTRIBUTOR = Identity("shadow-review-outsider", "919004", frozenset((READ, WRITE)))
PEOPLE = (OWNER, REVIEWER, OTHER, CONTRIBUTOR)
HEAD = "a" * 40
NEXT = "b" * 40
ACTOR = dict(actor="chatgpt", environment="local")
PR = 9101


def invoke(identity, name, **args):
    return review.dispatch(name, args, identity)


def configure(identity, agent_id, *, enabled=True, concurrency=2, revision=0):
    return agent_management.update_agent(agent_id, roles=["build", "review"], enabled=enabled,
                                         concurrency_limit=concurrency, revision=revision, admin_user_id="123")


@pytest.fixture
def review_db(disposable_database, monkeypatch):
    db.init_db()
    review.init_distributed_review()
    monkeypatch.setattr(review, "MAX_LOOKUPS_HOUR", 1000)
    monkeypatch.setattr(review, "MAX_LOOKUPS_PER_ACCOUNT_HOUR", 1000)
    with db.get_connection() as connection:
        connection.execute("TRUNCATE pr_workflow, dev_lifecycle_log, pr_workflow_hints, distributed_review_claims, distributed_review_events, distributed_review_github_attempts, distributed_merge_reservations, distributed_merge_events RESTART IDENTITY")
        connection.execute("UPDATE agent_management_ci SET paused=FALSE,max_running=3,revision=0,review_policy='shadow_only',review_policy_activated_at=NULL WHERE singleton")
        connection.execute("TRUNCATE agent_work_events, agent_work_requests, agent_work_agents RESTART IDENTITY")
        connection.execute("DELETE FROM agent_management_config WHERE github_user_id = ANY(%s)", ([p.user_id for p in PEOPLE],))
        connection.execute("DELETE FROM approved_contributors WHERE github_login_lower = ANY(%s)", ([p.login for p in PEOPLE],))
        connection.execute("DELETE FROM pr_lifecycle_jobs WHERE pr_number IN (9101, 9102)")
        connection.execute("DELETE FROM pr_repair_provenance WHERE pr_number IN (9101, 9102)")
        for user in PEOPLE:
            connection.execute("""
                INSERT INTO approved_contributors(github_login, github_login_lower, role, status, added_by)
                VALUES (%s, %s, %s, 'active', 'test')
            """, (user.login, user.login, "contributor" if user is CONTRIBUTOR else "owner"))
    ids = {}
    for user in PEOPLE:
        agent = agent_work.dispatch("register_agent", {**ACTOR, "repo_access": True,
            "workspace_write": True, "docker_access": True}, user)["agent"]
        ids[user.login] = agent["agent_id"]
        if user is not CONTRIBUTOR:
            configure(user, agent["agent_id"])
    feedback = create_report(FeedbackMcpCreate(message="Review evidence regression fixture", reporter_actor=ACTOR["actor"]), OWNER.login)
    apply_triage(feedback.id, FeedbackUpdate(status="in_progress", fixer_actor=ACTOR["actor"]), f"{OWNER.login} (GitHub)")
    raw = make_pr(PR, feedback.id)
    raws = {PR: raw, PR + 1: make_pr(PR + 1, feedback.id)}
    monkeypatch.setattr(review, "_fetch_pr", lambda number: copy.deepcopy(raws[number]))
    monkeypatch.setattr(review, "_verified_ci", lambda binding: 10001 if binding["head_sha"] == HEAD else 10002)
    monkeypatch.setattr(review, "_verified_main_green", lambda: 20001)
    monkeypatch.setattr(review, "_fetch_pr_files", lambda number: [{"filename": "client/src/app.ts"}])
    monkeypatch.setattr(review, "_fetch_pr_reviews", lambda number: [])
    try:
        yield raws, ids
    finally:
        with db.get_connection() as connection:
            connection.execute("TRUNCATE pr_workflow, dev_lifecycle_log, pr_workflow_hints, distributed_review_claims, distributed_review_events, distributed_review_github_attempts, distributed_merge_reservations, distributed_merge_events RESTART IDENTITY")
            connection.execute("UPDATE agent_management_ci SET paused=FALSE,max_running=3,revision=0,review_policy='shadow_only',review_policy_activated_at=NULL WHERE singleton")
            connection.execute("TRUNCATE agent_work_events, agent_work_requests, agent_work_agents RESTART IDENTITY")
            connection.execute("DELETE FROM agent_management_config WHERE github_user_id = ANY(%s)", ([p.user_id for p in PEOPLE],))
            connection.execute("DELETE FROM approved_contributors WHERE github_login_lower = ANY(%s)", ([p.login for p in PEOPLE],))
            connection.execute("DELETE FROM pr_lifecycle_jobs WHERE pr_number IN (9101, 9102)")
            connection.execute("DELETE FROM pr_repair_provenance WHERE pr_number IN (9101, 9102)")


def make_pr(number, feedback_id):
    return {
        "number": number, "state": "open", "draft": False, "mergeable": True,
        "merged": False, "merge_commit_sha": None,
        "updated_at": "2026-12-30T10:00:00Z",
        "labels": [],
        "base": {"repo": {"full_name": review.REPOSITORY}, "ref": "main"},
        "head": {"sha": HEAD, "ref": "topic", "repo": {"full_name": f"{OWNER.login}/Game-Arena", "id": 999}},
        "body": f"Feedback: `#{feedback_id}`\nLifecycle-Owner: {OWNER.login} ({ACTOR['actor']})\nRules: {'a' * 40}",
        "user": {"type": "User", "login": OWNER.login, "id": int(OWNER.user_id)},
    }


def params(pr=PR, head=HEAD, invocation="review-a"):
    return {**ACTOR, "pr_number": pr, "head_sha": head, "invocation_id": invocation}


def claim(identity=REVIEWER, **changes):
    payload = {**params(), **changes}
    return invoke(identity, "claim_distributed_review", **payload)


def proof(result, **changes):
    assert result["acquired"]
    return {**params(), **changes, "generation": result["review"]["generation"]}


def submit(payload, identity=REVIEWER, verdict="approved", findings="No blocking findings"):
    return invoke(identity, "submit_distributed_review_verdict", **payload, verdict=verdict, findings=findings)


def test_claim_and_verdict_are_shadow_only_and_idempotent(review_db):
    result = claim()
    assert result["mode"] == "shadow_only" and result["acquired"]
    assert claim()["reason"] == "already_acquired"
    p = proof(result)
    renewed = invoke(REVIEWER, "renew_distributed_review", **p)
    assert renewed["review"]["state"] == "claimed"
    stored = submit(p)["review"]
    assert stored["verdict"] == "approved" and stored["head_sha"] == HEAD and stored["ci_run_id"] == 10001
    assert submit(p)["review"] == stored
    with pytest.raises(review.DistributedReviewError, match="immutable"):
        submit(p, findings="Conflicting verdict")
    assert claim(invocation_id="extra")["reason"] == "verdict_submitted"
    snap = review.developer_review_snapshot()
    assert snap["review_currency"] == "historical_only"
    assert "github_user_id" not in snap["reviews"][0] and "invocation_id" not in snap["reviews"][0]
    fetched = invoke(OTHER, "get_distributed_review", pr_number=PR)
    assert fetched["matches_observed_open_head"]
    assert [event["event"] for event in fetched["history"]] == ["verdict_submitted", "renewed", "claimed"]
    assert fetched["history"][0]["findings"] == "No blocking findings"
    # Not a canonical review job and incapable of satisfying the existing gate.
    with db.get_connection() as connection:
        assert connection.execute("SELECT 1 FROM pr_lifecycle_jobs WHERE pr_number=%s", (PR,)).fetchone() is None


def test_race_and_generation_fence(review_db):
    barrier = Barrier(2)

    def run(identity, invocation):
        barrier.wait()
        return claim(identity, invocation_id=invocation)

    with ThreadPoolExecutor(max_workers=2) as pool:
        a = pool.submit(run, REVIEWER, "review-a")
        b = pool.submit(run, OTHER, "review-b")
        outcomes = [(REVIEWER, "review-a", a.result()), (OTHER, "review-b", b.result())]
    assert sum(1 for _, _, value in outcomes if value["acquired"]) == 1
    winner, invocation, value = next(entry for entry in outcomes if entry[2]["acquired"])
    loser = OTHER if winner == REVIEWER else REVIEWER
    old = proof(value, invocation_id=invocation)
    with pytest.raises(review.DistributedReviewError, match="generation"):
        submit(old, loser)
    with db.get_connection() as connection:
        connection.execute("UPDATE distributed_review_claims SET lease_expires_at=clock_timestamp()-INTERVAL '1 second'")
    assert claim(loser, invocation_id="takeover")["reason"] == "cooldown"
    with pytest.raises(review.DistributedReviewError, match="unexpired"):
        invoke(winner, "renew_distributed_review", **old)
    with db.get_connection() as connection:
        connection.execute("UPDATE distributed_review_claims SET lease_expires_at=clock_timestamp()-INTERVAL '181 seconds'")
    takeover = claim(loser, invocation_id="takeover")
    assert takeover["review"]["generation"] == 2
    with pytest.raises(review.DistributedReviewError, match="generation"):
        submit(old, winner)
    invoke(loser, "release_distributed_review", **proof(takeover, invocation_id="takeover"))
    assert review.developer_review_snapshot()["reviews"][0]["state"] == "released"
    with pytest.raises(review.DistributedReviewError, match="new invocation"):
        claim(loser, invocation_id="takeover")


def test_new_head_invalidates_old_verdict_and_fences_workers(review_db):
    raws, _ = review_db
    old = proof(claim())
    submit(old)
    raws[PR]["head"]["sha"] = NEXT
    raws[PR]["updated_at"] = "2026-12-30T10:01:00Z"
    fetched = invoke(REVIEWER, "get_distributed_review", pr_number=PR)
    assert not fetched["matches_observed_open_head"]
    with pytest.raises(review.DistributedReviewError, match="head changed"):
        submit(old)
    replacement = claim(OTHER, head_sha=NEXT, invocation_id="new-head")
    assert replacement["review"]["generation"] == 2
    assert replacement["review"]["verdict"] is None
    assert submit(proof(replacement, head_sha=NEXT, invocation_id="new-head"), OTHER)["review"]["ci_run_id"] == 10002
    history = invoke(OTHER, "get_distributed_review", pr_number=PR)["history"]
    assert [event["head_sha"] for event in history if event["event"] == "verdict_submitted"] == [NEXT, HEAD]
    assert any(event["event"] == "head_changed" for event in history)


def test_authorization_self_review_revocation_and_role_limit(review_db):
    raws, ids = review_db
    with pytest.raises(review.DistributedReviewError, match="independent"):
        claim(OWNER)
    with pytest.raises(review.DistributedReviewError, match="maintainer"):
        claim(CONTRIBUTOR)
    # The login alone is insufficient: the active role is bound to the verified user ID.
    with pytest.raises(review.DistributedReviewError, match="Review role and active agent registration"):
        claim(Identity(REVIEWER.login, "99999999", REVIEWER.scopes))
    configure(REVIEWER, ids[REVIEWER.login], concurrency=1, revision=1)
    p = proof(claim())
    with pytest.raises(review.DistributedReviewError, match="concurrency"):
        claim(pr_number=PR + 1, invocation_id="other")
    configure(REVIEWER, ids[REVIEWER.login], enabled=False, concurrency=1, revision=2)
    with pytest.raises(review.DistributedReviewError, match="Review role"):
        submit(p)
    with pytest.raises(review.DistributedReviewError, match="Review role"):
        claim()
    # A caller may not supply its own authorization or CI findings.
    with pytest.raises(review.DistributedReviewError, match="Unexpected"):
        claim(ci_passed=True)
    raws[PR]["draft"] = True
    with pytest.raises(review.DistributedReviewError, match="eligible"):
        claim(OTHER)


def test_existing_review_worker_and_delegated_author_excluded(review_db):
    raws, _ = review_db
    feedback_id = int(raws[PR]["body"].splitlines()[0].split("#")[1].split("`")[0])
    with db.get_connection() as connection:
        connection.execute("""
            INSERT INTO pr_lifecycle_jobs(pr_number,job_type,feedback_id,owner_login,actor,head_sha,
              eligible_at,generation,worker_id,invocation_id,lease_expires_at)
            VALUES (%s,'pr_review',%s,%s,%s,%s,clock_timestamp(),1,'local-primary','test-holder',
              clock_timestamp()+INTERVAL '5 minutes')
        """, (PR, feedback_id, OTHER.login, ACTOR["actor"], HEAD))
    with pytest.raises(review.DistributedReviewError, match="lifecycle worker"):
        claim()
    with db.get_connection() as connection:
        connection.execute("DELETE FROM pr_lifecycle_jobs WHERE pr_number=%s", (PR,))
        connection.execute("""
            INSERT INTO pr_repair_provenance(pr_number,head_sha,prior_head_sha,generation,owner_login,owner_actor,
              delegate_login,delegate_github_user_id,verified) VALUES (%s,%s,%s,1,%s,%s,%s,%s,TRUE)
        """, (PR, HEAD, NEXT, OWNER.login, ACTOR["actor"], REVIEWER.login, REVIEWER.user_id))
    with pytest.raises(review.DistributedReviewError, match="delegated work"):
        claim()
    assert claim(OTHER)["acquired"]


def test_lookup_budget_is_persistent_across_failed_verification(review_db, monkeypatch):
    monkeypatch.setattr(review, "MAX_LOOKUPS_HOUR", 1)
    monkeypatch.setattr(review, "_verified_ci", lambda binding: (_ for _ in ()).throw(review.DistributedReviewError("CI failed")))
    with pytest.raises(review.DistributedReviewError, match="CI failed"):
        claim()
    with pytest.raises(review.DistributedReviewError, match="budget"):
        claim(OTHER)


def ci_fixture(binding, *, conclusion="success", selected=None, selected_status="success", run_attempt=1):
    run = {"id": 101, "head_sha": binding["head_sha"], "event": "pull_request",
           "head_branch": binding["head_ref"], "head_repository": {"id": binding["head_repo_id"]},
           "pull_requests": [{"number": binding["pr_number"]}], "status": "completed",
           "conclusion": conclusion, "run_attempt": run_attempt}
    jobs = [{"id": i, "head_sha": binding["head_sha"], "name": name, "status": "completed",
             "conclusion": "success"} for i, name in enumerate(sorted(review.REQUIRED), start=1)]
    if selected:
        jobs.append({"id": 999, "head_sha": binding["head_sha"], "name": selected, "status": "completed",
                     "conclusion": selected_status})
    return run, jobs


LITERAL_BACKEND = "security-backend (${{ matrix.shard }})"


@pytest.mark.parametrize("rules_only", [False, True])
@pytest.mark.parametrize("backend,accepted", [
    ({LITERAL_BACKEND: "skipped"}, True),
    ({"security-backend": "skipped"}, True),
    ({LITERAL_BACKEND: "success"}, False),
    ({LITERAL_BACKEND: "failure"}, False),
    ({LITERAL_BACKEND: "cancelled"}, False),
    ({"security-backend": "success"}, False),
    ({LITERAL_BACKEND: "skipped", "security-backend": "skipped"}, False),
    ({LITERAL_BACKEND: "skipped", "security-backend (1)": "success"}, False),
    ({LITERAL_BACKEND: "skipped", "security-backend (1)": "skipped"}, False),
    ({"security-backend (1)": "skipped"}, False),
    ({"security-backend (1)": "success", "security-backend (2)": "skipped"}, False),
])
def test_backend_placeholder_is_skip_only_and_stands_alone(monkeypatch, backend, accepted, rules_only):
    binding = review._pr_binding(make_pr(PR, 1), PR)
    full, full_jobs = ci_fixture(binding, selected="security-backend (1)")
    run, jobs = ci_fixture(binding)
    run["id"] = 102
    if rules_only:
        for job in jobs:
            job["conclusion"] = "success" if job["name"] == "enforce-rules" else "skipped"
    jobs += [{**jobs[0], "id": 900 + i, "name": name, "conclusion": result}
             for i, (name, result) in enumerate(backend.items())]
    listing = {101: full_jobs, 102: jobs}

    def get(path, params):
        if "lobby-smoke.yml" in path:
            return {"total_count": 2, "workflow_runs": [run, full]}
        if "enforce-rules-review.yml" in path:
            return {"total_count": 0, "workflow_runs": []}
        rows = listing[int(path.split("/")[3])]
        return {"total_count": len(rows), "jobs": rows}

    monkeypatch.setattr(review, "_github_get", get)
    if accepted:
        # A rules-only run never replaces the full run before it.
        assert review._verified_ci(binding) == (101 if rules_only else 102)
    else:
        with pytest.raises(review.DistributedReviewError, match="Backend CI jobs"):
            review._verified_ci(binding)


@pytest.mark.parametrize("scenario", ["success", "backend_unselected", "backend_unexpanded", "conflict_label_skipped", "selected_failure", "selected_skip", "mandatory_missing", "wrong_head",
                                      "truncated", "rerun", "wrong_repository", "review_now_failed", "pending", "post_merge_skips", "post_merge_ran"])
def test_ci_evidence_requires_every_selected_job_on_exact_run(monkeypatch, scenario):
    binding = review._pr_binding(make_pr(PR, 1), PR)
    selected = {"backend_unselected": "security-backend", "backend_unexpanded": "security-backend (${{ matrix.shard }})",
                "conflict_label_skipped": "check-pr-conflicts"}.get(scenario, "future-path-suite")
    run, jobs = ci_fixture(binding, selected=selected,
                          selected_status={"selected_failure": "failure", "selected_skip": "skipped",
                                           "backend_unselected": "skipped", "backend_unexpanded": "skipped", "conflict_label_skipped": "skipped"}.get(scenario, "success"))
    if scenario in ("post_merge_skips", "post_merge_ran"):
        for i, name in enumerate(("post-merge-owner-labels", "post-merge-test-catalog",
                                  "post-merge-test-catalog / regenerate-test-catalog"), start=900):
            jobs.append({"id": i, "head_sha": binding["head_sha"], "name": name, "status": "completed",
                         "conclusion": "skipped"})
        if scenario == "post_merge_ran":
            jobs[-1]["conclusion"] = "success"
    if scenario == "mandatory_missing":
        jobs = [job for job in jobs if job["name"] != "security"]
    if scenario == "wrong_head":
        jobs[0]["head_sha"] = NEXT
    if scenario == "rerun":
        run["run_attempt"] = 2
    if scenario == "wrong_repository":
        run["head_repository"]["id"] += 1
    if scenario == "pending":
        run["status"] = "queued"

    def get(path, params):
        if "lobby-smoke.yml" in path:
            return {"total_count": 1, "workflow_runs": [run]}
        if "enforce-rules-review.yml" in path:
            review_runs = [{"id": 102, "event": "pull_request_review", "head_sha": HEAD,
                            "status": "completed", "conclusion": "failure"}] if scenario == "review_now_failed" else []
            return {"total_count": len(review_runs), "workflow_runs": review_runs}
        assert path == "/actions/runs/101/jobs"
        return {"total_count": len(jobs) + (scenario == "truncated"), "jobs": jobs}

    monkeypatch.setattr(review, "_github_get", get)
    if scenario in ("success", "backend_unselected", "backend_unexpanded", "conflict_label_skipped", "post_merge_skips"):
        assert review._verified_ci(binding) == 101
    else:
        with pytest.raises(review.DistributedReviewError):
            review._verified_ci(binding)


def test_candidate_hints_are_role_checked_cached_and_exclude_self_and_busy(review_db, monkeypatch):
    from datetime import datetime, timezone
    from dataclasses import replace
    from app import dev_git_workflow as monitor

    pull = monitor.Pull(PR, 1, True, "ready", OWNER.login, ACTOR["actor"], has_owner_header=True,
                        head_sha=HEAD, labels=(), passed_checks=2, total_checks=2)
    snapshot = monitor.PullSnapshot("ok", datetime.now(timezone.utc), True,
        (pull, replace(pull, number=PR + 1, login=REVIEWER.login),
         replace(pull, number=PR + 2, passed_checks=0, queued_checks=2)))
    monkeypatch.setattr(monitor, "github_snapshot", lambda: snapshot)
    result = invoke(REVIEWER, "list_distributed_review_candidates", **ACTOR)
    assert result["review_currency"] == "cached_hints_only"
    assert [item["pr_number"] for item in result["candidates"]] == [PR]
    assert claim()["acquired"]
    assert not invoke(REVIEWER, "list_distributed_review_candidates", **ACTOR)["candidates"]
    with pytest.raises(review.DistributedReviewError, match="maintainer"):
        invoke(CONTRIBUTOR, "list_distributed_review_candidates", **ACTOR)
    monkeypatch.setattr(monitor, "github_snapshot", lambda: replace(snapshot, status="stale"))
    assert not invoke(OTHER, "list_distributed_review_candidates", **ACTOR)["candidates"]


def _activate_enforced(revision=0, paused=False):
    return agent_management.update_ci_policy(
        paused=paused, max_running=3, revision=revision, admin_user_id="123", review_policy="distributed_enforced"
    )


def _grant_ci(agent_id, revision=1, roles=("build", "ci", "review")):
    return agent_management.update_agent(
        agent_id, roles=list(roles), enabled=True, concurrency_limit=2, revision=revision, admin_user_id="123"
    )


def test_shadow_default_blocks_merge_and_historical_shadow_verdict_not_promoted(review_db):
    raws, ids = review_db
    _grant_ci(ids[OTHER.login], revision=1, roles=("build", "ci"))
    p = proof(claim(REVIEWER))
    stored = submit(p)["review"]
    assert stored["policy_mode"] == "shadow_only"
    with pytest.raises(review.DistributedReviewError, match="not active"):
        invoke(OTHER, "reserve_distributed_merge", **params(invocation="merge-1"))
    _activate_enforced(revision=0)
    with pytest.raises(review.DistributedReviewError, match="Historical shadow"):
        invoke(OTHER, "reserve_distributed_merge", **params(invocation="merge-2"))


def test_enforced_merge_reservation_denies_invalid_states_and_reconciles(review_db, monkeypatch):
    raws, ids = review_db
    _grant_ci(ids[OTHER.login], revision=1, roles=("build", "ci"))
    _activate_enforced(revision=0)

    p = proof(claim(REVIEWER, invocation_id="enf-1"), invocation_id="enf-1")
    res = submit(p)
    assert res["mode"] == "distributed_enforced" and res["review"]["policy_mode"] == "distributed_enforced"

    with pytest.raises(review.DistributedReviewError, match="ci"):
        invoke(REVIEWER, "reserve_distributed_merge", **params(invocation="merge-non-ci"))

    monkeypatch.setattr(review, "_verified_main_green", lambda: (_ for _ in ()).throw(review.DistributedReviewError("Main branch CI is not green")))
    with pytest.raises(review.DistributedReviewError, match="Main branch CI is not green"):
        invoke(OTHER, "reserve_distributed_merge", **params(invocation="merge-red"))
    monkeypatch.setattr(review, "_verified_main_green", lambda: 20001)

    monkeypatch.setattr(review, "_fetch_pr_files", lambda number: [{"filename": "AGENTS.md"}])
    monkeypatch.setattr(review, "REQUIRE_EXTRA_MAINTAINER_APPROVAL", True)
    with pytest.raises(review.DistributedReviewError, match="human maintainer"):
        invoke(OTHER, "reserve_distributed_merge", **params(invocation="merge-rule-no-human"))
    monkeypatch.setattr(review, "_fetch_pr_reviews", lambda number: [{
        "id": 1, "state": "APPROVED", "commit_id": HEAD, "submitted_at": "2026-12-30T11:00:00Z",
        "user": {"login": OTHER.login, "type": "User", "id": int(OTHER.user_id)}
    }])
    # A separate human's approval is mandatory even if a same-owner review appears in API data.
    valid_reviews = review._fetch_pr_reviews(PR)
    monkeypatch.setattr(review, "_fetch_pr_reviews", lambda number: [{
        **valid_reviews[0], "user": {"login": OWNER.login, "type": "User", "id": int(OWNER.user_id)}
    }])
    with pytest.raises(review.DistributedReviewError, match="independent active human maintainer"):
        invoke(OTHER, "reserve_distributed_merge", **params(invocation="merge-rule-self"))
    monkeypatch.setattr(review, "_fetch_pr_reviews", lambda number: valid_reviews)
    with db.get_connection() as connection:
        connection.execute("UPDATE approved_contributors SET role='contributor' WHERE github_login_lower=%s", (OWNER.login,))
    with pytest.raises(review.DistributedReviewError, match="authorized maintainer author"):
        invoke(OTHER, "reserve_distributed_merge", **params(invocation="merge-rule-contributor"))
    with db.get_connection() as connection:
        connection.execute("UPDATE approved_contributors SET role='owner' WHERE github_login_lower=%s", (OWNER.login,))
    monkeypatch.setattr(review, "REQUIRE_EXTRA_MAINTAINER_APPROVAL", False)
    monkeypatch.setattr(review, "_fetch_pr_reviews", lambda number: [])
    reserved = invoke(OTHER, "reserve_distributed_merge", **params(invocation="merge-ok"))
    assert reserved["acquired"] is True and reserved["rule_files_touched"] is True
    assert reserved["reservation"]["state"] == "reserved"
    gen = reserved["reservation"]["generation"]

    busy = invoke(OTHER, "reserve_distributed_merge", **params(invocation="merge-race"))
    assert busy["acquired"] is False and busy["reason"] == "busy"

    aborted = invoke(OTHER, "reconcile_distributed_merge", **ACTOR, pr_number=PR,
                     generation=gen, invocation_id="merge-ok", note="Timed out before merge")
    assert aborted["reservation"]["state"] == "aborted"

    dismissed = invoke(OTHER, "dismiss_distributed_review_verdict", pr_number=PR, head_sha=HEAD, reason="Stale finding")
    assert dismissed["review"]["state"] == "dismissed"
    with pytest.raises(review.DistributedReviewError, match="approved distributed review verdict"):
        invoke(OTHER, "reserve_distributed_merge", **params(invocation="merge-after-dismiss"))

    p2 = proof(claim(REVIEWER, invocation_id="enf-2"), invocation_id="enf-2")
    submit(p2)
    agent_management.update_agent(ids[REVIEWER.login], roles=["build"], enabled=True,
                                  concurrency_limit=2, revision=1, admin_user_id="123")
    with pytest.raises(review.DistributedReviewError, match="Review role"):
        invoke(OTHER, "reserve_distributed_merge", **params(invocation="merge-revoked-reviewer"))
    agent_management.update_agent(ids[REVIEWER.login], roles=["build", "review"], enabled=True,
                                  concurrency_limit=2, revision=2, admin_user_id="123")

    reserved2 = invoke(OTHER, "reserve_distributed_merge", **params(invocation="merge-final"))
    assert reserved2["acquired"] is True
    raws[PR]["merged"] = True
    raws[PR]["state"] = "closed"
    raws[PR]["merge_commit_sha"] = "c" * 40
    merged = invoke(OTHER, "reconcile_distributed_merge", **ACTOR, pr_number=PR,
                    generation=reserved2["reservation"]["generation"], invocation_id="merge-final")
    assert merged["reservation"]["state"] == "merged" and merged["reservation"]["merge_commit_sha"] == "c" * 40

    agent_management.update_ci_policy(paused=False, max_running=3, revision=1, admin_user_id="123", review_policy="shadow_only")
    with pytest.raises(review.DistributedReviewError, match="not active"):
        invoke(OTHER, "reserve_distributed_merge", **params(invocation="merge-after-rollback"))


@pytest.mark.parametrize("scenario", ["green", "previous_green_head", "running", "failed", "rerun", "head_changes", "invalid_ref"])
def test_main_health_is_bound_to_live_ref(monkeypatch, scenario):
    run = {
        "event": "push", "head_branch": "main", "head_sha": HEAD, "id": 20001,
        "status": "completed", "conclusion": "success", "run_attempt": 1,
    }
    if scenario == "previous_green_head":
        run["head_sha"] = NEXT
    elif scenario == "running":
        run["status"] = "in_progress"
    elif scenario == "failed":
        run["conclusion"] = "failure"
    elif scenario == "rerun":
        run["run_attempt"] = 2
    ref_calls = []

    def get(path, params=None):
        if path == "/git/ref/heads/main":
            ref_calls.append(path)
            return {"ref": "refs/heads/other" if scenario == "invalid_ref" else "refs/heads/main",
                    "object": {"type": "commit", "sha": NEXT if scenario == "head_changes" and len(ref_calls) > 1 else HEAD}}
        assert path == "/actions/workflows/lobby-smoke.yml/runs"
        return {"workflow_runs": [run]}

    monkeypatch.setattr(review, "_github_get", get)
    if scenario == "green":
        assert review._verified_main_green() == 20001
        assert len(ref_calls) == 2
    else:
        with pytest.raises(review.DistributedReviewError):
            review._verified_main_green()


def test_same_head_shadow_and_prior_activation_verdicts_become_reviewable(review_db, monkeypatch):
    from datetime import datetime, timezone
    from app import dev_git_workflow as monitor

    _, ids = review_db
    _grant_ci(ids[OTHER.login], revision=1, roles=("build", "ci"))
    pull = monitor.Pull(PR, 1, True, "ready", OWNER.login, ACTOR["actor"], has_owner_header=True,
                        head_sha=HEAD, labels=(), passed_checks=2, total_checks=2)
    snapshot = monitor.PullSnapshot("ok", datetime.now(timezone.utc), True, (pull,))
    monkeypatch.setattr(monitor, "github_snapshot", lambda: snapshot)
    first = proof(claim(REVIEWER))
    assert submit(first)["review"]["policy_mode"] == "shadow_only"
    assert not invoke(REVIEWER, "list_distributed_review_candidates", **ACTOR)["candidates"]

    _activate_enforced()
    assert [r["pr_number"] for r in invoke(REVIEWER, "list_distributed_review_candidates", **ACTOR)["candidates"]] == [PR]
    replacement = proof(claim(invocation_id="enforced"), invocation_id="enforced")
    assert replacement["generation"] == 2
    assert submit(replacement)["review"]["policy_mode"] == "distributed_enforced"
    assert not invoke(REVIEWER, "list_distributed_review_candidates", **ACTOR)["candidates"]
    with pytest.raises(review.DistributedReviewError, match="generation"):
        submit(first)

    agent_management.update_ci_policy(paused=False, max_running=3, revision=1,
                                     admin_user_id="123", review_policy="shadow_only")
    _activate_enforced(revision=2)
    with pytest.raises(review.DistributedReviewError, match="predates"):
        invoke(OTHER, "reserve_distributed_merge", **params(invocation="prior-verdict"))
    assert [r["pr_number"] for r in invoke(REVIEWER, "list_distributed_review_candidates", **ACTOR)["candidates"]] == [PR]
    latest = proof(claim(invocation_id="enforced-new"), invocation_id="enforced-new")
    assert latest["generation"] == 3
    submit(latest)
    history = invoke(OTHER, "get_distributed_review", pr_number=PR)["history"]
    assert [r["generation"] for r in history if r["event"] == "verdict_submitted"] == [3, 2, 1]


def test_inflight_review_from_prior_activation_never_promoted(review_db):
    _, ids = review_db
    _grant_ci(ids[OTHER.login], revision=1, roles=("build", "ci"))
    _activate_enforced()
    p = proof(claim())
    agent_management.update_ci_policy(paused=False, max_running=3, revision=1,
                                     admin_user_id="123", review_policy="shadow_only")
    _activate_enforced(revision=2)
    with pytest.raises(review.DistributedReviewError, match="policy changed"):
        invoke(REVIEWER, "renew_distributed_review", **p)
    # The reviewer can finish advisory evidence, never authorize a merge.
    assert submit(p)["review"]["policy_mode"] == "shadow_only"
    with pytest.raises(review.DistributedReviewError, match="Historical shadow"):
        invoke(OTHER, "reserve_distributed_merge", **params(invocation="stale-claim"))
    assert claim(invocation_id="fresh")["review"]["generation"] == 2


def test_merge_requires_independent_ci_principal_and_live_reviewer(review_db):
    _, ids = review_db
    _grant_ci(ids[OWNER.login], revision=1, roles=("build", "ci"))
    _grant_ci(ids[OTHER.login], revision=1, roles=("build", "ci"))
    _activate_enforced()
    submit(proof(claim()))
    with pytest.raises(review.DistributedReviewError, match="no self-merge"):
        invoke(OWNER, "reserve_distributed_merge", **params(invocation="owner"))
    with db.get_connection() as connection:
        connection.execute("""
            INSERT INTO pr_repair_provenance(pr_number,head_sha,prior_head_sha,generation,owner_login,owner_actor,
              delegate_login,delegate_github_user_id,verified) VALUES (%s,%s,%s,1,%s,%s,%s,%s,TRUE)
        """, (PR, HEAD, NEXT, OWNER.login, ACTOR["actor"], OTHER.login, OTHER.user_id))
    with pytest.raises(review.DistributedReviewError, match="delegated work"):
        invoke(OTHER, "reserve_distributed_merge", **params(invocation="delegate"))
    with db.get_connection() as connection:
        connection.execute("DELETE FROM pr_repair_provenance WHERE pr_number=%s", (PR,))
        connection.execute("UPDATE agent_work_agents SET last_active_at=clock_timestamp()-INTERVAL '1 day' WHERE agent_id=%s",
                           (ids[REVIEWER.login],))
    with pytest.raises(review.DistributedReviewError, match="reviewer presence"):
        invoke(OTHER, "reserve_distributed_merge", **params(invocation="inactive-reviewer"))
    with db.get_connection() as connection:
        connection.execute("UPDATE agent_work_agents SET last_active_at=clock_timestamp() WHERE agent_id=%s",
                           (ids[REVIEWER.login],))
    assert invoke(OTHER, "reserve_distributed_merge", **params(invocation="active-reviewer"))["acquired"]


def test_expired_merge_reservation_cannot_be_replayed_or_overwritten(review_db):
    _, ids = review_db
    _grant_ci(ids[OTHER.login], revision=1, roles=("build", "ci"))
    _activate_enforced()
    submit(proof(claim()))
    res = invoke(OTHER, "reserve_distributed_merge", **params(invocation="first"))["reservation"]
    with db.get_connection() as connection:
        connection.execute("UPDATE distributed_merge_reservations SET lease_expires_at=clock_timestamp()-INTERVAL '1 second' WHERE pr_number=%s", (PR,))
    for invocation in ("first", "second"):
        with pytest.raises(review.DistributedReviewError, match="requires reconciliation"):
            invoke(OTHER, "reserve_distributed_merge", **params(invocation=invocation))
    agent_management.update_ci_policy(paused=False, max_running=3, revision=1,
                                     admin_user_id="123", review_policy="shadow_only")
    _activate_enforced(revision=2)
    with pytest.raises(review.DistributedReviewError, match="outstanding merge reservation"):
        claim(invocation_id="new-policy")
    with pytest.raises(review.DistributedReviewError, match="cooldown"):
        invoke(OTHER, "reconcile_distributed_merge", **ACTOR, pr_number=PR,
               generation=res["generation"], invocation_id="recovery")
    with db.get_connection() as connection:
        connection.execute("""UPDATE distributed_merge_reservations
            SET lease_expires_at=clock_timestamp()-INTERVAL '181 seconds' WHERE pr_number=%s""", (PR,))
        connection.execute("""UPDATE pr_workflow
            SET lease_expires_at=clock_timestamp()-INTERVAL '181 seconds' WHERE pr_number=%s""", (PR,))
    with pytest.raises(review.DistributedReviewError, match="fresh invocation"):
        invoke(OTHER, "reconcile_distributed_merge", **ACTOR, pr_number=PR,
               generation=res["generation"], invocation_id="first")
    result = invoke(OTHER, "reconcile_distributed_merge", **ACTOR, pr_number=PR,
                    generation=res["generation"], invocation_id="recovery")
    assert result["reservation"]["state"] == "aborted"
    replacement = proof(claim(invocation_id="new-policy"), invocation_id="new-policy")
    submit(replacement)
    with pytest.raises(review.DistributedReviewError, match="new invocation"):
        invoke(OTHER, "reserve_distributed_merge", **params(invocation="first"))
    merged = invoke(OTHER, "reserve_distributed_merge", **params(invocation="after-reconciliation"))
    assert merged["reservation"]["generation"] == res["generation"] + 1


@pytest.mark.parametrize("scenario", ["wrong_head", "missing_sha", "bad_sha", "wrong_pr", "exact"])
def test_merge_reconciliation_never_attributes_uncertain_head(review_db, scenario):
    raws, ids = review_db
    _grant_ci(ids[OTHER.login], revision=1, roles=("build", "ci"))
    _activate_enforced()
    submit(proof(claim()))
    res = invoke(OTHER, "reserve_distributed_merge", **params(invocation="merge-check"))["reservation"]
    raw = raws[PR]
    raw.update(merged=True, state="closed", merge_commit_sha="c" * 40)
    if scenario == "wrong_head":
        raw["head"]["sha"] = NEXT
    elif scenario == "missing_sha":
        del raw["merge_commit_sha"]
    elif scenario == "bad_sha":
        raw["merge_commit_sha"] = "not-a-sha"
    elif scenario == "wrong_pr":
        raw["number"] = PR + 1
    payload = {**ACTOR, "pr_number": PR, "generation": res["generation"], "invocation_id": "merge-check"}
    if scenario in ("missing_sha", "bad_sha", "wrong_pr"):
        with pytest.raises(review.DistributedReviewError, match="remains outstanding"):
            invoke(OTHER, "reconcile_distributed_merge", **payload)
        assert review.developer_review_snapshot()["merge_reservations"][0]["state"] == "reserved"
    else:
        result = invoke(OTHER, "reconcile_distributed_merge", **payload)["reservation"]
        if scenario == "wrong_head":
            assert result["state"] == "reconciled" and result["merge_commit_sha"] is None
            assert "differs from reserved head" in result["note"]
        else:
            assert result["state"] == "merged" and result["merge_commit_sha"] == "c" * 40


def test_agent_instruction_classifier_matches_shared_cases():
    import json
    from pathlib import Path

    cases = json.loads((Path(__file__).resolve().parents[2] / "tools/fixtures/agent-instruction-edits.json").read_text())
    for case in cases:
        entry = {"filename": "AGENTS.md", "status": "modified"}
        assert review._safe_instruction_edit(entry, case["beforeText"], case["afterText"]) is case["safe"], case["name"]
        assert not review._safe_instruction_edit({**entry, "previous_filename": "old.md"},
                                                 case["beforeText"], case["afterText"]), case["name"]


def test_only_verified_direct_maintainers_exempt_on_all_paths(review_db, monkeypatch):
    binding = review._pr_binding(make_pr(PR, 1), PR)
    with db.get_connection() as connection:
        ordinary = [{"filename": ".github/workflows/browser-tests.yml", "status": "modified"}]
        assert review._verified_protected_files(connection, binding, files=ordinary, reviews=None)
        for path in [".github/CODEOWNERS", "tools/maintainer-approvers.json",
                     "tools/check_pr_rules.mjs", "backend/app/distributed_review.py",
                     "backend/app/pr_lifecycle.py", "backend/app/pr_workflow.py", "backend/app/workflow_evidence.py",
                     ".github/workflows/lobby-smoke.yml", "AGENTS.md"]:
            assert review._verified_protected_files(connection, binding, files=[{"filename": path}], reviews=None)
        with pytest.raises(review.DistributedReviewError, match="human maintainer"):
            review._verified_protected_files(connection, {**binding, "author_type": "Bot"},
                                             files=ordinary, reviews=None)
        with pytest.raises(review.DistributedReviewError, match="human maintainer"):
            review._verified_protected_files(connection, {**binding, "author_login": CONTRIBUTOR.login},
                                             files=ordinary, reviews=None)


def test_distributed_review_and_merge_renewals_are_fenced(review_db):
    from datetime import datetime, timedelta

    raws, ids = review_db
    _activate_enforced()
    _grant_ci(ids[OTHER.login])
    current = proof(claim())
    review_row = invoke(REVIEWER, "renew_distributed_review", **current)["review"]
    assert (datetime.fromisoformat(review_row["lease_expires_at"])
            - datetime.fromisoformat(review_row["observed_at"])) == timedelta(minutes=5)
    submit(current)
    args = params(invocation="active-merge")
    with pytest.raises(review.DistributedReviewError, match="live merge reservation"):
        invoke(OTHER, "renew_distributed_merge", **args, generation=1)
    reserved = invoke(OTHER, "reserve_distributed_merge", **args)["reservation"]
    assert (datetime.fromisoformat(reserved["lease_expires_at"])
            - datetime.fromisoformat(reserved["reserved_at"])) == timedelta(minutes=5)
    generation = reserved["generation"]
    with pytest.raises(review.DistributedReviewError, match="generation"):
        invoke(OTHER, "renew_distributed_merge", **args, generation=generation + 1)
    with pytest.raises(review.DistributedReviewError, match="invocation"):
        invoke(OTHER, "renew_distributed_merge", **params(invocation="racer"), generation=generation)
    renewed = invoke(OTHER, "renew_distributed_merge", **args, generation=generation)["reservation"]
    assert renewed["lease_expires_at"] > reserved["lease_expires_at"]
    assert renewed["generation"] == generation
    with pytest.raises(review.DistributedReviewError, match="recently"):
        invoke(OTHER, "renew_distributed_merge", **args, generation=generation)
    with db.get_connection() as connection:
        connection.execute("UPDATE distributed_merge_reservations SET last_renewal_lookup_at=clock_timestamp()-interval '2 minutes'")
    raws[PR]["head"]["sha"] = NEXT
    with pytest.raises(review.DistributedReviewError, match="head changed"):
        invoke(OTHER, "renew_distributed_merge", **args, generation=generation)


def test_enforced_head_change_releases_previous_attempt_and_fences_verdict(review_db):
    raws, _ = review_db
    _activate_enforced()
    old = proof(claim())
    raws[PR]["head"]["sha"] = NEXT
    raws[PR]["updated_at"] = "2026-12-30T10:01:00Z"
    replacement = claim(OTHER, head_sha=NEXT, invocation_id="replacement")
    assert replacement["acquired"]
    assert replacement["review"]["generation"] > old["generation"]
    with pytest.raises(review.DistributedReviewError):
        submit(old)
    submit(proof(replacement, head_sha=NEXT, invocation_id="replacement"), OTHER)
    with db.get_connection() as connection:
        row = connection.execute("SELECT state, head_sha FROM pr_workflow WHERE pr_number=%s", (PR,)).fetchone()
        assert row == {"state": "merge_requested", "head_sha": NEXT}
        assert connection.execute(
            "SELECT 1 FROM dev_lifecycle_log WHERE pr_number=%s AND head_sha=%s AND outcome='released'",
            (PR, HEAD)
        ).fetchone()


def test_renewal_budget_requires_live_proof_and_preserves_discovery_limit(review_db, monkeypatch):
    monkeypatch.setattr(review, "MAX_LOOKUPS_HOUR", 1)
    current = proof(claim())
    with pytest.raises(review.DistributedReviewError, match="invocation"):
        invoke(OTHER, "renew_distributed_review", **current)
    assert invoke(REVIEWER, "renew_distributed_review", **current)["review"]["generation"] == 1
    with pytest.raises(review.DistributedReviewError, match="recently"):
        invoke(REVIEWER, "renew_distributed_review", **current)
    with pytest.raises(review.DistributedReviewError, match="budget"):
        claim(OTHER)


def test_concurrent_merge_workers_publish_one_claim_and_one_validation_job(review_db):
    raws, ids = review_db
    _activate_enforced()
    _grant_ci(ids[OTHER.login])
    submit(proof(claim()))
    barrier = Barrier(2)

    def reserve(invocation):
        barrier.wait(timeout=10)
        return invocation, invoke(OTHER, "reserve_distributed_merge", **params(invocation=invocation))

    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(reserve, ("merge-a", "merge-b")))
    [(invocation, result)] = [(run, r) for run, r in results if r["acquired"]]
    assert [r["reason"] for _, r in results if not r["acquired"]] == ["busy"]
    raws[PR].update(merged=True, state="closed", merge_commit_sha=NEXT)
    for _ in range(2):
        invoke(OTHER, "reconcile_distributed_merge", **ACTOR, pr_number=PR,
               generation=result["reservation"]["generation"], invocation_id=invocation)
    with db.get_connection() as connection:
        current = connection.execute("SELECT state, head_sha FROM pr_workflow WHERE pr_number=%s", (PR,)).fetchone()
        assert current == {"state": "validation_requested", "head_sha": NEXT}
        log = connection.execute(
            "SELECT action, duration_seconds FROM dev_lifecycle_log WHERE pr_number=%s AND stage='merge' ORDER BY id",
            (PR,)
        ).fetchall()
        assert [entry["action"] for entry in log] == ["claimed", "merged"]
        assert log[1]["duration_seconds"] >= 0
