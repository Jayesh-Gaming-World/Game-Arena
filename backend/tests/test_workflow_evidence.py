"""Read-only workflow evidence. GitHub is replaced with per-head test payloads."""
from copy import deepcopy
from unittest.mock import Mock

import httpx
import pytest

from app import db, distributed_review as review, maintainer_ci, pr_workflow
from app import workflow_evidence as evidence
from app.pr_lifecycle import LifecycleError
from test_distributed_review import HEAD, NEXT, OTHER, OWNER, PR, REVIEWER, review_db  # noqa: F401

REAL_MAIN_GREEN = review._verified_main_green


def test_configured_token_only_reaches_upstream_and_redirect_is_rejected(monkeypatch):
    paths = []

    def handle(request):
        paths.append(str(request.url))
        assert request.headers.get("authorization") == "Bearer testing-only"
        return httpx.Response(302, headers={"location": "https://example.com"})

    client = httpx.Client
    monkeypatch.setattr(httpx, "Client", lambda **kwargs: client(transport=httpx.MockTransport(handle), **kwargs))
    monkeypatch.setenv("GITHUB_TOKEN", "testing-only")
    with pytest.raises(review.DistributedReviewError):
        review._fetch_pr(PR)
    assert paths == [f"{review.API}/pulls/{PR}"]


@pytest.fixture
def ready(review_db, monkeypatch):
    raw = review_db[0][PR]
    raw["base"]["sha"] = NEXT
    raw["changed_files"] = 1
    monkeypatch.setattr(maintainer_ci, "verify", Mock(return_value=10001))
    monkeypatch.setattr(evidence, "_metadata", Mock(side_effect=AssertionError("Unexpected GitHub request")))
    monkeypatch.setattr(evidence, "_trusted_human", lambda login, uid: login in (REVIEWER.login, OTHER.login))
    return raw


def _review(who, state="APPROVED", *, head=HEAD, number=1):
    return {"id": number, "commit_id": head, "submitted_at": "2026-12-30T11:00:00Z", "state": state,
            "user": {"id": int(who.user_id), "login": who.login, "type": "User"}}


def test_current_head_independent_verdict_and_main_required(ready, monkeypatch):
    reviews = [_review(OWNER), _review(OTHER, head=NEXT)]
    monkeypatch.setattr(review, "_fetch_pr_reviews", lambda number: reviews)
    assert evidence.observe(PR)["verdict"] is None
    reviews.append(_review(REVIEWER))
    data = evidence.observe(PR)
    assert data["ci"] == "green" and data["main_green"] and data["approvals"] and data["verdict"] == "approved"
    reviews.append(_review(OTHER, "CHANGES_REQUESTED", number=2))
    assert evidence.observe(PR)["verdict"] == "changes_requested"
    reviews.append(_review(OTHER, "DISMISSED", number=3))
    reviews.append(_review(REVIEWER, "COMMENTED", number=4))
    monkeypatch.setattr(review, "_verified_main_green", Mock(side_effect=review.DistributedReviewError("Main is red")))
    data = evidence.observe(PR)
    assert data["verdict"] == "approved" and not data["main_green"]
    monkeypatch.setattr(pr_workflow, "was_builder", lambda connection, number, login: login == REVIEWER.login)
    assert evidence.observe(PR)["verdict"] is None


@pytest.mark.parametrize("main, green", [
    ({}, True),
    ({"conclusion": "failure"}, False),
    ({"status": "in_progress", "conclusion": None}, False),
    ({"head_sha": NEXT}, False),  # only an older main commit has a green run
])
def test_pr_behind_main_needs_green_live_main_not_a_newer_base(ready, monkeypatch, main, green):
    live_main = "c" * 40
    assert ready["base"]["sha"] != live_main
    monkeypatch.setattr(review, "_verified_main_green", REAL_MAIN_GREEN)
    monkeypatch.setattr(review, "_live_main_sha", lambda: live_main)
    monkeypatch.setattr(review, "_github_get", lambda *args: {"workflow_runs": [
        {"id": 20001, "event": "push", "head_branch": "main", "head_sha": live_main, "status": "completed",
         "conclusion": "success", "run_attempt": 1, **main}]})
    monkeypatch.setattr(review, "_fetch_pr_reviews", lambda number: [_review(REVIEWER)])
    data = evidence.observe(PR, stage="merge")
    assert data["ci"] == "green" and data["approvals"] and data["verdict"] == "approved"
    assert data["main_green"] is green and data["main_run_id"] == (20001 if green else None)


def test_base_change_during_merge_verification_is_rejected(ready, monkeypatch):
    changed = deepcopy(ready)
    changed["base"]["sha"] = "c" * 40
    monkeypatch.setattr(review, "_fetch_pr", Mock(side_effect=[ready, changed]))
    with pytest.raises(LifecycleError, match="changed during verification"):
        evidence.observe(PR, stage="merge")


def test_untrusted_human_and_app_self_comment_cannot_authorize(ready, monkeypatch):
    reviews = [_review(REVIEWER), {**_review(OTHER, "COMMENTED"), "body": f"<!-- review-approved:{HEAD} -->",
                                   "user": {"id": 88, "login": "game-arena-grok-bot[bot]", "type": "Bot"}}]
    monkeypatch.setattr(review, "_fetch_pr_reviews", lambda number: reviews)
    monkeypatch.setattr(evidence, "_trusted_human", lambda *args: False)
    assert evidence.observe(PR)["verdict"] is None


def test_registered_app_must_represent_an_independent_maintainer(ready, monkeypatch):
    entry = {**_review(OTHER), "user": {"id": 88, "login": "game-arena-grok-bot[bot]", "type": "Bot"}}
    conn = Mock()
    conn.execute.return_value.fetchall.return_value = []
    conn.execute.return_value.fetchone.side_effect = [
        {"registry": "maintainer_apps"}, {"github_login_lower": OWNER.login},
        {"registry": "maintainer_apps"}, {"github_login_lower": OTHER.login},
    ]
    monkeypatch.setattr(pr_workflow, "was_builder", lambda *args: False)
    binding = review._pr_binding(ready, PR)
    assert evidence._independent_reviews(conn, binding, [entry]) == []
    assert evidence._independent_reviews(conn, binding, [entry]) == [entry]


def test_protected_rename_excludes_prior_builder(ready, monkeypatch):
    monkeypatch.setattr(review, "REQUIRE_EXTRA_MAINTAINER_APPROVAL", True)
    monkeypatch.setattr(review, "_fetch_pr_files", lambda number: [
        {"filename": "notes.md", "status": "renamed", "previous_filename": ".github/CODEOWNERS"}])
    monkeypatch.setattr(review, "_fetch_pr_reviews", lambda number: [_review(REVIEWER)])
    assert evidence.observe(PR)["approvals"] is True
    assert maintainer_ci.verify.call_args.kwargs["protected"] is True
    monkeypatch.setattr(pr_workflow, "was_builder", lambda *args: True)
    assert evidence.observe(PR)["approvals"] is False


def test_closed_unmerged_is_not_validation_and_merged_requires_commit(ready):
    ready.update(state="closed")
    assert evidence.observe(PR)["state"] == "closed"
    ready.update(merged=True)
    with pytest.raises(LifecycleError):
        evidence.observe(PR)
    ready.update(merge_commit_sha=NEXT)
    observed = evidence.observe(PR)
    assert observed["state"] == "merged" and observed["merge_sha"] == NEXT
    maintainer_ci.verify.assert_not_called()


def test_live_author_must_match_verified_owner(ready):
    ready["user"]["login"] = OTHER.login
    with pytest.raises(LifecycleError):
        evidence.observe(PR)
    maintainer_ci.verify.assert_not_called()


def test_unknown_ci_is_pending_and_conflict_is_distinct(ready):
    maintainer_ci.verify.side_effect = review.DistributedReviewError("GitHub unavailable")
    observed = evidence.observe(PR)
    assert observed["ci"] == "pending" and observed["ci_blocker"] == "GitHub unavailable"
    maintainer_ci.verify.side_effect = maintainer_ci.SelectedJobFailed("Tests failed")
    assert evidence.observe(PR)["ci"] == "failed"
    ready["mergeable"] = False
    data = evidence.observe(PR)
    assert data["mergeable"] is False and data["ci"] == "pending"


def test_stale_observation_rejected_if_head_moves_during_ci(ready, monkeypatch):
    changed = deepcopy(ready)
    changed["head"]["sha"] = NEXT
    monkeypatch.setattr(review, "_fetch_pr", Mock(side_effect=[ready, changed]))
    with pytest.raises(LifecycleError, match="changed during verification"):
        evidence.observe(PR)


def test_upstream_write_alone_cannot_take_over_a_fork(ready, monkeypatch):
    ready.update(draft=True, maintainer_can_modify=False)
    ready["head"]["repo"].update(fork=True, owner={"type": "User", "login": OWNER.login})
    branch = {"name": "topic", "protected": False, "commit": {"sha": HEAD}}

    def metadata(path):
        if path == f"repos/{OWNER.login}/Game-Arena/branches/topic":
            return branch
        if path == f"repos/{review.REPOSITORY}/collaborators/{OTHER.login}/permission":
            return {"user": {"login": OTHER.login}, "permission": "write"}
        assert path == f"repos/{OWNER.login}/Game-Arena/collaborators/{OTHER.login}/permission"
        return {}
    monkeypatch.setattr(evidence, "_metadata", metadata)
    assert not evidence.observe(PR, stage="draft", login=OTHER.login)["can_push"]
    ready.update(maintainer_can_modify=True)
    assert evidence.observe(PR, stage="draft", login=OTHER.login)["can_push"]
    branch["protected"] = True
    assert not evidence.observe(PR, stage="draft", login=OTHER.login)["can_push"]
    branch.update(protected=False, commit={"sha": NEXT})
    assert not evidence.observe(PR, stage="draft", login=OTHER.login)["can_push"]


def test_permission_role_is_bound_to_github_identity(monkeypatch):
    monkeypatch.setattr(evidence, "_metadata", lambda path: {
        "user": {"id": 77, "login": "other"}, "permission": "write", "role_name": "maintain"})
    assert evidence._permission(review.REPOSITORY, "other", 77) == "maintain"
    assert evidence._permission(review.REPOSITORY, "other", 78) is None


@pytest.mark.parametrize("job_status,expected", [("completed", maintainer_ci.SelectedJobFailed),
                                                  ("in_progress", review.DistributedReviewError)])
def test_failed_selected_job_requires_completed_live_evidence(monkeypatch, job_status, expected):
    run = dict(id=13, status=job_status, run_attempt=1, head_sha=HEAD, conclusion="failure")
    monkeypatch.setattr(maintainer_ci, "_runs", lambda *args: [run])
    monkeypatch.setattr(maintainer_ci, "_page", lambda *args, **kwargs: [
        dict(run_id=13, run_attempt=1, status="completed", head_sha=HEAD, name="security", conclusion="failure")])
    with pytest.raises(review.DistributedReviewError) as exc:
        maintainer_ci.verify({}, protected=False)
    assert type(exc.value) is expected


def test_vs_merge_bot_is_separate_review_principal_but_never_human_approval(ready, monkeypatch):
    entry = {**_review(OTHER), "body": "Review by game-arena-vs-merge-bot[bot], driven by other(grok-bot).",
             "user": {"id": 999999, "login": "game-arena-vs-merge-bot[bot]", "type": "Bot"}}
    monkeypatch.setattr(review, "_fetch_pr_reviews", lambda number: [entry])
    monkeypatch.setattr(pr_workflow, "was_builder", lambda *args: False)
    observed = evidence.observe(PR)
    assert observed["verdict"] == "approved"
    # The maintainer author is exempt from the additional gate. Independent review still applies.
    monkeypatch.setattr(review, "_fetch_pr_files", lambda number: [{"filename": "AGENTS.md", "status": "modified"}])
    protected_obs = evidence.observe(PR)
    assert protected_obs["verdict"] == "approved"
    assert protected_obs["approvals"] is True


def test_app_approval_needs_a_named_driver_who_did_not_own_fix_or_build_the_head(ready, monkeypatch):
    binding = review._pr_binding(ready, PR)
    owner = f"{binding['owner_login']}({binding['owner_actor']})"
    entry = {**_review(OTHER), "user": {"id": 999999, "login": "game-arena-vs-merge-bot[bot]", "type": "Bot"}}
    monkeypatch.setattr(review, "_fetch_pr_reviews", lambda number: [entry])
    monkeypatch.setattr(pr_workflow, "was_builder", lambda *args: False)

    def verdict(body):
        entry["body"] = body
        return evidence.observe(PR)["verdict"]

    independent = f"Review by the App, driven by {binding['owner_login']}(other-agent)."
    assert verdict(independent) == "approved"
    for body in (None, "", "Approved.", f"Review by the App, driven by {owner}.", f"DRIVEN BY {owner.upper()}"):
        assert verdict(body) is None, body
    fixed_by_driver = {"fixer_login": binding["owner_login"], "fixer_actor": "other-agent"}
    with monkeypatch.context() as patch:
        patch.setattr(pr_workflow, "_get", lambda conn, number: fixed_by_driver)
        with db.get_connection() as conn:
            assert evidence._independent_reviews(conn, binding, [{**entry, "body": independent}]) == []
    monkeypatch.setattr(pr_workflow, "was_actor_builder", lambda conn, number, login, actor, *, head_sha: actor == "other-agent")
    assert verdict(independent) is None
    # A change request always blocks, whoever drove it.
    entry["state"] = "CHANGES_REQUESTED"
    assert verdict(None) == "changes_requested"


def test_pr_workflow_independent_allows_vs_merge_bot_only_for_non_fixer_driving_agent(review_db):
    live = {
        "pr_number": 999,
        "author_login": "vsundramurthy",
        "owner_login": "vsundramurthy",
        "owner_actor": "chatgpt",
        "head_sha": HEAD,
    }
    from app.db import get_connection
    with get_connection() as conn:
        # grok-bot driving game-arena-vs-merge-bot[bot] on chatgpt's PR is independent
        pr_workflow._independent(conn, live, ("vsundramurthy", "grok-bot", "maintainer"),
                                 via_app=pr_workflow.MERGE_APP_LOGIN)
        # chatgpt driving the App on its own PR is rejected
        with pytest.raises(LifecycleError):
            pr_workflow._independent(conn, live, ("vsundramurthy", "chatgpt", "maintainer"),
                                     via_app=pr_workflow.MERGE_APP_LOGIN)
        # Without via_app, same principal is still rejected
        with pytest.raises(LifecycleError):
            pr_workflow._independent(conn, live, ("vsundramurthy", "grok-bot", "maintainer"))
