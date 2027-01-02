"""Live GitHub Actions evidence for reviews and merge reservations."""

from app import distributed_review as review

_FULL = review.REQUIRED | {"security-prepare", "security-node"}
_SHARDS = (
    *({name} for name in review.EMPTY_BACKEND),
    {"security-backend (1)"},
    {"security-backend (1)", "security-backend (2)"},
    {"security-backend (1)", "security-backend (2)", "security-backend (3)"},
)
_SKIP_ONLY = review.OPTIONAL_SKIPPED - {"notify-green"}


class SelectedJobFailed(review.DistributedReviewError):
    """A verified job failed. Pending, missing or ambiguous evidence is inconclusive."""


def _page(path, key, **params):
    payload = review._github_get(path, {"per_page": review.MAX_LIST, "page": 1, **params})
    rows = payload.get(key) if isinstance(payload, dict) else None
    if (not isinstance(rows, list) or len(rows) >= review.MAX_LIST
            or type(payload.get("total_count")) is not int or payload["total_count"] != len(rows)
            or any(not isinstance(row, dict) for row in rows)):
        raise review.DistributedReviewError("Incomplete GitHub Actions evidence.")
    return rows


def _runs(binding, workflow, event="pull_request"):
    runs = _page(f"/actions/workflows/{workflow}.yml/runs", "workflow_runs",
                 event=event, head_sha=binding["head_sha"])
    matches = {}
    for run in runs:
        prs = run.get("pull_requests")
        if (run.get("event") != event or run.get("head_sha") != binding["head_sha"]
                or not isinstance(run.get("head_repository"), dict)
                or type(run["head_repository"].get("id")) is not int
                or not isinstance(run.get("head_branch"), str) or not run["head_branch"]
                or not isinstance(prs, list)
                or any(not isinstance(pr, dict) or type(pr.get("number")) is not int for pr in prs)
                or type(run.get("id")) is not int or run["id"] < 1 or run["id"] in matches):
            raise review.DistributedReviewError("Ambiguous GitHub Actions run.")
        # _matches_run expects the pull_request event. Check the actual event
        # above before reusing its PR, head, branch and repository checks.
        if review._matches_run({**run, "event": "pull_request"}, binding):
            matches[run["id"]] = run
        elif any(pr["number"] == binding["pr_number"] for pr in prs):
            raise review.DistributedReviewError("GitHub Actions PR and head evidence disagree.")
    return sorted(matches.values(), key=lambda run: run["id"], reverse=True)


def _jobs(run, check):
    if type(run.get("run_attempt")) is not int or run["run_attempt"] != 1:
        raise review.DistributedReviewError(f"{check} requires first-attempt evidence.")
    if run.get("status") != "completed":
        raise review.DistributedReviewError(f"{check} has not finished.")
    jobs = {}
    for job in _page(f"/actions/runs/{run['id']}/jobs", "jobs", filter="latest"):
        name = job.get("name")
        if (not isinstance(name, str) or not name or name in jobs or job.get("status") != "completed"
                or job.get("head_sha") != run["head_sha"]
                or type(job.get("run_id")) is not int or job["run_id"] != run["id"]
                or type(job.get("run_attempt")) is not int or job["run_attempt"] != 1):
            raise review.DistributedReviewError("CI jobs are incomplete, duplicated or bound to another run.")
        jobs[name] = job.get("conclusion")
    return jobs


def _lobby(binding, protected):
    waiting = 0
    # Body/title edits recheck rules only. Never piece together a full run
    # from multiple attempts or look past a failed or in-progress full run.
    for run in _runs(binding, "lobby-smoke")[:3]:
        jobs = _jobs(run, "Lobby startup")
        if any(result in ("failure", "timed_out") for name, result in jobs.items()
               if not (protected and name == "enforce-rules")):
            raise SelectedJobFailed("A selected current-head Lobby startup job failed.")
        if not _FULL <= jobs.keys():
            raise review.DistributedReviewError("Missing required jobs: " + ", ".join(sorted(_FULL - jobs.keys())))
        if (protected and run.get("conclusion") == "failure" and jobs["enforce-rules"] == "failure"):
            # A later review-event checker must revalidate the same rules.
            # Other rule failures remain red on that check.
            waiting = max(waiting, run["id"])
        elif run.get("conclusion") != "success" or jobs["enforce-rules"] != "success":
            raise review.DistributedReviewError("Current-head Lobby startup rules failed.")
        del jobs["enforce-rules"]
        if all(jobs[name] == "skipped" for name in _FULL - {"enforce-rules"}):
            if any(result != "skipped" or name not in _FULL | review.OPTIONAL_SKIPPED
                   for name, result in jobs.items()):
                raise review.DistributedReviewError("Ambiguous rules-only CI run.")
            continue
        # The security aggregate verifies the planner's exact selection and
        # shard reports. Only an empty backend scope has an unnumbered skip.
        shards = {name for name in jobs if name.startswith("security-backend")}
        if (shards not in _SHARDS or any(jobs[name] != "skipped" for name in _SKIP_ONLY & jobs.keys())
                or any(result != "success" and not (result == "skipped" and name in review.OPTIONAL_SKIPPED)
                       for name, result in jobs.items())):
            raise review.DistributedReviewError("Every selected Lobby startup job must pass.")
        return run["id"], waiting
    raise review.DistributedReviewError("No complete current-head Lobby startup run was found.")


def _single_job(run, name, *, approval_may_be_pending=False):
    jobs = _jobs(run, name)
    if jobs.get(name) in ("failure", "timed_out") and not approval_may_be_pending:
        raise SelectedJobFailed(f"Current-head {name} failed.")
    if run.get("conclusion") != "success" or jobs != {name: "success"}:
        raise review.DistributedReviewError(f"Current-head {name} must pass.")


def verify(binding: dict, *, protected: bool) -> int:
    """Return a full Lobby run ID. The caller verifies human approval separately."""
    lobby, waiting = _lobby(binding, protected)
    labels = _runs(binding, "pr-owner-labels")
    if not labels:
        raise review.DistributedReviewError("Missing current-head PR owner labels check.")
    _single_job(labels[0], "pr-owner-labels")
    rules = _runs(binding, "enforce-rules-review", "pull_request_review")
    if waiting and (not rules or rules[0]["id"] <= waiting or not rules[0]["pull_requests"]):
        raise review.DistributedReviewError("A later rules check on this PR's approval is required.")
    if rules and rules[0]["id"] > lobby:
        _single_job(rules[0], "enforce-rules", approval_may_be_pending=protected)
    return lobby
