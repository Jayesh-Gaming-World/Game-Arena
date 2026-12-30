"""PostgreSQL concurrency and authenticated MCP regression tests for PR lifecycle jobs."""
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from threading import Barrier

import pytest

from app import db, pr_lifecycle
from app.pr_lifecycle import LifecycleError, dispatch
from tools.feedback import FeedbackClose, FeedbackMcpCreate, FeedbackUpdate, apply_close, apply_triage, create_report
from test_feedback_mcp import call, client, github, rpc, sign_in  # noqa: F401 - shared OAuth fixtures


LOGIN = "jayeshvenkat"
ACTOR = "chatgpt"
READY = "address_ci_failures"
LEGACY_READY = "ready_for_review"
POST_MERGE = "post_merge_verification"
LOCAL = "local-primary"
CLOUD = "cloud-standby"
HEAD = "a" * 40
OTHER_HEAD = "b" * 40


@pytest.fixture(autouse=True)
def github_not_draft(monkeypatch):
    """Never call GitHub from tests; draft kick-back tests override this."""
    monkeypatch.setattr(pr_lifecycle, "_github_pr_is_draft", lambda pr_number, head_sha: False)


@pytest.fixture
def claim_db(disposable_database):
    db.init_db()
    with db.get_connection() as connection:
        connection.execute("TRUNCATE pr_lifecycle_jobs")
        connection.execute("TRUNCATE feedback, private_feedback RESTART IDENTITY CASCADE")


def report(pr, *, status="in_progress", login=LOGIN, actor=ACTOR):
    item = create_report(
        FeedbackMcpCreate(message=f"Lifecycle regression for PR {pr}", reporter_actor=actor),
        login,
    )
    if status != "open":
        apply_triage(item.id, FeedbackUpdate(status="in_progress", fixer_actor=actor), f"{login} (GitHub)")
    if status == "fixed":
        apply_close(
            item.id,
            FeedbackClose(
                status="fixed",
                pr_details=f"https://github.com/Jayesh-Gaming-World/Game-Arena/pull/{pr}",
                fixer_actor=actor,
            ),
            f"{login} (GitHub)",
        )
    return item.id


def eligible(minutes=10):
    return (datetime.now(timezone.utc) - timedelta(minutes=minutes)).isoformat()


def args(pr, feedback_id, *, worker=LOCAL, invocation="local-run-1", job_type=READY,
         head=HEAD, actor=ACTOR, eligible_at=None):
    return {
        "actor": actor,
        "pr_number": pr,
        "job_type": job_type,
        "feedback_id": feedback_id,
        "head_sha": head,
        "worker_id": worker,
        "invocation_id": invocation,
        "eligible_at": eligible() if eligible_at is None else eligible_at,
    }


def attempt(params, login=LOGIN):
    return dispatch("claim_pr_job", params, login)


def proof(params, result):
    return {key: params[key] for key in ("actor", "pr_number", "job_type", "worker_id", "invocation_id", "head_sha")} | {
        "generation": result["job"]["generation"],
    }


def denied(params, login=LOGIN):
    """Both a conflict response and explicit typed rejection must bar a second writer."""
    try:
        result = attempt(params, login)
    except LifecycleError:
        return
    assert result["acquired"] is False, result


def expire(pr, job_type=READY):
    # Expiry is deliberately simulated only in a disposable test database.
    with db.get_connection() as connection:
        connection.execute(
            "UPDATE pr_lifecycle_jobs SET lease_expires_at = clock_timestamp() - interval '1 minute' "
            "WHERE pr_number = %s AND job_type = %s",
            (pr, job_type),
        )


@pytest.fixture
def clock(monkeypatch):
    """Freeze the database-derived clock while preserving the real PostgreSQL lock."""
    original = pr_lifecycle._lock
    now = [datetime.now(timezone.utc)]

    def frozen(connection):
        original(connection)
        return now[0]

    monkeypatch.setattr(pr_lifecycle, "_lock", frozen)
    return now


def test_cloud_priority_boundary_is_exactly_five_minutes(claim_db, clock):
    feedback = report(1030)
    ready_at = clock[0]
    params = args(1030, feedback, worker=CLOUD, invocation="cloud-boundary",
                  eligible_at=ready_at.isoformat())
    clock[0] = ready_at + timedelta(seconds=299, microseconds=999999)
    assert attempt(params)["reason"] == "too_soon"
    clock[0] = ready_at + timedelta(seconds=300)
    assert attempt(params)["acquired"] is True


def test_local_claims_immediately_and_cloud_waits_five_minutes(claim_db):
    local_report = report(1001)
    cloud_report = report(1002)
    recent = eligible(0.1)
    cloud = args(1002, cloud_report, worker=CLOUD, invocation="cloud-run-1", eligible_at=recent)
    denied(cloud)
    assert attempt(args(1001, local_report, eligible_at=recent))["acquired"] is True
    older_report = report(1014)
    assert attempt(args(1014, older_report, worker=CLOUD, invocation="cloud-run-2", eligible_at=eligible(6)))["acquired"] is True


@pytest.mark.parametrize("job_type,status,seconds", [
    (READY, "in_progress", 300),
    (POST_MERGE, "fixed", 900),
])
def test_job_specific_lease_duration_on_claim_and_renewal(claim_db, job_type, status, seconds):
    params = args(1017, report(1017, status=status), job_type=job_type)
    result = attempt(params)
    assert result["acquired"] is True
    claim = proof(params, result)
    renewed = dispatch("renew_pr_claim", claim, LOGIN)
    for job in (result["job"], renewed["job"]):
        expiry = datetime.fromisoformat(job["lease_expires_at"])
        updated = datetime.fromisoformat(job["updated_at"])
        assert (expiry - updated).total_seconds() == seconds


def test_simultaneous_workers_acquire_exactly_one_claim(claim_db):
    feedback = report(1003)
    requests = [
        args(1003, feedback),
        args(1003, feedback, worker=CLOUD, invocation="cloud-run-1"),
    ]
    barrier = Barrier(2)

    def compete(params):
        barrier.wait(timeout=10)
        try:
            return bool(attempt(params)["acquired"])
        except LifecycleError:
            return False

    with ThreadPoolExecutor(max_workers=2) as pool:
        outcomes = list(pool.map(compete, requests))
    assert sum(outcomes) == 1


def test_different_prs_can_be_claimed_at_once(claim_db):
    one = args(1004, report(1004))
    two = args(1005, report(1005), worker=CLOUD, invocation="cloud-run-1")
    assert attempt(one)["acquired"] is True
    assert attempt(two)["acquired"] is True


def test_expiry_allows_recovery_but_old_claim_cannot_mutate(claim_db):
    feedback = report(1006)
    original = args(1006, feedback)
    result = attempt(original)
    previous = proof(original, result)
    expire(1006)
    next_params = args(1006, feedback, worker=CLOUD, invocation="cloud-run-1")
    recovered = attempt(next_params)
    assert recovered["acquired"] is True
    current = proof(next_params, recovered)
    assert current["generation"] > previous["generation"]
    assert attempt(original)["reason"] == "busy"
    for operation in ("renew_pr_claim", "release_pr_claim", "complete_pr_job"):
        with pytest.raises(LifecycleError):
            dispatch(operation, previous, LOGIN)
    with pytest.raises(LifecycleError):
        dispatch("begin_pr_action", previous | {"action": "mark_ready"}, LOGIN)
    dispatch("renew_pr_claim", current, LOGIN)
    dispatch("release_pr_claim", current, LOGIN)


def test_expired_in_flight_action_blocks_takeover_and_release(claim_db):
    feedback = report(1007)
    original = args(1007, feedback)
    current = proof(original, attempt(original))
    dispatch("begin_pr_action", current | {"action": "mark_ready"}, LOGIN)
    with pytest.raises(LifecycleError):
        dispatch("begin_pr_action", current | {"action": "mark_ready"}, LOGIN)
    with pytest.raises(LifecycleError):
        dispatch("complete_pr_job", current, LOGIN)
    with pytest.raises(LifecycleError):
        dispatch("release_pr_claim", current, LOGIN)
    expire(1007)
    denied(args(1007, feedback, worker=CLOUD, invocation="cloud-run-1"))
    # A second lifecycle job for this same PR must not bypass the in-flight action.
    denied(args(1007, feedback, worker=CLOUD, invocation="cloud-post", job_type=POST_MERGE))


def test_expired_action_can_only_be_cleared_by_verified_original_invocation(claim_db):
    feedback = report(1015)
    original = args(1015, feedback)
    current = proof(original, attempt(original))
    dispatch("begin_pr_action", current | {"action": "mark_ready"}, LOGIN)
    expire(1015)
    with pytest.raises(LifecycleError):
        dispatch("finish_pr_action", current | {"action": "mark_ready", "verified": False}, LOGIN)
    with pytest.raises(LifecycleError):
        dispatch("finish_pr_action", current | {
            "action": "mark_ready", "verified": True, "invocation_id": "different",
        }, LOGIN)
    cloud = args(1015, feedback, worker=CLOUD, invocation="cloud-run-1")
    denied(cloud)
    dispatch("finish_pr_action", current | {"action": "mark_ready", "verified": True}, LOGIN)
    assert attempt(cloud)["acquired"] is True


@pytest.mark.parametrize("job_type,status,action,grace", [
    (READY, "in_progress", "mark_ready", 300),
    (POST_MERGE, "fixed", "sync_fork", 900),
])
def test_stale_action_recovery_requires_both_expiry_and_elapsed_grace(
        claim_db, clock, job_type, status, action, grace):
    pr = 1031
    feedback = report(pr, status=status)
    original = args(pr, feedback, job_type=job_type)
    current = proof(original, attempt(original))
    start = clock[0]
    checkpoint = f"reconcile {action}"
    dispatch("begin_pr_action", current | {"action": action, "checkpoint": checkpoint}, LOGIN)
    cloud = args(pr, feedback, worker=CLOUD, invocation="recovery", job_type=job_type)

    # Even if the lease is already expired, the action's grace period must elapse.
    expire(pr, job_type)
    clock[0] = start + timedelta(seconds=grace - 1, microseconds=999999)
    denied(cloud)
    # At the exact boundary, claim the action for reconciliation without replay.
    clock[0] = start + timedelta(seconds=grace)
    recovered = attempt(cloud)
    assert recovered["acquired"] is True
    assert recovered["reason"] == "reconcile_action"
    job = recovered["job"]
    assert job["active_action"] == action
    assert job["checkpoint"] == checkpoint
    assert job["generation"] > current["generation"]
    assert job["action_started_generation"] == current["generation"]
    active = proof(cloud, recovered)

    for name in ("renew_pr_claim", "release_pr_claim", "complete_pr_job"):
        with pytest.raises(LifecycleError):
            dispatch(name, current, LOGIN)
    for name, extra in (
        ("begin_pr_action", {"action": action}),
        ("finish_pr_action", {"action": action, "verified": True}),
        ("retry_pr_action", {"action": action, "verified_not_applied": True}),
    ):
        with pytest.raises(LifecycleError):
            dispatch(name, current | extra, LOGIN)
    for name in ("release_pr_claim", "complete_pr_job"):
        with pytest.raises(LifecycleError):
            dispatch(name, active, LOGIN)
    with pytest.raises(LifecycleError):
        dispatch("begin_pr_action", active | {"action": action}, LOGIN)
    # Reacquiring with the old invocation cannot displace the new active generation.
    denied(original)
    dispatch("finish_pr_action", active | {"action": action, "verified": True}, LOGIN)
    dispatch("release_pr_claim", active, LOGIN)


def test_elapsed_action_grace_does_not_displace_renewed_lease(claim_db, clock):
    pr = 1032
    feedback = report(pr)
    original = args(pr, feedback)
    current = proof(original, attempt(original))
    start = clock[0]
    dispatch("begin_pr_action", current | {"action": "mark_ready"}, LOGIN)
    clock[0] = start + timedelta(seconds=60)
    dispatch("renew_pr_claim", current, LOGIN)
    cloud = args(pr, feedback, worker=CLOUD, invocation="cloud-renewed")
    clock[0] = start + timedelta(seconds=300)
    denied(cloud)
    clock[0] = start + timedelta(seconds=359, microseconds=999999)
    denied(cloud)
    clock[0] = start + timedelta(seconds=360)
    assert attempt(cloud)["reason"] == "reconcile_action"


def test_retry_permit_is_one_time_across_takeovers(claim_db, clock):
    pr = 1033
    feedback = report(pr)
    original = args(pr, feedback)
    current = proof(original, attempt(original))
    dispatch("begin_pr_action", current | {"action": "mark_ready"}, LOGIN)
    clock[0] += timedelta(seconds=300)
    cloud = args(pr, feedback, worker=CLOUD, invocation="first-recovery")
    recovered = attempt(cloud)
    assert recovered["reason"] == "reconcile_action"
    active = proof(cloud, recovered)
    with pytest.raises(LifecycleError):
        dispatch("retry_pr_action", active | {"action": "mark_ready", "verified_not_applied": False}, LOGIN)
    retried = dispatch("retry_pr_action", active | {
        "action": "mark_ready", "verified_not_applied": True,
    }, LOGIN)["job"]
    assert retried["action_retry_granted"] is True
    assert datetime.fromisoformat(retried["action_started_at"]) == clock[0]
    assert datetime.fromisoformat(retried["lease_expires_at"]) == clock[0] + timedelta(seconds=300)
    with pytest.raises(LifecycleError):
        dispatch("retry_pr_action", active | {"action": "mark_ready", "verified_not_applied": True}, LOGIN)
    clock[0] += timedelta(seconds=300)
    replacement = args(pr, feedback, invocation="second-recovery")
    second = attempt(replacement)
    assert second["reason"] == "reconcile_action"
    assert second["job"]["action_retry_granted"] is True
    second_proof = proof(replacement, second)
    with pytest.raises(LifecycleError):
        dispatch("retry_pr_action", second_proof | {"action": "mark_ready", "verified_not_applied": True}, LOGIN)
    with pytest.raises(LifecycleError):
        dispatch("finish_pr_action", active | {"action": "mark_ready", "verified": True}, LOGIN)
    dispatch("finish_pr_action", second_proof | {"action": "mark_ready", "verified": True}, LOGIN)
    dispatch("complete_pr_job", second_proof, LOGIN)


def test_closed_feedback_recovery_finishes_without_retrying_close(claim_db, clock):
    pr = 1034
    feedback = report(pr, status="fixed")
    original = args(pr, feedback, job_type=POST_MERGE)
    current = proof(original, attempt(original))
    dispatch("begin_pr_action", current | {"action": "close_feedback"}, LOGIN)
    apply_close(
        feedback,
        FeedbackClose(
            status="closed",
            pr_details=f"https://github.com/Jayesh-Gaming-World/Game-Arena/pull/{pr}",
            fixer_actor=ACTOR,
        ),
        f"{LOGIN} (GitHub)",
    )
    clock[0] += timedelta(seconds=900)
    cloud = args(pr, feedback, worker=CLOUD, invocation="closed-reconciliation", job_type=POST_MERGE)
    denied(cloud | {"head_sha": OTHER_HEAD})
    recovered = attempt(cloud)
    assert recovered["reason"] == "reconcile_action"
    active = proof(cloud, recovered)
    with pytest.raises(LifecycleError):
        dispatch("retry_pr_action", active | {"action": "close_feedback", "verified_not_applied": True}, LOGIN)
    dispatch("finish_pr_action", active | {"action": "close_feedback", "verified": True}, LOGIN)
    # A crash after verified finish but before complete needs only bookkeeping.
    clock[0] += timedelta(seconds=900)
    finalizer = cloud | {"invocation_id": "closed-bookkeeping"}
    final_claim = attempt(finalizer)
    assert final_claim["reason"] == "acquired"
    assert final_claim["job"]["active_action"] is None
    assert final_claim["job"]["last_verified_action"] == "close_feedback"
    final_proof = proof(finalizer, final_claim)
    assert final_proof["generation"] > active["generation"]
    with pytest.raises(LifecycleError):
        dispatch("complete_pr_job", active, LOGIN)
    with pytest.raises(LifecycleError):
        dispatch("begin_pr_action", final_proof | {"action": "close_feedback"}, LOGIN)
    dispatch("complete_pr_job", final_proof, LOGIN)
    assert attempt(cloud | {"invocation_id": "do-not-repeat"})["reason"] == "completed"


def test_same_invocation_can_supersede_ready_head_without_inflight_action(claim_db, clock):
    pr = 1035
    feedback = report(pr)
    original = args(pr, feedback)
    current = proof(original, attempt(original))
    dispatch("begin_pr_action", current | {"action": "mark_ready", "checkpoint": "old evidence"}, LOGIN)
    changed = original | {"head_sha": OTHER_HEAD, "eligible_at": clock[0].isoformat()}
    denied(changed)
    dispatch("finish_pr_action", current | {"action": "mark_ready", "verified": True}, LOGIN)
    clock[0] += timedelta(seconds=1)
    changed["eligible_at"] = clock[0].isoformat()
    denied(changed | {"invocation_id": "different"})
    superseded = attempt(changed)
    assert superseded["acquired"] is True
    fresh = proof(changed, superseded)
    assert fresh["generation"] > current["generation"]
    assert superseded["job"]["last_verified_action"] is None
    assert superseded["job"]["checkpoint"] is None
    for old in (current, fresh | {"head_sha": HEAD}):
        with pytest.raises(LifecycleError):
            dispatch("renew_pr_claim", old, LOGIN)
    with pytest.raises(LifecycleError):
        dispatch("complete_pr_job", fresh, LOGIN)
    dispatch("begin_pr_action", fresh | {"action": "mark_ready"}, LOGIN)
    dispatch("finish_pr_action", fresh | {"action": "mark_ready", "verified": True}, LOGIN)
    dispatch("complete_pr_job", fresh, LOGIN)


@pytest.mark.parametrize("invalid", [
    {"pr_number": True}, {"pr_number": 0}, {"feedback_id": True},
    {"head_sha": "abc"}, {"head_sha": "g" * 40},
    {"job_type": "merge"}, {"worker_id": "other"},
    {"invocation_id": ""}, {"invocation_id": "x" * 129},
    {"eligible_at": "not-a-date"}, {"eligible_at": "2026-01-01T00:00:00"},
    {"eligible_at": "9999-01-01T00:00:00+00:00"},
    {"actor": "!"}, {"unexpected": 1},
])
def test_invalid_claim_input_is_rejected(claim_db, invalid):
    params = args(1036, report(1036))
    with pytest.raises(LifecycleError):
        attempt(params | invalid)


def test_invalid_mutation_proof_is_rejected(claim_db):
    params = args(1037, report(1037))
    current = proof(params, attempt(params))
    missing_head = {k: v for k, v in current.items() if k != "head_sha"}
    for bad in (missing_head, current | {"head_sha": OTHER_HEAD},
                current | {"generation": True}, current | {"generation": 0},
                current | {"checkpoint": "x" * 1001}, current | {"checkpoint": None}):
        with pytest.raises(LifecycleError):
            dispatch("renew_pr_claim", bad, LOGIN)
    dispatch("renew_pr_claim", current, LOGIN)


def test_post_merge_completion_requires_actual_closed_feedback(claim_db):
    feedback = report(1016, status="fixed")
    params = args(1016, feedback, job_type=POST_MERGE)
    current = proof(params, attempt(params))
    dispatch("begin_pr_action", current | {"action": "close_feedback"}, LOGIN)
    with pytest.raises(LifecycleError):
        dispatch("finish_pr_action", current | {"action": "close_feedback", "verified": True}, LOGIN)
    with pytest.raises(LifecycleError):
        dispatch("complete_pr_job", current, LOGIN)
    apply_close(
        feedback,
        FeedbackClose(
            status="closed",
            pr_details="https://github.com/Jayesh-Gaming-World/Game-Arena/pull/1016",
            fixer_actor=ACTOR,
        ),
        f"{LOGIN} (GitHub)",
    )
    dispatch("finish_pr_action", current | {"action": "close_feedback", "verified": True}, LOGIN)
    dispatch("complete_pr_job", current, LOGIN)
    denied(args(1016, feedback, job_type=POST_MERGE, worker=CLOUD, invocation="cloud-run-1"))


def test_same_pr_cannot_claim_both_job_types(claim_db):
    feedback = report(1008)
    assert attempt(args(1008, feedback))["acquired"] is True
    denied(args(1008, feedback, worker=CLOUD, invocation="cloud-post", job_type=POST_MERGE))


def test_fork_sync_action_lock_is_shared_by_contributors_jobs(claim_db, clock):
    p1 = args(1009, report(1009, status="fixed"), job_type=POST_MERGE)
    p2 = args(1010, report(1010, status="fixed", actor="claude"), worker=CLOUD,
              invocation="cloud-run-1", job_type=POST_MERGE, actor="claude")
    first = proof(p1, attempt(p1))
    second = proof(p2, attempt(p2))
    dispatch("begin_pr_action", first | {"action": "sync_fork"}, LOGIN)
    with pytest.raises(LifecycleError):
        dispatch("begin_pr_action", second | {"action": "sync_fork"}, LOGIN)
    # Let the fork lock go stale while the other job remains actively claimed.
    clock[0] += timedelta(seconds=600)
    dispatch("renew_pr_claim", second, LOGIN)
    clock[0] += timedelta(seconds=300)
    with pytest.raises(LifecycleError):
        dispatch("begin_pr_action", second | {"action": "sync_fork"}, LOGIN)
    takeover = p1 | {"worker_id": CLOUD, "invocation_id": "recover-fork"}
    recovered = attempt(takeover)
    assert recovered["reason"] == "reconcile_action"
    recovery_proof = proof(takeover, recovered)
    with pytest.raises(LifecycleError):
        dispatch("finish_pr_action", first | {"action": "sync_fork", "verified": True}, LOGIN)
    with pytest.raises(LifecycleError):
        dispatch("begin_pr_action", second | {"action": "sync_fork"}, LOGIN)
    # Recovery preserves the shared reservation until verified finish.
    dispatch("finish_pr_action", recovery_proof | {"action": "sync_fork", "verified": True}, LOGIN)
    dispatch("begin_pr_action", second | {"action": "sync_fork"}, LOGIN)
    dispatch("finish_pr_action", second | {"action": "sync_fork", "verified": True}, LOGIN)


def test_completed_revision_cannot_be_claimed_again(claim_db):
    feedback = report(1011)
    original = args(1011, feedback)
    current = proof(original, attempt(original))
    with pytest.raises(LifecycleError):
        dispatch("complete_pr_job", current, LOGIN)
    dispatch("begin_pr_action", current | {"action": "mark_ready"}, LOGIN)
    dispatch("finish_pr_action", current | {"action": "mark_ready", "verified": True}, LOGIN)
    dispatch("complete_pr_job", current, LOGIN)
    denied(args(1011, feedback, worker=CLOUD, invocation="cloud-run-1"))
    fresh = attempt(args(1011, feedback, head=OTHER_HEAD, invocation="local-run-2",
                         eligible_at=eligible(0)))
    assert fresh["acquired"] is True


def test_actor_login_and_feedback_status_are_validated(claim_db):
    feedback = report(1012)
    owned = args(1012, feedback)
    denied(owned, login="other-contributor")
    denied(owned | {"actor": "claude"})
    unclaimed_feedback = report(1013, status="open")
    denied(args(1013, unclaimed_feedback))
    assert attempt(owned)["acquired"] is True
    # Reading as another login or actor must not disclose this contributor's claims.
    for login, actor in (("other-contributor", ACTOR), (LOGIN, "claude")):
        listing = dispatch("list_pr_jobs", {"actor": actor}, login)
        assert not listing["jobs"]
        try:
            result = dispatch("get_pr_job", {"actor": actor, "pr_number": 1012, "job_type": READY}, login)
        except LifecycleError:
            continue
        assert not result.get("job")


def test_mcp_tools_enforce_auth_and_writer_scope(client, github):
    with db.get_connection() as connection:
        connection.execute("TRUNCATE pr_lifecycle_jobs")
    feedback = report(1020)
    claim = args(1020, feedback)
    payload = {"name": "claim_pr_job", "arguments": claim}
    assert rpc(client, "invalid-token", "tools/call", payload).status_code == 401

    _, reader = sign_in(client, github, "readerdev")
    response = call(client, reader["access_token"], "claim_pr_job", **claim)
    assert response["isError"] is True
    assert "Insufficient scope" in response["content"][0]["text"]

    _, other = sign_in(client, github, "second-writer")
    response = call(client, other["access_token"], "claim_pr_job", **claim)
    assert response["isError"] or response["structuredContent"]["acquired"] is False

    _, owner = sign_in(client, github, LOGIN)
    token = owner["access_token"]
    tools = {tool["name"] for tool in rpc(client, token, "tools/list").json()["result"]["tools"]}
    assert {"claim_pr_job", "begin_pr_action", "finish_pr_action", "retry_pr_action", "complete_pr_job"} <= tools
    response = call(client, token, "claim_pr_job", **claim)
    assert response["isError"] is False and response["structuredContent"]["acquired"] is True
    denied_response = call(client, token, "claim_pr_job", **(claim | {"worker_id": CLOUD, "invocation_id": "second"}))
    assert denied_response["isError"] or denied_response["structuredContent"]["acquired"] is False


# address_ci_failures (feedback #331) ---------------------------------------

FIX = "address_ci_failures"


def finish_fix(pr, feedback, job_type=FIX):
    params = args(pr, feedback, job_type=job_type)
    current = proof(params, attempt(params))
    dispatch("begin_pr_action", current | {"action": "mark_ready"}, LOGIN)
    dispatch("finish_pr_action", current | {"action": "mark_ready", "verified": True}, LOGIN)
    dispatch("complete_pr_job", current, LOGIN)
    return current


def test_address_ci_failures_claim_uses_ready_lease_and_mark_ready(claim_db):
    feedback = report(3311)
    claimed = attempt(args(3311, feedback, job_type=FIX))
    assert claimed["acquired"] is True
    assert claimed["job"]["job_type"] == FIX
    lease = datetime.fromisoformat(claimed["job"]["lease_expires_at"])
    claimed_at = datetime.fromisoformat(claimed["job"]["claimed_at"])
    assert timedelta(seconds=290) <= lease - claimed_at <= timedelta(seconds=300)
    current = proof(args(3311, feedback, job_type=FIX), claimed)
    dispatch("begin_pr_action", current | {"action": "mark_ready"}, LOGIN)
    dispatch("finish_pr_action", current | {"action": "mark_ready", "verified": True}, LOGIN)
    done = dispatch("complete_pr_job", current, LOGIN)
    assert done["job"]["completed_at"] is not None
    # Cloud standby still waits five minutes of eligibility.
    other = report(3312)
    early = attempt(args(3312, other, job_type=FIX, worker=CLOUD, eligible_at=eligible(1)))
    assert early["acquired"] is False and early["reason"] == "too_soon"


def test_ready_for_review_is_a_deprecated_alias(claim_db):
    feedback = report(3313)
    claimed = attempt(args(3313, feedback, job_type=LEGACY_READY))
    assert claimed["acquired"] is True and claimed["job"]["job_type"] == FIX
    # Follow-up calls may use either name for the same claim.
    current = proof(args(3313, feedback, job_type=FIX), claimed)
    dispatch("begin_pr_action", current | {"action": "mark_ready"}, LOGIN)
    legacy = proof(args(3313, feedback, job_type=LEGACY_READY), claimed)
    dispatch("finish_pr_action", legacy | {"action": "mark_ready", "verified": True}, LOGIN)
    dispatch("complete_pr_job", legacy, LOGIN)
    job = dispatch("get_pr_job", {"actor": ACTOR, "pr_number": 3313, "job_type": LEGACY_READY}, LOGIN)
    assert job["job"]["job_type"] == FIX and job["job"]["completed_at"] is not None
    schema = next(t for t in pr_lifecycle.TOOL_DEFINITIONS if t["name"] == "claim_pr_job")
    assert "ready_for_review" in schema["properties"]["job_type"]["enum"]
    assert "deprecated" in schema["properties"]["job_type"]["description"]


def test_stored_legacy_ready_rows_are_migrated(claim_db):
    feedback = report(3314)
    finish_fix(3314, feedback, job_type=LEGACY_READY)
    with db.get_connection() as connection:
        connection.execute("UPDATE pr_lifecycle_jobs SET job_type = 'ready_for_review' WHERE pr_number = 3314")
    pr_lifecycle.init_pr_lifecycle()
    with db.get_connection() as connection:
        kinds = [r["job_type"] for r in connection.execute(
            "SELECT job_type FROM pr_lifecycle_jobs WHERE pr_number = 3314").fetchall()]
    assert kinds == [FIX]
    # A legacy row written later by an older instance is folded in on access.
    with db.get_connection() as connection:
        connection.execute("UPDATE pr_lifecycle_jobs SET job_type = 'ready_for_review' WHERE pr_number = 3314")
    again = attempt(args(3314, feedback, job_type=FIX, invocation="local-run-2", eligible_at=eligible(0)))
    assert again["acquired"] is False and again["reason"] == "completed"


def test_completed_fix_same_head_reclaims_when_pr_is_draft(claim_db, monkeypatch):
    feedback = report(3315)
    finish_fix(3315, feedback)
    blocked = attempt(args(3315, feedback, invocation="local-run-2", eligible_at=eligible(0)))
    assert blocked["acquired"] is False and blocked["reason"] == "completed"
    seen = []
    monkeypatch.setattr(pr_lifecycle, "_github_pr_is_draft",
                        lambda pr_number, head_sha: seen.append((pr_number, head_sha)) or True)
    with pytest.raises(LifecycleError):
        attempt(args(3315, feedback, invocation="stale", eligible_at=eligible(30)))
    again = attempt(args(3315, feedback, job_type=LEGACY_READY, invocation="local-run-3", eligible_at=eligible(0)))
    assert again["acquired"] is True and again["job"]["job_type"] == FIX
    assert seen and seen[-1] == (3315, HEAD)
    # Exactly one live claim: a second worker is denied while the lease is active.
    busy = attempt(args(3315, feedback, worker=CLOUD, invocation="cloud-run-9", eligible_at=eligible(0)))
    assert busy["acquired"] is False and busy["reason"] == "busy"


def test_concurrent_fix_claims_grant_exactly_one(claim_db):
    feedback = report(3316)
    barrier = Barrier(2)

    def run(job_type, invocation):
        barrier.wait()
        return attempt(args(3316, feedback, job_type=job_type, invocation=invocation))

    with ThreadPoolExecutor(max_workers=2) as pool:
        results = [f.result() for f in [pool.submit(run, FIX, "local-a"), pool.submit(run, LEGACY_READY, "local-b")]]
    assert sorted(r["acquired"] for r in results) == [False, True]


@pytest.fixture
def delegated_repair(claim_db, monkeypatch):
    from app.mcp_oauth import Identity, WRITE
    pr = 1432
    feedback_id = report(pr)
    with db.get_connection() as connection:
        connection.execute(
            "TRUNCATE pr_repair_delegations, pr_repair_provenance, pr_repair_delegation_audit, pr_repair_claim_audit RESTART IDENTITY")
        original_owner_id = connection.execute(
            "SELECT mcp_github_user_id FROM approved_contributors WHERE github_login_lower = %s", (LOGIN,)
        ).fetchone()["mcp_github_user_id"]
        connection.execute("""
            UPDATE approved_contributors SET mcp_github_user_id = '1234'
            WHERE github_login_lower = %s
        """, (LOGIN,))
        connection.execute("""
            INSERT INTO approved_contributors
                (github_login, github_login_lower, role, status, added_by, mcp_github_user_id)
            VALUES ('delegate-user', 'delegate-user', 'owner', 'active', 'test', '5678')
            ON CONFLICT(github_login_lower) DO UPDATE
                SET role = 'owner', status = 'active', mcp_github_user_id = '5678'
        """)
    raw = {
        "number": pr, "body": f"Feedback: `#{feedback_id}`\nLifecycle-Owner: {LOGIN} ({ACTOR})",
        "state": "open", "draft": True, "labels": [], "mergeable": False,
        "base": {"repo": {"full_name": pr_lifecycle.REPOSITORY}, "ref": "main"},
        "head": {"repo": {"full_name": pr_lifecycle.REPOSITORY}, "ref": "repair-branch", "sha": HEAD},
        "user": {"type": "User", "login": LOGIN, "id": 1234},
    }
    monkeypatch.setattr(pr_lifecycle, "_fetch_repair_pr", lambda number: raw)
    identity = Identity("delegate-user", "5678", frozenset({WRITE}))
    params = args(pr, feedback_id, actor="delegate-bot", invocation="delegate-invocation")
    def invoke(name, payload):
        return dispatch(name, payload, identity.login, identity=identity)
    monkeypatch.setattr(pr_lifecycle, "_fetch_repair_comments", lambda number: [])
    try:
        yield pr, feedback_id, raw, params, identity, invoke
    finally:
        with db.get_connection() as connection:
            connection.execute("TRUNCATE pr_repair_delegations, pr_repair_provenance, pr_repair_delegation_audit, pr_repair_claim_audit RESTART IDENTITY")
            connection.execute("DELETE FROM approved_contributors WHERE github_login_lower = 'delegate-user'")
            connection.execute(
                "UPDATE approved_contributors SET mcp_github_user_id = %s WHERE github_login_lower = %s",
                (original_owner_id, LOGIN),
            )


def test_delegation_default_off_shared_claim_disable_and_owner_preserved(delegated_repair):
    pr, feedback_id, raw, params, identity, invoke = delegated_repair
    # Under shared maintainer ownership (#411), any active maintainer can claim without per-PR opt-in.
    result = invoke("claim_pr_job", params)
    assert result["acquired"] is True
    job = result["job"]
    assert (job["owner_login"], job["actor"]) == (LOGIN, ACTOR)
    assert (job["executor_login"], job["executor_actor"], job["executor_github_user_id"]) == (
        identity.login, params["actor"], identity.user_id)
    # Matching worker/invocation strings do not grant a different actor the claim proof.
    owner = args(pr, feedback_id, invocation=params["invocation_id"])
    assert attempt(owner)["reason"] == "busy"
    assert "invocation_id" not in attempt(owner)["job"]
    with pytest.raises(LifecycleError):
        dispatch("renew_pr_claim", proof(owner, result), LOGIN)
    assert pr_lifecycle.set_repair_delegation(pr, True, "developer:7")["enabled"] is True
    assert pr_lifecycle.set_repair_delegation(pr, False, "developer:7")["enabled"] is False
    assert invoke("renew_pr_claim", proof(params, result))["job"]["generation"] == job["generation"]
    assert invoke("claim_pr_job", params)["reason"] == "already_acquired"
    released = invoke("release_pr_claim", proof(params, result))["job"]
    assert all(released[key] is None for key in ("executor_login", "executor_actor", "executor_github_user_id"))
    assert invoke("get_pr_job", {"pr_number": pr, "job_type": READY, "actor": params["actor"]})["job"]["pr_number"] == pr
    assert attempt(owner)["acquired"] is True
    with db.get_connection() as connection:
        setting = connection.execute("SELECT * FROM pr_repair_delegations WHERE pr_number = %s", (pr,)).fetchone()
        assert setting["changed_by"] == "developer:7"
        assert pr_lifecycle._feedback(connection, feedback_id, LOGIN, ACTOR) == "in_progress"


def test_delegated_claim_audit_preserves_no_push_release_and_ignores_idempotent_retry(delegated_repair):
    pr, feedback_id, raw, params, identity, invoke = delegated_repair
    pr_lifecycle.set_repair_delegation(pr, True, "developer:7")
    acquired = invoke("claim_pr_job", params)
    initial = proof(params, acquired)
    assert invoke("claim_pr_job", params)["reason"] == "already_acquired"
    invoke("release_pr_claim", initial)
    with pytest.raises(LifecycleError):
        invoke("release_pr_claim", initial)
    with db.get_connection() as connection:
        rows = connection.execute(
            "SELECT * FROM pr_repair_claim_audit WHERE pr_number = %s ORDER BY id", (pr,)
        ).fetchall()
        assert [(row["generation"], row["event"]) for row in rows] == [
            (initial["generation"], "acquired"), (initial["generation"], "released")]
        for row in rows:
            assert (row["owner_login"], row["owner_actor"], row["feedback_id"]) == (LOGIN, ACTOR, feedback_id)
            assert (row["executor_login"], row["executor_actor"], row["executor_github_user_id"]) == (
                identity.login, params["actor"], identity.user_id)
            assert row["head_sha"] == HEAD
            assert "invocation_id" not in row and "checkpoint" not in row
        assert connection.execute(
            "SELECT COUNT(*) AS count FROM pr_repair_provenance WHERE pr_number = %s", (pr,)
        ).fetchone()["count"] == 0


def test_delegation_provenance_exact_head_and_mark_ready(delegated_repair):
    pr, feedback_id, raw, params, identity, invoke = delegated_repair
    pr_lifecycle.set_repair_delegation(pr, True, "developer:7")
    result = invoke("claim_pr_job", params)
    old_proof = proof(params, result)
    raw["head"]["sha"] = OTHER_HEAD
    with pytest.raises(LifecycleError, match="provenance"):
        invoke("claim_pr_job", params | {"head_sha": OTHER_HEAD})
    raw["head"]["sha"] = HEAD
    invoke("begin_pr_action", old_proof | {"action": "push_delegated_head", "candidate_head_sha": OTHER_HEAD})
    assert pr_lifecycle.get_repair_provenance(pr, HEAD) is None
    assert pr_lifecycle.get_repair_provenance(pr + 1, OTHER_HEAD) is None
    assert pr_lifecycle.get_repair_provenance(pr, OTHER_HEAD) == {
        "repository": pr_lifecycle.REPOSITORY, "pr_number": pr, "head_sha": OTHER_HEAD,
        "owner_login": LOGIN, "owner_actor": ACTOR, "delegate_login": identity.login,
        "delegate_github_user_id": identity.user_id,
    }
    with pytest.raises(LifecycleError, match="expected repair revision"):
        invoke("finish_pr_action", old_proof | {"action": "push_delegated_head", "verified": True})
    pr_lifecycle.set_repair_delegation(pr, False, "developer:7")
    raw["head"]["sha"] = OTHER_HEAD
    invoke("finish_pr_action", old_proof | {"action": "push_delegated_head", "verified": True})
    advanced = params | {"head_sha": OTHER_HEAD}
    new_claim = invoke("claim_pr_job", advanced)
    assert new_claim["job"]["generation"] > result["job"]["generation"]
    with pytest.raises(LifecycleError, match="stale"):
        invoke("renew_pr_claim", old_proof)
    new_proof = proof(advanced, new_claim)
    invoke("begin_pr_action", new_proof | {"action": "mark_ready"})
    with pytest.raises(LifecycleError):
        invoke("finish_pr_action", new_proof | {"action": "mark_ready", "verified": True})
    raw["draft"] = False
    invoke("finish_pr_action", new_proof | {"action": "mark_ready", "verified": True})
    invoke("complete_pr_job", new_proof)
    assert pr_lifecycle.get_repair_provenance(pr, OTHER_HEAD)["delegate_github_user_id"] == identity.user_id
    with db.get_connection() as connection:
        history = connection.execute(
            "SELECT * FROM pr_repair_claim_audit WHERE pr_number = %s ORDER BY id", (pr,)
        ).fetchall()
        assert [(event["event"], event["generation"], event["head_sha"]) for event in history] == [
            ("acquired", old_proof["generation"], HEAD),
            ("acquired", new_proof["generation"], OTHER_HEAD),
            ("completed", new_proof["generation"], OTHER_HEAD)]
        assert all(event["executor_login"] == identity.login for event in history)


def test_delegation_owner_delegate_concurrent_and_revocation(delegated_repair):
    pr, feedback_id, raw, params, identity, invoke = delegated_repair
    pr_lifecycle.set_repair_delegation(pr, True, "developer:7")
    gate = Barrier(2)
    def owner_claim():
        gate.wait()
        return attempt(args(pr, feedback_id))
    def delegate_claim():
        gate.wait()
        return invoke("claim_pr_job", params)
    with ThreadPoolExecutor(max_workers=2) as pool:
        owner_future = pool.submit(owner_claim)
        delegate_future = pool.submit(delegate_claim)
        owner_result, delegate_result = owner_future.result(), delegate_future.result()
    assert sum(result["acquired"] for result in (owner_result, delegate_result)) == 1
    if owner_result["acquired"]:
        dispatch("release_pr_claim", proof(args(pr, feedback_id), owner_result), LOGIN)
        delegate_result = invoke("claim_pr_job", params)
    with db.get_connection() as connection:
        connection.execute(
            "UPDATE approved_contributors SET status='revoked' WHERE github_login_lower = %s",
            (identity.login,))
    with pytest.raises(LifecycleError, match="active maintainer"):
        invoke("renew_pr_claim", proof(params, delegate_result))
    expire(pr)
    assert attempt(args(pr, feedback_id, invocation="owner-recovery"))["acquired"] is True


def test_delegation_rejects_fork_non_draft_and_wrong_feedback(delegated_repair):
    pr, feedback_id, raw, params, identity, invoke = delegated_repair
    # Under shared maintainer ownership (#411), fork PRs are eligible for maintainer pickup.
    raw["head"]["repo"]["full_name"] = "fork/Game-Arena"
    assert pr_lifecycle.set_repair_delegation(pr, True, "developer:7")["enabled"] is True
    raw["head"]["repo"]["full_name"] = pr_lifecycle.REPOSITORY
    raw["draft"] = False
    with pytest.raises(LifecycleError, match="eligible"):
        invoke("claim_pr_job", params)
    raw["draft"] = True
    with pytest.raises(LifecycleError, match="feedback"):
        invoke("claim_pr_job", params | {"feedback_id": feedback_id + 1})
    raw["labels"] = [{"name": "ci:admitted"}]
    with pytest.raises(LifecycleError, match="eligible"):
        invoke("claim_pr_job", params)



def test_delegation_rejects_initial_draft_and_untrusted_sendback(delegated_repair, monkeypatch):
    pr, feedback_id, raw, params, identity, invoke = delegated_repair
    raw["mergeable"] = True
    # Under shared maintainer ownership (#411), an active maintainer may claim an open draft PR without waiting for a send-back comment.
    assert invoke("claim_pr_job", params)["acquired"] is True


def test_shared_ownership_cancels_stale_mark_ready_on_moved_head_and_allows_post_merge_close(delegated_repair):
    pr, feedback_id, raw, params, identity, invoke = delegated_repair
    owner_claim = attempt(args(pr, feedback_id))
    assert owner_claim["acquired"] is True
    dispatch("begin_pr_action", proof(args(pr, feedback_id), owner_claim) | {"action": "mark_ready"}, LOGIN)
    _expire_delegated_action(pr)
    # Even if another commit landed on the draft branch while the old mark_ready lock was stuck,
    # an active maintainer can take over reconciliation and cancel the verified-unapplied mark_ready lock.
    raw["head"]["sha"] = OTHER_HEAD
    recovery = invoke("claim_pr_job", params | {"head_sha": OTHER_HEAD, "invocation_id": "maint-reconcile"})
    assert recovery["acquired"] is True and recovery["reason"] == "reconcile_action"
    cleared = invoke("cancel_pr_action", proof(params | {"head_sha": OTHER_HEAD, "invocation_id": "maint-reconcile"}, recovery) | {
        "action": "mark_ready", "verified_not_applied": True,
    })
    assert cleared["job"]["active_action"] is None
    invoke("release_pr_claim", proof(params | {"head_sha": OTHER_HEAD, "invocation_id": "maint-reconcile"}, recovery))
    # Any active maintainer can also claim post_merge_verification and close the PR-backed feedback.
    with db.get_connection() as connection:
        connection.execute("UPDATE feedback SET status = 'fixed' WHERE id = %s", (feedback_id,))
    raw["state"] = "closed"
    raw["merged"] = True
    pm_params = {"pr_number": pr, "job_type": pr_lifecycle.POST_MERGE, "feedback_id": feedback_id,
                 "actor": params["actor"], "head_sha": OTHER_HEAD, "worker_id": "local-primary",
                 "invocation_id": "pm-1", "eligible_at": params["eligible_at"]}
    pm = invoke("claim_pr_job", pm_params)
    assert pm["acquired"] is True
    assert pm["job"]["executor_login"] == identity.login
    pr_lifecycle.require_post_merge_claim_to_close(feedback_id, identity.login, f"PR #{pr}", claim_id=pm["job"]["generation"])


def _expire_delegated_action(pr):
    with db.get_connection() as connection:
        connection.execute("""
            UPDATE pr_lifecycle_jobs SET lease_expires_at = clock_timestamp() - interval '10 minutes',
                action_started_at = clock_timestamp() - interval '10 minutes' WHERE pr_number = %s
        """, (pr,))


def test_recovery_cancels_unapplied_revoked_delegate_candidate_only_after_exact_readback(delegated_repair, monkeypatch):
    from app.mcp_oauth import Identity, WRITE
    pr, feedback_id, raw, params, identity, invoke = delegated_repair
    pr_lifecycle.set_repair_delegation(pr, True, "developer:7")
    initial = proof(params, invoke("claim_pr_job", params))
    invoke("begin_pr_action", initial | {"action": pr_lifecycle.PUSH_REPAIR, "candidate_head_sha": OTHER_HEAD})
    cancel = {"action": pr_lifecycle.PUSH_REPAIR, "verified_not_applied": True}
    with pytest.raises(LifecycleError, match="reconciliation generation"):
        invoke("cancel_pr_action", initial | cancel)
    with db.get_connection() as connection:
        connection.execute("UPDATE approved_contributors SET status='revoked' WHERE github_login_lower = %s", (identity.login,))
    assert pr_lifecycle.get_repair_provenance(pr, OTHER_HEAD) is None
    pr_lifecycle.set_repair_delegation(pr, False, "developer:7")
    owner_id = Identity(LOGIN, "1234", frozenset({WRITE}))
    owner_params = args(pr, feedback_id, invocation="owner-recovery")
    def owner(name, payload):
        return dispatch(name, payload, LOGIN, identity=owner_id)
    assert owner("claim_pr_job", owner_params)["reason"] == "action_in_flight"
    _expire_delegated_action(pr)
    takeover = owner("claim_pr_job", owner_params)
    assert takeover["reason"] == "reconcile_action"
    recovery = proof(owner_params, takeover)
    with pytest.raises(LifecycleError, match="original candidate committer"):
        owner("retry_pr_action", recovery | cancel)
    with pytest.raises(LifecycleError, match="unresolved action"):
        owner("release_pr_claim", recovery)
    with pytest.raises(LifecycleError, match="verified_not_applied"):
        owner("cancel_pr_action", recovery | cancel | {"verified_not_applied": False})
    with pytest.raises(LifecycleError, match="authenticated active maintainer"):
        dispatch("cancel_pr_action", recovery | cancel, LOGIN)
    for head in (OTHER_HEAD, "c" * 40):
        raw["head"]["sha"] = head
        with pytest.raises(LifecycleError, match="expected repair revision"):
            owner("cancel_pr_action", recovery | cancel)
    raw["head"]["sha"] = OTHER_HEAD
    with pytest.raises(LifecycleError, match="revoked delegated push provenance"):
        owner("finish_pr_action", recovery | {"action": pr_lifecycle.PUSH_REPAIR, "verified": True})
    raw["head"]["sha"] = HEAD
    with monkeypatch.context() as unavailable:
        def fail(_):
            raise LifecycleError("GitHub unavailable")
        unavailable.setattr(pr_lifecycle, "_fetch_repair_pr", fail)
        with pytest.raises(LifecycleError, match="GitHub unavailable"):
            owner("cancel_pr_action", recovery | cancel)
    cancelled = owner("cancel_pr_action", recovery | cancel)["job"]
    assert cancelled["active_action"] is None
    assert cancelled["candidate_head_sha"] is None
    assert pr_lifecycle.get_repair_provenance(pr, OTHER_HEAD) is None
    with db.get_connection() as connection:
        provenance = connection.execute("SELECT * FROM pr_repair_provenance WHERE pr_number = %s", (pr,)).fetchone()
        assert provenance["cancelled_at"] is not None and not provenance["verified"]
    with pytest.raises(LifecycleError):
        invoke("finish_pr_action", initial | {"action": pr_lifecycle.PUSH_REPAIR, "verified": True})
    owner("release_pr_claim", recovery)
    with db.get_connection() as connection:
        history = connection.execute(
            "SELECT * FROM pr_repair_claim_audit WHERE pr_number = %s ORDER BY id", (pr,)
        ).fetchall()
        assert [(event["event"], event["generation"], event["executor_login"]) for event in history] == [
            ("acquired", initial["generation"], identity.login),
            ("reconciled", recovery["generation"], LOGIN),
            ("released", recovery["generation"], LOGIN)]
        assert all(event["head_sha"] == HEAD for event in history)
    assert owner("claim_pr_job", args(pr, feedback_id, invocation="new-repair"))["acquired"]


def test_recovery_retry_cannot_cancel_until_a_later_generation(delegated_repair):
    pr, feedback_id, raw, params, identity, invoke = delegated_repair
    pr_lifecycle.set_repair_delegation(pr, True, "developer:7")
    initial = proof(params, invoke("claim_pr_job", params))
    push = {"action": pr_lifecycle.PUSH_REPAIR, "candidate_head_sha": OTHER_HEAD}
    invoke("begin_pr_action", initial | push)
    _expire_delegated_action(pr)
    retry_params = params | {"invocation_id": "retry-original"}
    retry = proof(retry_params, invoke("claim_pr_job", retry_params))
    assert pr_lifecycle.get_repair_provenance(pr, OTHER_HEAD) is None
    cancel = {"action": pr_lifecycle.PUSH_REPAIR, "verified_not_applied": True}
    invoke("retry_pr_action", retry | cancel)
    assert pr_lifecycle.get_repair_provenance(pr, OTHER_HEAD) is not None
    with pytest.raises(LifecycleError, match="retry is in flight"):
        invoke("cancel_pr_action", retry | cancel)
    _expire_delegated_action(pr)
    later_params = params | {"invocation_id": "another-recovery"}
    later = proof(later_params, invoke("claim_pr_job", later_params))
    assert invoke("cancel_pr_action", later | cancel)["job"]["active_action"] is None
    with pytest.raises(LifecycleError, match="Candidate provenance already exists"):
        invoke("begin_pr_action", later | push)
    invoke("begin_pr_action", later | push | {"candidate_head_sha": "c" * 40})


def test_verified_provenance_survives_revocation_and_toggle_audit_is_append_only(delegated_repair):
    pr, feedback_id, raw, params, identity, invoke = delegated_repair
    first = pr_lifecycle.set_repair_delegation(pr, True, "developer:7")
    assert pr_lifecycle.set_repair_delegation(pr, True, "developer:8") == first
    initial = proof(params, invoke("claim_pr_job", params))
    invoke("begin_pr_action", initial | {"action": pr_lifecycle.PUSH_REPAIR, "candidate_head_sha": OTHER_HEAD})
    raw["head"]["sha"] = OTHER_HEAD
    invoke("finish_pr_action", initial | {"action": pr_lifecycle.PUSH_REPAIR, "verified": True})
    invoke("release_pr_claim", initial)
    verified = pr_lifecycle.get_repair_provenance(pr, OTHER_HEAD)
    off = pr_lifecycle.set_repair_delegation(pr, False, "developer:8")
    assert pr_lifecycle.set_repair_delegation(pr, False, "developer:7") == off
    pr_lifecycle.set_repair_delegation(pr, True, "developer:9")
    with db.get_connection() as connection:
        connection.execute("UPDATE approved_contributors SET status='revoked' WHERE github_login_lower = %s", (identity.login,))
        rows = connection.execute("SELECT * FROM pr_repair_delegation_audit WHERE pr_number = %s ORDER BY id", (pr,)).fetchall()
        assert [(row["previous_enabled"], row["enabled"], row["changed_by"]) for row in rows] == [
            (False, True, "developer:7"), (True, False, "developer:8"), (False, True, "developer:9")]
        assert all((row["owner_login"], row["owner_actor"], row["feedback_id"]) == (LOGIN, ACTOR, feedback_id) for row in rows)
    assert verified is not None and pr_lifecycle.get_repair_provenance(pr, OTHER_HEAD) == verified


def test_enabled_second_delegate_can_cancel_original_revoked_delegate_reservation(delegated_repair):
    from app.mcp_oauth import Identity, WRITE
    pr, feedback_id, raw, params, identity, invoke = delegated_repair
    pr_lifecycle.set_repair_delegation(pr, True, "developer:7")
    first = proof(params, invoke("claim_pr_job", params))
    invoke("begin_pr_action", first | {"action": pr_lifecycle.PUSH_REPAIR, "candidate_head_sha": OTHER_HEAD})
    second_identity = Identity("second-delegate", "6789", frozenset({WRITE}))
    with db.get_connection() as connection:
        connection.execute("UPDATE approved_contributors SET status='revoked' WHERE github_login_lower = %s", (identity.login,))
        connection.execute("""
            INSERT INTO approved_contributors (github_login, github_login_lower, role, status, added_by, mcp_github_user_id)
            VALUES ('second-delegate', 'second-delegate', 'owner', 'active', 'test', '6789')
        """)
    try:
        second_params = params | {"actor": "second-bot", "invocation_id": "second-repair"}
        def second(name, payload):
            return dispatch(name, payload, second_identity.login, identity=second_identity)
        assert second("claim_pr_job", second_params)["reason"] == "action_in_flight"
        _expire_delegated_action(pr)
        raw["mergeable"] = True  # recovery is not gated on an old conflict comment
        takeover = second("claim_pr_job", second_params)
        assert takeover["acquired"] and takeover["reason"] == "reconcile_action"
        assert pr_lifecycle.get_repair_provenance(pr, OTHER_HEAD) is None
        recovery = proof(second_params, takeover)
        job = second("cancel_pr_action", recovery | {"action": pr_lifecycle.PUSH_REPAIR, "verified_not_applied": True})["job"]
        assert job["owner_login"] == LOGIN and job["actor"] == ACTOR
        assert job["executor_login"] == second_identity.login and job["active_action"] is None
        second("release_pr_claim", recovery)
    finally:
        with db.get_connection() as connection:
            connection.execute("DELETE FROM approved_contributors WHERE github_login_lower = 'second-delegate'")


def test_distributed_merge_reservation_blocks_legacy_claim_until_reconciled(claim_db):
    pr = 99104
    feedback = report(pr)
    with db.get_connection() as connection:
        connection.execute("DELETE FROM distributed_merge_reservations WHERE pr_number=%s", (pr,))
        connection.execute("""
            INSERT INTO distributed_merge_reservations
              (pr_number,feedback_id,head_sha,review_generation,ci_agent_id,ci_github_user_id,
               ci_login,ci_actor,ci_environment,generation,invocation_id,state,ci_run_id,main_run_id,
               reserved_at,lease_expires_at)
            VALUES (%s,%s,%s,1,1,'123','ci-owner','chatgpt','local',1,'merge-uncertain','reserved',1,1,
                    clock_timestamp()-INTERVAL '20 minutes',clock_timestamp()-INTERVAL '10 minutes')
        """, (pr, feedback, HEAD))
    try:
        blocked = attempt(args(pr, feedback))
        assert blocked["acquired"] is False and blocked["reason"] == "distributed_merge_in_flight"
        with db.get_connection() as connection:
            connection.execute("UPDATE distributed_merge_reservations SET state='aborted' WHERE pr_number=%s", (pr,))
        assert attempt(args(pr, feedback))["acquired"] is True
    finally:
        with db.get_connection() as connection:
            connection.execute("DELETE FROM distributed_merge_reservations WHERE pr_number=%s", (pr,))


def test_enforced_policy_disables_new_legacy_review_claims(claim_db):
    with db.get_connection() as connection:
        now = pr_lifecycle._lock(connection)
        connection.execute("UPDATE agent_management_ci SET review_policy='distributed_enforced' WHERE singleton")
        try:
            assert pr_lifecycle._distributed_claim_blocker(connection, 99105, pr_lifecycle.REVIEW, now) == "distributed_review_required"
            assert pr_lifecycle._distributed_claim_blocker(connection, 99105, READY, now) is None
        finally:
            connection.execute("UPDATE agent_management_ci SET review_policy='shadow_only', review_policy_activated_at=NULL WHERE singleton")


@pytest.mark.parametrize("same_account", [True, False])
def test_shared_post_merge_full_lifecycle_same_and_different_account(delegated_repair, same_account):
    from app.mcp_oauth import Identity, WRITE
    pr, feedback_id, raw, params, other_identity, _ = delegated_repair
    if same_account:
        # Same maintainer GitHub account (LOGIN), different actor (grok-bot taking chatgpt's item).
        exec_id = Identity(LOGIN, "1234", frozenset({WRITE}))
        exec_actor = "grok-bot"
    else:
        # Different active maintainer account.
        exec_id = other_identity
        exec_actor = params["actor"]
    with db.get_connection() as connection:
        for tbl in ("private_feedback", "feedback"):
            connection.execute(
                f"UPDATE {tbl} SET fixer = %s, fixer_actor = 'chatgpt', status = 'in_progress' WHERE id = %s",
                (f"{LOGIN} (GitHub)", feedback_id),
            )
    raw["state"] = "closed"
    raw["merged"] = True
    def call(name, payload):
        return dispatch(name, payload, exec_id.login, identity=exec_id)
    pm_args = {
        "pr_number": pr, "job_type": pr_lifecycle.POST_MERGE, "feedback_id": feedback_id,
        "actor": exec_actor, "head_sha": HEAD, "worker_id": "local-primary",
        "invocation_id": f"pm-{same_account}", "eligible_at": params["eligible_at"],
    }
    claimed = call("claim_pr_job", pm_args)
    assert claimed["acquired"] is True
    assert claimed["job"]["executor_login"] == exec_id.login
    assert claimed["job"]["executor_actor"] == exec_actor
    p = proof(pm_args, claimed)
    call("begin_pr_action", p | {"action": "mark_fixed"})
    with db.get_connection() as connection:
        for tbl in ("private_feedback", "feedback"):
            connection.execute(
                f"UPDATE {tbl} SET status = 'fixed', fixer = %s, fixer_actor = %s WHERE id = %s",
                (f"{exec_id.login} (GitHub)", exec_actor, feedback_id),
            )
    call("finish_pr_action", p | {"action": "mark_fixed", "verified": True})
    call("begin_pr_action", p | {"action": "sync_fork"})
    call("finish_pr_action", p | {"action": "sync_fork", "verified": True})
    call("begin_pr_action", p | {"action": "close_feedback"})
    pr_lifecycle.require_post_merge_claim_to_close(feedback_id, exec_id.login, f"PR #{pr}", claim_id=p["generation"])
    with db.get_connection() as connection:
        for tbl in ("private_feedback", "feedback"):
            connection.execute(f"UPDATE {tbl} SET status = 'closed' WHERE id = %s", (feedback_id,))
    call("finish_pr_action", p | {"action": "close_feedback", "verified": True})
    done = call("complete_pr_job", p)
    assert done["job"]["completed_at"] is not None
