"""Maintainer-owned merges use the same durable fence without manufacturing a review."""
from concurrent.futures import ThreadPoolExecutor
from threading import Barrier
from unittest.mock import Mock

import pytest

from app import bot_collaboration, db, distributed_review as review, maintainer_ci
from test_distributed_review import (
    ACTOR, HEAD, NEXT, OTHER, OWNER, PR, _activate_enforced, _grant_ci,
    claim, invoke, params, proof, review_db, submit,  # noqa: F401 - shared database fixture
)

BASE = "c" * 40
ROLES = ("build", "ci", "merge")


@pytest.fixture
def owner_pr(review_db, monkeypatch):
    raws, ids = review_db
    raw = raws[PR]
    raw["base"]["sha"] = BASE
    raw["changed_files"] = 1
    _grant_ci(ids[OWNER.login], roles=ROLES)
    monkeypatch.setattr(bot_collaboration, "fetch_pr", review._fetch_pr)
    monkeypatch.setattr(review, "_live_main_sha", lambda: BASE)
    monkeypatch.setattr(review, "_verified_main_green", Mock(return_value=20001))
    monkeypatch.setattr(maintainer_ci, "verify", Mock(return_value=30001))
    return raw


def reserve(invocation="own", identity=OWNER, **changes):
    return invoke(identity, "reserve_maintainer_merge", **{**params(invocation=invocation), **changes})


@pytest.mark.parametrize("policy", ["shadow_only", "distributed_enforced"])
def test_owner_reserves_and_reconciles_without_a_review(owner_pr, policy):
    if policy == "distributed_enforced":
        _activate_enforced()
    # The exception is explicit. Ordinary review and merge operations keep their guards.
    with pytest.raises(review.DistributedReviewError):
        invoke(OWNER, "reserve_distributed_merge", **params(invocation="ordinary"))
    result = reserve()
    assert result["acquired"] is True
    row = result["reservation"]
    assert row["route"] == "maintainer" and row["review_generation"] is None
    assert (row["head_sha"], row["ci_login"], row["ci_run_id"], row["main_run_id"]) == (
        HEAD, OWNER.login, 30001, 20001
    )
    assert maintainer_ci.verify.call_args.kwargs["protected"] is False
    assert review.developer_review_snapshot()["reviews"] == []

    owner_pr.update(merged=True, state="closed", merge_commit_sha=NEXT)
    merged = invoke(OWNER, "reconcile_distributed_merge", **ACTOR, pr_number=PR,
                    generation=row["generation"], invocation_id="own")["reservation"]
    assert (merged["state"], merged["merge_commit_sha"]) == ("merged", NEXT)


def test_maintainer_cannot_reserve_someone_elses_pr(owner_pr, review_db):
    _, ids = review_db
    _grant_ci(ids[OTHER.login], roles=ROLES)
    with pytest.raises(review.DistributedReviewError):
        reserve(identity=OTHER)
    with pytest.raises(review.DistributedReviewError):
        reserve(ci_passed=True)
    for change in ({"id": int(OTHER.user_id)}, {"login": OTHER.login}, {"type": "Bot"}):
        with pytest.MonkeyPatch.context() as patch:
            patch.setitem(owner_pr, "user", {**owner_pr["user"], **change})
            with pytest.raises(review.DistributedReviewError):
                reserve()
    owner_pr["body"] = owner_pr["body"].replace("(chatgpt)", "(another-agent)")
    with pytest.raises(review.DistributedReviewError):
        reserve()


def test_both_roles_and_current_maintainer_status_are_required(owner_pr, review_db):
    _, ids = review_db
    for revision, role in enumerate(("ci", "merge"), start=2):
        _grant_ci(ids[OWNER.login], revision=revision, roles=("build", role))
        with pytest.raises(review.DistributedReviewError):
            reserve()
    _grant_ci(ids[OWNER.login], revision=4, roles=ROLES)
    with db.get_connection() as connection:
        connection.execute("UPDATE approved_contributors SET role='contributor' WHERE github_login_lower=%s",
                           (OWNER.login,))
    with pytest.raises(review.DistributedReviewError):
        reserve()


def test_feedback_must_still_be_in_progress_and_assigned_to_owner(owner_pr):
    feedback_id = review._pr_binding(owner_pr, PR)["feedback_id"]
    for status, fixer in (("in_progress", OTHER.login), ("fixed", OWNER.login)):
        with db.get_connection() as connection:
            connection.execute("UPDATE private_feedback SET status=%s, fixer=%s WHERE id=%s",
                               (status, f"{fixer} (GitHub)", feedback_id))
        with pytest.raises(review.DistributedReviewError):
            reserve()


def test_stale_pr_main_and_paused_ci_are_blocking(owner_pr):
    with pytest.raises(review.DistributedReviewError):
        reserve(head_sha=NEXT)
    owner_pr["base"]["sha"] = NEXT
    with pytest.raises(review.DistributedReviewError):
        reserve()
    owner_pr["base"]["sha"] = BASE
    maintainer_ci.verify.side_effect = review.DistributedReviewError("required check failed")
    with pytest.raises(review.DistributedReviewError, match="required check failed"):
        reserve()
    maintainer_ci.verify.side_effect = None
    review._verified_main_green.side_effect = review.DistributedReviewError("main failed")
    with pytest.raises(review.DistributedReviewError, match="main failed"):
        reserve()
    review._verified_main_green.side_effect = None
    _activate_enforced(paused=True)
    with pytest.raises(review.DistributedReviewError):
        reserve()


def test_files_must_be_complete_and_reviews_clear_even_for_ordinary_code(owner_pr, monkeypatch):
    for count in (None, 2):
        owner_pr["changed_files"] = count
        with pytest.raises(review.DistributedReviewError):
            reserve()
    owner_pr["changed_files"] = 0
    monkeypatch.setattr(review, "_fetch_pr_files", lambda number: [])
    with pytest.raises(review.DistributedReviewError):
        reserve()
    owner_pr["changed_files"] = 1
    monkeypatch.setattr(review, "_fetch_pr_files", lambda number: [{"filename": "client/src/app.ts"}])
    monkeypatch.setattr(review, "_fetch_pr_reviews", lambda number: [_review(state="CHANGES_REQUESTED")])
    with pytest.raises(review.DistributedReviewError):
        reserve()


def _review(person=OTHER, head=HEAD, state="APPROVED"):
    return {"id": 1, "state": state, "commit_id": head, "submitted_at": "2026-12-30T11:00:00Z",
            "user": {"type": "User", "login": person.login, "id": int(person.user_id)}}


def test_renamed_rule_still_needs_independent_current_head_approval(owner_pr, monkeypatch):
    monkeypatch.setattr(review, "_fetch_pr_files", lambda number: [
        {"filename": "notes.md", "previous_filename": "AGENTS.md", "status": "renamed"}
    ])
    for reviews in ([], [_review(OWNER)], [_review(head=NEXT)]):
        monkeypatch.setattr(review, "_fetch_pr_reviews", Mock(return_value=reviews))
        with pytest.raises(review.DistributedReviewError):
            reserve()
    monkeypatch.setattr(review, "_fetch_pr_reviews", lambda number: [_review()])
    assert reserve()["acquired"] is True
    assert maintainer_ci.verify.call_args.kwargs["protected"] is True


def test_existing_review_and_changes_requested_cannot_be_bypassed(owner_pr):
    _activate_enforced()
    pending = proof(claim())
    with pytest.raises(review.DistributedReviewError):
        reserve()
    submit(pending, verdict="changes_requested", findings="Fix incorrect behavior")
    with pytest.raises(review.DistributedReviewError):
        reserve()


def test_racing_invocations_share_one_fence_with_review_workers(owner_pr):
    barrier = Barrier(2)

    def attempt(invocation):
        barrier.wait(timeout=5)
        return reserve(invocation)

    with ThreadPoolExecutor(max_workers=2) as pool:
        first, second = pool.map(attempt, ("own-a", "own-b"))
    assert sum(result["acquired"] for result in (first, second)) == 1
    assert first["reservation"]["generation"] == second["reservation"]["generation"]
    with pytest.raises(review.DistributedReviewError, match="outstanding merge reservation"):
        claim()
