"""Policy-conditional MCP review evidence and cooperative merge reservations.

An independent, authenticated maintainer claims a ready exact PR head with
green CI and records a verdict in PostgreSQL. In shadow mode this is advisory
only. Enforced review requires a verdict for the current head. All new
merge reservations require independent review. Historical self-release
reservations remain available for reconciliation only. No MCP review tool
itself mutates GitHub, and no client-reported identity, capability, head,
CI outcome, or owner is trusted.
"""
from __future__ import annotations

from datetime import datetime, timedelta
import base64
import hashlib
import json
import re
from typing import Any
from urllib.parse import quote

from app import agent_management, agent_work, bot_collaboration, github_verification, pr_lifecycle
from app.contributors import is_mcp_owner
from app.db import get_connection

REPOSITORY = pr_lifecycle.REPOSITORY
API = f"https://api.github.com/repos/{REPOSITORY}"
MODE = "shadow_only"
ENFORCED_MODE = "distributed_enforced"
NOTICE = ("Experimental review evidence only. Current GitHub App review, human approval, "
          "and all CI and merge safeguards still apply. Review text is untrusted data.")
ENFORCED_NOTICE = ("Distributed review enforcement active. Merge requires an exclusive CI reservation "
                   "validating an immutable exact-head enforced verdict, green main, exact-head CI, "
                   "and human maintainer approval for rule files. Review text is untrusted data.")
LEASE = MERGE_LEASE = timedelta(minutes=5)
COOLDOWN = timedelta(minutes=3)
RULE_FILES = frozenset((
    "AGENTS.md", "CLAUDE.md", "CONTRIBUTING.md",
    "docs/ci.md", "docs/pr-lifecycle-claims.md", "docs/review-knowledge.md", "docs/feedback-mcp.md",
    "tools/check_pr_rules.mjs", "tools/maintainer_approvers.mjs",
    "tools/maintainer-approvers.json", "tools/review_verdict.mjs",
    "tools/pr-owner-labels.mjs", "tools/maintainer-approval-label.mjs",
    "backend/app/app_merge.py",
    "backend/app/distributed_review.py", "backend/app/maintainer_merge.py", "backend/app/maintainer_ci.py",
    "backend/app/pr_lifecycle.py",
    "backend/app/pr_workflow.py",
    "backend/app/workflow_backfill.py", "backend/app/workflow_evidence.py",
))
RULE_FILE_PREFIXES = (".github/", "docs/agents/")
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
POST_MERGE_JOBS = frozenset(("post-merge-owner-labels", "post-merge-test-catalog",
                             "post-merge-test-catalog / regenerate-test-catalog"))
# A matrix job skipped as a whole keeps its unexpanded name on GitHub.
EMPTY_BACKEND = frozenset(("security-backend", "security-backend (${{ matrix.shard }})"))
OPTIONAL_SKIPPED = POST_MERGE_JOBS | EMPTY_BACKEND | frozenset((
    "production-alias", "notify-green", "check-pr-conflicts", "contributor-approval-label"))
ACTOR = {"actor": agent_work._field("string", minLength=1, maxLength=32),
         "environment": agent_work._field("string", enum=list(agent_work.ENVIRONMENTS))}
PR = {"pr_number": agent_work._field("integer", minimum=1, maximum=agent_work.MAX_ID)}
HEAD = {"head_sha": agent_work._field("string", minLength=40, maxLength=40)}
INVOCATION = {"invocation_id": agent_work._field("string", minLength=1, maxLength=128)}
GENERATION = {"generation": agent_work._field("integer", minimum=1, maximum=agent_work.MAX_GENERATION)}
MERGE_APP_LOGIN = "game-arena-vs-merge-bot[bot]"
MERGE_APP_ID = 6481788
MERGE_APP_INSTALLATION_ID = 199830389
MERGE_APP_OWNER_LOGIN = "vsundramurthy"
REVIEW_APP_FIELD = {"review_app": agent_work._field(
    "string", enum=[MERGE_APP_LOGIN],
    description="Optional dedicated review/merge GitHub App principal (game-arena-vs-merge-bot[bot]).")}
CLAIM = {**ACTOR, **PR, **HEAD, **INVOCATION}
PROOF = {**CLAIM, **GENERATION}
_tool = agent_work._tool
TOOL_DEFINITIONS = [
    _tool("claim_distributed_review", "Claim independent review",
          "Claim a verified current ready green PR head with an exclusive fenced review lease. "
          "Shadow reviews are advisory; enforced reviews require active policy and CI reservation before merge. "
          "This does not grant permission to modify GitHub.", {**CLAIM, **REVIEW_APP_FIELD}, tuple(CLAIM)),
    _tool("renew_distributed_review", "Renew independent review claim",
          "Renew the matching live claim after verifying its current PR head and authority under live policy.",
          PROOF, tuple(PROOF)),
    _tool("submit_distributed_review_verdict", "Submit independent review verdict",
          "Record immutable independent exact-head review evidence. Shadow verdicts are advisory only; "
          "enforced verdicts require an exclusive verified CI merge reservation. Never include secrets.",
          {**PROOF, "verdict": agent_work._field("string", enum=list(VERDICTS)),
           "findings": agent_work._field("string", minLength=1, maxLength=FINDINGS_MAX)},
          (*PROOF, "verdict", "findings")),
    _tool("release_distributed_review", "Release independent review claim",
          "Release your own current generation without a verdict. No GitHub mutation.",
          PROOF, tuple(PROOF)),
    _tool("get_distributed_review", "Read current and historical review evidence",
          "Maintainer only: verify the current PR head and return policy-mode evidence plus bounded audit history. "
          "Not a merge decision.", PR, tuple(PR), True),
    _tool("list_distributed_review_candidates", "Discover possible green review candidates",
          "Maintainer Review role only. Uses the existing workflow monitor cache to suggest ready "
          "PRs with observed green CI counts. Hints are never authorization; a claim rechecks exact-head "
          "eligibility with GitHub. No new polling.", {**ACTOR,
          "limit": agent_work._field("integer", minimum=1, maximum=MAX_LIST)}, tuple(ACTOR), True),
    _tool("list_distributed_reviews", "List distributed review records",
          "Maintainer only: list observed historical review records. Head currency is not live verified "
          "by this listing. Not a review work queue or merge decision.",
          {"limit": agent_work._field("integer", minimum=1, maximum=MAX_LIST)}, (), True),
    _tool("dismiss_distributed_review_verdict", "Dismiss a distributed review verdict",
          "Maintainer only: invalidate a submitted exact-head verdict so it cannot authorize a merge.",
          {**PR, **HEAD, "reason": agent_work._field("string", minLength=1, maxLength=500)},
          (*PR, *HEAD, "reason")),
    _tool("reserve_maintainer_merge", "Retired self-release endpoint",
          "Disabled. All PRs require independent review. Reconcile existing reservations only.",
          CLAIM, tuple(CLAIM)),
    _tool("renew_distributed_merge", "Renew a live distributed merge reservation",
          "Revalidate the independent verdict, PR, CI and main. Extend only the same live "
          "reservation by five minutes. This does not authorize retrying a merge.",
          PROOF, tuple(PROOF)),
    _tool("reserve_distributed_merge", "Reserve exclusive CI merge under distributed review policy",
          "Maintainer CI role only: verify active distributed_enforced policy, immutable exact-head enforced "
          "approved verdict from a still-active independent reviewer, green main (unless fixes_main is true), "
          "exact-head CI, ownership, no conflicts, and human maintainer approval for rule files, then reserve an "
          "exclusive fenced merge lease.",
          {**CLAIM, **REVIEW_APP_FIELD,
           "fixes_main": agent_work._field("boolean", description="Set true only when this PR fixes a red main branch.")},
          tuple(CLAIM)),
    _tool("reconcile_distributed_merge", "Reconcile an uncertain distributed merge reservation",
          "Maintainer CI role only: recheck live GitHub PR state for an active merge reservation and "
          "record merged, aborted, or reconciled outcome. After lease expiry and three minutes, "
          "an independent active CI agent may use a fresh invocation with the expired generation "
          "to reconcile from live GitHub state. Never repeat an uncertain merge.",
          {**ACTOR, **PR, **INVOCATION, **GENERATION,
           "note": agent_work._field("string", minLength=1, maxLength=500)},
          (*ACTOR, *PR, *INVOCATION, *GENERATION)),
]
_DEFINITIONS = {tool["name"]: tool for tool in TOOL_DEFINITIONS}


class DistributedReviewError(Exception):
    """Sanitized authorization, eligibility or coordination error."""


def _lock(connection) -> None:
    # Serialize with existing lifecycle claims for the *eligibility check* only.
    # Existing App claim acquisition remains independent; workers must respect
    # the active review policy and never bypass the enforced reservation path.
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
        connection.execute("""
            ALTER TABLE distributed_review_claims
            ADD COLUMN IF NOT EXISTS policy_mode TEXT NOT NULL DEFAULT 'shadow_only'
                CHECK (policy_mode IN ('shadow_only', 'distributed_enforced')),
            ADD COLUMN IF NOT EXISTS dismissed_by_login TEXT,
            ADD COLUMN IF NOT EXISTS dismissed_reason TEXT,
            ADD COLUMN IF NOT EXISTS dismissed_at TIMESTAMPTZ,
            ADD COLUMN IF NOT EXISTS review_app TEXT
        """)
        for con in connection.execute("""
            SELECT conname, pg_get_constraintdef(oid) AS def FROM pg_constraint
            WHERE conrelid = 'distributed_review_claims'::regclass AND contype = 'c'
        """).fetchall():
            if "state" in con["def"] and "dismissed" not in con["def"] and (
                    "verdict_submitted" in con["def"] or "released" in con["def"]):
                connection.execute(f'ALTER TABLE distributed_review_claims DROP CONSTRAINT "{con["conname"]}"')
        connection.execute("""
            ALTER TABLE distributed_review_claims
            DROP CONSTRAINT IF EXISTS distributed_review_claims_state_v2_check,
            DROP CONSTRAINT IF EXISTS distributed_review_claims_verdict_v2_check,
            ADD CONSTRAINT distributed_review_claims_state_v2_check
                CHECK (state IN ('claimed','verdict_submitted','released','dismissed')),
            ADD CONSTRAINT distributed_review_claims_verdict_v2_check
                CHECK ((state IN ('verdict_submitted','dismissed')) = (verdict IS NOT NULL))
        """)
        connection.execute("""
            ALTER TABLE distributed_review_events
            ADD COLUMN IF NOT EXISTS policy_mode TEXT NOT NULL DEFAULT 'shadow_only'
        """)
        for con in connection.execute("""
            SELECT conname, pg_get_constraintdef(oid) AS def FROM pg_constraint
            WHERE conrelid = 'distributed_review_events'::regclass AND contype = 'c'
        """).fetchall():
            if "event" in con["def"] and "verdict_dismissed" not in con["def"]:
                connection.execute(f'ALTER TABLE distributed_review_events DROP CONSTRAINT "{con["conname"]}"')
        connection.execute("""
            ALTER TABLE distributed_review_events
            DROP CONSTRAINT IF EXISTS distributed_review_events_event_v2_check,
            ADD CONSTRAINT distributed_review_events_event_v2_check
                CHECK (event IN ('claimed','renewed','released','lease_expired','head_changed','verdict_submitted','verdict_dismissed'))
        """)
        connection.execute("""
            CREATE TABLE IF NOT EXISTS distributed_merge_reservations (
                pr_number INTEGER PRIMARY KEY CHECK (pr_number > 0),
                feedback_id INTEGER NOT NULL CHECK (feedback_id > 0),
                head_sha TEXT NOT NULL,
                review_generation BIGINT CHECK (review_generation > 0),
                ci_agent_id BIGINT NOT NULL,
                ci_github_user_id TEXT NOT NULL,
                ci_login TEXT NOT NULL,
                ci_actor TEXT NOT NULL,
                ci_environment TEXT NOT NULL CHECK (ci_environment IN ('local', 'cloud')),
                generation BIGINT NOT NULL CHECK (generation > 0),
                invocation_id TEXT NOT NULL,
                state TEXT NOT NULL CHECK (state IN ('reserved', 'merged', 'aborted', 'reconciled')),
                merge_commit_sha TEXT,
                note TEXT,
                ci_run_id BIGINT NOT NULL,
                main_run_id BIGINT NOT NULL,
                reserved_at TIMESTAMPTZ NOT NULL,
                lease_expires_at TIMESTAMPTZ,
                finished_at TIMESTAMPTZ
            )
        """)
        connection.execute("""
            CREATE TABLE IF NOT EXISTS distributed_merge_events (
                id BIGSERIAL PRIMARY KEY,
                pr_number INTEGER NOT NULL,
                head_sha TEXT NOT NULL,
                review_generation BIGINT,
                ci_agent_id BIGINT NOT NULL,
                ci_github_user_id TEXT NOT NULL,
                ci_login TEXT NOT NULL,
                ci_actor TEXT NOT NULL,
                generation BIGINT NOT NULL,
                invocation_digest TEXT NOT NULL,
                event TEXT NOT NULL CHECK (event IN ('reserved', 'merged', 'aborted', 'reconciled')),
                merge_commit_sha TEXT,
                note TEXT,
                ci_run_id BIGINT NOT NULL,
                main_run_id BIGINT NOT NULL,
                occurred_at TIMESTAMPTZ NOT NULL
            )
        """)

        for table in ("distributed_review_claims", "distributed_merge_reservations"):
            connection.execute(f"ALTER TABLE {table} ADD COLUMN IF NOT EXISTS last_renewal_lookup_at TIMESTAMPTZ")
        # NULL identifies a historical self-release. Never grant or renew one.
        connection.execute("""
            ALTER TABLE distributed_merge_events
            DROP CONSTRAINT IF EXISTS distributed_merge_events_event_check,
            ADD CONSTRAINT distributed_merge_events_event_check
                CHECK (event IN ('reserved','renewed','merged','aborted','reconciled'))
        """)
        connection.execute("""
            ALTER TABLE distributed_merge_reservations ALTER COLUMN review_generation DROP NOT NULL
        """)
        connection.execute("""
            ALTER TABLE distributed_merge_events ALTER COLUMN review_generation DROP NOT NULL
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


def _ci_agent(connection, identity, args, *, require_active: bool = True) -> dict:
    _authorize(connection, identity)
    try:
        return agent_management.require_role(connection, identity, args["actor"], args["environment"],
                                             "ci", require_active=require_active)
    except agent_management.AgentManagementError as error:
        raise DistributedReviewError(str(error)) from error


def _policy(connection) -> dict:
    try:
        return agent_management.ci_policy(connection)
    except agent_management.AgentManagementError as error:
        raise DistributedReviewError(str(error)) from error


def _notice_for(mode: str) -> str:
    return ENFORCED_NOTICE if mode == ENFORCED_MODE else NOTICE


def _is_rule_file(path: str) -> bool:
    clean = path.strip()
    return clean in RULE_FILES or clean in ALWAYS_APPROVE or any(clean.startswith(prefix) for prefix in RULE_FILE_PREFIXES)


ALWAYS_APPROVE = frozenset((
    ".github/CODEOWNERS",
    "CODEOWNERS",
    "docs/CODEOWNERS",
    "tools/check_pr_rules.mjs",
    "tools/maintainer_approvers.mjs",
    "tools/maintainer-approvers.json",
    "tools/review_verdict.mjs",
    "tools/app-merge-gate.mjs",
    ".github/workflows/app-merge.yml",
    "tools/pr-owner-labels.mjs",
    "tools/maintainer-approval-label.mjs",
    "backend/app/distributed_review.py",
    "backend/app/maintainer_merge.py",
    "backend/app/app_merge.py",
    "backend/app/maintainer_ci.py",
    "backend/app/pr_lifecycle.py",
    "backend/app/pr_workflow.py",
    "backend/app/workflow_backfill.py", "backend/app/workflow_evidence.py",
    ".github/workflows/enforce-rules.yml",
    ".github/workflows/enforce-rules-review.yml",
    ".github/workflows/lobby-smoke.yml",
))
INSTRUCTION_FILES = frozenset((
    "AGENTS.md", "CLAUDE.md", "CONTRIBUTING.md", "docs/ci.md",
    "docs/pr-lifecycle-claims.md", "docs/review-knowledge.md", "docs/feedback-mcp.md",
))
INSTRUCTION_TYPOS = {
    "teh": "the", "recieve": "receive", "seperate": "separate",
    "occured": "occurred", "accomodate": "accommodate", "documemtation": "documentation",
}


def _is_instruction(path: str) -> bool:
    return path in INSTRUCTION_FILES or path.startswith("docs/agents/")


def _safe_instruction_edit(entry: dict, before: str, after: str) -> bool:
    # Keep in sync with tools/check_pr_rules.mjs. Only exact conventional
    # typo corrections in plain prose qualify. Unknown edits need approval.
    if not isinstance(before, str) or not isinstance(after, str):
        return False
    html_screen = re.sub(r'^<a id="[A-Za-z0-9_-]+"></a>$', "", before + "\n" + after, flags=re.I | re.M)
    if (entry.get("status") != "modified" or entry.get("previous_filename")
            or not _is_instruction(entry.get("filename", ""))
            or not isinstance(before, str) or not isinstance(after, str)
            or len(before) > 262144 or len(after) > 262144 or before == after
            or re.search(r"[\r\x00\uFFFD]", before + after)
            or re.search(r"<!--|</?(?:a|b|blockquote|code|details|div|em|h[1-6]|i|li|ol|p|pre|script|span|strong|style|summary|table|td|th|tr|ul|textarea|title|template|noscript|iframe|xmp|svg|math|form|section|article|aside|header|footer|main|nav|label|button|select|option|dl|dt|dd|figure|figcaption|address|center|font|small|sub|sup|u|s|mark|q|ruby|rt|rp|kbd|samp|var|pre)(?:\s|>)", html_screen, re.I)):
        return False
    old, new = before.split("\n"), after.split("\n")
    if len(old) != len(new):
        return False
    fence, changed = None, False
    for line, replacement in zip(old, new):
        match = re.match(r"^\s*(`{3,}|~{3,})", line)
        if match:
            marker = match[1]
            if not fence:
                fence = marker
            elif marker[0] == fence[0] and len(marker) >= len(fence) and line.strip() == marker:
                fence = None
        if line == replacement:
            continue
        if (fence or match or not re.fullmatch(r"[A-Za-z][A-Za-z ,.!?'’-]*", line)
                or not re.fullmatch(r"[A-Za-z][A-Za-z ,.!?'’-]*", replacement)):
            return False
        a, b = re.findall(r"[A-Za-z]+|[^A-Za-z]+", line), re.findall(r"[A-Za-z]+|[^A-Za-z]+", replacement)
        if len(a) != len(b) or any(x != y and INSTRUCTION_TYPOS.get(x) != y for x, y in zip(a, b)):
            return False
        changed = True
    return changed


def _instruction_content(path: str, sha: str) -> str:
    data = _github_get("/contents/" + quote(path, safe="/"), {"ref": sha})
    if (not isinstance(data, dict) or data.get("type") != "file" or data.get("encoding") != "base64"
            or type(data.get("size")) is not int or not 0 <= data["size"] <= 262144
            or not isinstance(data.get("content"), str)):
        raise ValueError("Invalid instruction content")
    encoded = "".join(data["content"].split())
    raw = base64.b64decode(encoded, validate=True)
    if len(raw) != data["size"] or base64.b64encode(raw).decode("ascii") != encoded:
        raise ValueError("Invalid instruction content")
    return raw.decode("utf-8", errors="strict")


def _safe_instruction_at_head(entry: dict, binding: dict, base_sha: str) -> bool:
    if (entry.get("status") != "modified" or entry.get("previous_filename")
            or not isinstance(base_sha, str) or not re.fullmatch(r"[0-9a-f]{40}", base_sha)
            or not re.fullmatch(r"[0-9a-f]{40}", binding["head_sha"])):
        return False
    try:
        path = entry["filename"]
        return _safe_instruction_edit(entry, _instruction_content(path, base_sha),
                                      _instruction_content(path, binding["head_sha"]))
    except (DistributedReviewError, ValueError, UnicodeError):
        return False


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


def _renew_lookup(identity, args, *, merging=False):
    """Budget one live read per minute per active claim, separately from new work.

    Renewals every two minutes would otherwise consume the entire discovery
    budget after a single long review. Check the proof again after GitHub I/O.
    """
    table = "distributed_merge_reservations" if merging else "distributed_review_claims"
    prefix = "ci" if merging else "reviewer"
    with get_connection() as connection:
        _lock(connection)
        agent = (_ci_agent if merging else _agent)(connection, identity, args)
        row = connection.execute(f"SELECT * FROM {table} WHERE pr_number=%s", (args["pr_number"],)).fetchone()
        now = _now(connection)
        if not row or row["state"] != ("reserved" if merging else "claimed"):
            raise DistributedReviewError("A live merge reservation or active review claim is required for renewal.")
        if (row[prefix+"_github_user_id"] != identity.user_id or row[prefix+"_agent_id"] != agent["agent_id"]
                or row["generation"] != args["generation"] or row["invocation_id"] != args["invocation_id"]
                or row["head_sha"] != args["head_sha"]):
            raise DistributedReviewError("Exact active claim generation and invocation required.")
        if not row["lease_expires_at"] or row["lease_expires_at"] <= now:
            raise DistributedReviewError("An unexpired lease is required for renewal.")
        if merging and row["review_generation"] is None:
            raise DistributedReviewError("Independent review is required. No self-merge renewals.")
        if row["last_renewal_lookup_at"] and row["last_renewal_lookup_at"] > now - timedelta(minutes=1):
            raise DistributedReviewError("Renewal was checked recently. Renew every two minutes.")
        connection.execute(f"UPDATE {table} SET last_renewal_lookup_at=%s WHERE pr_number=%s",
                           (now, args["pr_number"]))


def _github_get(path: str, params: dict | None = None) -> Any:
    """Fixed internal endpoint only: bounded HTTPS reads, no redirects or caller credentials."""
    anonymous_limit = bot_collaboration.MAX_GITHUB_BYTES if re.fullmatch(r"/pulls/[0-9]+", path) else None
    try:
        return github_verification.read(f"repos/{REPOSITORY}{path}", params=params, limit=MAX_BYTES,
                                        anonymous_limit=anonymous_limit)
    except github_verification.VerificationError as error:
        raise DistributedReviewError(str(error)) from error


def _fetch_pr(pr_number):
    if type(pr_number) is not int or not 0 < pr_number <= agent_work.MAX_ID:
        raise DistributedReviewError("Invalid pull request number.")
    raw = _github_get(f"/pulls/{pr_number}")
    if not isinstance(raw, dict):
        raise DistributedReviewError("Invalid GitHub pull request data.")
    return raw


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
        if eligible and (raw["state"] != "open" or raw["draft"] is not False
                         or raw.get("mergeable") is not True):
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
            "open_ready": raw["state"] == "open" and raw["draft"] is False,
        }
    except (KeyError, AttributeError, TypeError, ValueError, IndexError, agent_work.AgentWorkError) as error:
        raise DistributedReviewError("PR is not a verified eligible open, ready upstream PR.") from error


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
    """Verify one recent completed full Lobby startup run and every selected job.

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
            raise DistributedReviewError("Rerun CI attempts are not eligible for distributed review.")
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
        if any(by_name[name] != "skipped" for name in POST_MERGE_JOBS & by_name.keys()):
            raise DistributedReviewError("Post-merge jobs must never run on pull requests.")
        # An unnumbered backend job only marks an empty scope: it stands alone
        # and is skipped. A numbered shard was selected, so it cannot skip.
        backend = {name: result for name, result in by_name.items() if name.startswith("security-backend")}
        if (EMPTY_BACKEND & backend.keys() and list(backend.values()) != ["skipped"]
                or any(result == "skipped" for name, result in backend.items() if name not in EMPTY_BACKEND)):
            raise DistributedReviewError("Backend CI jobs do not match the selected scope.")
        # Non-full label/body-only runs do not replace a prior full run.
        if all(by_name[name] == "skipped" for name in REQUIRED - {"enforce-rules"}):
            if run.get("conclusion") != "success" or by_name["enforce-rules"] not in ("success", "skipped"):
                raise DistributedReviewError("A newer current-head rules check failed.")
            if any(result != "skipped" or name not in REQUIRED | OPTIONAL_SKIPPED | {"security-prepare", "security-node"}
                   for name, result in by_name.items() if name != "enforce-rules"):
                raise DistributedReviewError("Ambiguous rules-only CI run.")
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
    raise DistributedReviewError("No complete successful exact-head CI run was found.")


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


def _live_main_sha() -> str:
    raw = _github_get("/git/ref/heads/main")
    try:
        if raw["ref"] != "refs/heads/main" or raw["object"]["type"] != "commit":
            raise ValueError("main ref")
        return agent_work._sha(raw["object"]["sha"])
    except (KeyError, TypeError, ValueError, agent_work.AgentWorkError) as error:
        raise DistributedReviewError("Live main branch head could not be verified.") from error


class MainFailure(DistributedReviewError):
    """Only a completed failure on the live tip can qualify for a repair."""
    def __init__(self, sha, run_id):
        super().__init__("Main branch CI is not green for the live main head; normal merges are paused.")
        self.sha, self.run_id = sha, run_id

    def approved_repair(self, eligible):
        return any(r["state"] == "APPROVED" and f"Fixes-Main: {self.sha}" in
                   (r.get("body") or "").splitlines() for r in eligible)


def _verified_main_green() -> int:
    """Require green Lobby startup for the live main head, not an older push."""
    main_sha = _live_main_sha()
    payload = _github_get("/actions/workflows/lobby-smoke.yml/runs",
                          {"branch": "main", "event": "push", "per_page": 5, "page": 1})
    if not isinstance(payload, dict) or not isinstance(payload.get("workflow_runs"), list):
        raise DistributedReviewError("Main branch CI health could not be verified.")
    runs = sorted(
        (run for run in payload["workflow_runs"]
         if isinstance(run, dict) and run.get("event") == "push" and run.get("head_branch") == "main"
         and type(run.get("id")) is int),
        key=lambda run: run["id"], reverse=True,
    )
    if not runs:
        raise DistributedReviewError("No main branch CI push run found; merge blocked.")
    latest = runs[0]
    if (latest.get("head_sha") == main_sha and latest.get("status") == "completed"
            and latest.get("conclusion") == "failure" and latest.get("run_attempt") == 1
            and _live_main_sha() == main_sha):
        raise MainFailure(main_sha, latest["id"])
    if (latest.get("head_sha") != main_sha or latest.get("status") != "completed"
            or latest.get("conclusion") != "success" or latest.get("run_attempt") != 1):
        raise DistributedReviewError("Main branch CI is not green for the live main head; normal merges are paused.")
    if _live_main_sha() != main_sha:
        raise DistributedReviewError("Main branch head changed during verification; try again.")
    return latest["id"]


def _fetch_pr_files(pr_number: int) -> list[dict]:
    files = _github_get(f"/pulls/{pr_number}/files", {"per_page": 100, "page": 1})
    if not isinstance(files, list) or len(files) >= 100:
        raise DistributedReviewError("PR file listing unavailable or truncated; merge blocked.")
    return files


def _fetch_pr_reviews(pr_number: int) -> list[dict]:
    reviews = _github_get(f"/pulls/{pr_number}/reviews", {"per_page": 100, "page": 1})
    if not isinstance(reviews, list) or len(reviews) >= 100:
        raise DistributedReviewError("PR review listing unavailable or truncated; merge blocked.")
    return reviews


# Match the trusted checker in tools/check_pr_rules.mjs.
REQUIRE_EXTRA_MAINTAINER_APPROVAL = False


def _verified_protected_files(connection, binding: dict, *, files: list[dict], reviews: list[dict] | None) -> bool:
    """Return True if rule files are touched; enforce extra approval when required."""
    touched_rule = False
    for entry in files:
        if not isinstance(entry, dict) or not isinstance(entry.get("filename"), str):
            raise DistributedReviewError("Malformed PR file entry; merge blocked.")
        if _is_rule_file(entry["filename"]) or (
                isinstance(entry.get("previous_filename"), str) and _is_rule_file(entry["previous_filename"])):
            touched_rule = True
    if not touched_rule:
        return False
    owners = {
        row["github_login_lower"]: row["mcp_github_user_id"]
        for row in connection.execute(
            "SELECT github_login_lower, mcp_github_user_id FROM approved_contributors WHERE role = 'owner' AND status = 'active' FOR SHARE"
        ).fetchall()
    }
    if binding["owner_login"] not in owners:
        raise DistributedReviewError("Protected rule files require an active authorized maintainer author.")
    direct_maintainer = (
        binding["author_type"] == "User" and binding["author_login"] == binding["owner_login"]
        and (owners[binding["owner_login"]] is None or
             str(owners[binding["owner_login"]]) == binding["author_github_user_id"])
    )
    if direct_maintainer and not REQUIRE_EXTRA_MAINTAINER_APPROVAL:
        return True
    sensitive = False
    instructions = []
    for entry in files:
        paths = [entry["filename"]]
        if isinstance(entry.get("previous_filename"), str):
            paths.append(entry["previous_filename"])
        for path in paths:
            if path in ALWAYS_APPROVE:
                sensitive = True
            elif _is_rule_file(path) and _is_instruction(path):
                instructions.append(entry)
    if direct_maintainer and not sensitive and not instructions:
        return True
    if direct_maintainer and not sensitive and 0 < len(instructions) <= 8:
        raw = _fetch_pr(binding["pr_number"])
        try:
            base_sha = raw["base"]["sha"]
            same_head = raw["head"]["sha"] == binding["head_sha"]
        except (KeyError, TypeError):
            base_sha, same_head = "", False
        if same_head and all(_safe_instruction_at_head(entry, binding, base_sha) for entry in instructions):
            return True
    if reviews is None:
        raise DistributedReviewError("Rule-file PR requires verified human maintainer approval on exact head.")
    excluded_ids = {str(value) for value in (
        binding["author_github_user_id"], owners[binding["owner_login"]]
    ) if value is not None}
    from app import pr_workflow
    latest_by_login: dict[str, tuple[str, int, str, str]] = {}
    for rev in reviews:
        if not isinstance(rev, dict):
            continue
        user = rev.get("user") or {}
        login = str(user.get("login") or "").strip().casefold()
        if str(user.get("type") or "").casefold() != "user" or login.endswith("[bot]") or login not in owners:
            continue
        if (login in (binding["author_login"], binding["owner_login"])
                or pr_workflow.was_builder(connection, binding["pr_number"], login)):
            continue
        if connection.execute("""
            SELECT 1 FROM pr_repair_provenance WHERE pr_number=%s AND verified AND cancelled_at IS NULL
            AND (delegate_login=%s OR delegate_github_user_id=%s)
        """, (binding["pr_number"], login, str(user.get("id")))).fetchone():
            continue
        user_id = str(user.get("id") or "")
        if not user_id.isdigit() or user_id in excluded_ids or (owners[login] is not None and str(owners[login]) != user_id):
            continue
        state = str(rev.get("state") or "").upper()
        if state not in ("APPROVED", "CHANGES_REQUESTED", "DISMISSED"):
            continue
        key = (str(rev.get("submitted_at") or ""), int(rev.get("id") or 0))
        prev = latest_by_login.get(login)
        if prev is None or key >= (prev[0], prev[1]):
            latest_by_login[login] = (key[0], key[1], state, str(rev.get("commit_id") or "").casefold())
    if not any(state == "APPROVED" and commit == binding["head_sha"] for _, _, state, commit in latest_by_login.values()):
        raise DistributedReviewError("Rule-file PR requires a current-head APPROVED review from an independent active human maintainer.")
    return True


def _verify_pr_ownership(connection, binding, *, allowed_statuses=("in_progress",)) -> dict:
    from app import pr_workflow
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
    try:
        status = pr_workflow.feedback_status(connection, binding["pr_number"], binding["feedback_id"],
                                             binding["owner_login"], binding["owner_actor"])
    except pr_lifecycle.LifecycleError as error:
        raise DistributedReviewError("PR Feedback ownership could not be independently verified.") from error
    if status not in allowed_statuses:
        raise DistributedReviewError("PR Feedback must be in progress.")
    return owner


def _verify_independent_principal(connection, binding, *, login: str, user_id: str, owner: dict,
                                  operation: str, review_app: str | None = None, actor: str | None = None) -> None:
    from app import pr_workflow
    if (review_app == MERGE_APP_LOGIN
            and binding["author_login"] == MERGE_APP_OWNER_LOGIN
            and binding["owner_login"] == MERGE_APP_OWNER_LOGIN):
        driving_actor = (actor or "").strip().casefold()
        if not driving_actor:
            raise DistributedReviewError(f"{operation} via {MERGE_APP_LOGIN} requires a driving agent actor for audit.")
        wf = pr_workflow._get(connection, binding["pr_number"])
        fixer_login = wf["fixer_login"] if wf else binding["owner_login"]
        fixer_actor = wf["fixer_actor"] if wf else binding["owner_actor"]
        if ((login.casefold(), driving_actor) == (binding["owner_login"], binding["owner_actor"])
                or (login.casefold(), driving_actor) == (fixer_login, fixer_actor)
                or pr_workflow.was_actor_builder(connection, binding["pr_number"], login.casefold(),
                                                 driving_actor, head_sha=binding["head_sha"])
                or pr_workflow.was_builder(connection, binding["pr_number"], MERGE_APP_LOGIN)):
            raise DistributedReviewError(
                f"{operation} via {MERGE_APP_LOGIN} requires the driving agent to be independent of the PR fixer/claim holder."
            )
        return
    if (pr_workflow.was_builder(connection, binding["pr_number"], login.casefold())
            or login.casefold() in (binding["owner_login"], binding["author_login"])
            or user_id in (binding["author_github_user_id"], owner["mcp_github_user_id"])):
        raise DistributedReviewError(f"{operation} requires an independent authenticated GitHub principal; no self-{operation.lower()}.")
    if connection.execute("""
        SELECT 1 FROM pr_repair_provenance WHERE pr_number = %s AND verified AND cancelled_at IS NULL
        AND (delegate_login = %s OR delegate_github_user_id = %s)
    """, (binding["pr_number"], login.casefold(), user_id)).fetchone():
        raise DistributedReviewError(f"{operation} requires independence from delegated work on this PR.")


def _verify_reviewer_principal(connection, binding, *, reviewer_login: str, reviewer_user_id: str,
                               owner: dict, review_app: str | None = None, reviewer_actor: str | None = None) -> None:
    _verify_independent_principal(connection, binding, login=reviewer_login, user_id=reviewer_user_id,
                                  owner=owner, operation="Review", review_app=review_app, actor=reviewer_actor)


def _verify_independence(connection, binding, identity, *, review_app: str | None = None, actor: str | None = None):
    owner = _verify_pr_ownership(connection, binding)
    _verify_reviewer_principal(connection, binding, reviewer_login=identity.login,
                               reviewer_user_id=identity.user_id, owner=owner,
                               review_app=review_app, reviewer_actor=actor)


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


def _cooling_down(row, now):
    return (row is not None and row["state"] == "claimed"
            and row["lease_expires_at"] <= now < row["lease_expires_at"] + COOLDOWN)


def _active(row, now):
    return row is not None and row["state"] == "claimed" and row["lease_expires_at"] > now


def _serialize(row, now):
    if row is None:
        return None
    visible = ("pr_number", "feedback_id", "head_sha", "owner_login", "owner_actor", "reviewer_agent_id",
               "reviewer_login", "reviewer_actor", "reviewer_environment", "generation", "state",
               "verdict", "findings", "ci_run_id", "policy_mode", "dismissed_by_login",
               "dismissed_reason", "dismissed_at", "observed_at", "claimed_at", "lease_expires_at", "submitted_at")
    result = {key: row.get(key) for key in visible}
    if row.get("review_app"):
        result["review_app"] = row["review_app"]
    if result["state"] == "claimed" and not _active(row, now):
        result["state"] = "lease_expired"
    for key in ("observed_at", "claimed_at", "lease_expires_at", "submitted_at", "dismissed_at"):
        result[key] = agent_work._iso(result[key])
    return result


def _workflow(connection, stage, event, row, now):
    """Persist the queue and audit atomically with the authoritative reservation."""
    from app import pr_workflow
    try:
        pr_workflow.distributed_event(connection, stage, event, row, now)
    except pr_lifecycle.LifecycleError as error:
        raise DistributedReviewError(str(error)) from error


def _audit(connection, row, event, now):
    connection.execute("""
        INSERT INTO distributed_review_events
            (pr_number, feedback_id, head_sha, owner_login, reviewer_agent_id, reviewer_github_user_id,
             reviewer_login, reviewer_actor, generation, invocation_digest, event, verdict, findings, ci_run_id, policy_mode, occurred_at)
        VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)
    """, (row["pr_number"], row["feedback_id"], row["head_sha"], row["owner_login"],
          row["reviewer_agent_id"], row["reviewer_github_user_id"], row["reviewer_login"], row["reviewer_actor"],
          row["generation"], hashlib.sha256(row["invocation_id"].encode()).hexdigest(), event,
          row["verdict"] if event in ("verdict_submitted", "verdict_dismissed") else None,
          row["findings"] if event == "verdict_submitted" else row.get("dismissed_reason") if event == "verdict_dismissed" else None,
          row["ci_run_id"], row.get("policy_mode", MODE), now))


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


def _result(row, now, *, mode: str = MODE, **extra):
    return {"mode": mode, "review": _serialize(row, now), "notice": _notice_for(mode), **extra}


def _activation(policy):
    value = policy["review_policy_activated_at"]
    return datetime.fromisoformat(value) if value is not None else None


def _claim_is_current_policy(row, policy):
    if row["policy_mode"] != policy["review_policy"]:
        return False
    if policy["review_policy"] == ENFORCED_MODE:
        activated_at = _activation(policy)
        return activated_at is not None and row["claimed_at"] >= activated_at
    return True


def _verdict_is_current_policy(row, policy):
    if row["state"] != "verdict_submitted" or not _claim_is_current_policy(row, policy):
        return False
    if policy["review_policy"] == ENFORCED_MODE:
        return row["submitted_at"] is not None and row["submitted_at"] >= _activation(policy)
    return True


def _outstanding_merge(connection, pr_number):
    # Even an expired reservation may represent an in-flight/uncertain GitHub
    # write. Reconcile it before replacing review evidence or issuing another.
    return connection.execute("""
        SELECT * FROM distributed_merge_reservations WHERE pr_number=%s AND state='reserved'
    """, (pr_number,)).fetchone()


def _claim(connection, identity, agent, args, binding, now):
    policy = _policy(connection)
    mode = policy["review_policy"]
    row = _read(connection, args["pr_number"])
    _check_snapshot(row, binding)
    if _outstanding_merge(connection, args["pr_number"]):
        raise DistributedReviewError("An outstanding merge reservation must be reconciled before another review.")
    if _cooling_down(row, now):
        return _result(row, now, mode=mode, acquired=False, reason="cooldown")
    if row and row["head_sha"] == args["head_sha"]:
        if _verdict_is_current_policy(row, policy):
            return _result(row, now, mode=mode, acquired=False, reason="verdict_submitted")
        if _active(row, now):
            same = _same_reviewer(row, identity, agent, args)
            return _result(row, now, mode=mode, acquired=same, reason="already_acquired" if same else "busy")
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
        # Historical submitted verdicts already have immutable audit events.
        # A new policy activation uses a fresh fenced generation.
    generation = row["generation"] + 1 if row else 1
    values = (binding["pr_number"], binding["feedback_id"], binding["head_sha"], binding["owner_login"],
              binding["owner_actor"], binding["author_github_user_id"], agent["agent_id"], identity.user_id,
              identity.login.casefold(), args["actor"], args["environment"], generation, args["invocation_id"],
              binding["ci_run_id"], binding["github_updated_at"], mode, args.get("review_app"), now, now, now + LEASE)
    row = connection.execute("""
        INSERT INTO distributed_review_claims
            (pr_number, feedback_id, head_sha, owner_login, owner_actor, author_github_user_id,
             reviewer_agent_id, reviewer_github_user_id, reviewer_login, reviewer_actor, reviewer_environment,
             generation, invocation_id, state, ci_run_id, github_updated_at, policy_mode, review_app, observed_at, claimed_at, lease_expires_at)
        VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,'claimed',%s,%s,%s,%s,%s,%s,%s)
        ON CONFLICT (pr_number) DO UPDATE SET
            feedback_id=EXCLUDED.feedback_id, head_sha=EXCLUDED.head_sha, owner_login=EXCLUDED.owner_login,
            owner_actor=EXCLUDED.owner_actor, author_github_user_id=EXCLUDED.author_github_user_id,
            reviewer_agent_id=EXCLUDED.reviewer_agent_id, reviewer_github_user_id=EXCLUDED.reviewer_github_user_id,
            reviewer_login=EXCLUDED.reviewer_login, reviewer_actor=EXCLUDED.reviewer_actor,
            reviewer_environment=EXCLUDED.reviewer_environment, generation=EXCLUDED.generation,
            invocation_id=EXCLUDED.invocation_id, state='claimed', verdict=NULL, findings=NULL,
            ci_run_id=EXCLUDED.ci_run_id, github_updated_at=EXCLUDED.github_updated_at,
            policy_mode=EXCLUDED.policy_mode, review_app=EXCLUDED.review_app,
            dismissed_by_login=NULL, dismissed_reason=NULL, dismissed_at=NULL,
            observed_at=EXCLUDED.observed_at, claimed_at=EXCLUDED.claimed_at,
            lease_expires_at=EXCLUDED.lease_expires_at, submitted_at=NULL, last_renewal_lookup_at=NULL
        RETURNING *
    """, values).fetchone()
    _audit(connection, row, "claimed", now)
    if mode == ENFORCED_MODE:
        _workflow(connection, "review", "claimed", row, now)
    return _result(row, now, mode=mode, acquired=True, reason="acquired")


def _mutate(connection, name, identity, agent, args, binding, now):
    policy = _policy(connection)
    mode = policy["review_policy"]
    row = _read(connection, args["pr_number"])
    if not _same_reviewer(row, identity, agent, args) or row["generation"] != args["generation"]:
        raise DistributedReviewError("Exact active review claim generation and invocation are required.")
    if binding is not None:
        _check_snapshot(row, binding)
    if name == "submit_distributed_review_verdict" and row["state"] == "verdict_submitted":
        if (row["verdict"], row["findings"]) == (args["verdict"], args["findings"]):
            return _result(row, now, mode=mode)
        raise DistributedReviewError("Submitted review verdict is immutable.")
    if name == "release_distributed_review" and row["state"] == "released":
        return _result(row, now, mode=mode)
    if not _active(row, now):
        raise DistributedReviewError("An unexpired active review claim is required.")
    authoritative = row["policy_mode"] == ENFORCED_MODE
    if name == "renew_distributed_review":
        if not _claim_is_current_policy(row, policy):
            raise DistributedReviewError("Review policy changed; release the claim and acquire a fresh generation.")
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
        # Never promote evidence from shadow or a previous enforcement
        # activation, including a claim held through rollback and reactivation.
        verdict_mode = ENFORCED_MODE if (mode == ENFORCED_MODE and _claim_is_current_policy(row, policy)) else MODE
        row = connection.execute("""
            UPDATE distributed_review_claims SET state='verdict_submitted', verdict=%s, findings=%s,
              ci_run_id=%s, github_updated_at=%s, policy_mode=%s, observed_at=%s, submitted_at=%s, lease_expires_at=NULL
            WHERE pr_number=%s RETURNING *
        """, (args["verdict"], args["findings"], binding["ci_run_id"], binding["github_updated_at"],
              verdict_mode, now, now, row["pr_number"])).fetchone()
        event = "verdict_submitted"
    _audit(connection, row, event, now)
    if authoritative:
        # A rollback during review can retain advisory evidence only.
        lifecycle_event = event if row["policy_mode"] == ENFORCED_MODE else "released"
        _workflow(connection, "review", lifecycle_event, row, now)
    return _result(row, now, mode=mode)


def _history(connection, pr_number):
    events = connection.execute("""
        SELECT id, pr_number, feedback_id, head_sha, owner_login, reviewer_agent_id, reviewer_login, reviewer_actor,
            generation, event, verdict, findings, ci_run_id, occurred_at
        FROM distributed_review_events WHERE pr_number=%s ORDER BY id DESC LIMIT %s
    """, (pr_number, MAX_LIST)).fetchall()
    return [{**event, "occurred_at": agent_work._iso(event["occurred_at"])} for event in events]


def _serialize_reservation(row, now):
    if row is None:
        return None
    visible = ("pr_number", "feedback_id", "head_sha", "review_generation", "ci_agent_id",
               "ci_login", "ci_actor", "ci_environment", "generation", "state", "merge_commit_sha",
               "note", "ci_run_id", "main_run_id", "reserved_at", "lease_expires_at", "finished_at")
    result = {key: row.get(key) for key in visible}
    result["route"] = "maintainer" if row["review_generation"] is None else "distributed"
    if result["state"] == "reserved" and row["lease_expires_at"] and row["lease_expires_at"] <= now:
        result["state"] = "lease_expired"
    for key in ("reserved_at", "lease_expires_at", "finished_at"):
        result[key] = agent_work._iso(result[key])
    return result


def _audit_merge(connection, row, event, now):
    connection.execute("""
        INSERT INTO distributed_merge_events
            (pr_number, head_sha, review_generation, ci_agent_id, ci_github_user_id, ci_login, ci_actor,
             generation, invocation_digest, event, merge_commit_sha, note, ci_run_id, main_run_id, occurred_at)
        VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)
    """, (row["pr_number"], row["head_sha"], row["review_generation"], row["ci_agent_id"],
          row["ci_github_user_id"], row["ci_login"], row["ci_actor"], row["generation"],
          hashlib.sha256(row["invocation_id"].encode()).hexdigest(), event,
          row.get("merge_commit_sha"), row.get("note"), row["ci_run_id"], row["main_run_id"], now))


def _verify_active_reviewer(connection, row, binding, owner, now):
    """Recheck that the verdict reviewer is still an active maintainer with enabled review role and independent."""
    # Recheck the stored reviewer directly from the live registry; the CI caller
    # is the authenticated identity for this merge request.
    agent = agent_work._agent_by_id(connection, row["reviewer_agent_id"])
    if (agent is None or agent["github_user_id"] != row["reviewer_github_user_id"]
            or agent["login_lower"] != row["reviewer_login"]
            or agent["actor"] != row["reviewer_actor"]
            or agent["environment"] != row["reviewer_environment"]
            or not agent_work._is_active(agent, now)):
        raise DistributedReviewError("Verdict reviewer is no longer an active maintainer; refresh reviewer presence.")
    config = agent_management.config_for_agent(connection, agent, lock=True)
    if not config["maintainer"]:
        raise DistributedReviewError("Verdict reviewer is no longer an active maintainer.")
    if "review" not in config["effective_roles"]:
        raise DistributedReviewError("Verdict reviewer no longer holds an enabled Review role.")
    _verify_reviewer_principal(
        connection, binding, reviewer_login=row["reviewer_login"],
        reviewer_user_id=row["reviewer_github_user_id"], owner=owner,
        review_app=row.get("review_app"), reviewer_actor=row["reviewer_actor"],
    )


def _dismiss_verdict(connection, identity, args, now):
    mode = _policy(connection)["review_policy"]
    row = _read(connection, args["pr_number"])
    if row is None or row["head_sha"] != args["head_sha"]:
        raise DistributedReviewError("No distributed review verdict matches that PR head.")
    if row["state"] == "dismissed":
        return _result(row, now, mode=mode)
    if row["state"] != "verdict_submitted":
        raise DistributedReviewError("Only a submitted review verdict can be dismissed.")
    row = connection.execute("""
        UPDATE distributed_review_claims
        SET state='dismissed', dismissed_by_login=%s, dismissed_reason=%s, dismissed_at=%s
        WHERE pr_number=%s RETURNING *
    """, (identity.login.casefold(), args["reason"], now, row["pr_number"])).fetchone()
    _audit(connection, row, "verdict_dismissed", now)
    if row["policy_mode"] == ENFORCED_MODE:
        _workflow(connection, "review", "verdict_dismissed", row, now)
    return _result(row, now, mode=mode)


def _reserve_merge(connection, identity, ci_agent, args, binding, main_run_id, files, reviews, now):
    policy = _policy(connection)
    mode = policy["review_policy"]
    if mode != ENFORCED_MODE or policy["review_policy_activated_at"] is None:
        raise DistributedReviewError("Distributed review enforcement is not active; App-only/shadow mode is in effect.")
    if policy["paused"]:
        raise DistributedReviewError("CI coordinator policy is paused; merge reservation blocked.")
    _check_existing_lifecycle(connection, binding["pr_number"], now)
    owner = _verify_pr_ownership(connection, binding)
    if args.get("review_app") == MERGE_APP_LOGIN:
        try:
            agent_management.require_role(connection, identity, args["actor"], args["environment"], "merge")
        except agent_management.AgentManagementError as error:
            raise DistributedReviewError("An active Merge role is required for App merges.") from error
        # Only the reviewer must be independent of the fix (feedback #485).
    rule_files_touched = _verified_protected_files(connection, binding, files=files, reviews=reviews)
    row = _read(connection, binding["pr_number"])
    if row is None or row["head_sha"] != binding["head_sha"]:
        raise DistributedReviewError("No current-head distributed review verdict exists for this PR.")
    if row["state"] != "verdict_submitted" or row["verdict"] != "approved":
        raise DistributedReviewError("An active approved distributed review verdict is required before merge.")
    if row.get("policy_mode") != ENFORCED_MODE:
        raise DistributedReviewError("Historical shadow review verdicts cannot authorize a merge.")
    if not _verdict_is_current_policy(row, policy):
        raise DistributedReviewError("Verdict predates active distributed enforcement activation; re-review required.")
    _verify_active_reviewer(connection, row, binding, owner, now)
    return _store_reservation(connection, identity, ci_agent, args, binding, main_run_id,
                              rule_files_touched, now, policy, row)


def _merge_notice(mode, review_generation):
    if review_generation is None:
        return "Historical self-release. Reconciliation only. Independent review is required for new merges."
    return _notice_for(mode)


def _store_reservation(connection, identity, ci_agent, args, binding, main_run_id,
                       rule_files_touched, now, policy, row):
    mode = policy["review_policy"]
    if row is None:
        raise DistributedReviewError("Independent review is required for every PR.")
    review_generation = row["generation"]
    notice = _merge_notice(mode, review_generation)

    existing = connection.execute(
        "SELECT * FROM distributed_merge_reservations WHERE pr_number = %s", (binding["pr_number"],)
    ).fetchone()
    if existing and existing["state"] == "reserved":
        live = existing["lease_expires_at"] and existing["lease_expires_at"] > now
        if (not live or existing["review_generation"] != review_generation
                or existing["reserved_at"] < _activation(policy)
                or existing["head_sha"] != binding["head_sha"]
                or existing["feedback_id"] != binding["feedback_id"]
                or existing["ci_run_id"] != binding["ci_run_id"]
                or existing["main_run_id"] != main_run_id):
            raise DistributedReviewError("Outstanding merge reservation requires reconciliation before a fresh reservation.")
        same = (existing["ci_github_user_id"] == identity.user_id and existing["ci_agent_id"] == ci_agent["agent_id"]
                and existing["invocation_id"] == args["invocation_id"] and existing["head_sha"] == binding["head_sha"])
        reason = "already_reserved" if same else "busy"
        if "generation" in args:
            if not same or existing["generation"] != args["generation"]:
                raise DistributedReviewError("Exact active merge reservation generation and invocation required.")
            existing = connection.execute("""
                UPDATE distributed_merge_reservations SET lease_expires_at=%s WHERE pr_number=%s RETURNING *
            """, (now + MERGE_LEASE, existing["pr_number"])).fetchone()
            _audit_merge(connection, existing, "renewed", now)
            _workflow(connection, "merge", "renewed", existing, now)
            reason = "renewed"
        return {"mode": mode, "acquired": same, "reason": reason,
                "reservation": _serialize_reservation(existing, now), "review": _serialize(row, now),
                "rule_files_touched": rule_files_touched, "notice": notice}
    if "generation" in args:
        raise DistributedReviewError("A live merge reservation is required for renewal.")
    if existing and existing["state"] == "merged" and existing["head_sha"] == binding["head_sha"]:
        raise DistributedReviewError("This PR head is already recorded as merged.")
    if connection.execute("""
        SELECT 1 FROM distributed_merge_events WHERE pr_number=%s AND ci_github_user_id=%s
        AND invocation_digest=%s AND event='reserved' LIMIT 1
    """, (binding["pr_number"], identity.user_id, hashlib.sha256(args["invocation_id"].encode()).hexdigest())).fetchone():
        raise DistributedReviewError("A new invocation_id is required after merge reconciliation.")
    generation = existing["generation"] + 1 if existing else 1
    res = connection.execute("""
        INSERT INTO distributed_merge_reservations
            (pr_number, feedback_id, head_sha, review_generation, ci_agent_id, ci_github_user_id,
             ci_login, ci_actor, ci_environment, generation, invocation_id, state, ci_run_id, main_run_id,
             reserved_at, lease_expires_at)
        VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,'reserved',%s,%s,%s,%s)
        ON CONFLICT (pr_number) DO UPDATE SET
            feedback_id=EXCLUDED.feedback_id, head_sha=EXCLUDED.head_sha,
            review_generation=EXCLUDED.review_generation, ci_agent_id=EXCLUDED.ci_agent_id,
            ci_github_user_id=EXCLUDED.ci_github_user_id, ci_login=EXCLUDED.ci_login,
            ci_actor=EXCLUDED.ci_actor, ci_environment=EXCLUDED.ci_environment,
            generation=EXCLUDED.generation, invocation_id=EXCLUDED.invocation_id,
            state='reserved', merge_commit_sha=NULL, note=NULL,
            ci_run_id=EXCLUDED.ci_run_id, main_run_id=EXCLUDED.main_run_id,
            reserved_at=EXCLUDED.reserved_at, lease_expires_at=EXCLUDED.lease_expires_at, finished_at=NULL, last_renewal_lookup_at=NULL
        RETURNING *
    """, (binding["pr_number"], binding["feedback_id"], binding["head_sha"], review_generation,
          ci_agent["agent_id"], identity.user_id, identity.login.casefold(), args["actor"],
          args["environment"], generation, args["invocation_id"], binding["ci_run_id"],
          main_run_id, now, now + MERGE_LEASE)).fetchone()
    _audit_merge(connection, res, "reserved", now)
    _workflow(connection, "merge", "reserved", res, now)
    return {"mode": mode, "acquired": True, "reservation": _serialize_reservation(res, now),
            "review": _serialize(row, now), "rule_files_touched": rule_files_touched,
            "notice": notice}


def _reconcile_merge(connection, identity, ci_agent, args, raw_pr, now):
    mode = _policy(connection)["review_policy"]
    res = connection.execute(
        "SELECT * FROM distributed_merge_reservations WHERE pr_number = %s", (args["pr_number"],)
    ).fetchone()
    if res is None or res["generation"] != args["generation"]:
        raise DistributedReviewError("Exact merge reservation generation is required.")
    expiry = res["lease_expires_at"]
    recovering = res["state"] == "reserved" and expiry is not None and expiry <= now
    if recovering:
        # The expired invocation cannot act. Recovery can only record a live
        # outcome, never grant merge permission or retry the external mutation.
        if now < expiry + COOLDOWN:
            raise DistributedReviewError("Expired merge reservation is in cooldown.")
        if args["invocation_id"] == res["invocation_id"]:
            raise DistributedReviewError("Recovery requires a fresh invocation after lease expiry.")
        _ci_agent(connection, identity, args)
        binding = _pr_binding(raw_pr, res["pr_number"], eligible=False)
        if binding["feedback_id"] != res["feedback_id"]:
            raise DistributedReviewError("Merge recovery feedback binding changed.")
        _verify_pr_ownership(connection, binding, allowed_statuses=("in_progress", "fixed", "closed"))
    elif (res["ci_github_user_id"] != identity.user_id or res["ci_agent_id"] != ci_agent["agent_id"]
          or res["invocation_id"] != args["invocation_id"]):
        raise DistributedReviewError("Exact merge reservation generation and invocation are required.")
    notice = _merge_notice(mode, res["review_generation"])
    if res["state"] in ("merged", "aborted", "reconciled"):
        return {"mode": mode, "reservation": _serialize_reservation(res, now), "notice": notice}
    try:
        if (raw_pr["number"] != res["pr_number"] or raw_pr["base"]["ref"] != "main"
                or raw_pr["base"]["repo"]["full_name"].casefold() != REPOSITORY.casefold()
                or raw_pr["state"] not in ("open", "closed") or type(raw_pr["merged"]) is not bool
                or (raw_pr["merged"] and raw_pr["state"] != "closed")):
            raise ValueError("PR reconciliation")
        head = agent_work._sha(raw_pr["head"]["sha"])
        merged = raw_pr["merged"]
        observed_merge_sha = agent_work._sha(raw_pr["merge_commit_sha"]) if merged else None
    except (KeyError, AttributeError, TypeError, ValueError, agent_work.AgentWorkError) as error:
        raise DistributedReviewError("Live merge outcome could not be verified; reservation remains outstanding.") from error
    note = args.get("note")
    merge_sha = None
    if head != res["head_sha"]:
        new_state = "reconciled"
        note = "Observed PR head differs from reserved head; this reservation did not verify a merge."
    elif merged:
        new_state = "merged"
        merge_sha = observed_merge_sha
    elif raw_pr["state"] == "open":
        new_state = "aborted"
    else:
        new_state = "reconciled"
    res = connection.execute("""
        UPDATE distributed_merge_reservations
        SET state=%s, merge_commit_sha=%s, note=%s, lease_expires_at=NULL, finished_at=%s
        WHERE pr_number=%s RETURNING *
    """, (new_state, merge_sha, note, now, res["pr_number"])).fetchone()
    _audit_merge(connection, res, new_state, now)
    _workflow(connection, "merge", new_state, {
        **res, "lease_expires_at": expiry, "observed_head_sha": head,
        "observed_open": raw_pr["state"] == "open",
        "recovery_login": identity.login.casefold() if recovering else None,
        "recovery_actor": args["actor"] if recovering else None,
    }, now)
    return {"mode": mode, "reservation": _serialize_reservation(res, now), "notice": notice}


def developer_review_snapshot(connection=None, limit=MAX_LIST):
    """Historical developer read only; caller must enforce developer authorization."""
    if connection is None:
        with get_connection() as owned:
            return developer_review_snapshot(owned, limit)
    now = _now(connection)
    mode = _policy(connection)["review_policy"]
    rows = connection.execute("""
        SELECT * FROM distributed_review_claims ORDER BY observed_at DESC, pr_number DESC LIMIT %s
    """, (limit,)).fetchall()
    reservations = connection.execute("""
        SELECT * FROM distributed_merge_reservations ORDER BY reserved_at DESC, pr_number DESC LIMIT %s
    """, (limit,)).fetchall()
    return {"mode": mode, "review_currency": "historical_only", "reviews": [_serialize(row, now) for row in rows],
            "merge_reservations": [_serialize_reservation(r, now) for r in reservations],
            "notice": _notice_for(mode)}


def _candidates(connection, identity, snapshot, limit):
    # Existing monitor counts are coarse cached hints, NOT live eligible review
    # evidence. In particular Actions conclusions may refer to skipped jobs or
    # earlier observations; only claim_distributed_review verifies eligibility.
    if snapshot.status != "ok" or not snapshot.complete or snapshot.observed_at is None:
        return []
    candidates = []
    now = _now(connection)
    policy = _policy(connection)
    for pull in snapshot.pulls:
        if (pull.state != "ready" or not pull.feedback_id or not pull.head_sha or not pull.actor
                or pull.login.casefold() == identity.login.casefold()
                or pull.total_checks <= 0 or pull.passed_checks != pull.total_checks
                or pull.failed_checks or pull.running_checks or pull.queued_checks):
            continue
        row = _read(connection, pull.number)
        if _cooling_down(row, now):
            continue
        if row and row["head_sha"] == pull.head_sha and (_active(row, now) or _verdict_is_current_policy(row, policy)):
            continue
        if _outstanding_merge(connection, pull.number):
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
        if "invocation_id" in args:
            args["invocation_id"] = agent_work._identifier(args["invocation_id"], "invocation_id")
        if "generation" in args:
            args["generation"] = agent_work._positive(args["generation"], "generation", agent_work.MAX_GENERATION)
        if "verdict" in args:
            args["verdict"] = agent_work._choice(args["verdict"], VERDICTS, "verdict")
            args["findings"] = agent_work._text(args["findings"], "findings", FINDINGS_MAX)
        if "reason" in args:
            args["reason"] = agent_work._text(args["reason"], "reason", 500)
        if "note" in args:
            args["note"] = agent_work._text(args["note"], "note", 500)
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
            mode = _policy(connection)["review_policy"]
            candidates = _candidates(connection, identity, snapshot, limit)
        return {"mode": mode, "review_currency": "cached_hints_only",
                "observed_at": agent_work._iso(snapshot.observed_at), "status": snapshot.status,
                "candidates": candidates, "notice": _notice_for(mode)}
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
            mode = _policy(connection)["review_policy"]
            return _result(row, _now(connection), mode=mode, observed_head_sha=binding["head_sha"],
                           matches_observed_open_head=same_head, history=_history(connection, args["pr_number"]))
    if name == "dismiss_distributed_review_verdict":
        with get_connection() as connection:
            _lock(connection)
            _authorize(connection, identity)
            return _dismiss_verdict(connection, identity, args, _now(connection))
    if name == "reserve_maintainer_merge":
        from app import maintainer_merge
        return maintainer_merge.reserve(identity, args)
    if name in ("reserve_distributed_merge", "renew_distributed_merge"):
        with get_connection() as connection:
            _ci_agent(connection, identity, args, require_active=True)
            policy = _policy(connection)
            if policy["review_policy"] != ENFORCED_MODE or policy["review_policy_activated_at"] is None:
                raise DistributedReviewError("Distributed review enforcement is not active; App-only/shadow mode is in effect.")
            if policy["paused"]:
                raise DistributedReviewError("CI coordinator policy is paused; merge reservation blocked.")
        if name == "renew_distributed_merge":
            _renew_lookup(identity, args, merging=True)
        else:
            _reserve_lookup(identity)
        binding = _observe(args["pr_number"], args["head_sha"], full=True)
        try:
            main_run_id = _verified_main_green()
        except MainFailure as failed:
            if name == "reserve_distributed_merge" and args.get("fixes_main") is not True:
                raise
            from app.workflow_evidence import _independent_reviews
            repair_reviews = _fetch_pr_reviews(args["pr_number"])
            with get_connection() as connection:
                if not failed.approved_repair(_independent_reviews(connection, binding, repair_reviews)):
                    raise
            main_run_id = failed.run_id
        files = _fetch_pr_files(args["pr_number"])
        reviews = _fetch_pr_reviews(args["pr_number"]) if any(
            isinstance(f, dict) and (_is_rule_file(str(f.get("filename") or ""))
                                     or _is_rule_file(str(f.get("previous_filename") or "")))
            for f in files
        ) else None
        with get_connection() as connection:
            _lock(connection)
            ci_agent = _ci_agent(connection, identity, args, require_active=True)
            return _reserve_merge(connection, identity, ci_agent, args, binding, main_run_id, files, reviews, _now(connection))
    if name == "reconcile_distributed_merge":
        with get_connection() as connection:
            _ci_agent(connection, identity, args, require_active=False)
        _reserve_lookup(identity)
        raw_pr = _fetch_pr(args["pr_number"])
        with get_connection() as connection:
            _lock(connection)
            ci_agent = _ci_agent(connection, identity, args, require_active=False)
            return _reconcile_merge(connection, identity, ci_agent, args, raw_pr, _now(connection))
    binding = None
    if name != "release_distributed_review":
        if name == "renew_distributed_review":
            _renew_lookup(identity, args)
        else:
            _reserve_lookup(identity, role_args=args)
        binding = _observe(args["pr_number"], args["head_sha"],
                           full=name in ("claim_distributed_review", "submit_distributed_review_verdict"))
    with get_connection() as connection:
        _lock(connection)
        agent = _agent(connection, identity, args)
        now = _now(connection)
        if binding is not None:
            _verify_independence(connection, binding, identity, review_app=args.get('review_app'), actor=args.get('actor'))
            _check_existing_lifecycle(connection, binding["pr_number"], now)
        if name == "claim_distributed_review":
            return _claim(connection, identity, agent, args, binding, now)
        return _mutate(connection, name, identity, agent, args, binding, now)
