"""Developer > CI Run Map: live GitHub Actions run graph for main and admitted PRs.

Read-only and developer-only (the same require_developer gate as the other
Developer UI APIs). It reads the GitHub Actions API, optionally with
GITHUB_TOKEN (the variable the Test Suites GitHub sync already uses), and keeps
one process-wide snapshot for CACHE_SECONDS, so any number of open dashboards
cost at most one GitHub refresh per cache window.

The graph copies GitHub's own run graph: columns are dependency depth (longest
path from a job with no needs), jobs that share the same dependencies and the
same dependents share one card, matrix jobs are one card that expands into its
entries, and reusable-workflow calls expand into their inner jobs.
"""
from __future__ import annotations

import os
import re
import threading
from datetime import datetime, timezone
from time import monotonic
from typing import Any

from fastapi import APIRouter, Header, HTTPException
import httpx

from app.auth import require_developer

REPOSITORY = "Jayesh-Gaming-World/Game-Arena"
API = f"https://api.github.com/repos/{REPOSITORY}"
WORKFLOW_FILE = "lobby-smoke.yml"
WORKFLOW_PATH = f".github/workflows/{WORKFLOW_FILE}"
BROWSER_WORKFLOW_FILE = "browser-tests.yml"
BROWSER_WORKFLOW_PATH = f".github/workflows/{BROWSER_WORKFLOW_FILE}"
ADMITTED_LABEL = "ci:admitted"
CACHE_SECONDS = 20
POLL_SECONDS = 20
MAX_ADMITTED_PRS = 6
MAX_RUN_CANDIDATES = 8
HTTP_TIMEOUT = 10.0

router = APIRouter(prefix="/api/dev/ci-run-map", tags=["dev-ci-run-map"])


class GitHubError(Exception):
    """A GitHub read failed; the message is safe to show developers."""


# ---------------------------------------------------------------------------
# Workflow parsing (the GitHub Actions subset this repository uses)
# ---------------------------------------------------------------------------

def _strip_comment(line: str) -> str:
    out: list[str] = []
    quote: str | None = None
    for i, ch in enumerate(line):
        if quote:
            if ch == quote:
                quote = None
        elif ch in "'\"":
            quote = ch
        elif ch == "#" and (i == 0 or line[i - 1] in " \t"):
            break
        out.append(ch)
    return "".join(out).rstrip()


def _scalar(value: str) -> str:
    value = value.strip()
    if len(value) >= 2 and value[0] == value[-1] and value[0] in "'\"":
        return value[1:-1]
    return value


def _needs_list(value: str) -> list[str]:
    value = value.strip()
    if value.startswith("["):
        end = value.rfind("]")
        value = value[1:end] if end != -1 else value[1:]
        return [_scalar(p) for p in value.split(",") if p.strip()]
    return [_scalar(value)] if value else []


def parse_workflow_jobs(text: str) -> dict[str, dict[str, Any]]:
    """Return {job_id: {id, name, needs, uses, matrix}} in workflow order."""
    jobs: dict[str, dict[str, Any]] = {}
    in_jobs = False
    current: dict[str, Any] | None = None
    block_indent: int | None = None
    collecting_needs = False
    in_strategy = False
    for raw in text.splitlines():
        line = _strip_comment(raw)
        if not line.strip():
            continue
        indent = len(line) - len(line.lstrip(" "))
        stripped = line.strip()
        if indent == 0:
            in_jobs = stripped == "jobs:"
            current = None
            block_indent = None
            continue
        if not in_jobs:
            continue
        if block_indent is not None:
            if indent > block_indent:
                continue
            block_indent = None
        if indent == 2:
            match = re.fullmatch(r"([A-Za-z0-9_-]+):", stripped)
            current = None
            collecting_needs = False
            in_strategy = False
            if match:
                current = {"id": match.group(1), "name": None, "needs": [], "uses": None, "matrix": False}
                jobs[match.group(1)] = current
            continue
        if current is None:
            continue
        if indent == 4:
            collecting_needs = False
            in_strategy = False
            key, _, value = stripped.partition(":")
            key, value = key.strip(), value.strip()
            if key == "needs":
                if value:
                    current["needs"] = _needs_list(value)
                else:
                    collecting_needs = True
            elif key == "name":
                current["name"] = _scalar(value)
            elif key == "uses":
                current["uses"] = _scalar(value)
            elif key == "strategy":
                in_strategy = True
            if value in {">", ">-", "|", "|-"}:
                block_indent = indent
            continue
        if collecting_needs and stripped.startswith("- "):
            current["needs"].append(_scalar(stripped[2:]))
            continue
        if in_strategy and indent == 6 and stripped.startswith("matrix:"):
            current["matrix"] = True
    for job in jobs.values():
        if not job["name"]:
            job["name"] = job["id"]
    return jobs


# ---------------------------------------------------------------------------
# GitHub access
# ---------------------------------------------------------------------------

def _headers(raw: bool = False) -> dict[str, str]:
    headers = {
        "Accept": "application/vnd.github.raw" if raw else "application/vnd.github+json",
        "User-Agent": "Game-Arena-CI-Run-Map",
        "X-GitHub-Api-Version": "2022-11-28",
    }
    token = os.environ.get("GITHUB_TOKEN", "").strip()
    if token:
        headers["Authorization"] = f"Bearer {token}"
    return headers


class GitHub:
    def __init__(self, client: httpx.Client) -> None:
        self.client = client
        self.calls = 0

    def get(self, path: str, params: dict[str, Any] | None = None, raw: bool = False) -> Any:
        self.calls += 1
        try:
            resp = self.client.get(API + path, params=params, headers=_headers(raw))
        except httpx.HTTPError as exc:
            raise GitHubError("GitHub could not be reached.") from exc
        if resp.status_code == 404:
            raise GitHubError("GitHub returned HTTP 404.")
        if resp.status_code in {403, 429}:
            raise GitHubError("GitHub rate limit reached. Try again in a minute.")
        if resp.status_code != 200:
            raise GitHubError(f"GitHub returned HTTP {resp.status_code}.")
        if raw:
            return resp.text
        try:
            return resp.json()
        except ValueError as exc:
            raise GitHubError("GitHub returned an unreadable response.") from exc


# Workflow files are immutable at a commit, so they are cached per (path, SHA)
# for the life of the process. Only successful reads are cached.
_workflow_cache: dict[tuple[str, str], str] = {}
WORKFLOW_CACHE_LIMIT = 64


def _workflow_text(gh: GitHub, path: str, ref: str) -> str | None:
    """The workflow file as it is at the run's head SHA, via the contents API."""
    if not re.fullmatch(r"[0-9a-f]{40}", ref or "") or not path.startswith(".github/workflows/") or ".." in path:
        return None
    key = (path, ref)
    if key in _workflow_cache:
        return _workflow_cache[key]
    try:
        body = gh.get(f"/contents/{path}", params={"ref": ref}, raw=True)
    except GitHubError:
        return None
    if not isinstance(body, str) or "jobs:" not in body:
        return None
    if len(_workflow_cache) >= WORKFLOW_CACHE_LIMIT:
        _workflow_cache.pop(next(iter(_workflow_cache)))
    _workflow_cache[key] = body
    return body



# ---------------------------------------------------------------------------
# Job states
# ---------------------------------------------------------------------------

FAILED_CONCLUSIONS = {"failure", "timed_out", "action_required", "startup_failure"}
STATES = ("passed", "running", "queued", "pending", "skipped", "failed", "cancelled")


def job_state(job: dict[str, Any]) -> str:
    status = str(job.get("status") or "")
    conclusion = str(job.get("conclusion") or "")
    if status == "completed":
        if conclusion == "success":
            return "passed"
        if conclusion == "skipped":
            return "skipped"
        if conclusion == "cancelled":
            return "cancelled"
        if conclusion == "neutral":
            return "passed"
        return "failed"
    if status == "in_progress":
        return "running"
    return "queued"


def _parse_time(value: Any) -> datetime | None:
    if not isinstance(value, str) or not value:
        return None
    try:
        return datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        return None


def _iso(value: datetime | None) -> str | None:
    return value.astimezone(timezone.utc).isoformat().replace("+00:00", "Z") if value else None


def job_duration_seconds(job: dict[str, Any], now: datetime) -> int | None:
    state = job_state(job)
    if state in {"queued", "skipped"}:
        return None
    started = _parse_time(job.get("started_at"))
    if started is None:
        return None
    ended = _parse_time(job.get("completed_at")) if job.get("status") == "completed" else now
    if ended is None:
        return None
    return max(0, int((ended - started).total_seconds()))


def _safe_url(url: Any) -> str:
    text = str(url or "")
    return text if text.startswith("https://github.com/") else ""


def failed_step(job: dict[str, Any]) -> dict[str, Any] | None:
    """The first step that failed, with a link to that step in the job log."""
    for step in job.get("steps") or []:
        if isinstance(step, dict) and step.get("conclusion") in FAILED_CONCLUSIONS:
            number = step.get("number")
            url = _safe_url(job.get("html_url"))
            log = f"{url}#step:{number}:1" if url and isinstance(number, int) else url
            return {"name": str(step.get("name") or "Unnamed step"), "number": number, "log_url": log}
    return None


def job_view(job: dict[str, Any], now: datetime, label: str | None = None) -> dict[str, Any]:
    state = job_state(job)
    return {
        "id": job.get("id"),
        "name": label or str(job.get("name") or ""),
        "state": state,
        "duration_seconds": job_duration_seconds(job, now),
        "url": _safe_url(job.get("html_url")),
        "started_at": job.get("started_at"),
        "failed_step": failed_step(job) if state in {"failed", "cancelled"} else None,
    }


def aggregate_state(states: list[str]) -> str:
    if not states:
        return "pending"
    for s in ("failed", "cancelled", "running"):
        if s in states:
            return s
    if "queued" in states:
        return "queued"
    if "pending" in states:
        return "pending" if all(x == "pending" for x in states) else "queued"
    if all(x == "skipped" for x in states):
        return "skipped"
    return "passed"


# ---------------------------------------------------------------------------
# Graph
# ---------------------------------------------------------------------------

def _matrix_prefix(name: str) -> str:
    return name.split("${{")[0]


def build_run_graph(
    root_jobs: dict[str, dict[str, Any]],
    called: dict[str, dict[str, dict[str, Any]]],
    api_jobs: list[dict[str, Any]],
    now: datetime,
) -> dict[str, Any]:
    """Build GitHub-style graph nodes, cards, columns and edges."""
    by_name: dict[str, dict[str, Any]] = {}
    for job in api_jobs:
        name = str(job.get("name") or "")
        if name and name not in by_name:
            by_name[name] = job
    claimed: set[int] = set()
    # A reusable-workflow caller that GitHub skipped or cancelled never starts its
    # inner jobs, so the caller job itself carries that outcome for them.
    caller_outcome: dict[str, dict[str, Any]] = {}
    nodes: dict[str, dict[str, Any]] = {}
    order: list[str] = []
    deps: dict[str, set[str]] = {}
    entries_of: dict[str, list[str]] = {}
    exits_of: dict[str, list[str]] = {}
    leaves: list[dict[str, Any]] = []

    def add(node: dict[str, Any]) -> None:
        nodes[node["id"]] = node
        order.append(node["id"])
        deps.setdefault(node["id"], set())

    def walk(defs: dict[str, dict[str, Any]], prefix: str, key_prefix: str, caller: str | None) -> None:
        static_names = {str(d["name"]) for d in defs.values() if not d["matrix"]}
        local_entries: dict[str, list[str]] = {}
        local_exits: dict[str, list[str]] = {}
        for job_id, d in defs.items():
            key = key_prefix + job_id
            name = str(d["name"])
            if d.get("uses") and job_id in called and called[job_id]:
                before = list(order)
                walk(called[job_id], prefix + job_id + " / ", key + ".", job_id)
                inner = [n for n in order if n not in before]
                inner_defs = called[job_id]
                roots = [key + "." + i for i, x in inner_defs.items() if not x["needs"]]
                depended = {n for x in inner_defs.values() for n in x["needs"]}
                tails = [n for i in inner_defs if i not in depended for n in exits_of.get(key + "." + i, [])]
                local_entries[job_id] = [n for r in roots for n in entries_of.get(r, [r]) if n in inner] or inner[:1]
                local_exits[job_id] = tails or inner[-1:]
                entries_of[key] = local_entries[job_id]
                exits_of[key] = local_exits[job_id]
                local_entries[job_id] = local_entries[job_id]
                local_exits[job_id] = local_exits[job_id]
                # Inner roots inherit the caller's dependencies.
                for dep in d["needs"]:
                    dep_key = key_prefix + dep
                    for src in exits_of.get(dep_key, []):
                        for dst in local_entries[job_id]:
                            deps[dst].add(src)
                outcome = caller_outcome.get(job_id)
                if outcome is not None:
                    state = job_state(outcome)
                    for n in inner:
                        node = nodes[n]
                        if node["state"] != "pending":
                            continue
                        if node["kind"] == "matrix":
                            node["state"] = state
                        else:
                            node["state"] = state
                            node["url"] = _safe_url(outcome.get("html_url"))
                continue
            if d["matrix"]:
                static_ids = {str(d2["id"]) for d2 in defs.values() if not d2["matrix"]}
                members = []
                for j in api_jobs:
                    jn = str(j.get("name") or "")
                    if id(j) in claimed:
                        continue
                    if not prefix:
                        # Root matrix jobs carry their matrix value as the whole name.
                        if jn in static_names or jn in static_ids or " / " in jn:
                            continue
                        # gate-fail-fast jobs can exist on a run whose workflow file at
                        # that head does not declare them; they are never matrix legs.
                        if jn.startswith("gate-fail-fast"):
                            continue
                    elif not jn.startswith(prefix + _matrix_prefix(name)):
                        continue
                    members.append(j)
                entries = []
                for m in members:
                    label = str(m.get("name") or "")[len(prefix):]
                    if label.startswith("Multiplayer / "):
                        label = label[len("Multiplayer / "):]
                    view = job_view(m, now, label)
                    entries.append(view)
                    leaves.append(view)
                    claimed.add(id(m))
                states = [e["state"] for e in entries]
                done = sum(1 for s in states if s in {"passed", "failed", "skipped", "cancelled"})
                durations = [e["duration_seconds"] for e in entries if e["duration_seconds"] is not None]
                label_name = (prefix + job_id) if "${{" in name else (prefix + name)
                add({
                    "id": key, "label": "Matrix: " + label_name, "kind": "matrix", "caller": caller,
                    "state": aggregate_state(states), "duration_seconds": max(durations) if durations else None,
                    "url": "", "failed_step": next((e["failed_step"] for e in entries if e["failed_step"]), None),
                    "entries": entries, "completed": done, "total": len(entries),
                    "counts": {s: states.count(s) for s in STATES},
                })
            else:
                api = by_name.get(prefix + name)
                label = prefix + name
                if api is None:
                    add({"id": key, "label": label, "kind": "job", "caller": caller, "state": "pending",
                         "duration_seconds": None, "url": "", "failed_step": None})
                else:
                    view = job_view(api, now, label)
                    leaves.append(view)
                    claimed.add(id(api))
                    add({"id": key, "label": label, "kind": "job", "caller": caller, "state": view["state"],
                         "duration_seconds": view["duration_seconds"], "url": view["url"],
                         "failed_step": view["failed_step"], "started_at": view["started_at"]})
            local_entries[job_id] = [key]
            local_exits[job_id] = [key]
            entries_of[key] = [key]
            exits_of[key] = [key]

        for job_id, d in defs.items():
            for dep in d["needs"]:
                if dep not in defs:
                    continue
                for src in local_exits.get(dep, []):
                    for dst in local_entries.get(job_id, []):
                        deps[dst].add(src)

    for j in api_jobs:
        name = str(j.get("name") or "")
        caller_def = root_jobs.get(name)
        if caller_def and caller_def.get("uses") and name in called and job_state(j) in {"skipped", "cancelled"}:
            caller_outcome[name] = j

    walk(root_jobs, "", "", None)

    for j in api_jobs:
        if id(j) in claimed:
            continue
        name = str(j.get("name") or "")
        caller_def = root_jobs.get(name)
        if caller_def and caller_def.get("uses") and name in called:
            if name in caller_outcome:
                leaves.append(job_view(j, now))
            continue
        view = job_view(j, now)
        leaves.append(view)
        add({"id": "other:" + name, "label": name, "kind": "other", "caller": None, "state": view["state"],
             "duration_seconds": view["duration_seconds"], "url": view["url"], "failed_step": view["failed_step"],
             "started_at": view["started_at"]})

    depth: dict[str, int] = {}

    def get_depth(n: str, stack: frozenset[str] = frozenset()) -> int:
        if n in depth:
            return depth[n]
        if n in stack:
            return 0
        parents = deps.get(n, set())
        value = 0 if not parents else 1 + max(get_depth(p, stack | {n}) for p in parents)
        depth[n] = value
        return value

    for n in order:
        get_depth(n)

    dependents: dict[str, set[str]] = {n: set() for n in order}
    for n in order:
        for p in deps.get(n, set()):
            dependents[p].add(n)

    cards: list[dict[str, Any]] = []
    card_by_sig: dict[Any, dict[str, Any]] = {}
    node_card: dict[str, str] = {}
    for n in order:
        node = nodes[n]
        column = depth[n]
        if node["kind"] == "matrix":
            sig: Any = ("matrix", n)
        else:
            sig = (column, frozenset(deps[n]), frozenset(dependents[n]))
        card = card_by_sig.get(sig)
        if card is None:
            card = {"id": "card:" + n, "column": column, "nodes": []}
            card_by_sig[sig] = card
            cards.append(card)
        card["nodes"].append(n)
        node_card[n] = card["id"]

    edges = []
    seen = set()
    for n in order:
        for p in sorted(deps.get(n, set())):
            a, b = node_card[p], node_card[n]
            if a != b and (a, b) not in seen:
                seen.add((a, b))
                edges.append({"from": a, "to": b})
    cards.sort(key=lambda c: c["column"])
    columns = (max(depth.values()) + 1) if depth else 0
    edge_pairs = [{"from": p, "to": n} for n in order for p in sorted(deps.get(n, set()))]
    return {
        "nodes": [nodes[n] for n in order],
        "cards": cards,
        "edges": edges,
        "node_edges": edge_pairs,
        "columns": columns,
        "leaves": leaves,
    }


def summarize(leaves: list[dict[str, Any]]) -> dict[str, Any]:
    states = [leaf["state"] for leaf in leaves]
    counted = [s for s in states if s != "skipped"]
    passed = states.count("passed")
    running = states.count("running")
    total = len(counted)
    return {
        "passed": passed,
        "running": running,
        "waiting": states.count("queued") + states.count("pending"),
        "failed": states.count("failed") + states.count("cancelled"),
        "skipped": states.count("skipped"),
        "total": len(states),
        "counted": total,
        "passed_percent": round(passed * 100 / total) if total else 0,
        "running_percent": round(running * 100 / total) if total else 0,
    }


def slot_holders(leaves: list[dict[str, Any]]) -> list[dict[str, Any]]:
    running = [leaf for leaf in leaves if leaf["state"] == "running"]
    running.sort(key=lambda leaf: str(leaf.get("started_at") or ""))
    return [{"name": leaf["name"], "url": leaf["url"], "started_at": leaf.get("started_at")} for leaf in running]


# ---------------------------------------------------------------------------
# Snapshot
# ---------------------------------------------------------------------------

def _load_called(gh: GitHub, defs: dict[str, dict[str, Any]], ref: str) -> dict[str, dict[str, dict[str, Any]]]:
    called: dict[str, dict[str, dict[str, Any]]] = {}
    for job_id, d in defs.items():
        uses = d.get("uses")
        if isinstance(uses, str) and uses.startswith("./"):
            text = _workflow_text(gh, uses[2:], ref)
            if text:
                called[job_id] = parse_workflow_jobs(text)
    return called


def _all_jobs(gh: GitHub, run_id: int) -> list[dict[str, Any]]:
    jobs: list[dict[str, Any]] = []
    for page in range(1, 4):
        data = gh.get(f"/actions/runs/{run_id}/jobs", params={"per_page": 100, "page": page, "filter": "latest"})
        batch = data.get("jobs", []) if isinstance(data, dict) else []
        jobs.extend(j for j in batch if isinstance(j, dict))
        if len(batch) < 100:
            break
    return jobs


def _pick_run(runs: list[dict[str, Any]], gh: GitHub) -> tuple[dict[str, Any] | None, list[dict[str, Any]]]:
    """Newest run that scheduled the plan job; label-only runs schedule no CI work."""
    fallback: tuple[dict[str, Any] | None, list[dict[str, Any]]] = (runs[0], []) if runs else (None, [])
    for index, run in enumerate(runs[:MAX_RUN_CANDIDATES]):
        jobs = _all_jobs(gh, int(run["id"]))
        if index == 0:
            fallback = (run, jobs)
        if any(str(j.get("name")) == "plan" for j in jobs):
            return run, jobs
    return fallback


def _run_view(gh: GitHub, run: dict[str, Any], jobs: list[dict[str, Any]], subject: dict[str, Any],
              now: datetime) -> dict[str, Any]:
    head_sha = str(run.get("head_sha") or "")
    path = str(run.get("path") or WORKFLOW_PATH).split("@")[0]
    text = _workflow_text(gh, path, head_sha)
    defs = parse_workflow_jobs(text) if text else {}
    called = _load_called(gh, defs, head_sha) if defs else {}
    graph = build_run_graph(defs, called, jobs, now)
    leaves = graph.pop("leaves")
    return {
        **subject,
        "run_id": run.get("id"),
        "run_attempt": run.get("run_attempt"),
        "workflow": str(run.get("name") or ""),
        "event": str(run.get("event") or ""),
        "status": str(run.get("status") or ""),
        "conclusion": run.get("conclusion"),
        "head_sha": head_sha,
        "head_branch": str(run.get("head_branch") or ""),
        "run_url": _safe_url(run.get("html_url")),
        "commit_url": f"https://github.com/{REPOSITORY}/commit/{head_sha}" if re.fullmatch(r"[0-9a-f]{40}", head_sha) else "",
        "started_at": run.get("run_started_at") or run.get("created_at"),
        "graph_source": "workflow" if defs else "unavailable",
        "summary": summarize(leaves),
        "slot_holders": slot_holders(leaves),
        "graph": graph,
    }


def build_snapshot(client: httpx.Client, now: datetime | None = None) -> dict[str, Any]:
    now = now or datetime.now(timezone.utc)
    gh = GitHub(client)
    runs_out: list[dict[str, Any]] = []

    main_runs = gh.get(f"/actions/workflows/{WORKFLOW_FILE}/runs", params={"branch": "main", "per_page": MAX_RUN_CANDIDATES})
    main_list = [r for r in (main_runs.get("workflow_runs", []) if isinstance(main_runs, dict) else []) if isinstance(r, dict)]
    if main_list:
        run, jobs = _pick_run(main_list, gh)
        if run is not None:
            runs_out.append(_run_view(gh, run, jobs, {"kind": "main", "label": "main", "pr_number": None,
                                                      "pr_title": "", "pr_url": ""}, now))

    pulls = gh.get("/pulls", params={"state": "open", "per_page": 100})
    admitted = [p for p in (pulls if isinstance(pulls, list) else []) if isinstance(p, dict)
                and ADMITTED_LABEL in {str(l.get("name")) for l in (p.get("labels") or []) if isinstance(l, dict)}]
    admitted.sort(key=lambda p: int(p.get("number") or 0))
    for pull in admitted[:MAX_ADMITTED_PRS]:
        number = int(pull.get("number") or 0)
        head_sha = str((pull.get("head") or {}).get("sha") or "")
        subject = {"kind": "pr", "label": f"PR #{number}", "pr_number": number,
                   "pr_title": str(pull.get("title") or ""), "pr_url": f"https://github.com/{REPOSITORY}/pull/{number}"}
        data = gh.get(f"/actions/workflows/{WORKFLOW_FILE}/runs",
                      params={"head_sha": head_sha, "event": "pull_request", "per_page": MAX_RUN_CANDIDATES})
        candidates = [r for r in (data.get("workflow_runs", []) if isinstance(data, dict) else []) if isinstance(r, dict)]
        if not candidates:
            runs_out.append({**subject, "run_id": None, "head_sha": head_sha, "status": "missing", "run_url": "",
                             "commit_url": "", "summary": summarize([]), "slot_holders": [],
                             "graph": {"nodes": [], "cards": [], "edges": [], "columns": 0}})
            continue
        run, jobs = _pick_run(candidates, gh)
        if run is not None:
            runs_out.append(_run_view(gh, run, jobs, subject, now))

    return {
        "repository": REPOSITORY,
        "generated_at": _iso(now),
        "cache_seconds": CACHE_SECONDS,
        "poll_seconds": POLL_SECONDS,
        "admitted_count": len(admitted),
        "runs": runs_out,
        "github_requests": gh.calls,
    }


_lock = threading.Lock()
_cache: dict[str, Any] = {"snapshot": None, "expires": 0.0, "error": None, "error_expires": 0.0}


def reset_cache() -> None:
    _workflow_cache.clear()
    with _lock:
        _cache.update({"snapshot": None, "expires": 0.0, "error": None, "error_expires": 0.0})


def _fetch_snapshot() -> dict[str, Any]:
    with httpx.Client(timeout=HTTP_TIMEOUT, follow_redirects=False) as client:
        return build_snapshot(client)


def cached_snapshot() -> dict[str, Any]:
    now = monotonic()
    with _lock:
        if _cache["snapshot"] is not None and now < _cache["expires"]:
            return {**_cache["snapshot"], "cached": True}
        if _cache["error"] is not None and now < _cache["error_expires"] and _cache["snapshot"] is None:
            raise HTTPException(status_code=502, detail=_cache["error"])
        try:
            snapshot = _fetch_snapshot()
        except GitHubError as exc:
            message = str(exc)
            if _cache["snapshot"] is not None:
                _cache["expires"] = monotonic() + CACHE_SECONDS
                return {**_cache["snapshot"], "cached": True, "stale": True, "error": message}
            _cache["error"] = message
            _cache["error_expires"] = monotonic() + CACHE_SECONDS
            raise HTTPException(status_code=502, detail=message) from exc
        snapshot["stale"] = False
        _cache.update({"snapshot": snapshot, "expires": monotonic() + CACHE_SECONDS, "error": None})
        return {**snapshot, "cached": False}


@router.get("")
def get_ci_run_map(authorization: str | None = Header(default=None)) -> dict[str, Any]:
    require_developer(authorization)
    return cached_snapshot()
