"""Independent review is mandatory even for a maintainer with CI and Merge roles."""
import pytest

from app import db, distributed_review as review, maintainer_merge
from test_distributed_review import (
    ACTOR, HEAD, NEXT, OWNER, PR, _activate_enforced, _grant_ci,
    claim, invoke, params, proof, review_db, submit,  # noqa: F401 - shared database fixture
)


@pytest.mark.parametrize("enforced", [False, True])
@pytest.mark.parametrize("verdict", [None, "approved", "changes_requested"])
def test_self_release_never_creates_a_reservation(review_db, enforced, verdict):
    _, ids = review_db
    _grant_ci(ids[OWNER.login], roles=("build", "ci", "merge"))
    if enforced:
        _activate_enforced()
    if verdict:
        submit(proof(claim()), verdict=verdict)
    with pytest.raises(review.DistributedReviewError, match="Independent review"):
        invoke(OWNER, "reserve_maintainer_merge", **params(invocation="own"))
    assert not review.developer_review_snapshot()["merge_reservations"]
    # The ordinary path accepts the maintainer's own PR only with an enforced independent approval.
    if enforced and verdict == "approved":
        assert invoke(OWNER, "reserve_distributed_merge", **params(invocation="ordinary"))["acquired"]
        return
    with pytest.raises(review.DistributedReviewError, match="review verdict|not active"):
        invoke(OWNER, "reserve_distributed_merge", **params(invocation="ordinary"))
    assert not review.developer_review_snapshot()["merge_reservations"]


def test_historical_maintainer_reservations_can_only_be_reconciled(review_db):
    raws, ids = review_db
    _grant_ci(ids[OWNER.login], roles=("build", "ci", "merge"))
    _activate_enforced()
    binding = review._pr_binding(raws[PR], PR)
    with db.get_connection() as connection:
        connection.execute("""
            INSERT INTO distributed_merge_reservations (
                pr_number, feedback_id, head_sha, review_generation, ci_agent_id, ci_github_user_id,
                ci_login, ci_actor, ci_environment, generation, invocation_id, state, ci_run_id,
                main_run_id, reserved_at, lease_expires_at
            ) VALUES (%s, %s, %s, NULL, %s, %s, %s, %s, %s, 1, 'legacy', 'reserved',
                      10001, 20001, clock_timestamp(), clock_timestamp()+interval '1 minute')
        """, (PR, binding["feedback_id"], HEAD, ids[OWNER.login], OWNER.user_id, OWNER.login,
              ACTOR["actor"], ACTOR["environment"]))
    with pytest.raises(review.DistributedReviewError, match="Independent review"):
        invoke(OWNER, "renew_distributed_merge", **params(invocation="legacy"), generation=1)
    raws[PR].update(merged=True, state="closed", merge_commit_sha=NEXT)
    result = invoke(OWNER, "reconcile_distributed_merge", **ACTOR, pr_number=PR,
                    generation=1, invocation_id="legacy")["reservation"]
    assert (result["state"], result["merge_commit_sha"]) == ("merged", NEXT)


def test_file_check_covers_renames_and_incomplete_lists():
    assert maintainer_merge._protected([
        {"filename": "notes.md", "previous_filename": "AGENTS.md", "status": "renamed"}
    ], 1)
    with pytest.raises(review.DistributedReviewError, match="Incomplete"):
        maintainer_merge._protected([], 1)
    with pytest.raises(review.DistributedReviewError, match="original"):
        maintainer_merge._protected([{"filename": "notes.md", "status": "renamed"}], 1)
