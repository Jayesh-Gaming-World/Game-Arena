"""Synthetic GitHub data only. No workflow runs, credentials or network."""
import asyncio
import json
from unittest.mock import AsyncMock

from fastapi import HTTPException
import pytest

from app import gateway_merge_git as git

HEAD, MAIN = "a" * 40, "b" * 40
ARGS = (12, HEAD, "ci-agent", "builder")


@pytest.fixture
def github(monkeypatch):
    green = dict(status="completed", conclusion="success")
    pr = dict(number=12, state="open", draft=False, merged=False, mergeable=True,
              base=dict(ref="main", repo=dict(full_name=git.REPO)),
              head=dict(sha=HEAD, ref="topic", repo=dict(id=5, full_name="author/fork")),
              user=dict(login="author", id=42, type="User"), changed_files=1, labels=[],
              updated_at="2026-02-01T00:00:00Z",
              body="Feedback: `#506`\nLifecycle-Owner: author (build)")
    run = dict(green, head_sha=HEAD, id=3, head_branch="topic", pull_requests=[],
               head_repository=dict(id=5), event="pull_request", run_attempt=1)
    checks = [dict(green, name=name, head_sha=HEAD, completed_at=pr["updated_at"],
                   app=dict(slug="github-actions")) for name in git._REQUIRED]
    approval = dict(user=dict(login=git._MERGE_APP, type="Bot"),
                    state="APPROVED", body="driven by reviewer(review)", commit_id=HEAD)
    data = {
        "user": dict(login="Maint"),
        "collaborators/maint/permission": dict(user=dict(login="maint"), role_name="maintain"),
        "collaborators/author/permission": dict(user=dict(login="author"), role_name="write"),
        "pulls/12": pr, "pulls/12/files": [dict(filename="hello.py", status="added")],
        "pulls/12/reviews": [approval],
        "branches/main": dict(commit=dict(sha=MAIN)),
        git._LOBBY + "branch": dict(workflow_runs=[dict(green, head_sha=MAIN)]),
        git._LOBBY + "event": dict(workflow_runs=[run]),
        f"commits/{HEAD}/check-runs": dict(check_runs=checks, total_count=len(checks)),
    }
    writes = []

    async def fake(*args):
        if args[:2] == ("gh", "workflow"):
            writes.append(args)
            return ""
        assert args[:-1] == ("gh", "api", "--hostname", "github.com", "--method", "GET")
        path = args[-1].removeprefix(f"repos/{git.REPO}/")
        return json.dumps(data[path.split("=")[0].split("?per_page")[0]])

    monkeypatch.setattr(git, "_run", fake)
    monkeypatch.setattr(git.asyncio, "sleep", AsyncMock())
    return data, writes


@pytest.mark.parametrize("reason", ["held", "draft", "stale", "approval",
                                    "changes", "ci", "main", "protected", "driver", "identity", "transfer"])
def test_blocked_before_write(github, reason):
    data, writes = github
    pr, approval = data["pulls/12"], data["pulls/12/reviews"][0]
    if reason == "held":
        pr["labels"].append(dict(name="HOLD"))
    elif reason == "draft":
        pr["draft"] = True
    elif reason == "stale":
        pr["head"]["sha"] = MAIN
    elif reason == "approval":
        approval["commit_id"] = MAIN
    elif reason == "changes":
        approval["state"] = "CHANGES_REQUESTED"
    elif reason == "ci":
        data[f"commits/{HEAD}/check-runs"]["check_runs"][0]["conclusion"] = "failure"
    elif reason == "main":
        data["branches/main"]["commit"]["sha"] = HEAD
    elif reason == "protected":
        data["pulls/12/files"][0].update(status="renamed", previous_filename="AGENTS.md")
    elif reason == "driver":
        approval["body"] = "driven by reviewer(builder)"
    actor = "ci-agent"
    with pytest.raises(HTTPException):
        asyncio.run(git.dispatch(12, HEAD, actor, "builder", generation=17,
                                 expected_owner_login="new" if reason == "transfer" else "author",
                                 expected_login="changed" if reason == "identity" else "maint"))
    assert not writes


@pytest.mark.parametrize("outcome", ["merged", "closed", "moved", "timeout"])
def test_dispatch_and_verify(github, monkeypatch, outcome):
    data, writes = github
    evidence = asyncio.run(git.preflight(*ARGS))
    assert evidence["feedback_id"] == 506 and evidence["owner_actor"] == "build" and not writes

    async def tick(_):
        pr = data["pulls/12"]
        if outcome != "timeout":
            pr.update(state="closed", merged=outcome != "closed", merge_commit_sha="c" * 40)
        if outcome == "moved":
            pr["head"]["sha"] = MAIN

    monkeypatch.setattr(git.asyncio, "sleep", tick)
    task = git.dispatch(*ARGS, expected_login="maint", generation=17)
    if outcome == "merged":
        assert asyncio.run(task) == dict(evidence, merged=True, merge_commit_sha="c" * 40)
    else:
        with pytest.raises(HTTPException):
            asyncio.run(task)
    assert writes == [("gh", "workflow", "run", "app-merge.yml", "--repo", git.REPO,
                       "--ref", "main", "-f", "pr_number=12", "-f", f"head_sha={HEAD}",
                       "-f", "driving_actor=ci-agent", "-f", "generation=17", "-f", "dry_run=false")]


def test_human_approval_for_protected_change(github):
    data, writes = github
    data["pulls/12/files"][0].update(filename="AGENTS.md")
    data["pulls/12/reviews"][0].update(user=dict(login="Maint", type="User"))
    assert asyncio.run(git.preflight(*ARGS))["owner_login"] == "author"
    assert not writes


@pytest.mark.parametrize("name,allowed", [
    ("security-backend (${{ matrix.shard }})", True),
    ("post-merge-test-catalog / regenerate-test-catalog", True),
    ("watchdog", True),  # Another copy passed on the same head.
    ("security-backend (1)", False), ("unknown-selected", False),
])
def test_skipped_jobs(github, name, allowed):
    data, writes = github
    checks = data[f"commits/{HEAD}/check-runs"]
    checks["check_runs"].append(dict(checks["check_runs"][0], name=name, conclusion="skipped"))
    checks["total_count"] += 1
    if allowed:
        asyncio.run(git.preflight(*ARGS))
    else:
        with pytest.raises(HTTPException):
            asyncio.run(git.preflight(*ARGS))
    assert not writes


def test_self_approval_cannot_clear_changes(github):
    data, writes = github
    reviews = data["pulls/12/reviews"]
    reviews[0].update(id=1, state="CHANGES_REQUESTED", submitted_at="2026-02-01T00:00:00Z")
    reviews.append(dict(reviews[0], id=2, state="APPROVED", body="driven by author(builder)"))
    reviews.append(dict(reviews[0], id=3, state="APPROVED", user=dict(login="maint", type="User")))
    with pytest.raises(HTTPException) as exc:
        asyncio.run(git.preflight(*ARGS))
    assert "requested changes" in exc.value.detail and not writes


@pytest.mark.parametrize("actor", ["build", "builder"])
def test_maintainer_can_drive_own_independently_reviewed_merge(github, actor):
    _, writes = github
    assert asyncio.run(git.preflight(12, HEAD, actor, "builder"))["head_sha"] == HEAD
    assert not writes


@pytest.mark.parametrize("generation", [0, -1, True, None, "1"])
def test_no_gateway_dispatch_without_valid_reservation_generation(github, generation):
    _, writes = github
    with pytest.raises(HTTPException):
        asyncio.run(git.dispatch(*ARGS, expected_login="maint", generation=generation))
    assert not writes
