"""Developer > CI Pipeline: the open pull request queue and live run graphs.

Read-only and developer-only (the same require_developer gate as the other
Developer UI APIs). GitHub is read server-side with GITHUB_TOKEN when it is set;
the token never reaches the browser. Each view is cached for CACHE_SECONDS so
open dashboards polling every 15-30 seconds share one GitHub refresh.

Queue states come from the ci:admitted label, draft status, GitHub's mergeable
state and the CI Agent notes (ci-conflict, ci-stopped, ci-needs-main) posted for
the pull request's current head.
"""
from __future__ import annotations

import re
import threading
from datetime import datetime, timezone
from time import monotonic
from typing import Any

from fastapi import APIRouter, Header, HTTPException, Path as PathParam
import httpx

from app.auth import require_developer
from app import dev_ci_run_map as run_map
from app.dev_git_workflow import _CODE_OR_COMMENT, _OWNER_HEADER, _OWNER_PREFIX

REPOSITORY = run_map.REPOSITORY
CACHE_SECONDS = 20
POLL_SECONDS = 20
MAX_OPEN_PRS = 100
MERGEABLE_LOOKUPS_PER_REFRESH = 40
COMMENT_PAGES = 3
MAX_OTHER_RUNS = 6

router = APIRouter(prefix="/api/dev/ci-pipeline", tags=["dev-ci-pipeline"])

GROUPS = [
    ("admitted", "Admitted"),
    ("ready_waiting", "Ready and waiting"),
    ("draft", "Draft"),
    ("needs_main", "Needs main"),
    ("conflicting", "Conflicting"),
    ("ci_stopped", "CI stopped"),
    ("review_changes", "Review changes"),
]
GROUP_LABELS = dict(GROUPS)

_NOTE = re.compile(r"<!--\s*(ci-conflict|ci-stopped|ci-needs-main|ci-review-changes):([0-9a-f]{40})\s*-->")
_NOTE_STATE = {
    "ci-conflict": "conflicting",
    "ci-stopped": "ci_stopped",
    "ci-needs-main": "needs_main",
    "ci-review-changes": "review_changes",
}


def lifecycle_owner(body: Any, author_login: str) -> str | None:
    """`login (actor)` from the PR body's Lifecycle-Owner line, parsed like Git Workflow."""
    if not isinstance(body, str):
        return None
    visible = _CODE_OR_COMMENT.sub(lambda m: "" if m["comment"] else m[0], body)
    owners = [(o.casefold(), a.casefold()) for o, a in _OWNER_HEADER.findall(visible)]
    headers = _OWNER_PREFIX.findall(visible)
    if not owners or len(owners) != len(headers) or len(set(owners)) != 1:
        return None
    return f"{owners[0][0]} ({owners[0][1]})"


def notes_by_pr(comments: list[dict[str, Any]]) -> dict[int, set[tuple[str, str]]]:
    found: dict[int, set[tuple[str, str]]] = {}
    for comment in comments:
        url = str(comment.get("issue_url") or comment.get("html_url") or "")
        match = re.search(r"/(?:issues|pull)/(\d+)", url)
        if not match:
            continue
        number = int(match.group(1))
        for kind, sha in _NOTE.findall(str(comment.get("body") or "")):
            found.setdefault(number, set()).add((kind, sha.lower()))
    return found


def queue_state(pull: dict[str, Any], mergeable_state: str | None, head_notes: set[str]) -> str:
    """One queue group for an open pull request."""
    labels = {str(l.get("name")) for l in (pull.get("labels") or []) if isinstance(l, dict)}
    if run_map.ADMITTED_LABEL in labels:
        return "admitted"
    if mergeable_state == "dirty" or "ci-conflict" in head_notes:
        return "conflicting"
    if "ci-stopped" in head_notes:
        return "ci_stopped"
    if "ci-needs-main" in head_notes:
        return "needs_main"
    if "ci-review-changes" in head_notes:
        return "review_changes"
    if pull.get("draft"):
        return "draft"
    return "ready_waiting"


def _row(pull: dict[str, Any], mergeable_state: str | None, notes: set[tuple[str, str]]) -> dict[str, Any]:
    head = pull.get("head") or {}
    sha = str(head.get("sha") or "").lower()
    head_notes = {kind for kind, note_sha in notes if note_sha == sha}
    state = queue_state(pull, mergeable_state, head_notes)
    number = int(pull.get("number") or 0)
    author = str((pull.get("user") or {}).get("login") or "")
    return {
        "number": number,
        "title": str(pull.get("title") or ""),
        "url": f"https://github.com/{REPOSITORY}/pull/{number}",
        "lifecycle_owner": lifecycle_owner(pull.get("body"), author),
        "head_sha": sha,
        "head_branch": str(head.get("ref") or ""),
        "draft": bool(pull.get("draft")),
        "admitted": state == "admitted",
        "mergeable_state": mergeable_state,
        "notes": sorted(head_notes),
        "labels": sorted(str(l.get("name")) for l in (pull.get("labels") or []) if isinstance(l, dict)),
        "state": state,
        "state_label": GROUP_LABELS[state],
        "updated_at": pull.get("updated_at"),
    }


_mergeable_cache: dict[tuple[int, str], str] = {}


def _mergeable_state(gh: run_map.GitHub, number: int, sha: str, budget: list[int]) -> str | None:
    key = (number, sha)
    if key in _mergeable_cache:
        return _mergeable_cache[key]
    if budget[0] <= 0:
        return None
    budget[0] -= 1
    try:
        detail = gh.get(f"/pulls/{number}")
    except run_map.GitHubError:
        return None
    state = detail.get("mergeable_state") if isinstance(detail, dict) else None
    if isinstance(state, str) and state != "unknown":
        if len(_mergeable_cache) > 500:
            _mergeable_cache.clear()
        _mergeable_cache[key] = state
        return state
    return state if isinstance(state, str) else None


def _recent_comments(gh: run_map.GitHub) -> list[dict[str, Any]]:
    comments: list[dict[str, Any]] = []
    for page in range(1, COMMENT_PAGES + 1):
        data = gh.get("/issues/comments", params={"per_page": 100, "page": page, "sort": "created", "direction": "desc"})
        batch = [c for c in (data if isinstance(data, list) else []) if isinstance(c, dict)]
        comments.extend(batch)
        if len(batch) < 100:
            break
    return comments


def build_queue(client: httpx.Client, now: datetime | None = None) -> dict[str, Any]:
    now = now or datetime.now(timezone.utc)
    gh = run_map.GitHub(client)
    pulls = gh.get("/pulls", params={"state": "open", "per_page": MAX_OPEN_PRS, "sort": "created", "direction": "asc"})
    pulls = [p for p in (pulls if isinstance(pulls, list) else []) if isinstance(p, dict)]
    notes = notes_by_pr(_recent_comments(gh))
    budget = [MERGEABLE_LOOKUPS_PER_REFRESH]
    rows = []
    for pull in pulls:
        number = int(pull.get("number") or 0)
        sha = str((pull.get("head") or {}).get("sha") or "").lower()
        labels = {str(l.get("name")) for l in (pull.get("labels") or []) if isinstance(l, dict)}
        mergeable = None if run_map.ADMITTED_LABEL in labels else _mergeable_state(gh, number, sha, budget)
        rows.append(_row(pull, mergeable, notes.get(number, set())))

    main_run = None
    try:
        runs = gh.get(f"/actions/workflows/{run_map.WORKFLOW_FILE}/runs", params={"branch": "main", "per_page": 1})
        latest = (runs.get("workflow_runs") or [None])[0] if isinstance(runs, dict) else None
        if isinstance(latest, dict):
            main_run = {
                "run_id": latest.get("id"),
                "head_sha": str(latest.get("head_sha") or ""),
                "status": latest.get("status"),
                "conclusion": latest.get("conclusion"),
                "run_url": run_map._safe_url(latest.get("html_url")),
            }
    except run_map.GitHubError:
        main_run = None

    groups = []
    for key, label in GROUPS:
        members = [r for r in rows if r["state"] == key]
        groups.append({"key": key, "label": label, "count": len(members), "pulls": members})
    return {
        "repository": REPOSITORY,
        "generated_at": run_map._iso(now),
        "cache_seconds": CACHE_SECONDS,
        "poll_seconds": POLL_SECONDS,
        "open_count": len(rows),
        "admitted_count": sum(1 for r in rows if r["admitted"]),
        "main": main_run,
        "groups": groups,
        "github_requests": gh.calls,
    }


def _latest_runs_by_workflow(runs: list[dict[str, Any]]) -> list[dict[str, Any]]:
    latest: dict[str, dict[str, Any]] = {}
    for run in runs:
        path = str(run.get("path") or "").split("@")[0]
        if path and path not in latest:
            latest[path] = run
    return list(latest.values())


def build_pull_runs(client: httpx.Client, number: int, now: datetime | None = None) -> dict[str, Any]:
    """The lobby-smoke graph for a pull request's head plus any other workflow runs on it."""
    now = now or datetime.now(timezone.utc)
    gh = run_map.GitHub(client)
    pull = gh.get(f"/pulls/{number}")
    if not isinstance(pull, dict):
        raise HTTPException(status_code=502, detail="GitHub returned an unreadable pull request.")
    head_sha = str((pull.get("head") or {}).get("sha") or "").lower()
    labels = sorted(str(l.get("name")) for l in (pull.get("labels") or []) if isinstance(l, dict))
    subject_base = {
        "kind": "pr", "label": f"PR #{number}", "pr_number": number,
        "pr_title": str(pull.get("title") or ""),
        "pr_url": f"https://github.com/{REPOSITORY}/pull/{number}",
    }
    data = gh.get("/actions/runs", params={"head_sha": head_sha, "per_page": 50})
    runs = [r for r in (data.get("workflow_runs", []) if isinstance(data, dict) else []) if isinstance(r, dict)]
    lobby = [r for r in runs if str(r.get("path") or "").split("@")[0] == run_map.WORKFLOW_PATH]
    views: list[dict[str, Any]] = []
    if lobby:
        run, jobs = run_map._pick_run(lobby, gh)
        if run is not None:
            views.append(run_map._run_view(gh, run, jobs, subject_base, now))
    others = []
    for run in _latest_runs_by_workflow([r for r in runs if r not in lobby])[:MAX_OTHER_RUNS]:
        jobs = run_map._all_jobs(gh, int(run["id"]))
        view = run_map._run_view(gh, run, jobs, {**subject_base, "kind": "workflow"}, now)
        view["workflow_path"] = str(run.get("path") or "").split("@")[0]
        others.append(view)
    return {
        "repository": REPOSITORY,
        "generated_at": run_map._iso(now),
        "cache_seconds": CACHE_SECONDS,
        "poll_seconds": POLL_SECONDS,
        "pull": {
            **subject_base,
            "head_sha": head_sha,
            "draft": bool(pull.get("draft")),
            "state": pull.get("state"),
            "labels": labels,
            "admitted": run_map.ADMITTED_LABEL in labels,
            "lifecycle_owner": lifecycle_owner(pull.get("body"), str((pull.get("user") or {}).get("login") or "")),
            "mergeable_state": pull.get("mergeable_state"),
        },
        "run": views[0] if views else None,
        "other_runs": others,
        "github_requests": gh.calls,
    }


def build_main_runs(client: httpx.Client, now: datetime | None = None) -> dict[str, Any]:
    now = now or datetime.now(timezone.utc)
    gh = run_map.GitHub(client)
    snapshot = run_map.build_snapshot_main_only(gh, now) if hasattr(run_map, "build_snapshot_main_only") else None
    if snapshot is None:
        runs = gh.get(f"/actions/workflows/{run_map.WORKFLOW_FILE}/runs", params={"branch": "main", "per_page": run_map.MAX_RUN_CANDIDATES})
        main_list = [r for r in (runs.get("workflow_runs", []) if isinstance(runs, dict) else []) if isinstance(r, dict)]
        view = None
        if main_list:
            run, jobs = run_map._pick_run(main_list, gh)
            if run is not None:
                view = run_map._run_view(gh, run, jobs, {"kind": "main", "label": "main", "pr_number": None, "pr_title": "", "pr_url": ""}, now)
        snapshot = view
    # Nightly and manual browser tests usually run on a different commit from
    # the latest Lobby startup run, so find that workflow's own latest run.
    others: list[dict[str, Any]] = []
    other_error = None
    try:
        data = gh.get(f"/actions/workflows/{run_map.BROWSER_WORKFLOW_FILE}/runs", params={"branch": "main", "per_page": 1})
        browser_runs = [r for r in (data.get("workflow_runs", []) if isinstance(data, dict) else []) if isinstance(r, dict)]
        if browser_runs:
            browser = browser_runs[0]
            jobs = run_map._all_jobs(gh, int(browser["id"]))
            view = run_map._run_view(gh, browser, jobs, {"kind": "main", "label": "main Browser tests", "pr_number": None, "pr_title": "", "pr_url": ""}, now)
            view["workflow_path"] = run_map.BROWSER_WORKFLOW_PATH
            others.append(view)
    except run_map.GitHubError as exc:
        # A repository without the separate workflow still shows Lobby startup.
        if str(exc) != "GitHub returned HTTP 404.":
            other_error = f"Browser tests could not be loaded. {exc}"
    result: dict[str, Any] = {"repository": REPOSITORY, "generated_at": run_map._iso(now), "poll_seconds": POLL_SECONDS, "run": snapshot, "other_runs": others}
    if other_error:
        result["other_runs_error"] = other_error
    return result


class _Cache:
    def __init__(self) -> None:
        self.lock = threading.Lock()
        self.data: dict[Any, tuple[float, dict[str, Any]]] = {}
        self.errors: dict[Any, tuple[float, str]] = {}

    def get(self, key: Any, loader) -> dict[str, Any]:
        with self.lock:
            hit = self.data.get(key)
            if hit and monotonic() < hit[0]:
                return {**hit[1], "cached": True}
            err = self.errors.get(key)
            if err and monotonic() < err[0] and not hit:
                raise HTTPException(status_code=502, detail=err[1])
            try:
                with httpx.Client(timeout=run_map.HTTP_TIMEOUT, follow_redirects=False) as client:
                    value = loader(client)
            except run_map.GitHubError as exc:
                if hit:
                    self.data[key] = (monotonic() + CACHE_SECONDS, hit[1])
                    return {**hit[1], "cached": True, "stale": True, "error": str(exc)}
                self.errors[key] = (monotonic() + CACHE_SECONDS, str(exc))
                raise HTTPException(status_code=502, detail=str(exc)) from exc
            value["stale"] = False
            if len(self.data) > 50:
                self.data.clear()
            self.data[key] = (monotonic() + CACHE_SECONDS, value)
            return {**value, "cached": False}

    def clear(self) -> None:
        with self.lock:
            self.data.clear()
            self.errors.clear()


_cache = _Cache()


def reset_cache() -> None:
    _cache.clear()
    _mergeable_cache.clear()


@router.get("")
def get_ci_pipeline(authorization: str | None = Header(default=None)) -> dict[str, Any]:
    require_developer(authorization)
    return _cache.get("queue", build_queue)


@router.get("/main")
def get_ci_pipeline_main(authorization: str | None = Header(default=None)) -> dict[str, Any]:
    require_developer(authorization)
    return _cache.get("main", build_main_runs)


@router.get("/pulls/{number}")
def get_ci_pipeline_pull(number: int = PathParam(ge=1, le=10_000_000), authorization: str | None = Header(default=None)) -> dict[str, Any]:
    require_developer(authorization)
    return _cache.get(("pull", number), lambda client: build_pull_runs(client, number))
