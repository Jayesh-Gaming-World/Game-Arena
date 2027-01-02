"""Read-only Developer feedback/PR/claim monitor.

Live workflow stages use a bounded, unauthenticated read of the *fixed* public
upstream's pull request inventory. DB claims are independent cooperative
coordination evidence, not GitHub state. An optional signed webhook invalidates
a shared observation cache only; it never writes feedback, claims or PRs.
This module accepts no GitHub API credential and exposes no invocation proof.
"""
from collections import defaultdict
from dataclasses import asdict, dataclass, replace
from datetime import datetime, timedelta, timezone
import hashlib
import hmac
import logging
import json
import re
from threading import Lock
from contextvars import ContextVar
from time import monotonic

import httpx
from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import Response
from psycopg.types.json import Jsonb
from starlette.concurrency import run_in_threadpool

from app.db import get_connection
from app.pr_lifecycle import ACTION_GRACE_SECONDS, REPOSITORY, LifecycleError, _review_url, get_repair_delegations
from app.runtime_config import getenv

GITHUB_URL = f"https://api.github.com/repos/{REPOSITORY}/pulls"
GITHUB_COMMITS_URL = f"https://api.github.com/repos/{REPOSITORY}/commits"
GITHUB_PAGE_LIMIT = 4
GITHUB_DRAFT_CHECK_RUN_CAP = 4
GITHUB_PAGE_SIZE = 100
GITHUB_CACHE_SECONDS = 300
# The shared webhook-backed cache reconciles every 15 minutes (4/hour) so the
# 12/hour refresh budget keeps headroom for real PR state transitions.
# Local fallback without a webhook keeps the five-minute window above.
GITHUB_WEBHOOK_PERIODIC_SECONDS = 900
EVENT_COALESCE_SECONDS = 15
WEBHOOK_MAX_BYTES = 512 * 1024
# Reserve the worst case (four requests) per refresh in a rolling hour.
# Keep headroom below the public unauthenticated API limit, even on failures.
GITHUB_REFRESHES_PER_HOUR = 12
# One rolling-hour slot stays reserved for a settled catch-up refresh, so a
# webhook burst cannot spend the whole budget before events go quiet.
GITHUB_RESERVED_CATCH_UP_REFRESHES = 1
logger = logging.getLogger(__name__)
GITHUB_FETCH_LEASE_SECONDS = 45
# synchronize (a commit push to an already-open PR) does not change open/draft/
# merged state or the PR body headers the monitor reads, so it is not a hint.
WEBHOOK_ACTIONS = frozenset({
    "opened", "reopened", "edited", "ready_for_review",
    "converted_to_draft", "closed", "labeled", "unlabeled",
})
webhook_router = APIRouter()
# Fixed page URL only: never follow provider-supplied pagination/redirect URLs.
# A header is its own line, plain, bold or as a list item like the PR template writes it.
_HEADER = r"^[ \t]*(?:[-*+][ \t]+)?[*_]{0,3}"
_COLON = r"[*_]{0,3}[ \t]*:"
_VALUE = _COLON + r"[*_]{0,3}[ \t]*[*_]{0,3}"
_END = r"[*_]{0,3}[ \t]*\r?$"
_FEEDBACK_HEADER = re.compile(
    _HEADER + "Feedback" + _VALUE
    + r"(?:#([1-9][0-9]{0,9})|`#([1-9][0-9]{0,9})`)" + _END, re.I | re.M
)
_FEEDBACK_PREFIX = re.compile(_HEADER + "Feedback" + _COLON, re.I | re.M)
_OWNER_HEADER = re.compile(
    _HEADER + "Lifecycle[- ]Owner" + _VALUE
    + r"@?([a-z0-9][a-z0-9-]{0,38})[ \t]+\(([a-z0-9][a-z0-9-]{0,79})\)" + _END, re.I | re.M,
)
_OWNER_PREFIX = re.compile(_HEADER + "Lifecycle[- ]Owner" + _COLON, re.I | re.M)
# GitHub hides HTML comments, and the template's hidden guidance contains example
# owner lines. A comment marker inside a code block or inline code is visible text.
_CODE_OR_COMMENT = re.compile(
    r"^[ \t]*(?:[-*+][ \t]+)?(?P<fence>`{3,}|~{3,})[^`\n]*\n.*?(?:^[ \t]*(?P=fence)[`~]*[ \t]*\r?$|\Z)"
    r"|(?<!`)(?P<tick>`+)(?!`)[^\n]*?(?<!`)(?P=tick)(?!`)"
    r"|(?P<comment><!--.*?(?:-->|\Z))", re.S | re.M,
)
_PR_LINK = re.compile(
    rf"https://github\.com/{re.escape(REPOSITORY)}/pull/([1-9][0-9]{{0,9}})(?![0-9a-zA-Z/])", re.I
)
_GITHUB_FIXER = re.compile(r"^([a-z0-9][a-z0-9-]{0,38})\s+\(GitHub\)$", re.I)


@dataclass(frozen=True)
class Pull:
    number: int
    feedback_id: int | None
    has_feedback_header: bool
    state: str
    login: str
    actor: str | None
    has_owner_header: bool = False
    title: str | None = None
    head_sha: str | None = None
    priority: str | None = None
    created_at: str | None = None
    updated_at: str | None = None
    head_ref: str | None = None
    ci_total: int | None = None
    ci_passed: int | None = None
    ci_failed: int | None = None
    ci_pending: int | None = None
    labels: tuple[str, ...] = ()
    merged_at: str | None = None
    running_checks: int = 0
    queued_checks: int = 0
    passed_checks: int = 0
    failed_checks: int = 0
    total_checks: int = 0
    merged_at: str | None = None


@dataclass(frozen=True)
class PullSnapshot:
    status: str
    observed_at: datetime | None
    complete: bool
    pulls: tuple[Pull, ...]


_snapshot = PullSnapshot("unavailable", None, False, ())
_next_fetch = 0.0
_refresh_lock = Lock()
# Set when feedback reaches fixed/closed, or when a monitor read sees a cached
# open/draft PR behind that lifecycle. The next allowed refresh may run early,
# but a failed fetch still waits out the normal cache window.
_local_dirty = False
_local_failed = False
_local_last_attempt = 0.0


def _parse_pull(raw: object) -> Pull | None:
    if not isinstance(raw, dict):
        return None
    base, user = raw.get("base"), raw.get("user")
    repo = base.get("repo") if isinstance(base, dict) else None
    if not isinstance(repo, dict) or not isinstance(repo.get("full_name"), str):
        return None
    if repo["full_name"].casefold() != REPOSITORY.casefold() or base.get("ref") != "main":
        return None
    number = raw.get("number")
    login = user.get("login") if isinstance(user, dict) else None
    if type(number) is not int or not 0 < number <= 2_147_483_647 or not isinstance(login, str):
        return None
    if not re.fullmatch(r"[a-z0-9][a-z0-9-]{0,38}", login, re.I):
        return None
    login = login.casefold()
    state = raw.get("state")
    if state == "open" and isinstance(raw.get("draft"), bool):
        pr_state = "draft" if raw["draft"] else "ready"
    elif state == "closed" and "merged_at" in raw:
        merged = raw["merged_at"]
        if merged is not None and (not isinstance(merged, str) or not merged):
            return None
        pr_state = "merged" if merged else "closed"
    else:
        return None
    body = raw.get("body") if isinstance(raw.get("body"), str) else ""
    body = _CODE_OR_COMMENT.sub(lambda match: "" if match["comment"] else match[0], body)
    # Repeated headers are fine when every one is well formed and they all agree.
    matches = [plain or coded for plain, coded in _FEEDBACK_HEADER.findall(body)]
    headers = _FEEDBACK_PREFIX.findall(body)
    feedback_id = int(matches[0]) if len(matches) == len(headers) and len(set(matches)) == 1 else None
    owners = [(owner.casefold(), name.casefold()) for owner, name in _OWNER_HEADER.findall(body)]
    owner_headers = _OWNER_PREFIX.findall(body)
    actor = (owners[0][1] if len(owners) == len(owner_headers) and len(set(owners)) == 1
             and owners[0][0] == login else None)
    title = raw.get("title")
    title = title[:240] if isinstance(title, str) and title.strip() else None
    head = raw.get("head") if isinstance(raw.get("head"), dict) else None
    sha = head.get("sha") if head else None
    sha = sha.lower() if isinstance(sha, str) and re.fullmatch(r"[0-9a-fA-F]{40}", sha) else None
    labels = raw.get("labels")
    names = {label.get("name") for label in labels if isinstance(label, dict)
             and isinstance(label.get("name"), str)} if isinstance(labels, list) else set()
    priority = "critical" if "priority:critical" in names else "high" if "priority:high" in names else None
    updated = raw.get("updated_at")
    updated_at = updated if isinstance(updated, str) and updated else None
    pull = Pull(
        number, feedback_id, bool(headers), pr_state, login, actor, bool(owner_headers),
        title, sha, priority,
        labels=_parse_labels(labels), updated_at=updated_at,
        merged_at=raw["merged_at"] if pr_state == "merged" else None,
    )
    return _with_pre_ready_fields(pull, raw, head)


def _with_pre_ready_fields(pull: Pull, raw: dict, head: dict | None) -> Pull:
    """Attach feedback #253 pre-ready fields without changing the shared Pull(...) call."""
    created_at = raw.get("created_at") if isinstance(raw.get("created_at"), str) and len(raw["created_at"]) <= 64 else None
    raw_ref = head.get("ref") if head else None
    head_ref = raw_ref[:120] if isinstance(raw_ref, str) and raw_ref.strip() else None
    # Preserve the pre-ready workflow's bound on reported timestamps.
    merged = raw.get("merged_at")
    merged_at = merged if isinstance(merged, str) and 0 < len(merged) <= 64 else None
    pull = replace(pull, merged_at=merged_at)
    updated_at = pull.updated_at if pull.updated_at is not None and len(pull.updated_at) <= 64 else None
    return replace(pull, created_at=created_at, updated_at=updated_at, head_ref=head_ref)


def _parse_labels(raw: object) -> tuple[str, ...]:
    if not isinstance(raw, list):
        return ()
    names = []
    for item in raw[:40]:
        name = item.get("name") if isinstance(item, dict) else item if isinstance(item, str) else None
        if isinstance(name, str):
            name = name.strip()
            if 0 < len(name) <= 80:
                names.append(name)
    return tuple(names)


def priority_tier(labels: tuple[str, ...] | list[str] | None) -> str:
    names = {label.casefold() for label in labels or () if isinstance(label, str)}
    if "priority:critical" in names:
        return "critical"
    if "priority:high" in names:
        return "high"
    return "standard"



@dataclass(frozen=True)
class _Conditional:
    """Per-refresh ETag memo shared only within the calling thread/task."""
    etag: str | None
    cached: PullSnapshot | None
    fresh_etag: str | None = None
    not_modified: bool = False


_conditional: ContextVar[_Conditional | None] = ContextVar("workflow_github_conditional", default=None)
_local_etag: str | None = None


def _log_refresh_failure(exc: BaseException) -> None:
    # Status code or error type only: never upstream bodies, URLs or secrets.
    if isinstance(exc, httpx.HTTPStatusError):
        detail = f"HTTP {exc.response.status_code}"
        remaining = exc.response.headers.get("x-ratelimit-remaining")
        if remaining is not None and remaining.isdecimal():
            detail += f", rate-limit remaining {remaining}"
    else:
        detail = type(exc).__name__
    logger.warning("Git Workflow GitHub PR refresh failed: %s", detail)


def _fetch_pulls() -> PullSnapshot:
    memo = _conditional.get()
    pulls = []
    complete = False
    etag = None
    # Bound the inventory to at most four HTTP calls per five minutes per
    # process; cold starts can still hit public rate limits, handled below.
    with httpx.Client(timeout=httpx.Timeout(2.0, connect=1.5), follow_redirects=False) as client:
        for page in range(1, GITHUB_PAGE_LIMIT + 1):
            headers = {"Accept": "application/vnd.github+json",
                       "X-GitHub-Api-Version": "2022-11-28",
                       "User-Agent": "Game-Arena-workflow-monitor"}
            # Sorted by most recently updated: any new or changed PR lands on
            # the first page, so an unchanged first page means an unchanged
            # inventory. A 304 does not count against GitHub's rate limit.
            if page == 1 and memo is not None and memo.etag and memo.cached is not None and memo.cached.observed_at:
                headers["If-None-Match"] = memo.etag
            response = client.get(
                GITHUB_URL,
                params={"state": "all", "per_page": GITHUB_PAGE_SIZE, "page": page,
                        "sort": "updated", "direction": "desc"},
                headers=headers,
            )
            if page == 1 and response.status_code == 304 and "If-None-Match" in headers:
                cached = memo.cached
                # Check runs can progress without changing the PR inventory ETag.
                # Reuse completed counts and refresh missing or pending draft counts
                # within the same per-refresh cap as a full inventory read.
                enriched_304 = _enrich_draft_check_runs(
                    {pull.number: pull for pull in cached.pulls}, cached
                )
                refreshed_304 = tuple(enriched_304.values())
                pulls_304 = _attach_ci_counts(client, refreshed_304, cached.pulls)
                _conditional.set(_Conditional(memo.etag, cached, memo.etag, True))
                return PullSnapshot("ok", datetime.now(timezone.utc), cached.complete, pulls_304)
            response.raise_for_status()
            if page == 1:
                etag = response.headers.get("etag")
            data = response.json()
            if not isinstance(data, list) or len(data) > GITHUB_PAGE_SIZE:
                raise ValueError("Invalid GitHub pull inventory.")
            for item in data:
                pull = _parse_pull(item)
                if pull is not None:
                    pulls.append(pull)
            if "next" not in response.links:
                complete = True
                break
        # Duplicates can occur if GitHub updates its pagination during the read.
        # Keep the first observation and explicitly treat a shifted inventory as
        # incomplete so absence is never presented as a verified lack of PR.
        unique = {pull.number: pull for pull in reversed(pulls)}
        complete = complete and len(unique) == len(pulls)
        cached = memo.cached if memo is not None else None
        enriched = _enrich_draft_check_runs(unique, cached)
        pulls_tuple = _attach_ci_counts(client, tuple(enriched.values()), cached.pulls if cached is not None else ())
        snapshot = PullSnapshot("ok", datetime.now(timezone.utc), complete, pulls_tuple)
    if memo is not None:
        _conditional.set(_Conditional(memo.etag, memo.cached, etag if isinstance(etag, str) and len(etag) <= 256 else None))
    return snapshot


def _summarize_check_runs(raw_runs: object) -> tuple[int, int, int, int] | None:
    if not isinstance(raw_runs, list):
        return None
    passed = failed = pending = 0
    for item in raw_runs:
        if not isinstance(item, dict):
            continue
        if item.get("status") != "completed":
            pending += 1
        elif item.get("conclusion") in ("success", "neutral", "skipped"):
            passed += 1
        else:
            failed += 1
    return (passed + failed + pending, passed, failed, pending)


def _enrich_draft_check_runs(unique: dict[int, Pull], cached: PullSnapshot | None) -> dict[int, Pull]:
    """Best-effort check-run summary for open draft PRs with a verified head SHA.

    Strictly bounded to GITHUB_DRAFT_CHECK_RUN_CAP requests per refresh and reuses
    completed cached counts for unchanged SHAs. Any rate-limit or transport error
    stops immediately without failing the PR inventory snapshot.
    """
    drafts = [pull for pull in reversed(list(unique.values())) if pull.state == "draft" and pull.head_sha]
    if not drafts:
        return unique
    cached_by_num = {pull.number: pull for pull in (cached.pulls if cached else ())}
    out = dict(unique)
    to_fetch: list[Pull] = []
    for pull in drafts:
        prev = cached_by_num.get(pull.number)
        if (prev is not None and prev.head_sha == pull.head_sha
                and prev.ci_total is not None and (prev.ci_pending or 0) == 0):
            out[pull.number] = Pull(
                **{**asdict(pull), "ci_total": prev.ci_total, "ci_passed": prev.ci_passed,
                   "ci_failed": prev.ci_failed, "ci_pending": prev.ci_pending}
            )
        elif len(to_fetch) < GITHUB_DRAFT_CHECK_RUN_CAP:
            to_fetch.append(pull)
    if not to_fetch:
        return out
    headers = {"Accept": "application/vnd.github+json",
               "X-GitHub-Api-Version": "2022-11-28",
               "User-Agent": "Game-Arena-workflow-monitor"}
    try:
        with httpx.Client(timeout=httpx.Timeout(2.0, connect=1.5), follow_redirects=False) as client:
            for pull in to_fetch:
                resp = client.get(
                    f"{GITHUB_COMMITS_URL}/{pull.head_sha}/check-runs",
                    params={"per_page": 100},
                    headers=headers,
                )
                if resp.status_code != 200:
                    break
                data = resp.json()
                counts = _summarize_check_runs(data.get("check_runs") if isinstance(data, dict) else None)
                if counts is not None:
                    total, passed, failed, pending = counts
                    out[pull.number] = Pull(
                        **{**asdict(pull), "ci_total": total, "ci_passed": passed,
                           "ci_failed": failed, "ci_pending": pending}
                    )
    except (httpx.HTTPError, ValueError, TypeError):
        pass
    return out


GITHUB_RUNS_URL = f"https://api.github.com/repos/{REPOSITORY}/actions/runs"
GITHUB_JOB_FETCH_LIMIT = 6
_ACTIVE_RUN_STATUSES = frozenset({"in_progress", "queued", "pending", "waiting", "requested"})
_QUEUED_RUN_STATUSES = frozenset({"queued", "pending", "waiting", "requested"})
_QUEUED_JOB_STATUSES = frozenset({"queued", "pending", "waiting", "requested"})


def _run_time(run: dict) -> str:
    value = run.get("run_started_at") or run.get("created_at") or ""
    return value if isinstance(value, str) else ""


def _latest_runs_by_sha(runs: list[dict], shas: set[str]) -> dict[str, list[dict]]:
    latest: dict[tuple[str, object], dict] = {}
    for run in runs:
        if not isinstance(run, dict):
            continue
        sha = run.get("head_sha")
        if not isinstance(sha, str):
            continue
        sha = sha.casefold()
        if sha not in shas:
            continue
        key = (sha, run.get("workflow_id") or run.get("name"))
        previous = latest.get(key)
        if previous is None or _run_time(run) >= _run_time(previous):
            latest[key] = run
    grouped: dict[str, list[dict]] = defaultdict(list)
    for (sha, _), run in latest.items():
        grouped[sha].append(run)
    return grouped


def _count_jobs(jobs: list) -> dict[str, int]:
    counts = {"running_checks": 0, "queued_checks": 0, "passed_checks": 0, "failed_checks": 0, "total_checks": 0}
    for job in jobs:
        if not isinstance(job, dict):
            continue
        counts["total_checks"] += 1
        status = job.get("status")
        conclusion = job.get("conclusion")
        if status == "in_progress":
            counts["running_checks"] += 1
        elif status in _QUEUED_JOB_STATUSES:
            counts["queued_checks"] += 1
        elif status == "completed" and conclusion == "success":
            counts["passed_checks"] += 1
        elif status == "completed" and conclusion in ("failure", "timed_out"):
            counts["failed_checks"] += 1
    return counts


def _count_run(run: dict) -> dict[str, int]:
    counts = {"running_checks": 0, "queued_checks": 0, "passed_checks": 0, "failed_checks": 0, "total_checks": 1}
    status = run.get("status")
    conclusion = run.get("conclusion")
    if status == "in_progress":
        counts["running_checks"] = 1
    elif status in _QUEUED_RUN_STATUSES:
        counts["queued_checks"] = 1
    elif status == "completed" and conclusion == "success":
        counts["passed_checks"] = 1
    elif status == "completed" and conclusion in ("failure", "timed_out"):
        counts["failed_checks"] = 1
    return counts


def _add_counts(target: dict[str, int], extra: dict[str, int]) -> None:
    for key, value in extra.items():
        target[key] += value


def _attach_ci_counts(client: httpx.Client, pulls: tuple[Pull, ...], previous: tuple[Pull, ...] = ()) -> tuple[Pull, ...]:
    """Attach priority-independent CI movement counts from recent workflow runs.

    One bounded Actions listing covers open PR heads. Job listings are fetched
    only for active runs, and only up to GITHUB_JOB_FETCH_LIMIT, so a refresh
    cannot fan out into one request per pull request. Failures keep the previous
    counts and never fail the pull inventory.
    """
    open_pulls = [pull for pull in pulls if pull.state in ("draft", "ready") and pull.head_sha]
    if not open_pulls:
        return pulls
    previous_by_sha = {pull.head_sha: pull for pull in previous if pull.head_sha}
    headers = {"Accept": "application/vnd.github+json",
               "X-GitHub-Api-Version": "2022-11-28",
               "User-Agent": "Game-Arena-workflow-monitor"}
    try:
        response = client.get(
            GITHUB_RUNS_URL,
            params={"per_page": 100, "page": 1},
            headers=headers,
        )
        response.raise_for_status()
        payload = response.json()
        runs = payload.get("workflow_runs") if isinstance(payload, dict) else None
        if not isinstance(runs, list):
            raise ValueError("Invalid GitHub workflow runs.")
    except (httpx.HTTPError, ValueError, TypeError) as exc:
        _log_refresh_failure(exc)
        restored = []
        for pull in pulls:
            prior = previous_by_sha.get(pull.head_sha) if pull.head_sha else None
            if prior is None:
                restored.append(pull)
            else:
                restored.append(replace(
                    pull,
                    running_checks=prior.running_checks,
                    queued_checks=prior.queued_checks,
                    passed_checks=prior.passed_checks,
                    failed_checks=prior.failed_checks,
                    total_checks=prior.total_checks,
                ))
        return tuple(restored)

    grouped = _latest_runs_by_sha(runs, {pull.head_sha for pull in open_pulls if pull.head_sha})
    job_counts: dict[int, dict[str, int]] = {}
    fetched_jobs = 0
    active_runs = [
        run for sha_runs in grouped.values() for run in sha_runs
        if run.get("status") in _ACTIVE_RUN_STATUSES and type(run.get("id")) is int
    ]
    for run in active_runs:
        if fetched_jobs >= GITHUB_JOB_FETCH_LIMIT:
            break
        try:
            job_response = client.get(
                f"{GITHUB_RUNS_URL}/{run['id']}/jobs",
                params={"per_page": 100, "filter": "latest"},
                headers=headers,
            )
            job_response.raise_for_status()
            job_payload = job_response.json()
            jobs = job_payload.get("jobs") if isinstance(job_payload, dict) else None
            if not isinstance(jobs, list):
                continue
            job_counts[run["id"]] = _count_jobs(jobs)
            fetched_jobs += 1
        except (httpx.HTTPError, ValueError, TypeError):
            continue

    by_sha: dict[str, dict[str, int]] = {}
    for sha, sha_runs in grouped.items():
        counts = {"running_checks": 0, "queued_checks": 0, "passed_checks": 0, "failed_checks": 0, "total_checks": 0}
        for run in sha_runs:
            run_id = run.get("id")
            if type(run_id) is int and run_id in job_counts:
                _add_counts(counts, job_counts[run_id])
            else:
                _add_counts(counts, _count_run(run))
        by_sha[sha] = counts

    updated = []
    for pull in pulls:
        counts = by_sha.get(pull.head_sha) if pull.head_sha and pull.state in ("draft", "ready") else None
        if not counts:
            updated.append(pull)
            continue
        updated.append(replace(pull, **counts))
    return tuple(updated)


def _local_refresh_due(now: float) -> bool:
    if now >= _next_fetch:
        return True
    # A post-merge invalidation may refresh before the five-minute window,
    # but not sooner than the shared event coalesce interval, and never
    # during a failure backoff.
    if not _local_dirty or _local_failed:
        return False
    return now >= _local_last_attempt + EVENT_COALESCE_SECONDS


def _local_cached_view() -> PullSnapshot:
    if _local_dirty and _snapshot.observed_at:
        return PullSnapshot("stale", _snapshot.observed_at, _snapshot.complete, _snapshot.pulls)
    if _local_dirty:
        return PullSnapshot("unavailable", None, _snapshot.complete, _snapshot.pulls)
    return _snapshot


def _local_github_snapshot() -> PullSnapshot:
    global _snapshot, _next_fetch, _local_dirty, _local_failed, _local_last_attempt
    if not _local_refresh_due(monotonic()):
        return _local_cached_view()
    if not _refresh_lock.acquire(blocking=False):
        # Another request is refreshing; keep DB polling responsive.
        view = _local_cached_view()
        if view.status == "ok":
            return PullSnapshot("stale" if view.observed_at else "unavailable",
                                view.observed_at, view.complete, view.pulls)
        return view
    try:
        if not _local_refresh_due(monotonic()):
            return _local_cached_view()
        _local_last_attempt = monotonic()
        token = _conditional.set(_Conditional(_local_etag, _snapshot))
        try:
            _snapshot = _fetch_pulls()
            memo = _conditional.get()
            if memo is not None:
                globals()["_local_etag"] = memo.fresh_etag
            _local_failed = False
            _local_dirty = False
        except (httpx.HTTPError, ValueError, TypeError) as exc:
            # Never expose upstream exception content, credentials or response bodies.
            _log_refresh_failure(exc)
            _local_failed = True
            _snapshot = PullSnapshot("stale" if _snapshot.observed_at else "unavailable",
                                    _snapshot.observed_at, _snapshot.complete, _snapshot.pulls)
        finally:
            _conditional.reset(token)
            # Negative cache failures (including rate limiting), not just success.
            _next_fetch = monotonic() + GITHUB_CACHE_SECONDS
        return _local_cached_view() if _local_dirty else _snapshot
    finally:
        _refresh_lock.release()


def invalidate_github_pr_cache() -> None:
    """Mark the shared and process-local PR observations dirty.

    Called after feedback becomes fixed or closed. It never fetches GitHub and
    never bypasses the existing coalesce window, failure backoff, or hourly budget.
    A missing cache table must not fail the feedback write.
    """
    global _local_dirty
    _local_dirty = True
    try:
        with get_connection() as conn:
            conn.execute("""
                UPDATE workflow_github_cache
                SET event_version = event_version + 1,
                    last_event_at = clock_timestamp()
                WHERE singleton AND event_version <= observed_version
            """)
    except Exception:
        return

def init_workflow_monitor() -> None:
    """One shared public-PR cache row; no player data, event payload or proof."""
    with get_connection() as conn:
        conn.execute("""
            CREATE TABLE IF NOT EXISTS workflow_github_cache (
                singleton BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (singleton),
                event_version BIGINT NOT NULL DEFAULT 0,
                observed_version BIGINT NOT NULL DEFAULT -1,
                last_event_at TIMESTAMPTZ,
                attempt BIGINT NOT NULL DEFAULT 0,
                attempt_until TIMESTAMPTZ,
                attempts TIMESTAMPTZ[] NOT NULL DEFAULT '{}',
                next_periodic_at TIMESTAMPTZ,
                next_allowed_at TIMESTAMPTZ,
                observed_at TIMESTAMPTZ,
                complete BOOLEAN NOT NULL DEFAULT FALSE,
                pulls JSONB NOT NULL DEFAULT '[]',
                status TEXT NOT NULL DEFAULT 'unavailable'
                    CHECK (status IN ('ok', 'stale', 'unavailable'))
            )
        """)
        conn.execute("ALTER TABLE workflow_github_cache ADD COLUMN IF NOT EXISTS etag TEXT")
        conn.execute("INSERT INTO workflow_github_cache (singleton) VALUES (TRUE) ON CONFLICT DO NOTHING")
        conn.execute("""
            CREATE TABLE IF NOT EXISTS workflow_pr_observations (
                pr_number INTEGER PRIMARY KEY,
                first_head_sha TEXT,
                last_head_sha TEXT,
                sha_changes INTEGER NOT NULL DEFAULT 0,
                had_ci_failure BOOLEAN NOT NULL DEFAULT FALSE,
                updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
            )
        """)

    from app.dev_code_review import init_code_review

    init_code_review()


def _webhook_secret() -> str:
    return getenv("GIT_WORKFLOW_WEBHOOK_SECRET", "")


def _record_webhook_hint(event_at: datetime) -> None:
    # Duplicate or out-of-order deliveries cannot roll the cache backwards.
    # Equal-timestamp events are coalesced; periodic reconciliation covers gaps.
    with get_connection() as conn:
        conn.execute("""
            UPDATE workflow_github_cache
            SET event_version = event_version + 1, last_event_at = %s
            WHERE singleton AND (last_event_at IS NULL OR last_event_at < %s)
        """, (event_at, event_at))


def _edited_changes_observed_data(payload: dict) -> bool:
    """Title-only edits cannot change the monitor, which reads PR bodies and state.

    Feedback and Lifecycle-Owner headers live in the body, so body edits still
    invalidate. A closed or merged PR whose body did not change is ignored too.
    An edit without a changes object stays a hint unless the PR is closed.
    """
    if payload.get("action") != "edited":
        return True
    changes = payload.get("changes")
    body_changed = isinstance(changes, dict) and "body" in changes
    if body_changed:
        return True
    if isinstance(changes, dict):
        return False
    pull = payload.get("pull_request")
    return not (isinstance(pull, dict) and pull.get("state") == "closed")


def _event_time(payload: object) -> datetime | None:
    if not isinstance(payload, dict):
        return None
    action = payload.get("action")
    if not isinstance(action, str) or action not in WEBHOOK_ACTIONS:
        return None
    repository, pull = payload.get("repository"), payload.get("pull_request")
    if not isinstance(repository, dict) or not isinstance(pull, dict):
        return None
    name = repository.get("full_name")
    if not isinstance(name, str) or name.casefold() != REPOSITORY.casefold():
        return None
    if _parse_pull(pull) is None:  # fixed upstream, main, valid PR number/state
        return None
    updated = pull.get("updated_at")
    if not isinstance(updated, str):
        return None
    try:
        event_at = datetime.fromisoformat(updated.replace("Z", "+00:00"))
    except ValueError:
        return None
    if event_at.tzinfo is None or event_at > datetime.now(timezone.utc) + timedelta(minutes=5):
        return None
    return event_at


@webhook_router.post("/api/github/workflow-webhook", status_code=204, include_in_schema=False)
async def receive_workflow_webhook(request: Request) -> Response:
    # Disabled by default. Only a maintainer-configured, separately signed
    # GitHub delivery can affect cache freshness; no browser token is accepted.
    secret = await run_in_threadpool(_webhook_secret)
    if not secret:
        raise HTTPException(404, "Not found.")
    signature = request.headers.get("x-hub-signature-256", "")
    if not re.fullmatch(r"sha256=[0-9a-f]{64}", signature):
        raise HTTPException(403, "Invalid webhook signature.")
    length = request.headers.get("content-length")
    if length is not None and (len(length) > 8 or not length.isdecimal() or int(length) > WEBHOOK_MAX_BYTES):
        raise HTTPException(413, "Webhook payload too large.")
    raw = bytearray()
    async for chunk in request.stream():
        if len(raw) + len(chunk) > WEBHOOK_MAX_BYTES:
            raise HTTPException(413, "Webhook payload too large.")
        raw.extend(chunk)
    expected = "sha256=" + hmac.new(secret.encode(), raw, hashlib.sha256).hexdigest()
    if not hmac.compare_digest(signature, expected):
        raise HTTPException(403, "Invalid webhook signature.")
    event = request.headers.get("x-github-event")
    if event in ("pull_request","pull_request_review","push","workflow_run"):
        try:
            payload = json.loads(raw)
        except (ValueError, UnicodeError, RecursionError):
            raise HTTPException(400, "Invalid webhook payload.") from None
        from app.pr_workflow import hint
        await run_in_threadpool(hint, event, payload)
        event_at = _event_time(payload) if event == "pull_request" else None
        if event_at is not None and isinstance(payload, dict) and not _edited_changes_observed_data(payload):
            event_at = None
        if event_at is not None:
            # A signed event is only a hint. Do not trust its draft/merge state,
            # owner, feedback ID, URLs or any other payload as monitor state.
            await run_in_threadpool(_record_webhook_hint, event_at)
    return Response(status_code=204, headers={"Cache-Control": "no-store"})


def _record_pr_observations(conn, pulls: tuple[Pull, ...]) -> None:
    for pull in pulls:
        if not pull.head_sha:
            continue
        conn.execute("""
            INSERT INTO workflow_pr_observations (
                pr_number, first_head_sha, last_head_sha, sha_changes, had_ci_failure, updated_at
            ) VALUES (%s, %s, %s, 0, %s, NOW())
            ON CONFLICT (pr_number) DO UPDATE SET
                sha_changes = workflow_pr_observations.sha_changes + CASE
                    WHEN workflow_pr_observations.last_head_sha IS NOT NULL
                     AND workflow_pr_observations.last_head_sha <> EXCLUDED.last_head_sha
                    THEN 1 ELSE 0 END,
                last_head_sha = EXCLUDED.last_head_sha,
                had_ci_failure = workflow_pr_observations.had_ci_failure OR EXCLUDED.had_ci_failure,
                updated_at = NOW()
        """, (pull.number, pull.head_sha, pull.head_sha, bool((pull.ci_failed or 0) > 0)))


def _cached_snapshot(row: dict, *, stale: bool = False) -> PullSnapshot:
    status = row["status"]
    if stale:
        status = "stale" if row["observed_at"] else "unavailable"
    valid_fields = set(Pull.__dataclass_fields__)
    pulls = []
    for pull in row["pulls"]:
        if not isinstance(pull, dict):
            continue
        labels = pull.get("labels") or ()
        if isinstance(labels, list):
            labels = tuple(item for item in labels if isinstance(item, str))
        data = {**pull, "labels": labels}
        pulls.append(Pull(**{k: v for k, v in data.items() if k in valid_fields}))
    return PullSnapshot(status, row["observed_at"], row["complete"], tuple(pulls))


def _shared_github_snapshot() -> PullSnapshot:
    # This lock/reservation is shared by server instances, including cold
    # starts. Release it before remote HTTP calls so other requests can read
    # the last snapshot and refresh their DB claims independently.
    with get_connection() as conn:
        row = conn.execute("""
            SELECT *, clock_timestamp() AS now
            FROM workflow_github_cache WHERE singleton FOR UPDATE
        """).fetchone()
        now = row["now"]
        dirty = row["event_version"] > row["observed_version"]
        periodic = row["next_periodic_at"] is None or now >= row["next_periodic_at"]
        # Debounce bursts: a dirty cache waits until webhook events have been
        # quiet for the coalesce window before spending a refresh.
        last_event = row["last_event_at"]
        quiet = last_event is None or now >= last_event + timedelta(seconds=EVENT_COALESCE_SECONDS)
        settled = dirty and quiet
        pending = settled or (periodic and not dirty)
        recent = [at for at in row["attempts"] if at > now - timedelta(hours=1)]
        allowed = row["next_allowed_at"] is None or now >= row["next_allowed_at"]
        idle = row["attempt_until"] is None or now >= row["attempt_until"]
        budget = GITHUB_REFRESHES_PER_HOUR if settled else GITHUB_REFRESHES_PER_HOUR - GITHUB_RESERVED_CATCH_UP_REFRESHES
        if not (pending and allowed and idle and len(recent) < budget):
            return _cached_snapshot(row, stale=dirty or periodic or not idle)
        attempt, version = row["attempt"] + 1, row["event_version"]
        cached = _cached_snapshot(row)
        conn.execute("""
            UPDATE workflow_github_cache SET attempt = %s, attempts = %s,
                attempt_until = %s, next_allowed_at = %s, next_periodic_at = %s
            WHERE singleton
        """, (attempt, recent + [now], now + timedelta(seconds=GITHUB_FETCH_LEASE_SECONDS),
              now + timedelta(seconds=EVENT_COALESCE_SECONDS),
              now + timedelta(seconds=GITHUB_WEBHOOK_PERIODIC_SECONDS)))
    token = _conditional.set(_Conditional(row.get("etag"), cached))
    try:
        snapshot = _fetch_pulls()
    except (httpx.HTTPError, ValueError, TypeError) as exc:
        # Negative caching keeps rate-limit and transport failures isolated.
        _log_refresh_failure(exc)
        with get_connection() as conn:
            conn.execute("""
                UPDATE workflow_github_cache SET
                    status = CASE WHEN observed_at IS NULL THEN 'unavailable' ELSE 'stale' END,
                    attempt_until = NULL,
                    next_allowed_at = clock_timestamp() + %s * interval '1 second'
                WHERE singleton AND attempt = %s
            """, (GITHUB_CACHE_SECONDS, attempt))
    else:
        # A takeover after expiry cannot be overwritten by an older fetch.
        # A delivery during this fetch remains dirty for the next reservation.
        memo = _conditional.get()
        fresh_etag = memo.fresh_etag if memo is not None else None
        not_modified = memo is not None and memo.not_modified
        with get_connection() as conn:
            conn.execute("""
                UPDATE workflow_github_cache SET observed_version = %s,
                    observed_at = %s, status = %s, complete = %s, pulls = %s,
                    etag = %s, attempt_until = NULL
                WHERE singleton AND attempt = %s
            """, (version, snapshot.observed_at, snapshot.status, snapshot.complete,
                  Jsonb([asdict(pull) for pull in snapshot.pulls]), fresh_etag, attempt))
            _record_pr_observations(conn, snapshot.pulls)
            if not_modified:
                # A conditional 304 costs no GitHub API quota. Drop only this
                # reservation from the rolling-hour budget. next_allowed_at and
                # next_periodic_at stay in place so the next check cannot tight-loop.
                conn.execute("""
                    UPDATE workflow_github_cache SET attempts = COALESCE((
                        SELECT array_agg(slot.at ORDER BY slot.ord)
                        FROM unnest(attempts) WITH ORDINALITY AS slot(at, ord)
                        WHERE slot.ord IS DISTINCT FROM (
                            SELECT max(candidate.ord)
                            FROM unnest(attempts) WITH ORDINALITY AS candidate(at, ord)
                            WHERE candidate.at = %s
                        )
                    ), '{}')
                    WHERE singleton AND attempt = %s
                """, (now, attempt))
    finally:
        _conditional.reset(token)
    with get_connection() as conn:
        current = conn.execute("SELECT * FROM workflow_github_cache WHERE singleton").fetchone()
        return _cached_snapshot(current, stale=current["event_version"] > current["observed_version"])


def github_snapshot() -> PullSnapshot:
    # Without an explicitly wired, signed webhook retain the existing bounded
    # five-minute reconciliation behavior; no new configuration is required.
    return _shared_github_snapshot() if _webhook_secret() else _local_github_snapshot()



# Keep a single repeatable-read snapshot of feedback, claim records and DB
# time. Active locks and leases sort ahead of ordinary rows; ID searches are
# exact and orphaned claim records stay visible even if their report is absent.
_FEEDBACK_CTE = """
WITH reports AS (
    SELECT DISTINCT ON (id) id, message, status, pr_details, fixer, fixer_actor,
           created_at, updated_at, in_progress_at, author_phase, author_branch, author_note, author_phase_at
    FROM (
        SELECT id, message, status, pr_details, fixer, fixer_actor,
               created_at, updated_at, in_progress_at, author_phase, author_branch, author_note, author_phase_at,
               0 AS source_order FROM private_feedback
        UNION ALL
        SELECT id, message, status, pr_details, fixer, fixer_actor,
               created_at, updated_at, in_progress_at, author_phase, author_branch, author_note, author_phase_at,
               1 AS source_order FROM feedback
    ) AS all_reports
    ORDER BY id, source_order
)
"""

_REPORT_CTE = _FEEDBACK_CTE + """
, ids AS (
    SELECT id FROM reports
    UNION SELECT feedback_id FROM pr_lifecycle_jobs
), priority AS (
    SELECT feedback_id, MAX(CASE WHEN active_action IS NOT NULL THEN 3
        WHEN lease_expires_at > CURRENT_TIMESTAMP THEN 2
        WHEN worker_id IS NOT NULL THEN 1 ELSE 0 END) AS active_priority
    FROM pr_lifecycle_jobs GROUP BY feedback_id
)
"""

# Keep one row per PR and show reports without a queue record once. Project
# expired leases using the same DB time as the counts, without claiming work
# or writing the expiry on a dashboard read. Pre-PR leases stay separate from
# PR jobs. A stalled assignment has no requested stage or automatic retry.
_DASHBOARD_CTE = _FEEDBACK_CTE + """
, queue AS (
    SELECT r.id AS feedback_id, r.message, w.pr_number, w.head_sha, r.status AS feedback_status,
           CASE WHEN w.lease_expires_at <= now() THEN split_part(w.state, '_', 1) || '_requested'
                WHEN w.state IS NOT NULL THEN w.state
                WHEN r.status IN ('fixed','deployed') THEN 'validation_requested'
                WHEN r.status = 'in_progress' THEN 'feedback_in_progress'
                WHEN r.status = 'closed' THEN 'closed' ELSE 'open' END AS state,
           r.fixer, COALESCE(b.started_at, r.in_progress_at) AS claimed_at, r.author_phase, r.author_branch,
           CASE WHEN w.pr_number IS NULL AND r.status = 'in_progress'
                THEN CASE WHEN b.last_heartbeat_at <= now() AND b.lease_expires_at > now()
                          THEN 'active' ELSE 'stalled' END
           END AS pre_pr_status,
           b.last_heartbeat_at, b.lease_expires_at AS pre_pr_expiry,
           COALESCE(CASE WHEN w.lease_expires_at > now() THEN w.github_login END,
                    w.fixer_login, substring(lower(r.fixer) FROM '^([a-z0-9-]+) [(]github[)]$')) AS github_login,
           COALESCE(CASE WHEN w.lease_expires_at > now() THEN w.actor END, w.fixer_actor, r.fixer_actor) AS actor,
           CASE WHEN w.lease_expires_at > now() THEN w.performer_role ELSE b.performer_role END AS performer_role,
           w.started_at, w.lease_expires_at, w.next_check_at, w.reason,
           COALESCE(w.updated_at, GREATEST(b.last_heartbeat_at,r.updated_at),r.in_progress_at,r.created_at) AS updated_at
    FROM reports r LEFT JOIN pr_workflow w ON w.feedback_id = r.id
    LEFT JOIN pre_pr_work b ON w.pr_number IS NULL AND r.status = 'in_progress' AND b.feedback_id = r.id
        AND lower(trim(r.fixer)) = lower(b.github_login) || ' (github)'
        AND lower(trim(r.fixer_actor)) = lower(b.actor) AND r.in_progress_at <= b.started_at
)
"""


def dashboard(state: str | None, limit: int, offset: int) -> dict:
    """Return global state counts and one page of developer-visible work, with no external reads."""
    from app.pr_workflow import RETRY, STAGES, TERMINAL

    counts = dict.fromkeys(("open", "feedback_in_progress", *(f"{stage}_{suffix}" for stage in STAGES.values()
                                      for suffix in ("requested", "in_progress")), *sorted(TERMINAL)), 0)
    feedback_filters = {"feedback_open": ["open"], "pending": ["in_progress", "fixed"], "feedback_closed": ["closed"]}
    # These counters subdivide feedback_in_progress, so never add them to the queue total.
    pre_pr_filters = {"pre_pr_active": "active", "pre_pr_stalled": "stalled"}
    counts.update(dict.fromkeys(pre_pr_filters, 0))
    statuses = feedback_filters.get(state)
    if state is not None and state not in counts and not statuses:
        raise HTTPException(422, "Unknown workflow state.")
    with get_connection() as connection:
        connection.execute("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY")
        connection.execute("SET LOCAL TIME ZONE 'UTC'")
        now = connection.execute("SELECT now() AS now").fetchone()["now"]
        feedback_counts = dict.fromkeys(("open", "in_progress", "fixed", "closed"), 0)
        queue_total = 0
        for item in connection.execute(_DASHBOARD_CTE + """
            SELECT state, pre_pr_status, NULL AS status, count(*) AS n FROM queue GROUP BY state, pre_pr_status
            UNION ALL
            SELECT NULL, NULL, status, count(*) FROM reports GROUP BY status
        """):
            if item["state"] is not None:
                queue_total += item["n"]
                counts[item["state"]] += item["n"]
                if item["pre_pr_status"]:
                    counts["pre_pr_" + item["pre_pr_status"]] = item["n"]
            elif item["status"] in feedback_counts:
                feedback_counts[item["status"]] = item["n"]
        feedback_counts["pending"] = feedback_counts["in_progress"] + feedback_counts["fixed"]
        if statuses:
            # A report can have several PRs. Select its latest row before paginating.
            selection = """
                SELECT DISTINCT ON (feedback_id) * FROM queue WHERE feedback_status = ANY(%s::text[])
                ORDER BY feedback_id, updated_at DESC, pr_number DESC
            """
            params = (statuses,)
            total = sum(feedback_counts[status] for status in statuses)
        elif state in pre_pr_filters:
            selection = "SELECT * FROM queue WHERE pre_pr_status = %s"
            params = (pre_pr_filters[state],)
            total = counts[state]
        else:
            selection = "SELECT * FROM queue WHERE %s::text IS NULL OR state = %s"
            params = (state, state)
            total = counts[state] if state else queue_total
        rows = connection.execute(_DASHBOARD_CTE + ", selected AS (" + selection + """)
            , page AS (
                SELECT * FROM selected
                ORDER BY updated_at DESC, feedback_id DESC, pr_number DESC LIMIT %s OFFSET %s
            )
            SELECT p.feedback_id, p.message, p.pr_number, p.head_sha, p.feedback_status, p.state, p.github_login, p.actor,
                   COALESCE(p.performer_role, CASE WHEN c.role='owner' THEN 'maintainer' ELSE c.role END)
                       AS performer_role,
                   CASE WHEN p.lease_expires_at > now() THEN p.started_at END AS started_at,
                   p.pre_pr_status, p.last_heartbeat_at,
                   CASE WHEN p.lease_expires_at > now() THEN p.lease_expires_at ELSE p.pre_pr_expiry END AS lease_expires_at,
                   CASE WHEN p.lease_expires_at <= now() THEN p.lease_expires_at + %s
                        ELSE p.next_check_at END AS next_check_at,
                   CASE WHEN p.lease_expires_at <= now() THEN 'cooldown' ELSE p.reason END AS reason,
                   p.updated_at,
                   CASE WHEN p.state = 'feedback_in_progress' THEN p.fixer END AS fixer,
                   CASE WHEN p.state = 'feedback_in_progress' THEN p.claimed_at END AS claimed_at,
                   CASE WHEN p.state = 'feedback_in_progress' THEN p.author_phase END AS author_phase,
                   CASE WHEN p.state = 'feedback_in_progress' THEN p.author_branch END AS author_branch,
                   CASE WHEN p.started_at IS NOT NULL
                        THEN EXTRACT(EPOCH FROM least(now(),p.lease_expires_at) - p.started_at)::float
                        ELSE history.duration_seconds END AS duration_seconds,
                   COALESCE(history.drops,0) + CASE WHEN p.lease_expires_at <= now() THEN 1 ELSE 0 END AS dropped_count
            FROM page p
            LEFT JOIN approved_contributors c ON c.github_login_lower=lower(p.github_login) AND c.status='active'
            LEFT JOIN LATERAL (
                SELECT duration_seconds, count(*) FILTER (WHERE outcome='dropped') OVER () AS drops
                FROM dev_lifecycle_log WHERE pr_number=p.pr_number AND feedback_id=p.feedback_id
                  AND outcome IS NOT NULL
                ORDER BY id DESC LIMIT 1
            ) history ON TRUE
            ORDER BY p.updated_at DESC, p.feedback_id DESC, p.pr_number DESC
        """, (*params, limit, offset, RETRY)).fetchall()
    return {"server_time": now, "counts": counts, "feedback_counts": feedback_counts, "total": total, "rows": rows}


def dashboard_history(pr_number: int, before: int | None) -> dict:
    """Page through the full event stream without exposing claim proofs or checkpoints."""
    with get_connection() as connection:
        rows = connection.execute("""
            WITH visits AS (
                SELECT *, CASE WHEN lag(stage) OVER w IS DISTINCT FROM stage
                                 OR lag(outcome) OVER w IN ('dropped', 'released') THEN 1 ELSE 0 END AS entered
                FROM dev_lifecycle_log WHERE pr_number=%s WINDOW w AS (ORDER BY id)
            ), numbered AS (
                SELECT *, sum(entered) OVER (PARTITION BY stage ORDER BY id) AS round_no FROM visits
            )
            SELECT id::text AS cursor, stage, round_no, rounds,
                   action, from_state, to_state AS state, created_at AS at,
                   github_login AS login, actor, performer_role AS role, started_at, finished_at,
                   expired_at, duration_seconds AS duration, outcome,
                   CASE WHEN action IN ('begin_pr_action','finish_pr_action','retry_pr_action','deferred',
                                        'fixer_changed','closed_obsolete') THEN details END AS detail
            FROM (SELECT *, max(round_no) OVER (PARTITION BY stage) AS rounds FROM numbered) counted
            WHERE (%s::bigint IS NULL OR id<%s)
            ORDER BY id DESC LIMIT 101
        """, (pr_number, before, before)).fetchall()
    return {"events": rows[:100], "older": rows[99]["cursor"] if len(rows) > 100 else None}


_CLAIMS_SQL = """
SELECT feedback_id, pr_number, owner_login, actor, executor_login, executor_actor, job_type, worker_id,
       (SELECT json_build_array(w.owner_login,w.owner_actor,w.fixer_login,w.fixer_actor)
        FROM pr_workflow w WHERE w.pr_number=pr_lifecycle_jobs.pr_number
        AND w.feedback_id=pr_lifecycle_jobs.feedback_id) AS workflow_binding,
       generation, head_sha, eligible_at, claimed_at, last_renewed_at,
       lease_expires_at, active_action, action_started_at,
       action_started_generation, action_retry_granted, completed_at,
       updated_at, last_verified_action,
       review_outcome, review_url, review_send_backs,
       CASE WHEN checkpoint IS NOT NULL AND NOT checkpoint_redacted THEN '[redacted]'
            WHEN invocation_id IS NOT NULL AND invocation_id <> ''
            THEN replace(checkpoint, invocation_id, '[redacted]')
            ELSE checkpoint END AS checkpoint
FROM pr_lifecycle_jobs WHERE feedback_id = ANY(%s)
ORDER BY feedback_id, updated_at DESC, pr_number, job_type
"""


def _database_snapshot(feedback_id: int | None, limit: int, offset: int,
                       active_only: bool, feedback_status: str | None):
    # Exact-ID lookup always finds a report regardless of its status. The
    # unfinished-work filter is applied before LIMIT/OFFSET for older reports.
    id_where = "WHERE ids.id = %s" if feedback_id is not None else ""
    id_params = (feedback_id,) if feedback_id is not None else ()
    where, params = id_where, id_params
    if feedback_id is None:
        if feedback_status is not None:
            where, params = "WHERE reports.status = %s", (feedback_status,)
        elif active_only:
            where = "WHERE reports.status IN ('in_progress', 'fixed')"

    with get_connection() as connection:
        connection.execute("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY")
        now = connection.execute("SELECT clock_timestamp() AS now").fetchone()["now"]
        counts = connection.execute(
            _REPORT_CTE + f"""
            SELECT COUNT(*) AS all_total,
                   COUNT(*) FILTER (WHERE reports.status = 'in_progress') AS in_progress_total,
                   COUNT(*) FILTER (WHERE reports.status = 'fixed') AS fixed_total
            FROM ids LEFT JOIN reports ON reports.id = ids.id
            {id_where}
            """, id_params
        ).fetchone()
        counts = {key: int(value) for key, value in counts.items()}
        counts["active_total"] = counts["in_progress_total"] + counts["fixed_total"]
        filtered = feedback_id is None and (active_only or feedback_status is not None)
        total = (counts[feedback_status + "_total"] if filtered and feedback_status is not None
                 else counts["active_total"] if filtered else counts["all_total"])

        def page(page_where, page_params, page_offset):
            return connection.execute(
                _REPORT_CTE + f"""
                SELECT ids.id, reports.message, reports.status, reports.pr_details,
                       reports.fixer, reports.fixer_actor, reports.created_at, reports.in_progress_at,
                       reports.author_phase, reports.author_branch, reports.author_note, reports.author_phase_at
                FROM ids LEFT JOIN reports ON reports.id = ids.id
                LEFT JOIN priority ON priority.feedback_id = ids.id
                {page_where}
                ORDER BY COALESCE(priority.active_priority, 0) DESC, ids.id DESC
                LIMIT %s OFFSET %s
                """, (*page_params, limit, page_offset)
            ).fetchall()

        rows = page(where, params, offset)
        # Retain the existing page-scoped stage/summary counters even when a
        # status filter omits closed work. Reference the first unfiltered page
        # (bounded by the same limit) so the other stage tiles stay informative.
        reference = page(id_where, id_params, 0) if filtered else rows
        ids = list({row["id"] for row in rows} | {row["id"] for row in reference})
        jobs = connection.execute(_CLAIMS_SQL, (ids,)).fetchall() if ids else []
        obs_rows = connection.execute("""
            SELECT pr_number, sha_changes, had_ci_failure
            FROM workflow_pr_observations
        """).fetchall()
    observations = {int(r["pr_number"]): r for r in obs_rows}
    return now, total, counts, rows, reference, jobs, observations


_CLAIM_FIELDS = (
    "pr_number", "owner_login", "actor", "executor_login", "executor_actor", "job_type", "worker_id", "generation", "head_sha",
    "eligible_at", "claimed_at", "last_renewed_at", "lease_expires_at",
    "active_action", "action_started_at", "action_started_generation", "action_retry_granted",
    "completed_at", "updated_at", "checkpoint", "last_verified_action",
    "review_outcome", "review_url", "review_send_backs",
)


def _claim_view(job: dict, now: datetime) -> dict:
    expiry = job.get("lease_expires_at")
    expired = expiry is not None and expiry <= now
    inherited = (job.get("active_action") is not None
                 and job.get("action_started_generation") is not None
                 and job["generation"] > job["action_started_generation"])
    recovery = job.get("active_action") and (expired or inherited)
    if recovery:
        status = "recovery_needed"
    elif job.get("completed_at") is not None:
        status = "completed"
    elif job.get("worker_id") is None:
        status = "unclaimed"
    elif expired or expiry is None:
        status = "expired"
    else:
        status = "active"
    recovery_at = None
    if job.get("active_action") and expiry is not None and job.get("action_started_at"):
        # The same three-minute expiry cooldown applies to all workers.
        recovery_at = max(expiry + timedelta(minutes=3), job["action_started_at"] +
                          timedelta(seconds=ACTION_GRACE_SECONDS[job["job_type"]]))
    safe = {field: job.get(field) for field in _CLAIM_FIELDS}
    if safe["checkpoint"] and job.get("invocation_id"):
        safe["checkpoint"] = safe["checkpoint"].replace(job["invocation_id"], "[redacted]")
    safe["status"] = status
    if safe.get("review_url") is not None:
        try:
            safe["review_url"] = _review_url(safe["review_url"], job["pr_number"])
        except LifecycleError:
            safe["review_url"] = None
    safe["recovery_eligible_at"] = recovery_at
    safe["cloud_eligible_at"] = expiry + timedelta(minutes=3) if expiry else job["eligible_at"]
    return {key: value.isoformat() if isinstance(value, datetime) else value
            for key, value in safe.items()}


def _match_pull(report: dict, jobs: list[dict], snapshot: PullSnapshot) -> tuple[Pull | None, bool]:
    # A current PR with one unambiguous Feedback header is primary, but an
    # unrelated PR must not hijack an already assigned feedback by mentioning
    # its ID. A legacy PR with no header needs an exact saved upstream URL
    # plus a known matching owner. Never override a conflicting/malformed
    # header with a worker claim or stored free text.
    feedback_id = report["id"]
    linked = {int(number) for number in _PR_LINK.findall(report.get("pr_details") or "")}
    fixer = _GITHUB_FIXER.fullmatch(report.get("fixer") or "")
    owner = fixer[1].casefold() if fixer else None
    assigned_actor = (report.get("fixer_actor") or "").casefold()
    by_number = defaultdict(list)
    for job in jobs:
        by_number[job["pr_number"]].append(job)
    referenced = [pull for pull in snapshot.pulls
                  if pull.feedback_id == feedback_id or pull.number in linked or pull.number in by_number]
    candidates = []
    for pull in referenced:
        # pr_review rows are recorded by the reviewer (often the maintainer), so
        # they neither corroborate nor contradict the PR's lifecycle owner.
        owner_jobs = [job for job in by_number[pull.number] if job["job_type"] not in ("pr_review","pr_merge")]
        job_matches = [job for job in owner_jobs
                       if pull.login == job["owner_login"].casefold()
                       and (not pull.actor or pull.actor == job["actor"].casefold())]
        # An audited handoff preserves the original PR header and moves only
        # the feedback assignment. Require both sides of that binding.
        handoff = any(job.get("workflow_binding") == [pull.login, pull.actor, owner, assigned_actor]
                      for job in owner_jobs)
        if owner and pull.login != owner and not handoff:
            continue
        if assigned_actor and pull.actor and pull.actor != assigned_actor and not handoff:
            continue
        if pull.has_owner_header and not pull.actor:
            continue
        if owner_jobs and not job_matches and not handoff:
            continue
        corroborated = bool(owner or job_matches)
        header = pull.feedback_id == feedback_id
        legacy = not pull.has_feedback_header and pull.number in linked
        if ((header and (corroborated or pull.number in linked))
                or (legacy and corroborated)):
            candidates.append(pull)

    if not candidates:
        return None, bool(referenced)
    # Choose an exact active claim if uniquely associated. Otherwise prefer
    # the current open PR rather than old merged work. Never choose between
    # multiple unresolved PRs solely by their numeric ordering.
    active_numbers = {job["pr_number"] for job in jobs
                      if job.get("worker_id") or job.get("active_action")}
    active = [pull for pull in candidates if pull.number in active_numbers]
    if len(active) == 1:
        return active[0], False
    if len(active) > 1:
        return None, True
    opened = [pull for pull in candidates if pull.state in ("draft", "ready")]
    relevant = opened or [pull for pull in candidates if pull.state == "merged"] or candidates
    if len(relevant) == 1:
        return relevant[0], False
    linked_candidates = [pull for pull in relevant if pull.number in linked]
    if len(linked_candidates) == 1:
        return linked_candidates[0], False
    return None, True



def _merged_lifecycle_stage(pull: Pull, claims: list[dict]) -> str:
    unfinished = any(claim["pr_number"] == pull.number
                     and claim["job_type"] == "post_merge_verification"
                     and claim["status"] != "completed" for claim in claims)
    return "post_merge" if unfinished else "merged"


def _lifecycle_past_open_pr(status: str, claims: list[dict]) -> bool:
    # Fixed means the PR already merged. A post-merge claim is the same signal
    # even if the feedback row has not been marked fixed yet.
    return status == "fixed" or any(claim["job_type"] == "post_merge_verification" for claim in claims)


def _guard_stale_open_pr_stage(status: str, stage: str, pull: Pull | None, claims: list[dict]) -> str:
    """Do not let a cached open/draft PR pull a post-merge row back to PR draft.

    The observed pr_state stays whatever GitHub last reported. Only the lifecycle
    stage badge is kept consistent with fixed feedback or a post-merge claim.
    """
    if status == "closed" or pull is None or pull.state not in ("draft", "ready"):
        return stage
    if not _lifecycle_past_open_pr(status, claims):
        return stage
    if stage not in ("pr_draft", "pr_ready", "unknown"):
        return stage
    return _merged_lifecycle_stage(pull, claims)


def _iso_or_none(value: object) -> str | None:
    if isinstance(value, datetime):
        return value.isoformat()
    if isinstance(value, str) and value:
        return value
    return None


def _pre_ready_view(report: dict, pull: Pull | None, stage: str, claims: list[dict],
                    observation: dict | None = None) -> dict:
    status = report.get("status") or "unknown"
    author_phase = report.get("author_phase")
    author_branch = report.get("author_branch")
    author_note = report.get("author_note")
    head_ref = (pull.head_ref if pull else None) or author_branch
    head_sha = pull.head_sha if pull else None
    ci = ({"total": pull.ci_total, "passed": pull.ci_passed or 0,
           "failed": pull.ci_failed or 0, "pending": pull.ci_pending or 0}
          if pull is not None and pull.ci_total is not None else None)
    send_backs = max((int(c.get("review_send_backs") or 0) for c in claims if c["job_type"] == "pr_review"), default=0)
    # Stage 4 is now address_ci_failures; retain support for legacy rows.
    ready_claim = next((c for c in claims if c["job_type"] == "address_ci_failures"), None)
    if ready_claim is None:
        ready_claim = next((c for c in claims if c["job_type"] == "ready_for_review"), None)
    ready_gen = int(ready_claim["generation"]) if ready_claim and ready_claim.get("generation") else 0
    sha_changes = int(observation["sha_changes"]) if observation else 0
    had_ci_failure = bool(observation["had_ci_failure"]) if observation else False
    fix_iterations = max(sha_changes, send_backs, max(0, ready_gen - 1))
    pass_count = 1 + fix_iterations
    post_ready = stage in ("pr_ready", "merged", "post_merge", "closed")
    is_draft = stage == "pr_draft" or (not post_ready and pull is not None and pull.state == "draft")

    if post_ready:
        summary_key, summary_label, summary_tone = "ready", "Ready", "fixed"
    elif is_draft:
        if ci and ci["failed"] > 0:
            summary_key, summary_label, summary_tone = "ci_failed", f"CI failed · {ci['failed']}", "urgent"
        elif fix_iterations > 0 and (send_backs > 0 or had_ci_failure or sha_changes > 0):
            summary_key, summary_label, summary_tone = "fixing", f"Fixing · pass {pass_count}", "in_progress"
        elif ci and ci["total"] > 0:
            summary_key, summary_label, summary_tone = "draft_ci", f"Draft · CI {ci['passed']}/{ci['total']}", "in_progress"
        else:
            summary_key, summary_label, summary_tone = "draft_opened", "Draft PR", "in_progress"
    elif status == "in_progress":
        if author_phase == "local_verification":
            summary_key, summary_label, summary_tone = "local_check", "Local check", "deployed"
        elif author_phase == "implementing":
            summary_key, summary_label, summary_tone = "coding", "Coding", "in_progress"
        else:
            summary_key, summary_label, summary_tone = "claimed", "Claimed", "in_progress"
    elif status == "open":
        summary_key, summary_label, summary_tone = "open", "Open", "open"
    else:
        summary_key, summary_label, summary_tone = "unknown", "Unknown", "closed"

    fb_step_status = "completed" if status != "open" else "active"
    if post_ready or is_draft:
        build_status = "completed" if author_phase else "optional"
    elif author_phase in ("implementing", "local_verification"):
        build_status = "active"
    else:
        build_status = "optional"
    build_detail = (
        "Local verification" if author_phase == "local_verification"
        else "Implementing" if author_phase == "implementing"
        else "Optional"
    )

    if post_ready or (is_draft and ci is not None):
        draft_status = "completed"
    elif is_draft:
        draft_status = "active"
    else:
        draft_status = "pending"

    if post_ready:
        ci_status = "completed"
    elif is_draft and ci and ci["failed"] > 0:
        ci_status = "failed"
    elif is_draft and ci and ci["total"] > 0 and ci["pending"] == 0:
        ci_status = "completed"
    elif is_draft:
        ci_status = "active"
    else:
        ci_status = "pending"
    ci_detail = (
        f"{ci['passed']}/{ci['total']} passed" + (f" · {ci['failed']} failed" if ci["failed"] else "")
        if ci and ci["total"] > 0 else ("Passed" if post_ready else "Waiting for CI" if is_draft else None)
    )

    if post_ready or (ready_claim and ready_claim["status"] == "completed"):
        ready_status = "completed"
    elif ready_claim and ready_claim["status"] in ("active", "recovery_needed", "expired"):
        ready_status = "active"
    else:
        ready_status = "pending"

    steps = [
        {"key": "feedback", "label": "Feedback", "status": fb_step_status,
         "detail": "Claimed" if status != "open" else "Open", "badge": None},
        {"key": "build_verify", "label": "Build & Verify", "status": build_status,
         "detail": build_detail, "badge": None},
        {"key": "draft_pr", "label": "Draft PR", "status": draft_status,
         "detail": f"PR #{pull.number}" if pull else None, "badge": None},
        {"key": "draft_ci", "label": "Draft CI", "status": ci_status,
         "detail": ci_detail, "badge": f"×{pass_count}" if pass_count > 1 else None},
        {"key": "ready", "label": "Ready", "status": ready_status,
         "detail": "Promoted" if post_ready else None, "badge": None},
    ]
    return {
        "summary_key": summary_key,
        "summary_label": summary_label,
        "summary_tone": summary_tone,
        "created_at": _iso_or_none(report.get("created_at")),
        "in_progress_at": _iso_or_none(report.get("in_progress_at")),
        "author_phase": author_phase,
        "author_branch": author_branch,
        "author_note": author_note,
        "author_phase_at": _iso_or_none(report.get("author_phase_at")),
        "draft_created_at": pull.created_at if pull else None,
        "head_ref": head_ref,
        "head_sha": head_sha,
        "ci": ci,
        "fix_iterations": fix_iterations,
        "pass_count": pass_count,
        "send_backs": send_backs,
        "steps": steps,
    }


def _report_view(report: dict, jobs: list[dict], snapshot: PullSnapshot, now: datetime,
                 observations: dict[int, dict] | None = None) -> dict:
    status = report.get("status") or "unknown"
    pull, association_unknown = _match_pull(report, jobs, snapshot)
    claims = [_claim_view(job, now) for job in jobs]
    # State of a feedback item and observed GitHub state remain separate.
    if status == "closed":
        stage = "closed"
    elif pull is not None and snapshot.status == "ok":
        if pull.state == "merged":
            stage = _merged_lifecycle_stage(pull, claims)
        elif pull.state in ("draft", "ready"):
            stage = "pr_" + pull.state
        else:
            stage = "unknown"  # A closed but unmerged PR is not a successful merge.
    elif pull or association_unknown or jobs or report.get("pr_details") or status in ("fixed", "deployed", "unknown"):
        stage = "unknown"
    elif status == "open":
        stage = "open"
    elif status == "in_progress" and snapshot.status == "ok" and snapshot.complete:
        stage = "in_progress"
    else:
        stage = "unknown"
    stage = _guard_stale_open_pr_stage(status, stage, pull, claims)
    # Show a stored claim number as a claim-derived reference even when
    # GitHub is unavailable, but don't turn it into a verified PR URL/state.
    fallback = next((job for job in jobs if job["job_type"] not in ("pr_review","pr_merge")), None) or (jobs[0] if jobs else None)
    fixer = _GITHUB_FIXER.fullmatch(report.get("fixer") or "")
    return {
        "feedback_id": report["id"],
        "message": report.get("message") or "Feedback record unavailable",
        "feedback_status": status,
        "stage": stage,
        "pr_number": pull.number if pull else fallback["pr_number"] if fallback else None,
        "pr_state": pull.state if pull else "unknown" if fallback or association_unknown or report.get("pr_details") else None,
        "pr_url": f"https://github.com/{REPOSITORY}/pull/{pull.number}" if pull else None,
        "owner_login": pull.login if pull else fallback["owner_login"] if fallback else fixer[1] if fixer else None,
        "actor": (pull.actor if pull else None) or (fallback["actor"] if fallback else report.get("fixer_actor")),
        "labels": list(pull.labels) if pull else [],
        "priority_tier": priority_tier(pull.labels) if pull else "standard",
        "pr_updated_at": pull.updated_at if pull else None,
        "pr_created_at": pull.created_at if pull else None,
        "pr_merged_at": pull.merged_at if pull else None,
        "running_checks": pull.running_checks if pull else 0,
        "queued_checks": pull.queued_checks if pull else 0,
        "passed_checks": pull.passed_checks if pull else 0,
        "failed_checks": pull.failed_checks if pull else 0,
        "total_checks": pull.total_checks if pull else 0,
        "claims": claims,
        "pre_ready": _pre_ready_view(report, pull, stage, claims,
                                     observations.get(pull.number) if (observations and pull) else None),
    }


def _cached_pr_lags_post_merge(reports: list[dict], grouped: dict, snapshot: PullSnapshot) -> bool:
    seen = set()
    for report in reports:
        if report["id"] in seen:
            continue
        seen.add(report["id"])
        status = report.get("status") or "unknown"
        if status == "closed":
            continue
        jobs = grouped[report["id"]]
        if not _lifecycle_past_open_pr(status, jobs):
            continue
        pull, _unknown = _match_pull(report, jobs, snapshot)
        if pull is not None and pull.state in ("draft", "ready"):
            return True
    return False


def list_workflow(feedback_id: int | None, limit: int, offset: int,
                  active_only: bool = False, feedback_status: str | None = None) -> dict:
    # Resolve bounded remote reads outside the DB transaction; claims and time
    # are then sampled together, after any network wait.
    snapshot = github_snapshot()
    now, total, counts, reports, reference, jobs, observations = _database_snapshot(
        feedback_id, limit, offset, active_only, feedback_status)
    grouped_for_refresh = defaultdict(list)
    for job in jobs:
        grouped_for_refresh[job["feedback_id"]].append(job)
    if _cached_pr_lags_post_merge(reference + reports, grouped_for_refresh, snapshot):
        invalidate_github_pr_cache()
        snapshot = github_snapshot()
    grouped = defaultdict(list)
    for job in jobs:
        grouped[job["feedback_id"]].append(job)
    # Each report may occur in both pages. Resolve its PR/claims only once.
    views = {report["id"]: _report_view(report, grouped[report["id"]], snapshot, now, observations)
             for report in {row["id"]: row for row in reference + reports}.values()}
    # Only verified, unfinished PR associations expose an editable setting.
    # Never surface a claim-derived or stale PR number as a control target.
    eligible = {row["pr_number"] for row in views.values()
                if snapshot.status == "ok" and row["stage"] in ("pr_draft", "pr_ready")
                and row["feedback_status"] == "in_progress" and row["pr_number"] is not None}
    with get_connection() as connection:
        delegations = get_repair_delegations(connection, sorted(eligible)) if eligible else {}
    for row in views.values():
        row["repair_delegation_enabled"] = (
            delegations.get(row["pr_number"], False) if row["pr_number"] in eligible and row["stage"] in ("pr_draft", "pr_ready")
            and row["feedback_status"] == "in_progress" else None
        )
    rows = [views[report["id"]] for report in reports]
    reference_rows = [views[report["id"]] for report in reference]
    stage_counts = dict.fromkeys(("open", "in_progress", "pr_draft", "pr_ready",
                                  "merged", "post_merge", "closed", "unknown"), 0)
    for row in reference_rows:
        stage_counts[row["stage"]] += 1
    states = [claim["status"] for row in reference_rows for claim in row["claims"]]
    return {
        "server_time": now.isoformat(),
        "github_status": snapshot.status,
        "github_complete": snapshot.complete,
        "github_observed_at": snapshot.observed_at.isoformat() if snapshot.observed_at else None,
        "rows": rows,
        "total": total,
        **counts,
        "stage_counts": stage_counts,
        "summary_counts": {
            "active_claims": states.count("active"),
            "needs_attention": sum(state in ("expired", "recovery_needed", "unknown") for state in states),
            "awaiting_verification": sum(row["stage"] == "merged" and not any(
                claim["status"] in ("active", "recovery_needed", "unknown") for claim in row["claims"]
            ) for row in reference_rows),
            "closed_feedback": stage_counts["closed"],
        },
        "reference_count": len(reference_rows),
    }


@webhook_router.get("/api/internal/reconcile-pr-workflow", include_in_schema=False)
def reconcile_pr_workflow(request: Request):
    """Same service credential as the existing retention cron. No GitHub writes."""
    from app.retention_cron import cron_secret_matches, NO_STORE
    from app.pr_workflow import reconcile_due
    from fastapi.responses import JSONResponse

    secret = getenv("CRON_SECRET", "").strip()
    if not secret:
        raise HTTPException(503, "Scheduled workflow reconciliation disabled.")
    if not cron_secret_matches(request.headers.get("authorization"), secret):
        raise HTTPException(401, "Unauthorized")
    return JSONResponse(reconcile_due(github_snapshot()), headers=NO_STORE)
