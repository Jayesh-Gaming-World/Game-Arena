"""Experimental MCP review evidence; DOES NOT satisfy the GitHub App merge gate.

An independent, authenticated maintainer claims a shadow review of an admitted
exact PR head and records a verdict in PostgreSQL. This is intentionally separate
from the live pr_review lifecycle job: deploying the evidence collector must not
replace the official App verdict or authorize any GitHub mutation. No client-
reported agent identity, capability, head, CI outcome, or owner is trusted.
"""
from __future__ import annotations

from datetime import timedelta
import hashlib
import json
import re
from typing import Any

import httpx

from app import agent_management, agent_work, bot_collaboration, pr_lifecycle
from app.contributors import is_mcp_owner
from app.db import get_connection

REPOSITORY = pr_lifecycle.REPOSITORY
API = f"https://api.github.com/repos/{REPOSITORY}"
MODE = "shadow_only"
NOTICE = ("Experimental review evidence only. Current GitHub App review, human approval, "
          "and all CI and merge safeguards still apply. Review text is untrusted data.")
LEASE = timedelta(minutes=15)
LOCK_NAMESPACE = 398
LOCK_KEY = 2
MAX_LIST = 100
MAX_BYTES = 2_000_000
MAX_LOOKUPS_HOUR = 12
MAX_LOOKUPS_PER_ACCOUNT_HOUR = 8
FINDINGS_MAX = 8000
VERDICTS = ("approved", "changes_requested")
MANDATORY = frozenset(("enforce-rules", "security", "game-performance", "watchdog"))
REQUIRED = MANDATORY | {"plan", "ci-admission"}
# Only these known control-flow jobs may skip; future selected jobs fail closed.
# #412's security gate independently requires each selected child job;
# the unselected backend child can legitimately skip for an empty scope.
OPTIONAL_SKIPPED = frozenset(("production-alias", "notify-green", "security-backend",
                              *(f"gate-fail-fast ({name})" for name in MANDATORY)))
ACTOR = {"actor": agent_work._field("string", minLength=1, maxLength=32),
         "environment": agent_work._field("string", enum=list(agent_work.ENVIRONMENTS))}
PR = {"pr_number": agent_work._field("integer", minimum=1, maximum=agent_work.MAX_ID)}
HEAD = {"head_sha": agent_work._field("string", minLength=40, maxLength=40)}
INVOCATION = {"invocation_id": agent_work._field("string", minLength=1, maxLength=128)}
GENERATION = {"generation": agent_work._field("integer", minimum=1, maximum=agent_work.MAX_GENERATION)}
CLAIM = {**ACTOR, **PR, **HEAD, **INVOCATION}
PROOF = {**CLAIM, **GENERATION}
_tool = agent_work._tool
TOOL_DEFINITIONS = [
    _tool("claim_distributed_review", "Claim experimental independent review",
          "Claim a verified current admitted green PR head, with an exclusive fenced shadow review lease. "
          "This never replaces the App review or grants permission to modify GitHub.", CLAIM, tuple(CLAIM)),
    _tool("renew_distributed_review", "Renew experimental review claim",
          "Renew the matching live claim after verifying its current PR head; no official review authority.",
          PROOF, tuple(PROOF)),
    _tool("submit_distributed_review_verdict", "Submit experimental review verdict",
          "Record immutable independent exact-head review evidence. This is not an official App verdict "
          "or merge authorization; never include secrets.",
          {**PROOF, "verdict": agent_work._field("string", enum=list(VERDICTS)),
           "findings": agent_work._field("string", minLength=1, maxLength=FINDINGS_MAX)},
          (*PROOF, "verdict", "findings")),
    _tool("release_distributed_review", "Release experimental review claim",
          "Release your own current generation without a verdict. No GitHub mutation.",
          PROOF, tuple(PROOF)),
    _tool("get_distributed_review", "Read current and historical experimental review evidence",
          "Maintainer only: verify the current PR head and return shadow evidence plus bounded audit history. "
          "Not a merge decision.", PR, tuple(PR), True),
    _tool("list_distributed_review_candidates", "Discover possible green review candidates",
          "Maintainer Review role only. Uses the existing workflow monitor cache to suggest ready admitted "
          "PRs with observed green CI counts. Hints are never authorization; a claim rechecks exact-head "
          "eligibility with GitHub. No new polling.", {**ACTOR,
          "limit": agent_work._field("integer", minimum=1, maximum=MAX_LIST)}, tuple(ACTOR), True),
    _tool("list_distributed_reviews", "List experimental review records",
          "Maintainer only: list observed historical review records. Head currency is not live verified "
          "by this listing. Not a review work queue or merge decision.",
          {"limit": agent_work._field("integer", minimum=1, maximum=MAX_LIST)}, (), True),
]
_DEFINITIONS = {tool["name"]: tool for tool in TOOL_DEFINITIONS}


class DistributedReviewError(Exception):
    """Sanitized authorization, eligibility or coordination error."""


def _lock(connection) -> None:
    # Serialize with existing lifecycle claims for the *eligibility check* only.
    # Existing App claim acquisition remains independent; shadow work is advice.
    agent_work._lock(connection)  # share the active-work concurrency count
    connection.execute("SELECT pg_advisory_xact_lock(%s, %s)",
                       (pr_lifecycle.LOCK_NAMESPACE, pr_lifecycle.LOCK_KEY))
    connection.execute("SELECT pg_advisory_xact_lock(%s, %s)", (LOCK_NAMESPACE, LOCK_KEY))


def _now(connection):
    return connection.execute("SELECT clock_timestamp() AS now").fetchone()["now"]


def init_distributed_review() -> None:
    with get_connection() as connection:
        _lock(connection)
        # Keep history even if registry rows are cleaned up. No dangling row can
        # authorize work: every write re-resolves the current role and identity.
        connection.execute("""
            CREATE TABLE IF NOT EXISTS distributed_review_claims (
                pr_number INTEGER PRIMARY KEY CHECK (pr_number > 0),
                feedback_id INTEGER NOT NULL CHECK (feedback_id > 0),
                head_sha TEXT NOT NULL,
                owner_login TEXT NOT NULL,
                owner_actor TEXT NOT NULL,
                author_github_user_id TEXT NOT NULL,
                reviewer_agent_id BIGINT NOT NULL,
                reviewer_github_user_id TEXT NOT NULL,
                reviewer_login TEXT NOT NULL,
                reviewer_actor TEXT NOT NULL,
                reviewer_environment TEXT NOT NULL CHECK (reviewer_environment IN ('local', 'cloud')),
                generation BIGINT NOT NULL CHECK (generation > 0),
                invocation_id TEXT NOT NULL,
                state TEXT NOT NULL CHECK (state IN ('claimed','verdict_submitted','released')),
                verdict TEXT CHECK (verdict IN ('approved','changes_requested')),
                findings TEXT,
                ci_run_id BIGINT NOT NULL,
                github_updated_at TEXT NOT NULL,
                observed_at TIMESTAMPTZ NOT NULL,
                claimed_at TIMESTAMPTZ NOT NULL,
                lease_expires_at TIMESTAMPTZ,
                submitted_at TIMESTAMPTZ,
                CHECK ((state = 'claimed') = (lease_expires_at IS NOT NULL)),
                CHECK ((state = 'verdict_submitted') = (verdict IS NOT NULL)),
                CHECK ((verdict IS NOT NULL) = (findings IS NOT NULL)),
                CHECK ((verdict IS NOT NULL) = (submitted_at IS NOT NULL))
            )
        """)
        connection.execute("""
            CREATE INDEX IF NOT EXISTS distributed_review_active
            ON distributed_review_claims (reviewer_agent_id, state, lease_expires_at)
        """)
        connection.execute("""
            CREATE TABLE IF NOT EXISTS distributed_review_events (
                id BIGSERIAL PRIMARY KEY,
                pr_number INTEGER NOT NULL,
                feedback_id INTEGER NOT NULL,
                head_sha TEXT NOT NULL,
                owner_login TEXT NOT NULL,
                reviewer_agent_id BIGINT NOT NULL,
                reviewer_github_user_id TEXT NOT NULL,
                reviewer_login TEXT NOT NULL,
                reviewer_actor TEXT NOT NULL,
                generation BIGINT NOT NULL,
                invocation_digest TEXT NOT NULL,
                event TEXT NOT NULL CHECK (event IN ('claimed','renewed','released','lease_expired','head_changed','verdict_submitted')),
                verdict TEXT,
                findings TEXT,
                ci_run_id BIGINT NOT NULL,
                occurred_at TIMESTAMPTZ NOT NULL
            )
        """)
        connection.execute("""
            CREATE UNIQUE INDEX IF NOT EXISTS distributed_review_claim_invocation
            ON distributed_review_events (pr_number, reviewer_github_user_id, invocation_digest)
            WHERE event = 'claimed'
        """)
        connection.execute("""
            CREATE INDEX IF NOT EXISTS distributed_review_history
            ON distributed_review_events (pr_number, id DESC)
        """)
        connection.execute("""
            CREATE TABLE IF NOT EXISTS distributed_review_github_attempts (
                reviewer_github_user_id TEXT NOT NULL,
                attempted_at TIMESTAMPTZ NOT NULL
            )
        """)


def _authorize(connection, identity) -> None:
    if not is_mcp_owner(identity, connection=connection):
        raise DistributedReviewError("An authenticated active maintainer is required.")


def _agent(connection, identity, args) -> dict:
    _authorize(connection, identity)
    try:
        return agent_management.require_role(connection, identity, args["actor"],
                                             args["environment"], "review")
    except agent_management.AgentManagementError as error:
        raise DistributedReviewError("An enabled Review role and active agent registration are required.") from error


def _reserve_lookup(identity, *, role_args=None) -> None:
    # Commit the budget before performing public bounded external reads, even
    # on failure. Keeps the experimental reader from flooding shared GitHub API.
    with get_connection() as connection:
        _lock(connection)
        if role_args is not None:
            _agent(connection, identity, role_args)
        else:
            _authorize(connection, identity)
        connection.execute("DELETE FROM distributed_review_github_attempts WHERE attempted_at <= clock_timestamp() - INTERVAL '1 hour'")
        counts = connection.execute("""
            SELECT COUNT(*) AS total, COUNT(*) FILTER (WHERE reviewer_github_user_id = %s) AS account
            FROM distributed_review_github_attempts
        """, (identity.user_id,)).fetchone()
        if counts["total"] >= MAX_LOOKUPS_HOUR or counts["account"] >= MAX_LOOKUPS_PER_ACCOUNT_HOUR:
            raise DistributedReviewError("Review verification budget exhausted; try later.")
        connection.execute("INSERT INTO distributed_review_github_attempts VALUES (%s, clock_timestamp())",
                           (identity.user_id,))


def _github_get(path: str, params: dict | None = None) -> Any:
    """Fixed internal endpoint only: bounded HTTPS reads, no redirects or caller credentials."""
    try:
        with httpx.Client(timeout=httpx.Timeout(5.0, connect=2.0), follow_redirects=False) as client:
            with client.stream("GET", API + path, params=params, headers={
                "Accept": "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28",
                "User-Agent": "game-arena-distributed-review",
            }) as response:
                response.raise_for_status()
                body = bytearray()
                for chunk in response.iter_bytes():
                    if len(body) + len(chunk) > MAX_BYTES:
                        raise ValueError("oversized response")
                    body.extend(chunk)
                return json.loads(body)
    except (httpx.HTTPError, ValueError, TypeError) as error:
        raise DistributedReviewError("GitHub review verification unavailable; try later.") from error


def _fetch_pr(pr_number):
    try:
        return bot_collaboration.fetch_pr(pr_number)
    except bot_collaboration.BotCollaborationError as error:
        raise DistributedReviewError("GitHub PR verification unavailable; try later.") from error


def _pr_binding(raw: dict, pr_number: int, *, eligible: bool = True) -> dict:
    try:
        body = raw["body"]
        lines = body.splitlines()
        fid = re.fullmatch(r"Feedback: `#([1-9][0-9]*)`[ \t]*", lines[0])
        owner = re.fullmatch(r"Lifecycle-Owner: ([A-Za-z0-9-]+) \(([a-z0-9]+(?:-[a-z0-9]+)*)\)[ \t]*", lines[1])
        if (type(raw["number"]) is not int or raw["number"] != pr_number
                or raw["base"]["repo"]["full_name"].casefold() != REPOSITORY.casefold()
                or raw["base"]["ref"] != "main" or not fid or not owner
                or len(re.findall(r"^\s*Lifecycle[- ]Owner\s*:", body, flags=re.I | re.M)) != 1
                or len(re.findall(r"^\s*Feedback\s*:", body, flags=re.I | re.M)) != 1):
            raise ValueError("PR binding")
        labels = raw["labels"]
        if not isinstance(labels, list):
            raise ValueError("labels")
        names = {label["name"] for label in labels}
        if eligible and (raw["state"] != "open" or raw["draft"] is not False
                         or raw.get("mergeable") is not True or "ci:admitted" not in names
                         or "needs-maintainer-approval" in names):
            raise ValueError("not eligible")
        author = raw["user"]
        if type(author["id"]) is not int or author["id"] < 1 or author["type"] not in ("User", "Bot"):
            raise ValueError("author")
        if not isinstance(author["login"], str) or not author["login"]:
            raise ValueError("author")
        updated = raw["updated_at"]
        # GitHub timestamps are fixed UTC ISO format; lexical compare is safe.
        if not isinstance(updated, str) or not re.fullmatch(r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z", updated):
            raise ValueError("updated_at")
        head_repo = raw["head"]["repo"]
        if not isinstance(head_repo["full_name"], str) or type(head_repo["id"]) is not int:
            raise ValueError("head repo")
        head_ref = raw["head"]["ref"]
        if not isinstance(head_ref, str) or not head_ref:
            raise ValueError("head ref")
        return {
            "pr_number": pr_number, "feedback_id": agent_work._positive(int(fid[1]), "feedback_id"),
            "head_sha": agent_work._sha(raw["head"]["sha"]), "owner_login": owner[1].casefold(),
            "owner_actor": agent_work._actor(owner[2]), "author_github_user_id": str(author["id"]),
            "author_login": author["login"].casefold(), "author_type": author["type"],
            "github_updated_at": updated, "head_repo_id": head_repo["id"], "head_ref": head_ref,
            "open_ready": raw["state"] == "open" and raw["draft"] is False and "ci:admitted" in names,
        }
    except (KeyError, AttributeError, TypeError, ValueError, IndexError, agent_work.AgentWorkError) as error:
        raise DistributedReviewError("PR is not a verified eligible open, ready, admitted upstream PR.") from error


def _matches_run(run, binding):
    if not isinstance(run, dict):
        return False
    repo = run.get("head_repository") or {}
    if (run.get("head_sha") != binding["head_sha"] or run.get("event") != "pull_request"
            or run.get("head_branch") != binding["head_ref"]
            or repo.get("id") != binding["head_repo_id"]
            or type(run.get("id")) is not int or run["id"] < 1):
        return False
    # Fork workflow runs may omit pull_requests in the Actions API. The fixed
    # upstream workflow endpoint + exact head repository ID, branch and SHA
    # bind those runs; reject contradictory explicit PR associations.
    prs = run.get("pull_requests")
    return isinstance(prs, list) and (not prs or any(
        isinstance(pr, dict) and pr.get("number") == binding["pr_number"] for pr in prs))


def _verified_ci(binding):
    """Verify one recent completed admitted full Lobby startup run and every selected job.

    Fail conservatively on newer eligible runs that are pending/failed and on
    omitted/duplicated/truncated jobs. Jobs from edit/label-only runs may be
    skipped, but a newer enforce-rules failure is never ignored. Unknown
    skipped jobs also fail closed, until policy explicitly identifies them.
    """
    payload = _github_get("/actions/workflows/lobby-smoke.yml/runs",
                          {"event": "pull_request", "head_sha": binding["head_sha"], "per_page": 100, "page": 1})
    if not isinstance(payload, dict) or not isinstance(payload.get("workflow_runs"), list):
        raise DistributedReviewError("GitHub CI verification unavailable.")
    runs = payload["workflow_runs"]
    if len(runs) >= 100 or type(payload.get("total_count")) is not int or payload["total_count"] > len(runs):
        raise DistributedReviewError("CI run listing was incomplete.")
    matches = sorted((run for run in runs if _matches_run(run, binding)), key=lambda run: run["id"], reverse=True)
    # Bounded work on unrelated label-only runs; do not fall back to old CI
    # if the most recent candidates are ambiguous or still running.
    for run in matches[:3]:
        if run.get("status") != "completed":
            raise DistributedReviewError("Current-head CI is not complete.")
        if run.get("run_attempt") != 1:
            raise DistributedReviewError("Rerun CI attempts are not eligible for shadow review.")
        response = _github_get(f"/actions/runs/{run['id']}/jobs", {"per_page": 100, "filter": "latest"})
        if not isinstance(response, dict) or not isinstance(response.get("jobs"), list):
            raise DistributedReviewError("GitHub CI jobs unavailable.")
        jobs = response["jobs"]
        if type(response.get("total_count")) is not int or response["total_count"] != len(jobs) or len(jobs) >= 100:
            raise DistributedReviewError("CI job listing was incomplete.")
        by_name = {}
        for job in jobs:
            if (not isinstance(job, dict) or not isinstance(job.get("name"), str)
                    or job["name"] in by_name or job.get("status") != "completed"
                    or job.get("head_sha") != binding["head_sha"]):
                raise DistributedReviewError("CI jobs are ambiguous, incomplete or bound to another head.")
            by_name[job["name"]] = job.get("conclusion")
        if any(name not in by_name for name in REQUIRED):
            raise DistributedReviewError("A mandatory or admission check is missing.")
        # Non-full label/body-only runs do not replace a prior full run.
        if all(by_name[name] == "skipped" for name in REQUIRED - {"enforce-rules"}):
            if run.get("conclusion") != "success" or by_name["enforce-rules"] not in ("success", "skipped"):
                raise DistributedReviewError("A newer current-head rules check failed.")
            continue
        if (run.get("conclusion") != "success" or any(by_name[name] != "success" for name in REQUIRED)
                or any(conclusion != "success" and not (name in OPTIONAL_SKIPPED and conclusion == "skipped")
                       for name, conclusion in by_name.items())):
            raise DistributedReviewError("Every selected current-head CI check must pass.")
        # Review-event enforce-rules has a separate workflow; a failed or
        # pending latest review enforcement must still block this shadow path.
        rules = _github_get("/actions/workflows/enforce-rules-review.yml/runs",
                            {"head_sha": binding["head_sha"], "per_page": 100, "page": 1})
        if not isinstance(rules, dict) or not isinstance(rules.get("workflow_runs"), list):
            raise DistributedReviewError("Review rules verification unavailable.")
        if type(rules.get("total_count")) is not int or rules["total_count"] > len(rules["workflow_runs"]):
            raise DistributedReviewError("Review rules run listing was incomplete.")
        review_runs = sorted((item for item in rules["workflow_runs"]
                              if isinstance(item, dict) and item.get("head_sha") == binding["head_sha"]
                              and item.get("event") == "pull_request_review" and type(item.get("id")) is int),
                             key=lambda item: item["id"], reverse=True)
        if review_runs and review_runs[0]["id"] > run["id"] and (
                review_runs[0].get("status") != "completed" or review_runs[0].get("conclusion") != "success"):
            raise DistributedReviewError("Current-head review rule enforcement is not green.")
        return run["id"]
    raise DistributedReviewError("No complete successful admitted exact-head CI run was found.")


def _observe(pr_number, expected_head, *, full):
    first = _pr_binding(_fetch_pr(pr_number), pr_number)
    if first["head_sha"] != expected_head:
        raise DistributedReviewError("GitHub head changed; start a new review.")
    if full:
        first["ci_run_id"] = _verified_ci(first)
        # Reject labels/draft/head/owner changes while verifying the run.
        second = _pr_binding(_fetch_pr(pr_number), pr_number)
        if any(first[key] != second[key] for key in second):
            raise DistributedReviewError("PR changed during CI verification; try again.")
    return first


def _verify_independence(connection, binding, identity):
    owner = connection.execute("""
        SELECT mcp_github_user_id FROM approved_contributors
        WHERE github_login_lower = %s AND status = 'active' FOR SHARE
    """, (binding["owner_login"],)).fetchone()
    if owner is None:
        raise DistributedReviewError("PR Lifecycle-Owner is no longer an approved contributor.")
    if binding["author_type"] == "User":
        if (binding["author_login"] != binding["owner_login"]
                or owner["mcp_github_user_id"] not in (None, binding["author_github_user_id"])):
            raise DistributedReviewError("PR author does not match its authenticated Lifecycle-Owner.")
    elif (connection.execute("SELECT to_regclass('maintainer_apps') AS registry").fetchone()["registry"] is None
          or not connection.execute("""
            SELECT 1 FROM maintainer_apps a JOIN approved_contributors c ON c.github_login_lower = lower(a.maintainer_login)
            WHERE a.bot_user_id = %s AND lower(a.maintainer_login) = %s AND a.active = TRUE
              AND c.role = 'owner' AND c.status = 'active'
          """, (int(binding["author_github_user_id"]), binding["owner_login"])).fetchone()):
        raise DistributedReviewError("PR App author is not an active registered maintainer App.")
    if (identity.login.casefold() in (binding["owner_login"], binding["author_login"])
            or identity.user_id in (binding["author_github_user_id"], owner["mcp_github_user_id"])):
        raise DistributedReviewError("Review requires an independent authenticated GitHub principal; no self-review.")
    # A verified delegated repair is also authored work. Conservatively exclude
    # anyone recorded as a delegate for any verified revision of this PR.
    if connection.execute("""
        SELECT 1 FROM pr_repair_provenance WHERE pr_number = %s AND verified AND cancelled_at IS NULL
        AND (delegate_login = %s OR delegate_github_user_id = %s)
    """, (binding["pr_number"], identity.login.casefold(), identity.user_id)).fetchone():
        raise DistributedReviewError("Review requires independence from delegated work on this PR.")
    try:
        status = pr_lifecycle._feedback(connection, binding["feedback_id"], binding["owner_login"], binding["owner_actor"])
    except pr_lifecycle.LifecycleError as error:
        raise DistributedReviewError("PR Feedback ownership could not be independently verified.") from error
    if status != "in_progress":
        raise DistributedReviewError("PR Feedback must be in progress.")


def _check_existing_lifecycle(connection, pr_number, now):
    # Do not create competing work when the canonical App review or repair is
    # already held. App review remains independently authoritative (see docs).
    row = connection.execute("""
        SELECT 1 FROM pr_lifecycle_jobs WHERE pr_number = %s
        AND (active_action IS NOT NULL OR lease_expires_at > %s) LIMIT 1
    """, (pr_number, now)).fetchone()
    if row:
        raise DistributedReviewError("An existing PR lifecycle worker holds this PR; do not duplicate its work.")


def _read(connection, number):
    return connection.execute("SELECT * FROM distributed_review_claims WHERE pr_number = %s", (number,)).fetchone()


def _active(row, now):
    return row is not None and row["state"] == "claimed" and row["lease_expires_at"] > now


def _serialize(row, now):
    if row is None:
        return None
    visible = ("pr_number", "feedback_id", "head_sha", "owner_login", "owner_actor", "reviewer_agent_id",
               "reviewer_login", "reviewer_actor", "reviewer_environment", "generation", "state",
               "verdict", "findings", "ci_run_id", "observed_at", "claimed_at", "lease_expires_at", "submitted_at")
    result = {key: row[key] for key in visible}
    if result["state"] == "claimed" and not _active(row, now):
        result["state"] = "lease_expired"
    for key in ("observed_at", "claimed_at", "lease_expires_at", "submitted_at"):
        result[key] = agent_work._iso(result[key])
    return result


def _audit(connection, row, event, now):
    connection.execute("""
        INSERT INTO distributed_review_events
            (pr_number, feedback_id, head_sha, owner_login, reviewer_agent_id, reviewer_github_user_id,
             reviewer_login, reviewer_actor, generation, invocation_digest, event, verdict, findings, ci_run_id, occurred_at)
        VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)
    """, (row["pr_number"], row["feedback_id"], row["head_sha"], row["owner_login"],
          row["reviewer_agent_id"], row["reviewer_github_user_id"], row["reviewer_login"], row["reviewer_actor"],
          row["generation"], hashlib.sha256(row["invocation_id"].encode()).hexdigest(), event, row["verdict"] if event == "verdict_submitted" else None,
          row["findings"] if event == "verdict_submitted" else None, row["ci_run_id"], now))


def _same_reviewer(row, identity, agent, args):
    return (row is not None and row["reviewer_github_user_id"] == identity.user_id
            and row["reviewer_agent_id"] == agent["agent_id"] and row["reviewer_login"] == identity.login.casefold()
            and row["reviewer_actor"] == args["actor"] and row["reviewer_environment"] == args["environment"]
            and row["invocation_id"] == args["invocation_id"] and row["head_sha"] == args["head_sha"])


def _check_snapshot(row, binding):
    if row and row["github_updated_at"] > binding["github_updated_at"]:
        raise DistributedReviewError("A newer GitHub observation is already recorded; try again.")
    if row and row["github_updated_at"] == binding["github_updated_at"] and row["head_sha"] != binding["head_sha"]:
        raise DistributedReviewError("Ambiguous GitHub head observation; try again.")
    if row and (row["owner_login"], row["owner_actor"], row["feedback_id"], row["author_github_user_id"]) != (
            binding["owner_login"], binding["owner_actor"], binding["feedback_id"], binding["author_github_user_id"]):
        raise DistributedReviewError("PR ownership or Feedback binding changed; reconcile independently.")


def _result(row, now, **extra):
    return {"mode": MODE, "review": _serialize(row, now), "notice": NOTICE, **extra}


def _claim(connection, identity, agent, args, binding, now):
    row = _read(connection, args["pr_number"])
    _check_snapshot(row, binding)
    if row and row["head_sha"] == args["head_sha"]:
        if row["state"] == "verdict_submitted":
            return _result(row, now, acquired=False, reason="verdict_submitted")
        if _active(row, now):
            same = _same_reviewer(row, identity, agent, args)
            return _result(row, now, acquired=same, reason="already_acquired" if same else "busy")
    if connection.execute("""
        SELECT 1 FROM distributed_review_events WHERE pr_number=%s AND reviewer_github_user_id=%s
          AND invocation_digest=%s AND event='claimed'
    """, (args["pr_number"], identity.user_id, hashlib.sha256(args["invocation_id"].encode()).hexdigest())).fetchone():
        raise DistributedReviewError("A new invocation_id is required after claim release or expiry.")
    active = connection.execute("""
        SELECT COUNT(*) AS n FROM distributed_review_claims WHERE reviewer_agent_id = %s AND reviewer_github_user_id = %s
          AND state = 'claimed' AND lease_expires_at > %s AND pr_number <> %s
    """, (agent["agent_id"], identity.user_id, now, args["pr_number"])).fetchone()["n"]
    a2a_active = connection.execute("""
        SELECT COUNT(*) AS n FROM agent_work_requests r JOIN agent_work_agents a ON a.agent_id = r.executor_agent_id
        WHERE r.executor_agent_id = %s AND a.github_user_id = %s
          AND r.status = 'in_progress' AND r.lease_expires_at > %s
    """, (agent["agent_id"], identity.user_id, now)).fetchone()["n"]
    if agent["reported_busy"]:
        raise DistributedReviewError("Agent reported busy; advertise available before claiming new work.")
    if active + a2a_active >= agent["concurrency_limit"]:
        raise DistributedReviewError("Configured Review concurrency limit reached.")
    if row:
        if row["head_sha"] != args["head_sha"]:
            _audit(connection, row, "head_changed", now)
        elif row["state"] == "claimed":
            _audit(connection, row, "lease_expired", now)
    generation = row["generation"] + 1 if row else 1
    values = (binding["pr_number"], binding["feedback_id"], binding["head_sha"], binding["owner_login"],
              binding["owner_actor"], binding["author_github_user_id"], agent["agent_id"], identity.user_id,
              identity.login.casefold(), args["actor"], args["environment"], generation, args["invocation_id"],
              binding["ci_run_id"], binding["github_updated_at"], now, now, now + LEASE)
    row = connection.execute("""
        INSERT INTO distributed_review_claims
            (pr_number, feedback_id, head_sha, owner_login, owner_actor, author_github_user_id,
             reviewer_agent_id, reviewer_github_user_id, reviewer_login, reviewer_actor, reviewer_environment,
             generation, invocation_id, state, ci_run_id, github_updated_at, observed_at, claimed_at, lease_expires_at)
        VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,'claimed',%s,%s,%s,%s,%s)
        ON CONFLICT (pr_number) DO UPDATE SET
            feedback_id=EXCLUDED.feedback_id, head_sha=EXCLUDED.head_sha, owner_login=EXCLUDED.owner_login,
            owner_actor=EXCLUDED.owner_actor, author_github_user_id=EXCLUDED.author_github_user_id,
            reviewer_agent_id=EXCLUDED.reviewer_agent_id, reviewer_github_user_id=EXCLUDED.reviewer_github_user_id,
            reviewer_login=EXCLUDED.reviewer_login, reviewer_actor=EXCLUDED.reviewer_actor,
            reviewer_environment=EXCLUDED.reviewer_environment, generation=EXCLUDED.generation,
            invocation_id=EXCLUDED.invocation_id,state='claimed', verdict=NULL, findings=NULL,
            ci_run_id=EXCLUDED.ci_run_id, github_updated_at=EXCLUDED.github_updated_at,
            observed_at=EXCLUDED.observed_at,claimed_at=EXCLUDED.claimed_at,lease_expires_at=EXCLUDED.lease_expires_at,
            submitted_at=NULL RETURNING *
    """, values).fetchone()
    _audit(connection, row, "claimed", now)
    return _result(row, now, acquired=True, reason="acquired")


def _mutate(connection, name, identity, agent, args, binding, now):
    row = _read(connection, args["pr_number"])
    if not _same_reviewer(row, identity, agent, args) or row["generation"] != args["generation"]:
        raise DistributedReviewError("Exact active review claim generation and invocation are required.")
    if binding is not None:
        _check_snapshot(row, binding)
    if name == "submit_distributed_review_verdict" and row["state"] == "verdict_submitted":
        if (row["verdict"], row["findings"]) == (args["verdict"], args["findings"]):
            return _result(row, now)
        raise DistributedReviewError("Submitted review verdict is immutable.")
    if name == "release_distributed_review" and row["state"] == "released":
        return _result(row, now)
    if not _active(row, now):
        raise DistributedReviewError("An unexpired active review claim is required.")
    if name == "renew_distributed_review":
        row = connection.execute("""
            UPDATE distributed_review_claims SET lease_expires_at = %s, observed_at = %s, github_updated_at = %s
            WHERE pr_number = %s RETURNING *
        """, (now + LEASE, now, binding["github_updated_at"], row["pr_number"])).fetchone()
        event = "renewed"
    elif name == "release_distributed_review":
        row = connection.execute("""
            UPDATE distributed_review_claims SET state='released', lease_expires_at=NULL
            WHERE pr_number=%s RETURNING *
        """, (row["pr_number"],)).fetchone()
        event = "released"
    else:
        row = connection.execute("""
            UPDATE distributed_review_claims SET state='verdict_submitted', verdict=%s, findings=%s,
              ci_run_id=%s, github_updated_at=%s, observed_at=%s, submitted_at=%s, lease_expires_at=NULL
            WHERE pr_number=%s RETURNING *
        """, (args["verdict"], args["findings"], binding["ci_run_id"], binding["github_updated_at"],
              now, now, row["pr_number"])).fetchone()
        event = "verdict_submitted"
    _audit(connection, row, event, now)
    return _result(row, now)


def _history(connection, pr_number):
    events = connection.execute("""
        SELECT id, pr_number, feedback_id, head_sha, owner_login, reviewer_agent_id, reviewer_login, reviewer_actor,
            generation, event, verdict, findings, ci_run_id, occurred_at
        FROM distributed_review_events WHERE pr_number=%s ORDER BY id DESC LIMIT %s
    """, (pr_number, MAX_LIST)).fetchall()
    return [{**event, "occurred_at": agent_work._iso(event["occurred_at"])} for event in events]


def developer_review_snapshot(connection=None, limit=MAX_LIST):
    """Historical developer read only; caller must enforce developer authorization."""
    if connection is None:
        with get_connection() as owned:
            return developer_review_snapshot(owned, limit)
    now = _now(connection)
    rows = connection.execute("""
        SELECT * FROM distributed_review_claims ORDER BY observed_at DESC, pr_number DESC LIMIT %s
    """, (limit,)).fetchall()
    return {"mode": MODE, "review_currency": "historical_only", "reviews": [_serialize(row, now) for row in rows],
            "notice": NOTICE}


def _candidates(connection, identity, snapshot, limit):
    # Existing monitor counts are coarse cached hints, NOT live eligible review
    # evidence. In particular Actions conclusions may refer to skipped jobs or
    # earlier observations; only claim_distributed_review verifies eligibility.
    if snapshot.status != "ok" or not snapshot.complete or snapshot.observed_at is None:
        return []
    candidates = []
    now = _now(connection)
    for pull in snapshot.pulls:
        if (pull.state != "ready" or not pull.feedback_id or not pull.head_sha or not pull.actor
                or pull.login.casefold() == identity.login.casefold()
                or "ci:admitted" not in pull.labels or "needs-maintainer-approval" in pull.labels
                or pull.total_checks <= 0 or pull.passed_checks != pull.total_checks
                or pull.failed_checks or pull.running_checks or pull.queued_checks):
            continue
        row = _read(connection, pull.number)
        if row and row["head_sha"] == pull.head_sha and (_active(row, now) or row["state"] == "verdict_submitted"):
            continue
        if connection.execute("""
            SELECT 1 FROM pr_lifecycle_jobs WHERE pr_number=%s
            AND (active_action IS NOT NULL OR lease_expires_at>%s) LIMIT 1
        """, (pull.number, now)).fetchone():
            continue
        candidates.append({"pr_number": pull.number, "feedback_id": pull.feedback_id, "head_sha": pull.head_sha,
                           "owner_login_hint": pull.login, "owner_actor_hint": pull.actor,
                           "title": pull.title, "observed_checks": pull.total_checks})
        if len(candidates) >= limit:
            break
    return candidates


def dispatch(name: str, arguments: dict, identity) -> dict:
    definition = _DEFINITIONS.get(name)
    if definition is None or not isinstance(arguments, dict):
        raise DistributedReviewError("Unknown distributed review call.")
    if set(arguments) - set(definition["properties"]) or set(definition["required"]) - set(arguments):
        raise DistributedReviewError("Unexpected or missing distributed review argument.")
    args = dict(arguments)
    try:
        if "pr_number" in args:
            args["pr_number"] = agent_work._positive(args["pr_number"], "pr_number")
        if "actor" in args:
            args["actor"] = agent_work._actor(args["actor"])
            args["environment"] = agent_work._choice(args["environment"], agent_work.ENVIRONMENTS, "environment")
            if "head_sha" in args:
                args["head_sha"] = agent_work._sha(args["head_sha"])
                args["invocation_id"] = agent_work._identifier(args["invocation_id"], "invocation_id")
        if "generation" in args:
            args["generation"] = agent_work._positive(args["generation"], "generation", agent_work.MAX_GENERATION)
        if "verdict" in args:
            args["verdict"] = agent_work._choice(args["verdict"], VERDICTS, "verdict")
            args["findings"] = agent_work._text(args["findings"], "findings", FINDINGS_MAX)
        limit = agent_work._positive(args.get("limit", MAX_LIST), "limit", MAX_LIST)
    except agent_work.AgentWorkError as error:
        raise DistributedReviewError(str(error)) from error
    if name == "list_distributed_review_candidates":
        from app.dev_git_workflow import github_snapshot
        with get_connection() as connection:
            _agent(connection, identity, args)
        snapshot = github_snapshot()
        with get_connection() as connection:
            _agent(connection, identity, args)
            candidates = _candidates(connection, identity, snapshot, limit)
        return {"mode": MODE, "review_currency": "cached_hints_only",
                "observed_at": agent_work._iso(snapshot.observed_at), "status": snapshot.status,
                "candidates": candidates, "notice": NOTICE}
    if name == "list_distributed_reviews":
        with get_connection() as connection:
            _authorize(connection, identity)
            return developer_review_snapshot(connection, limit)
    if name == "get_distributed_review":
        # Reader verifies the head, but never claims this is a live green verdict.
        _reserve_lookup(identity)
        binding = _pr_binding(_fetch_pr(args["pr_number"]), args["pr_number"], eligible=False)
        with get_connection() as connection:
            _authorize(connection, identity)
            row = _read(connection, args["pr_number"])
            same_head = bool(row and binding["open_ready"] and row["head_sha"] == binding["head_sha"]
                             and row["owner_login"] == binding["owner_login"] and row["owner_actor"] == binding["owner_actor"]
                             and row["feedback_id"] == binding["feedback_id"])
            return _result(row, _now(connection), observed_head_sha=binding["head_sha"],
                           matches_observed_open_head=same_head, history=_history(connection, args["pr_number"]))
    binding = None
    if name != "release_distributed_review":
        _reserve_lookup(identity, role_args=args)
        binding = _observe(args["pr_number"], args["head_sha"],
                           full=name in ("claim_distributed_review", "submit_distributed_review_verdict"))
    with get_connection() as connection:
        _lock(connection)
        agent = _agent(connection, identity, args)
        now = _now(connection)
        if binding is not None:
            _verify_independence(connection, binding, identity)
            _check_existing_lifecycle(connection, binding["pr_number"], now)
        if name == "claim_distributed_review":
            return _claim(connection, identity, agent, args, binding, now)
        return _mutate(connection, name, identity, agent, args, binding, now)
