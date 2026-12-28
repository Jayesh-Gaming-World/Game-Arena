"""PostgreSQL concurrency and authenticated MCP regression tests for PR lifecycle jobs."""
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from threading import Barrier

import pytest

from app import db
from app.pr_lifecycle import LifecycleError, dispatch
from tools.feedback import FeedbackClose, FeedbackMcpCreate, FeedbackUpdate, apply_close, apply_triage, create_report
from test_feedback_mcp import call, client, github, rpc, sign_in  # noqa: F401 - shared OAuth fixtures


LOGIN = "jayeshvenkat"
ACTOR = "chatgpt"
READY = "ready_for_review"
POST_MERGE = "post_merge_verification"
LOCAL = "local-primary"
CLOUD = "cloud-standby"
HEAD = "a" * 40
OTHER_HEAD = "b" * 40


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
    return {key: params[key] for key in ("actor", "pr_number", "job_type", "worker_id", "invocation_id")} | {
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
    (READY, "in_progress", 600),
    (POST_MERGE, "fixed", 1200),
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


def test_fork_sync_action_lock_is_shared_by_contributors_jobs(claim_db):
    p1 = args(1009, report(1009, status="fixed"), job_type=POST_MERGE)
    p2 = args(1010, report(1010, status="fixed", actor="claude"), worker=CLOUD,
              invocation="cloud-run-1", job_type=POST_MERGE, actor="claude")
    first = proof(p1, attempt(p1))
    second = proof(p2, attempt(p2))
    dispatch("begin_pr_action", first | {"action": "sync_fork"}, LOGIN)
    with pytest.raises(LifecycleError):
        dispatch("begin_pr_action", second | {"action": "sync_fork"}, LOGIN)
    # The fork lock is shared even across actors and survives lease expiry.
    expire(1009, POST_MERGE)
    with pytest.raises(LifecycleError):
        dispatch("begin_pr_action", second | {"action": "sync_fork"}, LOGIN)
    # A verified finish, rather than lease expiry, unlocks this shared resource.
    dispatch("finish_pr_action", first | {"action": "sync_fork", "verified": True}, LOGIN)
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
    assert {"claim_pr_job", "begin_pr_action", "finish_pr_action", "complete_pr_job"} <= tools
    response = call(client, token, "claim_pr_job", **claim)
    assert response["isError"] is False and response["structuredContent"]["acquired"] is True
    denied_response = call(client, token, "claim_pr_job", **(claim | {"worker_id": CLOUD, "invocation_id": "second"}))
    assert denied_response["isError"] or denied_response["structuredContent"]["acquired"] is False
