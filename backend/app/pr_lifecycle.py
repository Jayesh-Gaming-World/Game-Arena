"""Cooperative PR lifecycle claims, backed by PostgreSQL, not process locks.

PR lifecycle jobs share one transactional lock. The worker still
verifies GitHub state and performs external mutations using its own connector.
An action marker survives lease expiry. After a bounded grace period, a new
generation can reconcile that exact action and may consume one retry only
after checking that the external mutation definitely did not apply.
"""
from datetime import datetime, timedelta, timezone
import re

from app.contributors import is_mcp_owner
from app.db import get_connection
from tools.feedback import normalize_actor_slug

REPOSITORY = "Jayesh-Gaming-World/Game-Arena"
CLOUD_DELAY_SECONDS = 300
READY = "address_ci_failures"
PUSH_REPAIR = "push_delegated_head"
# Deprecated alias kept so bots holding or requesting the old stage-4 name keep working.
LEGACY_READY = "ready_for_review"
JOB_TYPE_ALIASES = {LEGACY_READY: READY}
POST_MERGE = "post_merge_verification"
REVIEW = "pr_review"
DRAFT = "draft_build"
MERGE = "pr_merge"
JOB_TYPES = (READY, POST_MERGE, REVIEW, DRAFT, MERGE)
INPUT_JOB_TYPES = (*JOB_TYPES, LEGACY_READY)
LEASE_SECONDS = dict.fromkeys(INPUT_JOB_TYPES, 300)
ACTION_GRACE_SECONDS = dict(LEASE_SECONDS)
# pr_review records the maintainer review that happens between marking a PR
# ready and merging it. It locks no external action; its outcome is recorded
# by complete_pr_job. Each completed changes_requested round leaves the job
# re-claimable, and the next claim starts the next round (generation + 1).
REVIEW_OUTCOMES = ("changes_requested", "approved", "approved_merged")
REVIEW_URL_MAX = 500
_REVIEW_URL = re.compile(
    r"https://github\.com/Jayesh-Gaming-World/Game-Arena/pull/([1-9][0-9]{0,9})"
    r"(?:/(?:files|commits|checks))?"
    r"(?:\?[A-Za-z0-9_=&%.-]{0,200})?"
    r"(?:#[A-Za-z0-9_:.-]{1,120})?"
)
WORKER_IDS = ("local-primary", "cloud-standby")
ACTIONS = {
    DRAFT: ("mark_ready",),
    MERGE: ("merge",),
    "address_ci_failures": ("convert_to_draft", "mark_ready", PUSH_REPAIR),
    "post_merge_verification": ("mark_fixed", "sync_fork", "close_feedback"),
    "pr_review": (),
}
CHECKPOINT_MAX = 1000
# Serialize only the very short coordination transactions (never external work).
# This also makes cross-PR fork sync reservations atomic and deadlock-free.
LOCK_NAMESPACE = 195
LOCK_KEY = 1


class LifecycleError(Exception):
    """A sanitized validation or coordination error."""


def init_pr_lifecycle() -> None:
    with get_connection() as connection:
        connection.execute("""
            CREATE TABLE IF NOT EXISTS pr_lifecycle_jobs (
                pr_number INTEGER NOT NULL CHECK (pr_number > 0),
                job_type TEXT NOT NULL CHECK (job_type IN ('address_ci_failures', 'ready_for_review', 'post_merge_verification', 'pr_review', 'draft_build', 'pr_merge')),
                feedback_id INTEGER NOT NULL CHECK (feedback_id > 0),
                owner_login TEXT NOT NULL,
                actor TEXT NOT NULL,
                head_sha TEXT NOT NULL,
                eligible_at TIMESTAMPTZ NOT NULL,
                generation BIGINT NOT NULL CHECK (generation > 0),
                worker_id TEXT CHECK (worker_id IN ('local-primary', 'cloud-standby')),
                invocation_id TEXT,
                lease_expires_at TIMESTAMPTZ,
                claimed_at TIMESTAMPTZ,
                last_renewed_at TIMESTAMPTZ,
                active_action TEXT CHECK (active_action IN ('mark_ready', 'mark_fixed', 'sync_fork', 'close_feedback')),
                action_started_at TIMESTAMPTZ,
                action_started_generation BIGINT,
                action_retry_granted BOOLEAN NOT NULL DEFAULT FALSE,
                checkpoint TEXT,
                last_verified_action TEXT CHECK (last_verified_action IN ('mark_ready', 'mark_fixed', 'sync_fork', 'close_feedback')),
                completed_at TIMESTAMPTZ,
                updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
                PRIMARY KEY (pr_number, job_type),
                CHECK ((worker_id IS NULL) = (invocation_id IS NULL)),
                CHECK ((worker_id IS NULL) = (lease_expires_at IS NULL)),
                CHECK ((active_action IS NULL) = (action_started_at IS NULL)),
                CHECK (active_action IS NULL OR worker_id IS NOT NULL),
                CHECK (completed_at IS NULL OR worker_id IS NULL)
            )
        """)
        # Additive, idempotent migration for an existing coordination table.
        connection.execute("ALTER TABLE pr_lifecycle_jobs ADD COLUMN IF NOT EXISTS action_started_generation BIGINT")
        connection.execute("ALTER TABLE pr_lifecycle_jobs ADD COLUMN IF NOT EXISTS action_retry_granted BOOLEAN NOT NULL DEFAULT FALSE")
        connection.execute("ALTER TABLE pr_lifecycle_jobs ADD COLUMN IF NOT EXISTS action_retry_generation BIGINT")
        connection.execute("""
            UPDATE pr_lifecycle_jobs SET action_retry_generation = generation
            WHERE active_action IS NOT NULL AND action_retry_granted AND action_retry_generation IS NULL
        """)
        # Older checkpoints may contain a proof that has already been discarded.
        # Keep them for owner reconciliation but withhold them from the monitor.
        connection.execute("ALTER TABLE pr_lifecycle_jobs ADD COLUMN IF NOT EXISTS checkpoint_redacted BOOLEAN NOT NULL DEFAULT FALSE")
        # Do not infer the start of a pre-existing lease from updated_at: action
        # reservations, retries and checkpoint writes also modify that timestamp.
        connection.execute("ALTER TABLE pr_lifecycle_jobs ADD COLUMN IF NOT EXISTS claimed_at TIMESTAMPTZ")
        connection.execute("ALTER TABLE pr_lifecycle_jobs ADD COLUMN IF NOT EXISTS last_renewed_at TIMESTAMPTZ")
        connection.execute("""
            UPDATE pr_lifecycle_jobs SET action_started_generation = generation
            WHERE active_action IS NOT NULL AND action_started_generation IS NULL
        """)
        # A database constraint backs up the transactional fork reservation.
        connection.execute("""
            CREATE UNIQUE INDEX IF NOT EXISTS pr_lifecycle_one_fork_sync
            ON pr_lifecycle_jobs (owner_login) WHERE active_action = 'sync_fork'
        """)
        connection.execute("""
            CREATE INDEX IF NOT EXISTS pr_lifecycle_owner_jobs
            ON pr_lifecycle_jobs (owner_login, actor, updated_at DESC)
        """)
        connection.execute("""
            CREATE INDEX IF NOT EXISTS pr_lifecycle_feedback_jobs
            ON pr_lifecycle_jobs (feedback_id)
        """)
        # Job type migration: widen the job_type check on tables created before
        # pr_review or address_ci_failures existed. Idempotent.
        connection.execute("""
            DO $$
            DECLARE existing RECORD;
            BEGIN
                FOR existing IN
                    SELECT conname, pg_get_constraintdef(oid) AS definition
                    FROM pg_constraint
                    WHERE conrelid = 'pr_lifecycle_jobs'::regclass AND contype = 'c'
                      AND pg_get_constraintdef(oid) LIKE '%job_type%'
                      AND (pg_get_constraintdef(oid) NOT LIKE '%pr_merge%'
                           OR pg_get_constraintdef(oid) NOT LIKE '%pr_review%'
                           OR pg_get_constraintdef(oid) NOT LIKE '%address_ci_failures%')
                LOOP
                    EXECUTE format('ALTER TABLE pr_lifecycle_jobs DROP CONSTRAINT %I', existing.conname);
                END LOOP;
                IF NOT EXISTS (
                    SELECT 1 FROM pg_constraint
                    WHERE conrelid = 'pr_lifecycle_jobs'::regclass AND contype = 'c'
                      AND pg_get_constraintdef(oid) LIKE '%job_type%'
                      AND pg_get_constraintdef(oid) LIKE '%address_ci_failures%'
                ) THEN
                    ALTER TABLE pr_lifecycle_jobs ADD CONSTRAINT pr_lifecycle_jobs_job_type_check
                        CHECK (job_type IN ('address_ci_failures', 'ready_for_review', 'post_merge_verification', 'pr_review', 'draft_build', 'pr_merge'));
                END IF;
            END $$;
        """)
        # Repair and validation executors retain the original owner fields.
        connection.execute("ALTER TABLE pr_lifecycle_jobs ADD COLUMN IF NOT EXISTS executor_login TEXT")
        connection.execute("ALTER TABLE pr_lifecycle_jobs ADD COLUMN IF NOT EXISTS executor_actor TEXT")
        connection.execute("ALTER TABLE pr_lifecycle_jobs ADD COLUMN IF NOT EXISTS executor_github_user_id TEXT")
        connection.execute("ALTER TABLE pr_lifecycle_jobs ADD COLUMN IF NOT EXISTS candidate_head_sha TEXT")
        connection.execute("""
            UPDATE pr_lifecycle_jobs SET executor_login = NULL, executor_actor = NULL, executor_github_user_id = NULL
            WHERE worker_id IS NULL AND executor_login IS NOT NULL
        """)
        connection.execute("""
            DO $$
            DECLARE existing RECORD;
            BEGIN
                FOR existing IN SELECT conname FROM pg_constraint
                    WHERE conrelid = 'pr_lifecycle_jobs'::regclass AND contype = 'c'
                      AND (conname = 'pr_lifecycle_jobs_active_action_check'
                           OR conname = 'pr_lifecycle_jobs_last_verified_action_check')
                      AND pg_get_constraintdef(oid) NOT LIKE '%''convert_to_draft''%'
                LOOP
                    EXECUTE format('ALTER TABLE pr_lifecycle_jobs DROP CONSTRAINT %I', existing.conname);
                END LOOP;
                IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'pr_lifecycle_jobs'::regclass
                    AND conname = 'pr_lifecycle_jobs_active_action_check') THEN
                    ALTER TABLE pr_lifecycle_jobs ADD CONSTRAINT pr_lifecycle_jobs_active_action_check
                        CHECK (active_action IN ('mark_ready','mark_fixed','sync_fork','close_feedback','push_delegated_head','merge','convert_to_draft'));
                END IF;
                IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'pr_lifecycle_jobs'::regclass
                    AND conname = 'pr_lifecycle_jobs_last_verified_action_check') THEN
                    ALTER TABLE pr_lifecycle_jobs ADD CONSTRAINT pr_lifecycle_jobs_last_verified_action_check
                        CHECK (last_verified_action IN ('mark_ready','mark_fixed','sync_fork','close_feedback','push_delegated_head','merge','convert_to_draft'));
                END IF;
            END $$;
        """)
        connection.execute("""
            CREATE TABLE IF NOT EXISTS pr_repair_delegations (
                pr_number INTEGER PRIMARY KEY CHECK (pr_number > 0),
                feedback_id INTEGER NOT NULL CHECK (feedback_id > 0),
                owner_login TEXT NOT NULL,
                owner_actor TEXT NOT NULL,
                enabled BOOLEAN NOT NULL DEFAULT FALSE,
                changed_by TEXT NOT NULL,
                updated_at TIMESTAMPTZ NOT NULL
            )
        """)
        # Append each actual toggle transition in the same transaction as state.
        connection.execute("""
            CREATE TABLE IF NOT EXISTS pr_repair_delegation_audit (
                id BIGSERIAL PRIMARY KEY,
                pr_number INTEGER NOT NULL CHECK (pr_number > 0),
                feedback_id INTEGER NOT NULL CHECK (feedback_id > 0),
                owner_login TEXT NOT NULL,
                owner_actor TEXT NOT NULL,
                previous_enabled BOOLEAN NOT NULL,
                enabled BOOLEAN NOT NULL,
                changed_by TEXT NOT NULL,
                changed_at TIMESTAMPTZ NOT NULL,
                CHECK (previous_enabled <> enabled)
            )
        """)
        # Preserve each repair claim generation, even if it never pushes a commit.
        connection.execute("""
            CREATE TABLE IF NOT EXISTS pr_repair_claim_audit (
                id BIGSERIAL PRIMARY KEY,
                pr_number INTEGER NOT NULL CHECK (pr_number > 0),
                feedback_id INTEGER NOT NULL CHECK (feedback_id > 0),
                owner_login TEXT NOT NULL,
                owner_actor TEXT NOT NULL,
                executor_login TEXT NOT NULL,
                executor_actor TEXT NOT NULL,
                executor_github_user_id TEXT,
                head_sha TEXT NOT NULL,
                generation BIGINT NOT NULL CHECK (generation > 0),
                event TEXT NOT NULL CHECK (event IN ('acquired', 'reconciled', 'released', 'completed')),
                created_at TIMESTAMPTZ NOT NULL
            )
        """)
        connection.execute("""
            CREATE TABLE IF NOT EXISTS pr_repair_provenance (
                pr_number INTEGER NOT NULL,
                head_sha TEXT NOT NULL,
                prior_head_sha TEXT NOT NULL,
                generation BIGINT NOT NULL,
                owner_login TEXT NOT NULL,
                owner_actor TEXT NOT NULL,
                delegate_login TEXT NOT NULL,
                delegate_github_user_id TEXT NOT NULL,
                verified BOOLEAN NOT NULL DEFAULT FALSE,
                PRIMARY KEY (pr_number, head_sha)
            )
        """)
        # Preserve a cancelled candidate as a tombstone; it must never grant
        # provenance or be reused after its reservation is fenced.
        connection.execute("ALTER TABLE pr_repair_provenance ADD COLUMN IF NOT EXISTS cancelled_at TIMESTAMPTZ")
        # Rename stored stage-4 rows to address_ci_failures. The deprecated
        # ready_for_review value stays allowed by the check so an older server
        # instance writing during a rolling deploy cannot fail; such rows are
        # folded into the canonical row on the next access (see _normalize_legacy_rows).
        connection.execute("""
            UPDATE pr_lifecycle_jobs AS legacy SET job_type = 'address_ci_failures'
            WHERE legacy.job_type = 'ready_for_review'
              AND NOT EXISTS (
                  SELECT 1 FROM pr_lifecycle_jobs AS canonical
                  WHERE canonical.pr_number = legacy.pr_number AND canonical.job_type = 'address_ci_failures'
              )
        """)
        connection.execute("ALTER TABLE pr_lifecycle_jobs ADD COLUMN IF NOT EXISTS review_outcome TEXT")
        connection.execute("ALTER TABLE pr_lifecycle_jobs ADD COLUMN IF NOT EXISTS review_url TEXT")
        connection.execute(
            "ALTER TABLE pr_lifecycle_jobs ADD COLUMN IF NOT EXISTS review_send_backs INTEGER NOT NULL DEFAULT 0"
        )
        connection.execute("""
            DO $$
            BEGIN
                IF EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='pr_lifecycle_jobs'::regclass
                           AND conname='pr_lifecycle_jobs_review_outcome_check'
                           AND pg_get_constraintdef(oid) NOT LIKE '%''approved''%') THEN
                    ALTER TABLE pr_lifecycle_jobs DROP CONSTRAINT pr_lifecycle_jobs_review_outcome_check;
                END IF;
                IF NOT EXISTS (
                    SELECT 1 FROM pg_constraint
                    WHERE conrelid = 'pr_lifecycle_jobs'::regclass
                      AND conname = 'pr_lifecycle_jobs_review_outcome_check'
                ) THEN
                    ALTER TABLE pr_lifecycle_jobs ADD CONSTRAINT pr_lifecycle_jobs_review_outcome_check
                        CHECK (review_outcome IS NULL OR review_outcome IN ('changes_requested', 'approved_merged', 'approved'));
                END IF;
            END $$;
        """)

        from app import pr_workflow
        pr_workflow.initialize(connection)


def _field(kind: str, **kwargs) -> dict:
    return {"type": kind, **kwargs}


ACTOR = _field("string", minLength=1, maxLength=80, description="Lifecycle-Owner actor slug, or authenticated delegated repair executor actor.")
PR_NUMBER = _field("integer", minimum=1, maximum=2_147_483_647)
JOB_TYPE = _field("string", enum=list(INPUT_JOB_TYPES),
                  description="draft_build, pr_merge, address_ci_failures (stage 4 Fix: CI failures, merge conflicts and review "
                              "send-backs), pr_review or post_merge_verification. ready_for_review is a "
                              "deprecated alias for address_ci_failures.")
IDENTITY = {
    "actor": ACTOR,
    "pr_number": PR_NUMBER,
    "job_type": JOB_TYPE,
}
PROOF = {
    **IDENTITY,
    "worker_id": _field("string", enum=list(WORKER_IDS)),
    "invocation_id": _field("string", minLength=1, maxLength=128),
    "generation": _field("integer", minimum=1, maximum=9_223_372_036_854_775_807),
    "head_sha": _field("string", pattern="^[0-9a-fA-F]{40}$",
                       description="Exact claimed head or immutable merge SHA."),
}
CHECKPOINT = _field("string", maxLength=CHECKPOINT_MAX, description="Non-secret recovery note.")
ACTION = _field("string", enum=["convert_to_draft", "mark_ready", "mark_fixed", "sync_fork", "close_feedback", PUSH_REPAIR, "merge"])


def _tool(name, title, description, properties, required, read_only=False):
    return dict(name=name, title=title, description=description, properties=properties,
                required=tuple(required), read_only=read_only)


PRE_PR = {"actor": ACTOR, "feedback_id": _field("integer", minimum=1, maximum=2_147_483_647),
          "invocation_id": PROOF["invocation_id"]}

TOOL_DEFINITIONS = [
    _tool("start_pre_pr_work", "Start assigned pre-PR work",
          "Only after explicit user direction, start or resume your assigned in-progress feedback. "
          "Never auto-pick open or stalled feedback. Use a fresh invocation_id and heartbeat every 60 seconds.",
          {**PRE_PR, "confirmed": _field("boolean", description="User explicitly assigned this work.")},
          (*PRE_PR, "confirmed")),
    _tool("renew_pre_pr_work", "Heartbeat for active pre-PR work",
          "Renew this working session every 60 seconds. Stop after PR linkage, expiry or a denied renewal.",
          {**PRE_PR, "generation": PROOF["generation"]}, (*PRE_PR, "generation")),

    _tool("list_pr_workflow", "Discover available work",
          "Find due stage jobs. Reconcile pending events and expired leases. Check live evidence before acting.",
          {"actor": ACTOR, "stage": _field("string", enum=["draft","change","review","merge","validation"]),
           "limit": _field("integer", minimum=1, maximum=200)}, ("actor", "stage")),
    _tool("list_dev_lifecycle_log", "Read PR work history",
          "Read a PR's attempt history, newest first. Pass before_id for older events.",
          {"actor": ACTOR, "pr_number": PR_NUMBER, "before_id": _field("integer", minimum=1)},
          ("actor","pr_number"), True),
    _tool("sync_pr_workflow", "Refresh one PR from GitHub",
          "Reconcile a PR after a GitHub event, a failed check or a missed handoff.",
          {"actor": ACTOR, "pr_number": PR_NUMBER}, ("actor","pr_number")),
    _tool("list_repair_delegations", "List enabled PR repair delegations",
          "List enabled maintainer-owned PR repair delegations. Active Owner writers only; "
          "verify each exact live GitHub head and eligibility before claiming.",
          {"actor": ACTOR}, ("actor",), True),
    _tool("list_pr_jobs", "List PR lifecycle jobs",
          "List your own coordination records for an actor. Never store secrets in checkpoints.",
          {"actor": ACTOR, "limit": _field("integer", minimum=1, maximum=200, default=50)},
          ("actor",), True),
    _tool("get_pr_job", "Get PR lifecycle job",
          "Read your own PR coordination record; it is not proof of GitHub state.",
          IDENTITY, IDENTITY, True),
    _tool("claim_pr_job", "Claim PR lifecycle job",
          "Atomically claim a verified eligible PR for 5 minutes. Renew every two minutes during work. "
          "address_ci_failures covers CI failures, merge conflicts and review send-backs; ready_for_review is its deprecated alias. "
          "pr_review is claimed by the reviewer when a review round starts; actor is the reviewer actor. "
          "For a blocked review inspect error_code and next_action in the text or structured result. "
          "AGENT_INACTIVE requires a heartbeat. Respect retry_at when present. "
          "Maintainers can claim due unclaimed post_merge_verification across fixers under their own actor. "
          "Dropped claims cool down for three minutes. After lease expiry and action grace, an "
          "unresolved action can be inherited only for reconciliation; do not blindly retry.",
          {**IDENTITY, "feedback_id": PR_NUMBER,
           "head_sha": _field("string", pattern="^[0-9a-fA-F]{40}$"),
           "worker_id": PROOF["worker_id"], "invocation_id": PROOF["invocation_id"],
           "eligible_at": _field("string", format="date-time",
                                 description="UTC eligibility time verified from GitHub, not a hint to bypass CI.")},
          (*IDENTITY, "feedback_id", "head_sha", "worker_id", "invocation_id", "eligible_at")),
    _tool("renew_pr_claim", "Renew PR claim",
          "Renew an unexpired claim for five minutes "
          "using the exact claim proof.",
          {**PROOF, "checkpoint": CHECKPOINT}, PROOF),
    _tool("release_pr_claim", "Release PR claim",
          "Release an unexpired claim with no unresolved action. Other workers can resume after reconciliation.",
          {**PROOF, "checkpoint": CHECKPOINT}, PROOF),
    _tool("complete_pr_job", "Complete PR job",
          "Complete a verified job that has no unresolved action. Post-merge completion requires closed feedback. "
          "A pr_review completion requires outcome changes_requested (the round is recorded as a send-back and "
          "the job can be claimed again for the next round) or approved. Use validation_failed for confirmed post-merge defects. Reviews may store review_url, the "
          "https://github.com/Jayesh-Gaming-World/Game-Arena/pull/<pr_number> review or comment URL.",
          {**PROOF, "checkpoint": CHECKPOINT,
           "outcome": _field("string", enum=["changes_requested", "approved", "validation_failed", "retry"],
                             description="Review verdict or validation failure/retry."),
           "review_url": _field("string", maxLength=REVIEW_URL_MAX,
                                description="pr_review only. Safe GitHub pull request review/comment URL for this PR.")},
          PROOF),
    _tool("begin_pr_action", "Lock PR action",
          "Reserve one external mutation before invoking the GitHub or Feedback connector. "
          "An unresolved action remains reserved through recovery. Fork sync is exclusive per login.",
          {**PROOF, "action": ACTION, "checkpoint": CHECKPOINT,
           "candidate_head_sha": _field("string", pattern="^[0-9a-fA-F]{40}$",
                                        description="Required only for push_delegated_head; exact new commit SHA.")},
          (*PROOF, "action")),
    _tool("finish_pr_action", "Record verified PR action outcome",
          "Clear only your exact in-flight action after independently verifying its outcome. "
          "Never clear an uncertain action; the original invocation may finish after expiry only until fenced by takeover.",
          {**PROOF, "action": ACTION, "checkpoint": CHECKPOINT,
           "verified": _field("boolean", const=True, description="True only after verified outcome.")},
          (*PROOF, "action", "verified")),
    _tool("retry_pr_action", "Grant one verified-not-applied recovery retry",
          "Only the acquired reconciliation generation may consume a single retry after independently "
          "verifying that the inherited action was not applied. The existing action remains locked; "
          "do not call begin_pr_action again. If the outcome is uncertain, stop.",
          {**PROOF, "action": ACTION, "checkpoint": CHECKPOINT,
           "verified_not_applied": _field("boolean", const=True,
                                          description="True only after conclusive external read-back.")},
          (*PROOF, "action", "verified_not_applied")),
    _tool("cancel_pr_action", "Cancel a verified-unapplied delegated push",
          "Only the current authenticated active maintainer reconciliation generation may cancel an inherited "
          "push_delegated_head reservation after trusted GitHub read-back confirms the exact unchanged prior "
          "head. The abandoned candidate cannot be reused; uncertain, applied, or changed heads remain locked.",
          {**PROOF, "action": _field("string", const=PUSH_REPAIR), "checkpoint": CHECKPOINT,
           "verified_not_applied": _field("boolean", const=True,
                                          description="True only after conclusive external read-back.")},
          (*PROOF, "action", "verified_not_applied")),
]
_DEFINITIONS = {item["name"]: item for item in TOOL_DEFINITIONS}


def _positive_int(value, field, maximum=2_147_483_647):
    if type(value) is not int or not 1 <= value <= maximum:
        raise LifecycleError(f"{field} must be a positive integer.")
    return value


def _choice(value, field, choices):
    if not isinstance(value, str) or value not in choices:
        raise LifecycleError(f"{field} must be one of: {', '.join(choices)}.")
    return value


def _actor(value):
    try:
        return normalize_actor_slug(value, "actor")
    except ValueError as error:
        raise LifecycleError(str(error)) from error


def _sha(value):
    if not isinstance(value, str) or not re.fullmatch(r"[0-9a-fA-F]{40}", value):
        raise LifecycleError("head_sha must be a 40-character Git commit SHA.")
    return value.lower()


def _invocation(value):
    if not isinstance(value, str) or not re.fullmatch(r"[A-Za-z0-9_.:-]{1,128}", value):
        raise LifecycleError("invocation_id must contain 1-128 identifier characters.")
    return value


def _eligible_at(value):
    if not isinstance(value, str) or len(value) > 40 or "T" not in value:
        raise LifecycleError("eligible_at must be an ISO-8601 UTC timestamp.")
    try:
        stamp = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError as error:
        raise LifecycleError("eligible_at must be an ISO-8601 UTC timestamp.") from error
    if stamp.utcoffset() != timedelta(0):
        raise LifecycleError("eligible_at must be an ISO-8601 UTC timestamp.")
    return stamp.astimezone(timezone.utc)


def _checkpoint(args):
    if "checkpoint" not in args:
        return None
    value = args["checkpoint"]
    if not isinstance(value, str) or len(value) > CHECKPOINT_MAX or "\x00" in value:
        raise LifecycleError(f"checkpoint must be a string up to {CHECKPOINT_MAX} characters.")
    return value


def _serialize(row, *, own_proof=False):
    if row is None:
        return None
    value = {"repository": REPOSITORY}
    for key, item in row.items():
        if key == "checkpoint_redacted":
            continue
        if key == "invocation_id" and not own_proof:
            continue  # Other workers do not receive the original invocation proof.
        value[key] = item.isoformat() if isinstance(item, datetime) else item
    return value


def _lock(connection):
    # Clock is read *after* taking the lock, not at transaction start.
    connection.execute("SELECT pg_advisory_xact_lock(%s, %s)", (LOCK_NAMESPACE, LOCK_KEY))
    return connection.execute("SELECT clock_timestamp() AS now").fetchone()["now"]


def _feedback_row(connection, feedback_id):
    # Match the feedback MCP priority and shared id namespace.
    row = connection.execute(
        "SELECT status, fixer, fixer_actor FROM private_feedback WHERE id = %s FOR SHARE",
        (feedback_id,),
    ).fetchone()
    if row is None:
        row = connection.execute(
            "SELECT status, fixer, fixer_actor FROM feedback WHERE id = %s FOR SHARE",
            (feedback_id,),
        ).fetchone()
    return row


def _feedback(connection, feedback_id, login, actor):
    row = _feedback_row(connection, feedback_id)
    if (row is None or (row["fixer"] or "").strip().casefold() != f"{login} (github)"
            or (row["fixer_actor"] or "").strip().casefold() != actor):
        raise LifecycleError("Feedback must be assigned to this GitHub login and fixer actor.")
    return row["status"]


def _review_feedback(connection, feedback_id, identity):
    """Only a currently authorized Owner writer may claim or mutate a review."""
    if not is_mcp_owner(identity, connection=connection):
        raise LifecycleError("PR review jobs require an authenticated active Owner.")
    row = _feedback_row(connection, feedback_id)
    if row is None:
        raise LifecycleError("Feedback item not found.")
    return row["status"]

def _review_url(value, pr_number):
    if value is None:
        return None
    if not isinstance(value, str) or len(value) > REVIEW_URL_MAX:
        raise LifecycleError("review_url must be a GitHub pull request URL for this repository.")
    match = _REVIEW_URL.fullmatch(value)
    if match is None or int(match.group(1)) != pr_number:
        raise LifecycleError(
            f"review_url must be an https://github.com/{REPOSITORY}/pull/{pr_number} URL."
        )
    return value


def _normalize_legacy_rows(connection, pr_number):
    """Fold a deprecated ready_for_review row into the address_ci_failures row.

    Only an older server instance can still write the legacy name. When both
    rows exist, keep whichever was updated last so no newer claim is lost.
    """
    rows = {row["job_type"]: row for row in connection.execute(
        "SELECT job_type, updated_at FROM pr_lifecycle_jobs WHERE pr_number = %s AND job_type IN (%s, %s)",
        (pr_number, LEGACY_READY, READY),
    ).fetchall()}
    if LEGACY_READY not in rows:
        return
    if READY in rows and rows[READY]["updated_at"] >= rows[LEGACY_READY]["updated_at"]:
        connection.execute(
            "DELETE FROM pr_lifecycle_jobs WHERE pr_number = %s AND job_type = %s", (pr_number, LEGACY_READY))
        return
    if READY in rows:
        connection.execute(
            "DELETE FROM pr_lifecycle_jobs WHERE pr_number = %s AND job_type = %s", (pr_number, READY))
    connection.execute(
        "UPDATE pr_lifecycle_jobs SET job_type = %s WHERE pr_number = %s AND job_type = %s",
        (READY, pr_number, LEGACY_READY))


def _get(connection, pr_number, job_type):
    if job_type == READY:
        _normalize_legacy_rows(connection, pr_number)
    return connection.execute(
        "SELECT * FROM pr_lifecycle_jobs WHERE pr_number = %s AND job_type = %s",
        (pr_number, job_type),
    ).fetchone()


GITHUB_PULL_URL = f"https://api.github.com/repos/{REPOSITORY}/pulls"


def _github_pr_is_draft(pr_number, head_sha):
    """True only when GitHub shows this PR open, draft, and still on head_sha.

    Same unauthenticated public read the workflow monitor uses. Any failure
    or mismatch fails closed (not draft), so a completed fix job stays closed.
    """
    try:
        import httpx
        with httpx.Client(timeout=httpx.Timeout(3.0, connect=1.5), follow_redirects=False) as client:
            response = client.get(
                f"{GITHUB_PULL_URL}/{pr_number}",
                headers={"Accept": "application/vnd.github+json",
                         "X-GitHub-Api-Version": "2022-11-28",
                         "User-Agent": "Game-Arena-pr-lifecycle"},
            )
        if response.status_code != 200:
            return False
        data = response.json()
        head = data.get("head") if isinstance(data, dict) else None
        sha = head.get("sha") if isinstance(head, dict) else None
        return (data.get("state") == "open" and data.get("draft") is True
                and isinstance(sha, str) and sha.lower() == head_sha)
    except Exception:
        return False


def _fetch_repair_pr(pr_number):
    from app.bot_collaboration import BotCollaborationError, fetch_pr
    try:
        return fetch_pr(pr_number)
    except BotCollaborationError as error:
        raise LifecycleError("GitHub PR verification unavailable; try later.") from error


def _fetch_repair_comments(pr_number):
    """Read a bounded set of comments for exact-head send-back evidence."""
    import httpx
    import json
    comments = []
    try:
        with httpx.Client(timeout=httpx.Timeout(4.0, connect=2.0), follow_redirects=False) as client:
            for page in range(1, 4):
                with client.stream("GET", f"https://api.github.com/repos/{REPOSITORY}/issues/{pr_number}/comments",
                                   params={"per_page": 100, "page": page},
                                   headers={"Accept": "application/vnd.github+json",
                                            "X-GitHub-Api-Version": "2022-11-28",
                                            "User-Agent": "Game-Arena-pr-lifecycle"}) as response:
                    response.raise_for_status()
                    body = bytearray()
                    for chunk in response.iter_bytes():
                        if len(body) + len(chunk) > 2_000_000:
                            raise ValueError
                        body.extend(chunk)
                    batch = json.loads(body)
                if not isinstance(batch, list):
                    raise ValueError
                comments.extend(batch)
                if len(batch) < 100:
                    break
    except (httpx.HTTPError, ValueError, TypeError) as error:
        raise LifecycleError("GitHub repair send-back evidence unavailable.") from error
    return comments


def _repair_eligible(connection, raw, existing, review, head_sha, comments):
    if raw.get("mergeable") is False:
        return True  # Current GitHub-confirmed conflict, independently of any comment.
    if existing is not None and existing["head_sha"] == head_sha:
        return True  # Resume exact previously coordinated stage-four revision.
    if review is not None and review["head_sha"] == head_sha and review["review_outcome"] == "changes_requested":
        return True
    markers = {f"<!-- {kind}:{head_sha} -->"
               for kind in ("ci-stopped", "ci-needs-main", "ci-conflict", "ci-review-changes")}
    for comment in comments or ():
        if not isinstance(comment, dict) or not isinstance(comment.get("body"), str):
            continue
        lines = comment["body"].splitlines()
        if not lines or lines[0].strip() not in markers:
            continue
        user = comment.get("user") or {}
        if user.get("type") == "Bot" and user.get("login") == "github-actions[bot]" and user.get("id") == 41898282:
            return True
        uid = str(user.get("id", ""))
        if not re.fullmatch(r"[1-9][0-9]{0,19}", uid):
            continue
        if user.get("type") == "User" and connection.execute("""
            SELECT 1 FROM approved_contributors
            WHERE github_login_lower = %s AND mcp_github_user_id = %s AND role = 'owner' AND status = 'active'
        """, (str(user.get("login", "")).casefold(), uid)).fetchone():
            return True
        if user.get("type") == "Bot" and connection.execute(
                "SELECT to_regclass('maintainer_apps') AS registry").fetchone()["registry"] is not None:
            if connection.execute("""
                SELECT 1 FROM maintainer_apps a JOIN approved_contributors c
                  ON c.github_login_lower = lower(a.maintainer_login)
                WHERE a.bot_user_id = %s AND a.active = TRUE AND c.role = 'owner' AND c.status = 'active'
            """, (int(uid),)).fetchone():
                return True
    return False


def _repair_pr(connection, raw, pr_number, *, draft=None):
    """Validate immutable owner and same-repository branch using trusted GitHub data."""
    try:
        lines = raw["body"].splitlines()
        feedback_match = re.fullmatch(r"Feedback: `#([1-9][0-9]*)`[ \t]*", lines[0])
        owner_match = re.fullmatch(r"Lifecycle-Owner: ([A-Za-z0-9-]+) \(([A-Za-z0-9_.-]+)\)[ \t]*",
                                   lines[1])
        if (raw["number"] != pr_number or raw["state"] != "open"
                or raw["base"]["repo"]["full_name"].casefold() != REPOSITORY.casefold()
                or raw["base"]["ref"] != "main"
                or raw["head"]["repo"]["full_name"].casefold() != REPOSITORY.casefold()
                or raw["head"]["ref"] == "main"
                or (draft is not None and raw["draft"] is not draft)
                or (draft is True and any(label.get("name") == "ci:admitted"
                                          for label in raw.get("labels", [])))
                or feedback_match is None or owner_match is None):
            raise ValueError
        feedback_id = _positive_int(int(feedback_match[1]), "feedback_id")
        owner_login, owner_actor = owner_match[1].casefold(), _actor(owner_match[2])
        head_sha = _sha(raw["head"]["sha"])
        author = raw["user"]
        author_id = str(author["id"])
        if not re.fullmatch(r"[1-9][0-9]{0,19}", author_id):
            raise ValueError
    except (KeyError, AttributeError, IndexError, ValueError, TypeError) as error:
        raise LifecycleError("PR is not an eligible open upstream maintainer-owned PR.") from error
    owner = connection.execute("""
        SELECT mcp_github_user_id FROM approved_contributors
        WHERE github_login_lower = %s AND status = 'active' AND role = 'owner' FOR SHARE
    """, (owner_login,)).fetchone()
    if owner is None:
        raise LifecycleError("The PR Lifecycle-Owner must be an active maintainer.")
    if author.get("type") == "User":
        if (author.get("login", "").casefold() != owner_login
                or (owner["mcp_github_user_id"] is not None and owner["mcp_github_user_id"] != author_id)):
            raise LifecycleError("PR author does not match its maintainer Lifecycle-Owner.")
    elif author.get("type") == "Bot":
        # Registry is a manual migration; fail closed when unavailable.
        if connection.execute("SELECT to_regclass('maintainer_apps') AS registry").fetchone()["registry"] is None:
            raise LifecycleError("Maintainer App registry unavailable.")
        if not connection.execute("""
            SELECT 1 FROM maintainer_apps
            WHERE bot_user_id = %s AND lower(maintainer_login) = %s AND active = TRUE
        """, (int(author_id), owner_login)).fetchone():
            raise LifecycleError("PR author is not a registered maintainer App.")
    else:
        raise LifecycleError("PR author cannot be verified.")
    status = _feedback(connection, feedback_id, owner_login, owner_actor)
    if status != "in_progress":
        raise LifecycleError("Feedback must be in progress for delegated repair.")
    return feedback_id, owner_login, owner_actor, head_sha


def get_repair_delegations(connection, pr_numbers):
    if not pr_numbers:
        return {}
    rows = connection.execute("""
        SELECT pr_number, enabled FROM pr_repair_delegations WHERE pr_number = ANY(%s)
    """, (list(pr_numbers),)).fetchall()
    return {row["pr_number"]: row["enabled"] for row in rows}


def set_repair_delegation(pr_number, enabled, actor):
    pr_number = _positive_int(pr_number, "pr_number")
    if type(enabled) is not bool or not isinstance(actor, str) or not re.fullmatch(r"developer:[1-9][0-9]*", actor):
        raise LifecycleError("A verified developer administrator is required.")
    raw = _fetch_repair_pr(pr_number) if enabled else None
    with get_connection() as connection:
        now = _lock(connection)
        previous = _delegation(connection, pr_number)
        if enabled:
            feedback_id, owner, owner_actor, _ = _repair_pr(connection, raw, pr_number)
            if previous is not None and previous["enabled"]:
                if (previous["feedback_id"], previous["owner_login"], previous["owner_actor"]) != (feedback_id, owner, owner_actor):
                    raise LifecycleError("Disable the previous delegation before rebinding changed PR ownership.")
                return {"pr_number": pr_number, "enabled": True, "updated_at": previous["updated_at"].isoformat()}
            row = connection.execute("""
                INSERT INTO pr_repair_delegations
                    (pr_number, feedback_id, owner_login, owner_actor, enabled, changed_by, updated_at)
                VALUES (%s, %s, %s, %s, TRUE, %s, %s)
                ON CONFLICT(pr_number) DO UPDATE SET feedback_id = EXCLUDED.feedback_id,
                    owner_login = EXCLUDED.owner_login, owner_actor = EXCLUDED.owner_actor,
                    enabled = TRUE, changed_by = EXCLUDED.changed_by, updated_at = EXCLUDED.updated_at
                RETURNING *
            """, (pr_number, feedback_id, owner, owner_actor, actor, now)).fetchone()
        else:
            # Disable immediately even if the PR is no longer accessible. No lease is revoked.
            if previous is not None and not previous["enabled"]:
                return {"pr_number": pr_number, "enabled": False, "updated_at": previous["updated_at"].isoformat()}
            row = connection.execute("""
                UPDATE pr_repair_delegations SET enabled = FALSE, changed_by = %s, updated_at = %s
                WHERE pr_number = %s RETURNING *
            """, (actor, now, pr_number)).fetchone()
        before = previous["enabled"] if previous is not None else False
        if row is not None and before != enabled:
            connection.execute("""
                INSERT INTO pr_repair_delegation_audit (pr_number, feedback_id, owner_login, owner_actor,
                    previous_enabled, enabled, changed_by, changed_at)
                VALUES (%s, %s, %s, %s, %s, %s, %s, %s)
            """, (pr_number, row["feedback_id"], row["owner_login"], row["owner_actor"], before, enabled, actor, now))
        return {"pr_number": row["pr_number"], "enabled": row["enabled"],
                "updated_at": row["updated_at"].isoformat()} if row else {
            "pr_number": pr_number, "enabled": False, "updated_at": None}


def get_repair_provenance(pr_number, head_sha):
    """Verified attribution is historical; unverified proof requires live authorization."""
    pr_number = _positive_int(pr_number, "pr_number")
    head_sha = _sha(head_sha)
    with get_connection() as connection:
        row = connection.execute("""
            SELECT p.pr_number, p.head_sha, p.owner_login, p.owner_actor,
                   p.delegate_github_user_id, p.delegate_login
            FROM pr_repair_provenance p
            WHERE p.pr_number = %s AND p.head_sha = %s AND p.cancelled_at IS NULL
              AND (p.verified OR EXISTS (
                  SELECT 1 FROM pr_lifecycle_jobs j
                  WHERE j.pr_number = p.pr_number AND j.job_type = 'address_ci_failures'
                    AND j.active_action = 'push_delegated_head' AND j.candidate_head_sha = p.head_sha
                    AND j.head_sha = p.prior_head_sha AND j.owner_login = p.owner_login
                    AND j.actor = p.owner_actor AND j.action_started_generation = p.generation
                    AND j.executor_login = p.delegate_login
                    AND j.executor_github_user_id = p.delegate_github_user_id
                    AND (j.generation = p.generation OR j.action_retry_generation = j.generation)
                    AND EXISTS (SELECT 1 FROM approved_contributors c
                        WHERE c.github_login_lower = p.delegate_login AND c.status = 'active'
                          AND c.role = 'owner' AND c.mcp_github_user_id = p.delegate_github_user_id)
                    AND (j.lease_expires_at > clock_timestamp()
                         OR j.action_started_at + interval '5 minutes' > clock_timestamp())))
        """, (pr_number, head_sha)).fetchone()
        return {"repository": REPOSITORY, **row} if row else None


def _executor(row, login, actor, identity):
    if row is None:
        return False
    if row["executor_login"] is None:
        return (row["owner_login"], row["actor"]) == (login, actor)
    return (row["executor_login"], row["executor_actor"], row["executor_github_user_id"]) == (
        login, actor, getattr(identity, "user_id", None))


def _is_delegate(connection, row, login, actor, identity):
    if row is not None and row["executor_login"] is not None and _executor(row, login, actor, identity):
        return is_mcp_owner(identity, connection=connection)
    return False


def _delegation(connection, pr_number):
    return connection.execute(
        "SELECT * FROM pr_repair_delegations WHERE pr_number = %s", (pr_number,)
    ).fetchone()


def _audit_repair_claim(connection, row, event, now, identity=None):
    """Record delegated repairs and owner activity on the same opted-in PR.

    Disabled settings are retained, so the owner's recovery after revocation
    remains attributable. Never store invocation IDs, checkpoints or tokens.
    """
    if row["job_type"] != READY:
        return
    delegated = row["executor_login"] is not None
    if not delegated and _delegation(connection, row["pr_number"]) is None:
        return
    connection.execute("""
        INSERT INTO pr_repair_claim_audit
            (pr_number, feedback_id, owner_login, owner_actor, executor_login,
             executor_actor, executor_github_user_id, head_sha, generation, event, created_at)
        VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
    """, (row["pr_number"], row["feedback_id"], row["owner_login"], row["actor"],
          row["executor_login"] if delegated else row["owner_login"],
          row["executor_actor"] if delegated else row["actor"],
          row["executor_github_user_id"] if delegated else getattr(identity, "user_id", None),
          row["head_sha"], row["generation"], event, now))


def _verified_candidate(connection, pr_number, prior, candidate, owner_login, owner_actor):
    return connection.execute("""
        SELECT 1 FROM pr_repair_provenance WHERE pr_number = %s AND prior_head_sha = %s
        AND head_sha = %s AND owner_login = %s AND owner_actor = %s AND verified = TRUE
    """, (pr_number, prior, candidate, owner_login, owner_actor)).fetchone() is not None


def _owned(row, login, actor):
    if row is None or row["owner_login"] != login or row["actor"] != actor:
        raise LifecycleError("No matching PR job for this GitHub login and actor.")


def _active(row, now):
    return row["lease_expires_at"] is not None and row["lease_expires_at"] > now


def _denied(reason, row=None):
    return {"acquired": False, "reason": reason, "job": _serialize(row)}


def _action_eligible(action, status):
    return (
        (action in ("convert_to_draft", "mark_ready", "mark_fixed", "merge", PUSH_REPAIR) and status == "in_progress")
        or (action in ("sync_fork", "close_feedback") and status == "fixed")
    )


def _action_reconcilable(action, status):
    return _action_eligible(action, status) or (
        action in ("mark_ready", "mark_fixed", "merge") and status in ("fixed", "closed")
    ) or (
        action in ("sync_fork", "close_feedback") and status == "closed"
    )


def _claim_review(connection, login, actor, pr_number, row, status, head_sha,
                  worker, invocation, eligible, now, feedback_id, job_type=REVIEW, coordinated=False):
    """Claim the next review round. Rounds are sequential generations of one row."""
    if row is not None and row["active_action"]:
        raise LifecycleError("Reconcile the active action on its exact claimed revision first.")
    if row is not None and _active(row, now):
        if ((row["worker_id"], row["invocation_id"]) == (worker, invocation)
                and row["head_sha"] == head_sha
                and row["owner_login"] == login and row["actor"] == actor):
            return {"acquired": True, "reason": "already_acquired", "job": _serialize(row, own_proof=True)}
        return _denied("busy", row)
    if row is not None and row["completed_at"] is not None and row["review_outcome"] == "approved_merged":
        # An earlier approval can become stale when the PR gets a new head before
        # merging. Only unfinished feedback permits a fresh review of that head.
        if row["head_sha"] == head_sha or status != "in_progress":
            return _denied("completed", row)
    if status not in ("in_progress", "fixed"):
        raise LifecycleError("Feedback status is not eligible for this job type.")
    if coordinated and row is not None and row["completed_at"] is not None:
        eligible = now
    if row is not None and row["completed_at"] is not None and eligible <= row["completed_at"]:
        raise LifecycleError("New review round must have fresh eligibility evidence.")
    if row is not None and row["completed_at"] is None:
        # An expired, unfinished round is resumed rather than counted as a new round.
        eligible = row["eligible_at"] if row["head_sha"] == head_sha else eligible
    if not coordinated and worker == "cloud-standby" and now - eligible < timedelta(seconds=CLOUD_DELAY_SECONDS):
        return _denied("too_soon", row)
    expires = now + timedelta(seconds=LEASE_SECONDS[job_type])
    if row is None:
        row = connection.execute("""
            INSERT INTO pr_lifecycle_jobs
                (pr_number, job_type, feedback_id, owner_login, actor, head_sha, eligible_at,
                 generation, worker_id, invocation_id, lease_expires_at, claimed_at, updated_at)
            VALUES (%s, %s, %s, %s, %s, %s, %s, 1, %s, %s, %s, %s, %s)
            RETURNING *
        """, (pr_number, job_type, feedback_id, login, actor, head_sha, eligible,
              worker, invocation, expires, now, now)).fetchone()
        return {"acquired": True, "reason": "acquired", "job": _serialize(row, own_proof=True)}
    new_round = row["completed_at"] is not None
    row = connection.execute("""
        UPDATE pr_lifecycle_jobs
           SET head_sha = %s, eligible_at = %s,
               generation = generation + %s,
               owner_login = %s, actor = %s,
               worker_id = %s, invocation_id = %s, lease_expires_at = %s,
               claimed_at = %s, last_renewed_at = NULL,
               completed_at = NULL,
               review_outcome = CASE WHEN %s THEN NULL ELSE review_outcome END,
               review_url = CASE WHEN %s THEN NULL ELSE review_url END,
               checkpoint = CASE WHEN %s THEN NULL ELSE checkpoint END,
               updated_at = %s
         WHERE pr_number = %s AND job_type = %s
         RETURNING *
    """, (head_sha, eligible, 1 if new_round or coordinated else 0, login, actor, worker, invocation, expires,
          now, new_round, new_round, new_round, now, pr_number, job_type)).fetchone()
    return {"acquired": True, "reason": "acquired", "job": _serialize(row, own_proof=True)}


def _distributed_claim_blocker(connection, pr_number, job_type, now):
    """Fence legacy claims against distributed work under the shared PR lock.

    A reservation stays in flight until reconciled, even after its lease expires
    or policy rolls back. Shadow reviews never supersede the App path.
    """
    tables = connection.execute("""
        SELECT to_regclass('agent_management_ci') AS policy,
               to_regclass('distributed_review_claims') AS reviews,
               to_regclass('distributed_merge_reservations') AS merges
    """).fetchone()
    if tables["merges"] is not None and connection.execute("""
        SELECT 1 FROM distributed_merge_reservations
        WHERE pr_number=%s AND state='reserved'
    """, (pr_number,)).fetchone():
        return "distributed_merge_in_flight"
    if tables["policy"] is not None:
        policy = connection.execute("""
            SELECT review_policy FROM agent_management_ci WHERE singleton FOR SHARE
        """).fetchone()
        if policy is None:
            raise LifecycleError("CI management policy is unavailable.")
        if job_type in (REVIEW, MERGE) and policy["review_policy"] == "distributed_enforced":
            return "distributed_review_required"
    if tables["reviews"] is not None and connection.execute("""
        SELECT 1 FROM distributed_review_claims WHERE pr_number=%s
        AND policy_mode='distributed_enforced' AND state='claimed' AND lease_expires_at>%s
    """, (pr_number, now)).fetchone():
        return "distributed_review_in_flight"
    return None


def _claim(connection, login, actor, pr_number, job_type, args, identity=None, raw=None, comments=None, coordinated=False):
    feedback_id = _positive_int(args["feedback_id"], "feedback_id")
    head_sha = _sha(args["head_sha"])
    worker = _choice(args["worker_id"], "worker_id", WORKER_IDS)
    invocation = _invocation(args["invocation_id"])
    eligible = _eligible_at(args["eligible_at"])
    now = _lock(connection)
    if eligible > now:
        raise LifecycleError("eligible_at cannot be in the future.")
    distributed_blocker = _distributed_claim_blocker(connection, pr_number, job_type, now)
    if distributed_blocker:
        return _denied(distributed_blocker)
    _normalize_legacy_rows(connection, pr_number)
    rows = connection.execute(
        "SELECT * FROM pr_lifecycle_jobs WHERE pr_number = %s", (pr_number,)
    ).fetchall()
    owner_login, owner_actor = login, actor
    executor = (None, None, None)
    if coordinated and job_type == POST_MERGE:
        # The workflow has already checked the live merge and original PR binding.
        # Keep every job tied to the fixer. Only the lease executor can change.
        workflow = connection.execute(
            "SELECT fixer_login, fixer_actor FROM pr_workflow WHERE pr_number=%s AND feedback_id=%s",
            (pr_number, feedback_id),
        ).fetchone()
        if not workflow:
            raise LifecycleError("Validation requires a verified workflow.")
        owner_login, owner_actor = workflow["fixer_login"], workflow["fixer_actor"]
        status = _feedback(connection, feedback_id, owner_login, owner_actor)
        if (owner_login, owner_actor) != (login, actor):
            if not is_mcp_owner(identity, connection=connection):
                raise LifecycleError("Cross-fixer validation requires an active maintainer.")
            executor = (login, actor, identity.user_id)
    elif job_type not in (REVIEW, MERGE):
        try:
            status = _feedback(connection, feedback_id, login, actor)
        except LifecycleError:
            if job_type != READY or not is_mcp_owner(identity, connection=connection):
                raise
            existing = next((item for item in rows if item["job_type"] == READY), None)
            continuing = (existing is not None and _executor(existing, login, actor, identity)
                          and existing["executor_login"] is not None and _active(existing, now)
                          and (existing["worker_id"], existing["invocation_id"]) == (worker, invocation))
            setting = _delegation(connection, pr_number)
            if not continuing and (setting is None or not setting["enabled"]):
                raise LifecycleError("This PR repair delegation is disabled.")
            # A mark-ready action may have applied just before a worker crashed.
            # Allow reconciliation/bookkeeping on that exact ready revision only.
            mark_ready_recovery = (existing is not None and existing["head_sha"] == head_sha
                                   and (existing["active_action"] == "mark_ready"
                                        or existing["last_verified_action"] == "mark_ready")
                                   and existing["completed_at"] is None)
            bound_id, owner_login, owner_actor, actual_head = _repair_pr(
                connection, raw, pr_number, draft=None if mark_ready_recovery else True)
            if bound_id != feedback_id:
                raise LifecycleError("PR feedback does not match the claimed item.")
            if continuing:
                if (existing["owner_login"], existing["actor"]) != (owner_login, owner_actor):
                    raise LifecycleError("PR Lifecycle-Owner changed.")
            elif (setting["feedback_id"], setting["owner_login"], setting["owner_actor"]) != (
                    feedback_id, owner_login, owner_actor):
                raise LifecycleError("Delegation does not match current PR ownership.")
            review = next((item for item in rows if item["job_type"] == REVIEW), None)
            if not continuing and not _repair_eligible(connection, raw, existing, review, head_sha, comments):
                raise LifecycleError("Delegated repairs require a current-head CI send-back, conflict or review finding.")
            # A pending push may already have applied; claim the original revision for reconciliation.
            if actual_head != head_sha and not (existing is not None
                    and existing["active_action"] == PUSH_REPAIR and existing["head_sha"] == head_sha
                    and existing["candidate_head_sha"] == actual_head):
                raise LifecycleError("GitHub head does not match the claimed revision.")
            status = _feedback(connection, feedback_id, owner_login, owner_actor)
            executor = (login, actor, identity.user_id)
    row = None
    ready_job = None
    review = None
    for other in rows:
        if other["feedback_id"] != feedback_id:
            raise LifecycleError("PR is already associated with a different feedback item.")
        if other["job_type"] in (REVIEW, MERGE):
            # A review row belongs to the reviewer, not the lifecycle owner, and
            # never makes the PR busy for the contributor's ready/post-merge jobs.
            if other["job_type"] == job_type:
                row = other
            elif other["job_type"] == REVIEW:
                review = other
            continue
        if job_type in (REVIEW, MERGE):
            if other["job_type"] == READY:
                ready_job = other
            continue
        _owned(other, owner_login, owner_actor)
        if other["job_type"] == job_type:
            row = other
        elif other["active_action"] or _active(other, now):
            return _denied("pr_busy")
    if row is not None and job_type not in (REVIEW, MERGE):
        _owned(row, owner_login, owner_actor)

    if job_type in (REVIEW, MERGE):
        status = _review_feedback(connection, feedback_id, identity)
        if job_type == REVIEW or not (row and row["active_action"]):
            return _claim_review(connection, login, actor, pr_number, row, status, head_sha,
                             worker, invocation, eligible, now, feedback_id, job_type, coordinated)

    eligible_statuses = ("in_progress",) if job_type in (READY, DRAFT) else ("in_progress", "fixed")
    changed_revision = row is not None and row["head_sha"] != head_sha
    # Actions remain exactly pinned through an interrupted claim. A new
    # generation inherits the reservation, not permission to mutate again.
    if row is not None and row["active_action"]:
        if changed_revision:
            raise LifecycleError("Reconcile the active action on its exact claimed revision first.")
        if not _action_reconcilable(row["active_action"], status):
            raise LifecycleError("Feedback status is not eligible for this action recovery.")
        if _active(row, now):
            if _executor(row, login, actor, identity) and (row["worker_id"], row["invocation_id"]) == (worker, invocation):
                reason = ("reconcile_action" if row["action_started_generation"] is not None
                          and row["generation"] > row["action_started_generation"] else "already_acquired")
                return {"acquired": True, "reason": reason, "job": _serialize(row, own_proof=True)}
            return _denied("action_in_flight", row)
        grace_ends = row["action_started_at"] + timedelta(seconds=ACTION_GRACE_SECONDS[job_type])
        if now < grace_ends:
            return _denied("action_in_flight", row)
        eligible = row["eligible_at"]
        if not coordinated and worker == "cloud-standby" and now - eligible < timedelta(seconds=CLOUD_DELAY_SECONDS):
            return _denied("too_soon", row)
        row = connection.execute("""
            UPDATE pr_lifecycle_jobs SET generation = generation + 1,
                worker_id = %s, invocation_id = %s, lease_expires_at = %s,
                claimed_at = %s, last_renewed_at = NULL,
                executor_login = %s, executor_actor = %s, executor_github_user_id = %s,
                action_started_generation = COALESCE(action_started_generation, generation),
                updated_at = %s
            WHERE pr_number = %s AND job_type = %s RETURNING *
        """, (worker, invocation, now + timedelta(seconds=LEASE_SECONDS[job_type]),
              now, *executor, now, pr_number, job_type)).fetchone()
        _audit_repair_claim(connection, row, "reconciled", now, identity)
        return {"acquired": True, "reason": "reconcile_action", "job": _serialize(row, own_proof=True)}

    if status not in eligible_statuses:
        # A verified finish may have been persisted just before a crash;
        # let the exact existing job acquire for final bookkeeping only.
        if not (row is not None and not changed_revision
                and ((job_type in (DRAFT, READY) and status in ("fixed", "closed")
                      and row["last_verified_action"] == "mark_ready")
                     or (job_type == "post_merge_verification" and status == "closed"
                         and row["last_verified_action"] == "close_feedback"))):
            raise LifecycleError("Feedback status is not eligible for this job type.")

    if row is not None:
        if changed_revision and job_type == "post_merge_verification":
            raise LifecycleError("Post-merge job is bound to its original merge revision.")
        if _active(row, now):
            same_invocation = (_executor(row, login, actor, identity)
                               and (row["worker_id"], row["invocation_id"]) == (worker, invocation))
            if not same_invocation:
                return _denied("busy", row)
            if not changed_revision:
                return {"acquired": True, "reason": "already_acquired", "job": _serialize(row, own_proof=True)}
            if changed_revision and executor[0] is not None and not _verified_candidate(
                    connection, pr_number, row["head_sha"], head_sha, owner_login, owner_actor):
                raise LifecycleError("Delegated head change requires verified push_delegated_head provenance.")
            # The current ready invocation may supersede its own claim
            # after a GitHub head change, clearing all old evidence below.
        if row["completed_at"] is not None:
            # A PR sent back by review can be converted to draft and marked ready
            # again on the same head (for example after a review-only fix round).
            sent_back = (
                job_type == READY and not changed_revision and review is not None
                and review["review_outcome"] == "changes_requested"
                and review["completed_at"] is not None
                and review["completed_at"] >= row["completed_at"]
            )
            # A CI failure or merge conflict also converts the PR back to draft
            # without a review send-back. GitHub is asked only in that case.
            draft_kickback = (
                job_type == READY and not changed_revision and not sent_back
                and (coordinated or _github_pr_is_draft(pr_number, head_sha))
            )
            if job_type != READY or not (changed_revision or sent_back or draft_kickback):
                return _denied("completed", row)
            if eligible <= row["completed_at"]:
                raise LifecycleError("New ready revision must have fresh eligibility evidence.")
            if sent_back and eligible <= review["completed_at"]:
                raise LifecycleError("New ready round must have eligibility evidence after the review send-back.")
        if not changed_revision:
            eligible = row["eligible_at"]
    if not coordinated and worker == "cloud-standby" and now - eligible < timedelta(seconds=CLOUD_DELAY_SECONDS):
        return _denied("too_soon", row)
    expires = now + timedelta(seconds=LEASE_SECONDS[job_type])
    if row is None:
        row = connection.execute("""
            INSERT INTO pr_lifecycle_jobs
                (pr_number, job_type, feedback_id, owner_login, actor, head_sha, eligible_at,
                 generation, worker_id, invocation_id, lease_expires_at, claimed_at, updated_at,
                 executor_login, executor_actor, executor_github_user_id)
            VALUES (%s, %s, %s, %s, %s, %s, %s, 1, %s, %s, %s, %s, %s, %s, %s, %s)
            RETURNING *
        """, (pr_number, job_type, feedback_id, owner_login, owner_actor, head_sha, eligible,
              worker, invocation, expires, now, now, *executor)).fetchone()
    else:
        checkpoint = None if changed_revision else row["checkpoint"]
        verified = None if changed_revision else row["last_verified_action"]
        row = connection.execute("""
            UPDATE pr_lifecycle_jobs
               SET head_sha = %s, eligible_at = %s, generation = generation + 1,
                   worker_id = %s, invocation_id = %s, lease_expires_at = %s,
                   claimed_at = %s, last_renewed_at = NULL,
                   completed_at = NULL, checkpoint = %s, last_verified_action = %s,
                   action_retry_granted = %s, updated_at = %s,
                   executor_login = %s, executor_actor = %s, executor_github_user_id = %s
             WHERE pr_number = %s AND job_type = %s
             RETURNING *
        """, (head_sha, eligible, worker, invocation, expires, now, checkpoint, verified,
              False if changed_revision else row["action_retry_granted"], now, *executor,
              pr_number, job_type)).fetchone()
    _audit_repair_claim(connection, row, "acquired", now, identity)
    return {"acquired": True, "reason": "acquired", "job": _serialize(row, own_proof=True)}

def _mutate(connection, name, login, actor, pr_number, job_type, args, identity=None, raw=None):
    worker = _choice(args["worker_id"], "worker_id", WORKER_IDS)
    invocation = _invocation(args["invocation_id"])
    generation = _positive_int(args["generation"], "generation", 9_223_372_036_854_775_807)
    head_sha = _sha(args["head_sha"])
    checkpoint = _checkpoint(args)
    # Sanitize once while the writer's proof is known, including final writes
    # during release/completion. A takeover can then retain the note safely.
    if checkpoint is not None:
        checkpoint = checkpoint.replace(invocation, "[redacted]")
    now = _lock(connection)
    row = _get(connection, pr_number, job_type)
    if job_type in (REVIEW, MERGE):
        _owned(row, login, actor)
        status = _review_feedback(connection, row["feedback_id"], identity)
    elif job_type in (READY, POST_MERGE) and row is not None and row["executor_login"] is not None:
        if not _is_delegate(connection, row, login, actor, identity):
            raise LifecycleError("Only the current authenticated active maintainer executor may mutate this claim.")
    else:
        _owned(row, login, actor)
    if job_type != REVIEW and ("outcome" in args or "review_url" in args):
        raise LifecycleError("outcome and review_url apply only to pr_review jobs.")
    if (row["worker_id"], row["invocation_id"], row["generation"], row["head_sha"]) != (
        worker, invocation, generation, head_sha
    ):
        raise LifecycleError("Claim proof is stale or incorrect.")
    if job_type not in (REVIEW, MERGE):
        status = _feedback(connection, row["feedback_id"], row["owner_login"], row["actor"])
    # Finish is the sole expired-lease exception. Once takeover increments
    # the generation, the previous invocation is fenced even from finish.
    if name != "finish_pr_action" and not _active(row, now):
        raise LifecycleError("Lease has expired; stop writing and reconcile.")
    # Delegated external actions require an independent current GitHub read.
    action_arg = args.get("action")
    delegated = job_type == READY and row["executor_login"] is not None
    if action_arg in (PUSH_REPAIR, "mark_ready") and (delegated or action_arg == PUSH_REPAIR):
        if action_arg == PUSH_REPAIR and not is_mcp_owner(identity, connection=connection):
            raise LifecycleError("Delegated push actions require an authenticated active maintainer.")
        draft = False if action_arg == "mark_ready" and name == "finish_pr_action" else True
        actual = _repair_pr(connection, raw, pr_number, draft=draft)
        if actual[:3] != (row["feedback_id"], row["owner_login"], row["actor"]):
            raise LifecycleError("PR ownership changed.")
        expected = row["candidate_head_sha"] if action_arg == PUSH_REPAIR and name == "finish_pr_action" else head_sha
        if actual[3] != expected:
            raise LifecycleError("GitHub head does not match the expected repair revision.")
    if "candidate_head_sha" in args and action_arg != PUSH_REPAIR:
        raise LifecycleError("candidate_head_sha applies only to push_delegated_head.")
    if name == "begin_pr_action":
        action = _choice(args["action"], "action", ACTIONS[job_type])
        if row["active_action"]:
            raise LifecycleError("An action is already in flight; reconcile without repeating it.")
        if not _action_eligible(action, status):
            raise LifecycleError("Feedback status is not eligible for this action.")
        if action == PUSH_REPAIR:
            if not delegated:
                raise LifecycleError("Only a delegated repair executor can reserve a delegated push.")
            candidate = _sha(args.get("candidate_head_sha"))
            if candidate == head_sha:
                raise LifecycleError("Candidate head must differ from the current head.")
            inserted = connection.execute("""
                INSERT INTO pr_repair_provenance (pr_number, head_sha, prior_head_sha, generation,
                    owner_login, owner_actor, delegate_login, delegate_github_user_id)
                VALUES (%s,%s,%s,%s,%s,%s,%s,%s) ON CONFLICT DO NOTHING RETURNING head_sha
            """, (pr_number, candidate, head_sha, generation, row["owner_login"], row["actor"],
                  login, identity.user_id)).fetchone()
            if inserted is None:
                raise LifecycleError("Candidate provenance already exists; reconcile instead.")
            connection.execute("""
                UPDATE pr_lifecycle_jobs SET candidate_head_sha = %s WHERE pr_number = %s AND job_type = %s
            """, (candidate, pr_number, job_type))
        if action == "sync_fork":
            existing = connection.execute(
                """SELECT 1 FROM pr_lifecycle_jobs WHERE active_action = 'sync_fork'
                   AND (owner_login = %s OR COALESCE(executor_login, owner_login) = %s)""",
                (row["owner_login"], login),
            ).fetchone()
            if existing:
                raise LifecycleError("Fork sync is already locked for this contributor.")
        row = connection.execute("""
            UPDATE pr_lifecycle_jobs SET active_action = %s, action_started_at = %s,
                action_started_generation = generation, action_retry_granted = FALSE, action_retry_generation = NULL,
                checkpoint = COALESCE(%s, checkpoint),
                checkpoint_redacted = checkpoint_redacted OR %s, updated_at = %s
            WHERE pr_number = %s AND job_type = %s RETURNING *
        """, (action, now, checkpoint, checkpoint is not None, now, pr_number, job_type)).fetchone()
    elif name == "retry_pr_action":
        action = _choice(args["action"], "action", ACTIONS[job_type])
        if args["verified_not_applied"] is not True:
            raise LifecycleError("verified_not_applied must be true after conclusive read-back.")
        if row["active_action"] != action:
            raise LifecycleError("This action is not inherited; no retry granted.")
        if row["action_started_generation"] is None or generation <= row["action_started_generation"]:
            raise LifecycleError("Only a reconciliation generation can request a recovery retry.")
        if row["action_retry_granted"]:
            raise LifecycleError("The one recovery retry was already granted; escalate uncertainty.")
        if not _action_eligible(action, status):
            raise LifecycleError("Feedback status does not permit retry; reconcile the external outcome.")
        if action == PUSH_REPAIR:
            candidate = connection.execute("""
                SELECT delegate_github_user_id FROM pr_repair_provenance WHERE pr_number = %s AND head_sha = %s
            """, (pr_number, row["candidate_head_sha"])).fetchone()
            if (candidate is None or candidate["delegate_github_user_id"] != getattr(identity, "user_id", None)
                    or not is_mcp_owner(identity, connection=connection)):
                raise LifecycleError("Only the original candidate committer may retry an unapplied delegated push.")
        row = connection.execute("""
            UPDATE pr_lifecycle_jobs SET action_retry_granted = TRUE, action_retry_generation = generation, action_started_at = %s,
                lease_expires_at = %s, last_renewed_at = %s, checkpoint = COALESCE(%s, checkpoint),
                checkpoint_redacted = checkpoint_redacted OR %s, updated_at = %s
            WHERE pr_number = %s AND job_type = %s RETURNING *
        """, (now, now + timedelta(seconds=LEASE_SECONDS[job_type]), now, checkpoint, checkpoint is not None, now,
              pr_number, job_type)).fetchone()
    elif name == "cancel_pr_action":
        # No cancellation from the initial invocation (even if it claims not
        # to have pushed). Takeover must fence the old claim after lease/grace.
        if action_arg != PUSH_REPAIR or row["active_action"] != PUSH_REPAIR:
            raise LifecycleError("Only an inherited delegated push can be cancelled.")
        if args["verified_not_applied"] is not True:
            raise LifecycleError("verified_not_applied must be true after conclusive read-back.")
        if row["action_started_generation"] is None or generation <= row["action_started_generation"]:
            raise LifecycleError("Only a reconciliation generation can cancel an inherited delegated push.")
        if row["action_retry_generation"] is not None and generation <= row["action_retry_generation"]:
            raise LifecycleError("A retry is in flight; recover after its lease and action grace expire.")
        # The independent GitHub read above already required an open eligible
        # draft at precisely the reserved prior SHA. Never infer from a caller
        # assertion, a missing candidate, or a different current head.
        cancelled = connection.execute("""
            UPDATE pr_repair_provenance SET cancelled_at = %s
            WHERE pr_number = %s AND head_sha = %s AND prior_head_sha = %s
              AND generation = %s AND owner_login = %s AND owner_actor = %s
              AND verified = FALSE AND cancelled_at IS NULL RETURNING head_sha
        """, (now, pr_number, row["candidate_head_sha"], head_sha, row["action_started_generation"],
              row["owner_login"], row["actor"])).fetchone()
        if cancelled is None:
            raise LifecycleError("Missing pending delegated push provenance; reservation remains locked.")
        row = connection.execute("""
            UPDATE pr_lifecycle_jobs SET active_action = NULL, action_started_at = NULL,
                candidate_head_sha = NULL, action_started_generation = NULL, action_retry_granted = FALSE,
                action_retry_generation = NULL, checkpoint = COALESCE(%s, checkpoint), checkpoint_redacted = checkpoint_redacted OR %s,
                updated_at = %s WHERE pr_number = %s AND job_type = %s RETURNING *
        """, (checkpoint, checkpoint is not None, now, pr_number, job_type)).fetchone()
    elif name == "finish_pr_action":
        action = _choice(args["action"], "action", ACTIONS[job_type])
        if args["verified"] is not True:
            raise LifecycleError("verified must be true after observing the exact external outcome.")
        if row["active_action"] != action:
            raise LifecycleError("This action is not in flight; reconcile the current record.")
        if ((action == "mark_fixed" and status not in ("fixed", "closed"))
                or (action == "close_feedback" and status != "closed")):
            raise LifecycleError("Feedback outcome has not been verified; action remains locked.")
        if action == PUSH_REPAIR:
            updated = connection.execute("""
                UPDATE pr_repair_provenance p SET verified = TRUE WHERE pr_number = %s AND head_sha = %s
                    AND prior_head_sha = %s AND generation = %s AND cancelled_at IS NULL
                    AND EXISTS (SELECT 1 FROM approved_contributors c
                        WHERE c.github_login_lower = p.delegate_login AND c.status = 'active'
                          AND c.role = 'owner' AND c.mcp_github_user_id = p.delegate_github_user_id FOR SHARE)
                    RETURNING head_sha
            """, (pr_number, row["candidate_head_sha"], head_sha, row["action_started_generation"])).fetchone()
            if updated is None:
                raise LifecycleError("Missing or revoked delegated push provenance; reconcile without releasing.")
        row = connection.execute("""
            UPDATE pr_lifecycle_jobs SET active_action = NULL, action_started_at = NULL,
                candidate_head_sha = NULL, action_started_generation = NULL, action_retry_generation = NULL,
                last_verified_action = %s, checkpoint = COALESCE(%s, checkpoint),
                checkpoint_redacted = checkpoint_redacted OR %s, updated_at = %s
            WHERE pr_number = %s AND job_type = %s RETURNING *
        """, (action, checkpoint, checkpoint is not None, now, pr_number, job_type)).fetchone()
    elif name == "renew_pr_claim":
        if status not in ("in_progress", "fixed", "closed"):
            raise LifecycleError("Feedback status is not eligible to renew.")
        row = connection.execute("""
            UPDATE pr_lifecycle_jobs SET lease_expires_at = %s, last_renewed_at = %s,
                checkpoint = COALESCE(%s, checkpoint),
                checkpoint_redacted = checkpoint_redacted OR %s, updated_at = %s
            WHERE pr_number = %s AND job_type = %s RETURNING *
        """, (now + timedelta(seconds=LEASE_SECONDS[job_type]), now, checkpoint, checkpoint is not None, now, pr_number, job_type)).fetchone()
    else:
        if row["active_action"]:
            raise LifecycleError("Cannot release or complete an unresolved action.")
        if name == "complete_pr_job" and job_type == REVIEW:
            outcome = _choice(args.get("outcome"), "outcome", REVIEW_OUTCOMES)
            review_url = _review_url(args.get("review_url"), pr_number)
            if status not in ("in_progress", "fixed", "closed"):
                raise LifecycleError("Feedback status is not eligible to complete.")
            row = connection.execute("""
                UPDATE pr_lifecycle_jobs SET worker_id = NULL, invocation_id = NULL,
                    lease_expires_at = NULL, claimed_at = NULL, last_renewed_at = NULL, completed_at = %s,
                    review_outcome = %s, review_url = COALESCE(%s, review_url),
                    review_send_backs = review_send_backs + %s,
                    checkpoint = COALESCE(%s, checkpoint),
                    checkpoint_redacted = checkpoint_redacted OR %s, updated_at = %s
                WHERE pr_number = %s AND job_type = %s RETURNING *
            """, (now, outcome, review_url, 1 if outcome == "changes_requested" else 0,
                  checkpoint, checkpoint is not None, now, pr_number, REVIEW)).fetchone()
            return {"job": _serialize(row, own_proof=True)}
        if name == "complete_pr_job":
            if job_type == "post_merge_verification" and status != "closed":
                raise LifecycleError("Post-merge completion requires closed feedback.")
            if job_type in (READY, DRAFT):
                if status not in ("in_progress", "fixed", "closed"):
                    raise LifecycleError("Feedback status is not eligible to complete.")
                if row["last_verified_action"] != "mark_ready":
                    raise LifecycleError("Ready completion requires a verified mark_ready action.")
        _audit_repair_claim(connection, row, "completed" if name == "complete_pr_job" else "released",
                            now, identity)
        row = connection.execute("""
            UPDATE pr_lifecycle_jobs SET worker_id = NULL, invocation_id = NULL,
                lease_expires_at = NULL, claimed_at = NULL, last_renewed_at = NULL, completed_at = %s,
                executor_login = NULL, executor_actor = NULL, executor_github_user_id = NULL,
                checkpoint = COALESCE(%s, checkpoint),
                checkpoint_redacted = checkpoint_redacted OR %s, updated_at = %s
            WHERE pr_number = %s AND job_type = %s RETURNING *
        """, (now if name == "complete_pr_job" else None, checkpoint, checkpoint is not None, now,
              pr_number, job_type)).fetchone()
    return {"job": _serialize(row, own_proof=True)}


# close_feedback enforcement -------------------------------------------------
# A PR-backed report may only be closed by the worker that holds (or has
# completed) the PR's post_merge_verification claim. pr_details is free text, so
# PR links are recognized from GitHub pull URLs and "PR #N" / "pull request N"
# mentions, plus "#N" continuations such as "PR #36 / #39".
_PR_URL = re.compile(r"github\.com/[\w.-]+/[\w.-]+/pull/(\d{1,10})\b", re.IGNORECASE)
_PR_LABEL = re.compile(
    r"\b(?:PR|pull[ -]request)s?\s*#?\s*(\d{1,10})((?:\s*(?:/|,|&|and)\s*#\s*\d{1,10})*)",
    re.IGNORECASE,
)
_PR_CONTINUATION = re.compile(r"#\s*(\d{1,10})")
CLAIM_ID_MAX = 9_223_372_036_854_775_807


def linked_pr_numbers(*texts: object) -> set[int]:
    """Pull request numbers referenced by feedback pr_details text."""
    found: set[int] = set()
    for text in texts:
        if not isinstance(text, str):
            continue
        for match in _PR_URL.finditer(text):
            found.add(int(match.group(1)))
        for match in _PR_LABEL.finditer(text):
            found.add(int(match.group(1)))
            found.update(int(item) for item in _PR_CONTINUATION.findall(match.group(2) or ""))
    return {number for number in found if number > 0}


def _claim_required(detail: str) -> LifecycleError:
    return LifecycleError(
        f"Cannot close this PR-backed feedback: {detail}. Claim the PR's post_merge_verification job "
        "with claim_pr_job first, keep the lease renewed while verifying, then call close_feedback "
        "with claim_id set to the generation returned by claim_pr_job."
    )


def validate_close_claim_id(value: object) -> int | None:
    if value is None:
        return None
    if type(value) is not int or not 1 <= value <= CLAIM_ID_MAX:
        raise LifecycleError("claim_id must be the positive integer generation returned by claim_pr_job.")
    return value


def _stored_report(connection, feedback_id: int):
    for table in ("private_feedback", "feedback"):
        row = connection.execute(
            f"SELECT status, pr_details, fixer_actor FROM {table} WHERE id = %s FOR SHARE",
            (feedback_id,),
        ).fetchone()
        if row is not None:
            return row
    return None


def guard_resolution(connection, identity, feedback_id, changes, claim_id, validator_actor):
    """Fence MCP feedback writes in the transaction that updates the report."""
    claim_id = validate_close_claim_id(claim_id)
    login = identity.login.casefold()
    now = _lock(connection)
    report = _stored_report(connection, feedback_id)
    if report is None:
        return
    pr_details = changes.get("pr_details")
    prs = linked_pr_numbers(report["pr_details"], pr_details)
    delegated = connection.execute("""
        SELECT j.*, w.pr_number AS verified_pr FROM pr_lifecycle_jobs j
        LEFT JOIN pr_workflow w ON w.pr_number=j.pr_number AND w.feedback_id=j.feedback_id
          AND w.state='validation_in_progress' AND w.source='lifecycle'
          AND w.generation=j.generation AND w.head_sha=j.head_sha
          AND w.github_login=j.executor_login AND w.actor=j.executor_actor
          AND w.lease_expires_at>%s
        WHERE j.feedback_id=%s AND j.job_type='post_merge_verification'
          AND j.executor_login IS NOT NULL AND j.completed_at IS NULL
    """, (now, feedback_id)).fetchall()
    if delegated or validator_actor is not None:
        operation = "mark_fixed" if changes["status"] == "fixed" else "close_feedback"
        if len(delegated) != 1:
            raise LifecycleError("A unique active maintainer validation claim is required.")
        job = delegated[0]
        if (job["verified_pr"] not in linked_pr_numbers(None, pr_details)
                or claim_id not in (job["action_started_generation"], job["action_retry_generation"])
                or job["generation"] != claim_id or not _active(job, now)
                or job["active_action"] != operation
                or not _is_delegate(connection, job, login, validator_actor, identity)):
            raise LifecycleError("Use the current validator_actor, claim_id and reserved validation action.")
        status = _feedback(connection, feedback_id, job["owner_login"], job["actor"])
        if not _action_eligible(operation, status):
            raise LifecycleError("Reconcile the existing feedback status before retrying.")
        if "fixer" in changes or "fixer_actor" in changes:
            raise LifecycleError("Omit fixer and fixer_actor when validating another worker's feedback.")
        return
    if changes["status"] == "closed":
        _require_close(connection, feedback_id, login, claim_id, report, prs, now)


def _require_close(connection, feedback_id, login, claim_id, report, prs, now):
    tracked = connection.execute("""
        SELECT pr_number,state,generation,github_login,lease_expires_at FROM pr_workflow
        WHERE feedback_id=%s AND state NOT IN ('closed','cancelled')
    """, (feedback_id,)).fetchall()
    if tracked and not any(
        entry["pr_number"] in prs and entry["state"] == "validation_in_progress"
        and entry["github_login"] == login and entry["lease_expires_at"] > now
        and entry["generation"] == claim_id
        for entry in tracked
    ):
        raise _claim_required("a verified active workflow validation generation is required")
    jobs = connection.execute(
        """
        SELECT * FROM pr_lifecycle_jobs
        WHERE job_type = 'post_merge_verification'
          AND (feedback_id = %s OR pr_number = ANY(%s))
        ORDER BY pr_number
        """,
        (feedback_id, sorted(prs)),
    ).fetchall()
    own = [job for job in jobs if job["feedback_id"] == feedback_id]
    if not prs and not own:
        return
    if not own:
        if jobs:
            raise _claim_required("the linked PR's post_merge_verification job belongs to a different feedback item")
        listed = ", ".join(f"#{number}" for number in sorted(prs))
        raise _claim_required(f"no post_merge_verification job exists for PR {listed}")
    problems = []
    for job in own:
        label = f"PR #{job['pr_number']}"
        if job["owner_login"] != login:
            problems.append(f"the {label} post_merge_verification job is owned by another contributor")
            continue
        fixer_actor = (report["fixer_actor"] or "").strip().casefold()
        if fixer_actor and job["actor"] != fixer_actor:
            problems.append(f"the {label} post_merge_verification job belongs to a different fixer actor")
            continue
        if claim_id is not None and job["generation"] != claim_id:
            problems.append(f"claim_id is stale or does not match the current {label} claim generation")
            continue
        if job["completed_at"] is not None or _active(job, now):
            return
        if job["worker_id"] is None:
            problems.append(f"the {label} post_merge_verification job is not currently claimed")
        else:
            problems.append(f"the {label} post_merge_verification lease has expired")
    raise _claim_required("; ".join(problems))


def _review_visible_to_owner(connection, review, login, actor):
    """The PR lifecycle owner may read (not mutate) the review row of its own PR."""
    owners = connection.execute(
        "SELECT owner_login, actor FROM pr_lifecycle_jobs WHERE pr_number = %s AND job_type <> %s",
        (review["pr_number"], REVIEW),
    ).fetchall()
    if any(owner["owner_login"] == login and owner["actor"] == actor for owner in owners):
        return True
    try:
        _feedback(connection, review["feedback_id"], login, actor)
        return True
    except LifecycleError:
        return False


def dispatch(name: str, args: dict, login: str, *, identity=None, transaction=None, repair_raw=None, repair_comments=None) -> dict:
    """Route an MCP call under the already authenticated, approved GitHub login."""
    definition = _DEFINITIONS.get(name)
    if definition is None or not isinstance(args, dict):
        raise LifecycleError("Unknown PR lifecycle call.")
    unknown = set(args) - set(definition["properties"])
    missing = set(definition["required"]) - set(args)
    if unknown:
        raise LifecycleError("Unknown PR lifecycle argument.")
    if missing:
        raise LifecycleError("Missing argument: " + ", ".join(sorted(missing)))
    if not isinstance(login, str) or not login.strip():
        raise LifecycleError("Authenticated GitHub login required.")
    login = login.strip().casefold()
    if identity is not None and identity.login.casefold() != login:
        raise LifecycleError("Authenticated GitHub identity does not match login.")
    actor = _actor(args["actor"])
    from contextlib import nullcontext
    with (nullcontext(transaction) if transaction is not None else get_connection()) as connection:
        if name == "list_repair_delegations":
            if not is_mcp_owner(identity, connection=connection):
                raise LifecycleError("Repair delegation requires an authenticated active Owner.")
            rows = connection.execute("""
                SELECT pr_number, feedback_id, owner_login, owner_actor, enabled, updated_at
                FROM pr_repair_delegations WHERE enabled = TRUE ORDER BY pr_number
            """).fetchall()
            return {"delegations": [_serialize(row) for row in rows]}
        if name == "list_pr_jobs":
            limit = _positive_int(args.get("limit", 50), "limit", 200)
            validator_id = identity.user_id if is_mcp_owner(identity, connection=connection) else None
            rows = connection.execute("""
                SELECT * FROM pr_lifecycle_jobs WHERE (owner_login = %s AND actor = %s)
                   OR (job_type = 'post_merge_verification' AND executor_login = %s
                       AND executor_actor = %s AND executor_github_user_id = %s)
                ORDER BY updated_at DESC, pr_number, job_type LIMIT %s
            """, (login, actor, login, actor, validator_id, limit)).fetchall()
            return {"jobs": [_serialize(row) for row in rows]}
        pr_number = _positive_int(args["pr_number"], "pr_number")
        job_type = _choice(args["job_type"], "job_type", INPUT_JOB_TYPES)
        job_type = JOB_TYPE_ALIASES.get(job_type, job_type)
        if name == "get_pr_job":
            row = _get(connection, pr_number, job_type)
            if row is not None and job_type == REVIEW:
                if row["owner_login"] != login and not _review_visible_to_owner(connection, row, login, actor):
                    row = None
            elif row is not None and (row["owner_login"] != login or row["actor"] != actor):
                if job_type == POST_MERGE and _is_delegate(connection, row, login, actor, identity):
                    return {"job": _serialize(row)}
                setting = _delegation(connection, pr_number) if job_type == READY else None
                if not (job_type == READY and is_mcp_owner(identity, connection=connection)
                        and (_executor(row, login, actor, identity) or (setting and setting["enabled"]))):
                    row = None
            return {"job": _serialize(row)}
        raw = repair_raw
        comments = repair_comments
        if job_type == READY and transaction is None:
            if name == "claim_pr_job":
                fid = _positive_int(args["feedback_id"], "feedback_id")
                # This preliminary unlocked read only determines whether to fetch GitHub.
                # The atomic claim independently locks and rechecks feedback, role and toggle.
                report = connection.execute("""
                    SELECT fixer, fixer_actor FROM private_feedback WHERE id = %s
                    UNION ALL SELECT fixer, fixer_actor FROM feedback WHERE id = %s LIMIT 1
                """, (fid, fid)).fetchone()
                if (report is None or (report["fixer"] or "").strip().casefold() != f"{login} (github)"
                        or (report["fixer_actor"] or "").strip().casefold() != actor):
                    if identity is None:
                        raise LifecycleError("Feedback must be assigned to this GitHub login and fixer actor.")
                    setting = _delegation(connection, pr_number)
                    existing = connection.execute("""
                        SELECT * FROM pr_lifecycle_jobs
                        WHERE pr_number = %s AND job_type = %s
                    """, (pr_number, READY)).fetchone()
                    if not ((setting and setting["enabled"]) or (existing and existing["executor_login"] is not None and _executor(existing, login, actor, identity))):
                        raise LifecycleError("This PR repair delegation is disabled.")
                    allowed = connection.execute("""
                        SELECT 1 FROM approved_contributors WHERE github_login_lower = %s
                          AND role = 'owner' AND status = 'active'
                          AND (mcp_github_user_id IS NULL OR mcp_github_user_id = %s)
                    """, (login, identity.user_id)).fetchone()
                    if not allowed:
                        raise LifecycleError("Repair delegation requires an authenticated active Owner.")
                    raw = _fetch_repair_pr(pr_number)
                    review = connection.execute("""
                        SELECT * FROM pr_lifecycle_jobs WHERE pr_number = %s AND job_type = %s
                    """, (pr_number, REVIEW)).fetchone()
                    if not _repair_eligible(connection, raw, existing, review, _sha(args["head_sha"]), None):
                        # Fetch only for a new delegated repair, never while the advisory lock is held.
                        if not (existing is not None and existing["executor_login"] is not None
                                and _executor(existing, login, actor, identity)
                                and existing["worker_id"] == args["worker_id"]
                                and existing["invocation_id"] == args["invocation_id"]):
                            comments = _fetch_repair_comments(pr_number)
            elif args.get("action") in (PUSH_REPAIR, "mark_ready"):
                row = connection.execute("""
                    SELECT executor_login FROM pr_lifecycle_jobs WHERE pr_number = %s AND job_type = %s
                """, (pr_number, READY)).fetchone()
                if args.get("action") == PUSH_REPAIR or (row and row["executor_login"] is not None):
                    raw = _fetch_repair_pr(pr_number)
        if name == "claim_pr_job":
            return _claim(connection, login, actor, pr_number, job_type, args, identity, raw, comments, coordinated=transaction is not None)
        return _mutate(connection, name, login, actor, pr_number, job_type, args, identity, raw)
