"""pr_review lifecycle rounds, send-backs and safe review URLs."""
import pytest

from app import db, pr_lifecycle
from app.pr_lifecycle import LifecycleError, dispatch as dispatch_lifecycle
from app.mcp_oauth import Identity, READ, WRITE
from test_pr_lifecycle import (  # noqa: F401 - shared fixtures and helpers
    ACTOR, CLOUD, HEAD, LOCAL, LOGIN, OTHER_HEAD, POST_MERGE, READY,
    args, claim_db, eligible, proof, report,
)

def dispatch(name, params, login):
    identity = Identity(login, "101" if login == LOGIN else "998", frozenset({READ, WRITE}))
    return dispatch_lifecycle(name, params, login, identity=identity)


def attempt(params, login=LOGIN):
    return dispatch("claim_pr_job", params, login)


REVIEW = "pr_review"
REVIEW_URL = "https://github.com/Jayesh-Gaming-World/Game-Arena/pull/{pr}#pullrequestreview-123"


def review_args(pr, feedback, *, invocation="review-run-1", head=HEAD, actor="grok-bot", eligible_at=None):
    return args(pr, feedback, job_type=REVIEW, invocation=invocation, head=head, actor=actor,
                eligible_at=eligible_at)


def finish_ready(pr, feedback):
    params = args(pr, feedback)
    current = proof(params, attempt(params))
    dispatch("begin_pr_action", current | {"action": "mark_ready"}, LOGIN)
    dispatch("finish_pr_action", current | {"action": "mark_ready", "verified": True}, LOGIN)
    dispatch("complete_pr_job", current, LOGIN)
    return current


def complete_review(claim_params, claimed, outcome, review_url=None, login=LOGIN):
    current = proof(claim_params, claimed)
    extra = {"outcome": outcome}
    if review_url is not None:
        extra["review_url"] = review_url
    return dispatch("complete_pr_job", current | extra, login)["job"]


def test_review_rounds_track_generation_and_send_backs(claim_db):
    feedback = report(2001)
    finish_ready(2001, feedback)
    first = review_args(2001, feedback)
    claimed = attempt(first)
    assert claimed["acquired"] is True and claimed["job"]["generation"] == 1
    assert claimed["job"]["actor"] == "grok-bot"
    # Review in progress does not block anything else and is visible as active.
    done = complete_review(first, claimed, "changes_requested", REVIEW_URL.format(pr=2001))
    assert done["review_outcome"] == "changes_requested"
    assert done["review_send_backs"] == 1
    assert done["review_url"] == REVIEW_URL.format(pr=2001)
    assert done["completed_at"] is not None

    # Contributor marks the same head ready again after the send-back.
    again = attempt(args(2001, feedback, invocation="local-run-2", eligible_at=eligible(0)))
    assert again["acquired"] is True and again["job"]["generation"] == 2
    ready = proof(args(2001, feedback, invocation="local-run-2"), again)
    dispatch("begin_pr_action", ready | {"action": "mark_ready"}, LOGIN)
    dispatch("finish_pr_action", ready | {"action": "mark_ready", "verified": True}, LOGIN)
    dispatch("complete_pr_job", ready, LOGIN)

    second = review_args(2001, feedback, invocation="review-run-2", eligible_at=eligible(0))
    claimed2 = attempt(second)
    assert claimed2["acquired"] is True and claimed2["job"]["generation"] == 2
    assert claimed2["job"]["review_outcome"] is None and claimed2["job"]["review_url"] is None
    assert claimed2["job"]["review_send_backs"] == 1
    merged = complete_review(second, claimed2, "approved_merged",
                             "https://github.com/Jayesh-Gaming-World/Game-Arena/pull/2001")
    assert merged["review_outcome"] == "approved_merged"
    assert merged["review_send_backs"] == 1
    assert merged["generation"] == 2
    # An approved review is final.
    final = attempt(review_args(2001, feedback, invocation="review-run-3", eligible_at=eligible(0)))
    assert final["acquired"] is False and final["reason"] == "completed"


def test_completed_ready_same_head_stays_blocked_without_send_back(claim_db):
    feedback = report(2002)
    finish_ready(2002, feedback)
    again = attempt(args(2002, feedback, invocation="local-run-2", eligible_at=eligible(0)))
    assert again["acquired"] is False and again["reason"] == "completed"


def test_ready_reclaim_after_send_back_needs_fresh_eligibility(claim_db):
    feedback = report(2003)
    finish_ready(2003, feedback)
    first = review_args(2003, feedback)
    complete_review(first, attempt(first), "changes_requested")
    with pytest.raises(LifecycleError):
        attempt(args(2003, feedback, invocation="local-run-2", eligible_at=eligible(30)))


def test_review_does_not_block_or_get_blocked_by_owner_jobs(claim_db):
    feedback = report(2004)
    first = review_args(2004, feedback)
    assert attempt(first)["acquired"] is True  # review lease active
    assert attempt(args(2004, feedback))["acquired"] is True


def test_review_requires_outcome_and_rejects_outcome_on_other_jobs(claim_db):
    feedback = report(2005)
    first = review_args(2005, feedback)
    claimed = attempt(first)
    with pytest.raises(LifecycleError):
        dispatch("complete_pr_job", proof(first, claimed), LOGIN)
    with pytest.raises(LifecycleError):
        dispatch("complete_pr_job", proof(first, claimed) | {"outcome": "merged"}, LOGIN)
    ready = args(2005, feedback)
    claimed_ready = attempt(ready)
    with pytest.raises(LifecycleError):
        dispatch("complete_pr_job", proof(ready, claimed_ready) | {"outcome": "approved_merged"}, LOGIN)


BAD_URLS = [
    "javascript:alert(1)",
    "http://github.com/Jayesh-Gaming-World/Game-Arena/pull/2006",
    "https://github.com/evil/Game-Arena/pull/2006",
    "https://github.com.evil.example/Jayesh-Gaming-World/Game-Arena/pull/2006",
    "https://github.com/Jayesh-Gaming-World/Game-Arena/pull/2007",
    "https://github.com/Jayesh-Gaming-World/Game-Arena/pull/2006\"><script>",
    "https://user@github.com/Jayesh-Gaming-World/Game-Arena/pull/2006",
]


def test_review_url_must_be_safe_and_match_the_pr(claim_db):
    feedback = report(2006)
    first = review_args(2006, feedback)
    claimed = attempt(first)
    for bad in BAD_URLS:
        with pytest.raises(LifecycleError):
            complete_review(first, claimed, "changes_requested", bad)
    stored = complete_review(first, claimed, "changes_requested",
                             "https://github.com/Jayesh-Gaming-World/Game-Arena/pull/2006#discussion_r99")
    assert stored["review_url"].endswith("#discussion_r99")


def test_review_claim_is_limited_to_maintainer_or_fixer(claim_db):
    # Contributors cannot claim review even when they fix the linked report.
    feedback = report(2008, login="other-contributor")
    with pytest.raises(LifecycleError):
        attempt(review_args(2008, feedback), login="other-contributor")
    assert attempt(review_args(2008, feedback))["acquired"] is True


def test_expired_unfinished_review_resumes_same_round(claim_db):
    feedback = report(2009)
    first = review_args(2009, feedback)
    assert attempt(first)["job"]["generation"] == 1
    with db.get_connection() as connection:
        connection.execute(
            "UPDATE pr_lifecycle_jobs SET lease_expires_at = clock_timestamp() - interval '1 minute' "
            "WHERE pr_number = 2009 AND job_type = 'pr_review'")
    resumed = attempt(review_args(2009, feedback, invocation="review-run-2"))
    assert resumed["acquired"] is True and resumed["job"]["generation"] == 1


def test_review_job_type_migration_is_idempotent(claim_db):
    with db.get_connection() as connection:
        connection.execute("ALTER TABLE pr_lifecycle_jobs DROP CONSTRAINT IF EXISTS pr_lifecycle_jobs_job_type_check")
        connection.execute(
            "ALTER TABLE pr_lifecycle_jobs ADD CONSTRAINT pr_lifecycle_jobs_job_type_check "
            "CHECK (job_type IN ('ready_for_review', 'post_merge_verification'))")
    pr_lifecycle.init_pr_lifecycle()
    pr_lifecycle.init_pr_lifecycle()
    feedback = report(2010)
    assert attempt(review_args(2010, feedback))["acquired"] is True
    with db.get_connection() as connection:
        checks = connection.execute(
            "SELECT pg_get_constraintdef(oid) AS d FROM pg_constraint "
            "WHERE conrelid = 'pr_lifecycle_jobs'::regclass AND contype = 'c' "
            "AND pg_get_constraintdef(oid) LIKE '%job_type%'"
        ).fetchall()
    assert len(checks) == 1 and "pr_review" in checks[0]["d"]


def test_approved_review_reopens_for_new_head_while_feedback_in_progress(claim_db):
    feedback = report(2011)
    first = review_args(2011, feedback)
    claimed = attempt(first)
    complete_review(first, claimed, "approved_merged", REVIEW_URL.format(pr=2011))

    same = attempt(review_args(2011, feedback, invocation="same-head", eligible_at=eligible(0)))
    assert same["acquired"] is False and same["reason"] == "completed"
    with pytest.raises(LifecycleError, match="fresh eligibility"):
        attempt(review_args(2011, feedback, invocation="stale", head=OTHER_HEAD, eligible_at=eligible(30)))

    second = review_args(2011, feedback, invocation="new-head", head=OTHER_HEAD, eligible_at=eligible(0))
    reopened = attempt(second)
    assert reopened["acquired"] is True and reopened["reason"] == "acquired"
    job = reopened["job"]
    assert job["generation"] == 2 and job["head_sha"] == OTHER_HEAD
    assert job["completed_at"] is None and job["review_outcome"] is None and job["review_url"] is None
    assert job["review_send_backs"] == 0

    competing = attempt(review_args(2011, feedback, invocation="competing", head=OTHER_HEAD, eligible_at=eligible(0)))
    assert competing["acquired"] is False and competing["reason"] == "busy"
    with pytest.raises(LifecycleError):
        complete_review(first, claimed, "approved_merged")

    done = complete_review(second, reopened, "approved_merged")
    assert done["review_outcome"] == "approved_merged"
    final = attempt(review_args(2011, feedback, invocation="again", head=OTHER_HEAD, eligible_at=eligible(0)))
    assert final["acquired"] is False and final["reason"] == "completed"


@pytest.mark.parametrize("status", ["fixed", "closed", "deployed", "open"])
def test_approved_review_stays_completed_when_feedback_not_in_progress(claim_db, status):
    feedback = report(2012)
    first = review_args(2012, feedback)
    complete_review(first, attempt(first), "approved_merged")
    with db.get_connection() as connection:
        connection.execute("UPDATE private_feedback SET status = %s WHERE id = %s", (status, feedback))

    result = attempt(review_args(2012, feedback, invocation="new-head", head=OTHER_HEAD, eligible_at=eligible(0)))
    assert result["acquired"] is False and result["reason"] == "completed"
    assert result["job"]["generation"] == 1 and result["job"]["head_sha"] == HEAD
