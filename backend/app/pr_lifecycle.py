"""Cooperative PR lifecycle claims, backed by PostgreSQL, not process locks.

Only the two review/verification jobs are coordinated here. The worker still
verifies GitHub state and performs external mutations using its own connector.
An action marker is durable and deliberately survives lease expiry: another
worker must never repeat an external operation whose outcome is uncertain.
"""
from datetime import datetime, timedelta, timezone
import re

from app.db import get_connection
from tools.feedback import normalize_actor_slug

REPOSITORY = "Jayesh-Gaming-World/Game-Arena"
LEASE_SECONDS = {"ready_for_review": 600, "post_merge_verification": 1200}
CLOUD_DELAY_SECONDS = 300
JOB_TYPES = ("ready_for_review", "post_merge_verification")
WORKER_IDS = ("local-primary", "cloud-standby")
ACTIONS = {
    "ready_for_review": ("mark_ready",),
    "post_merge_verification": ("mark_fixed", "sync_fork", "close_feedback"),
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
                job_type TEXT NOT NULL CHECK (job_type IN ('ready_for_review', 'post_merge_verification')),
                feedback_id INTEGER NOT NULL CHECK (feedback_id > 0),
                owner_login TEXT NOT NULL,
                actor TEXT NOT NULL,
                head_sha TEXT NOT NULL,
                eligible_at TIMESTAMPTZ NOT NULL,
                generation BIGINT NOT NULL CHECK (generation > 0),
                worker_id TEXT CHECK (worker_id IN ('local-primary', 'cloud-standby')),
                invocation_id TEXT,
                lease_expires_at TIMESTAMPTZ,
                active_action TEXT CHECK (active_action IN ('mark_ready', 'mark_fixed', 'sync_fork', 'close_feedback')),
                action_started_at TIMESTAMPTZ,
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
        # A database constraint backs up the transactional fork reservation.
        connection.execute("""
            CREATE UNIQUE INDEX IF NOT EXISTS pr_lifecycle_one_fork_sync
            ON pr_lifecycle_jobs (owner_login) WHERE active_action = 'sync_fork'
        """)
        connection.execute("""
            CREATE INDEX IF NOT EXISTS pr_lifecycle_owner_jobs
            ON pr_lifecycle_jobs (owner_login, actor, updated_at DESC)
        """)


def _field(kind: str, **kwargs) -> dict:
    return {"type": kind, **kwargs}


ACTOR = _field("string", minLength=1, maxLength=80, description="Lifecycle-Owner actor slug.")
PR_NUMBER = _field("integer", minimum=1, maximum=2_147_483_647)
JOB_TYPE = _field("string", enum=list(JOB_TYPES))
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
}
CHECKPOINT = _field("string", maxLength=CHECKPOINT_MAX, description="Non-secret recovery note.")
ACTION = _field("string", enum=["mark_ready", "mark_fixed", "sync_fork", "close_feedback"])


def _tool(name, title, description, properties, required, read_only=False):
    return dict(name=name, title=title, description=description, properties=properties,
                required=tuple(required), read_only=read_only)


TOOL_DEFINITIONS = [
    _tool("list_pr_jobs", "List PR lifecycle jobs",
          "List your own coordination records for an actor. Never store secrets in checkpoints.",
          {"actor": ACTOR, "limit": _field("integer", minimum=1, maximum=200, default=50)},
          ("actor",), True),
    _tool("get_pr_job", "Get PR lifecycle job",
          "Read your own PR coordination record; it is not proof of GitHub state.",
          IDENTITY, IDENTITY, True),
    _tool("claim_pr_job", "Claim PR lifecycle job",
          "Atomically claim a verified eligible PR for 10 minutes (ready) or 20 minutes (post-merge). "
          "Reconcile GitHub state before "
          "mutations. A Cloud claim needs five minutes of eligibility. An unresolved action blocks takeover.",
          {**IDENTITY, "feedback_id": PR_NUMBER,
           "head_sha": _field("string", pattern="^[0-9a-fA-F]{40}$"),
           "worker_id": PROOF["worker_id"], "invocation_id": PROOF["invocation_id"],
           "eligible_at": _field("string", format="date-time",
                                 description="UTC eligibility time verified from GitHub, not a hint to bypass CI.")},
          (*IDENTITY, "feedback_id", "head_sha", "worker_id", "invocation_id", "eligible_at")),
    _tool("renew_pr_claim", "Renew PR claim",
          "Renew an unexpired claim for its job duration (10 minutes ready; 20 minutes post-merge) "
          "using the exact claim proof.",
          {**PROOF, "checkpoint": CHECKPOINT}, PROOF),
    _tool("release_pr_claim", "Release PR claim",
          "Release an unexpired claim with no unresolved action. Other workers can resume after reconciliation.",
          {**PROOF, "checkpoint": CHECKPOINT}, PROOF),
    _tool("complete_pr_job", "Complete PR job",
          "Complete a verified job that has no unresolved action. Post-merge completion requires closed feedback.",
          {**PROOF, "checkpoint": CHECKPOINT}, PROOF),
    _tool("begin_pr_action", "Lock PR action",
          "Reserve one external mutation before invoking the GitHub or Feedback connector. "
          "An unresolved action remains locked even after lease expiry. Fork sync is exclusive per login.",
          {**PROOF, "action": ACTION, "checkpoint": CHECKPOINT}, (*PROOF, "action")),
    _tool("finish_pr_action", "Record verified PR action outcome",
          "Clear only your exact in-flight action after independently verifying its outcome. "
          "Never clear an uncertain action; the original invocation may finish after expiry using its exact proof.",
          {**PROOF, "action": ACTION, "checkpoint": CHECKPOINT,
           "verified": _field("boolean", const=True, description="True only after verified outcome.")},
          (*PROOF, "action", "verified")),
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
        if key == "invocation_id" and not own_proof:
            continue  # Other workers do not receive the original invocation proof.
        value[key] = item.isoformat() if isinstance(item, datetime) else item
    return value


def _lock(connection):
    # Clock is read *after* taking the lock, not at transaction start.
    connection.execute("SELECT pg_advisory_xact_lock(%s, %s)", (LOCK_NAMESPACE, LOCK_KEY))
    return connection.execute("SELECT clock_timestamp() AS now").fetchone()["now"]


def _feedback(connection, feedback_id, login, actor):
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
    if (row is None or (row["fixer"] or "").strip().casefold() != f"{login} (github)"
            or (row["fixer_actor"] or "").strip().casefold() != actor):
        raise LifecycleError("Feedback must be assigned to this GitHub login and fixer actor.")
    return row["status"]


def _get(connection, pr_number, job_type):
    return connection.execute(
        "SELECT * FROM pr_lifecycle_jobs WHERE pr_number = %s AND job_type = %s",
        (pr_number, job_type),
    ).fetchone()


def _owned(row, login, actor):
    if row is None or row["owner_login"] != login or row["actor"] != actor:
        raise LifecycleError("No matching PR job for this GitHub login and actor.")


def _active(row, now):
    return row["lease_expires_at"] is not None and row["lease_expires_at"] > now


def _denied(reason, row=None):
    return {"acquired": False, "reason": reason, "job": _serialize(row)}


def _claim(connection, login, actor, pr_number, job_type, args):
    feedback_id = _positive_int(args["feedback_id"], "feedback_id")
    head_sha = _sha(args["head_sha"])
    worker = _choice(args["worker_id"], "worker_id", WORKER_IDS)
    invocation = _invocation(args["invocation_id"])
    eligible = _eligible_at(args["eligible_at"])
    now = _lock(connection)
    if eligible > now:
        raise LifecycleError("eligible_at cannot be in the future.")
    status = _feedback(connection, feedback_id, login, actor)
    eligible_statuses = ("in_progress",) if job_type == "ready_for_review" else ("in_progress", "fixed")
    if status not in eligible_statuses:
        raise LifecycleError("Feedback status is not eligible for this job type.")
    rows = connection.execute(
        "SELECT * FROM pr_lifecycle_jobs WHERE pr_number = %s", (pr_number,)
    ).fetchall()
    row = None
    for other in rows:
        _owned(other, login, actor)
        if other["feedback_id"] != feedback_id:
            raise LifecycleError("PR is already associated with a different feedback item.")
        if other["job_type"] == job_type:
            row = other
        elif other["active_action"] or _active(other, now):
            return _denied("pr_busy")
    if row is not None:
        changed_revision = row["head_sha"] != head_sha
        if row["active_action"]:
            return _denied("action_in_flight", row)
        if _active(row, now):
            if (not changed_revision and row["worker_id"] == worker
                    and row["invocation_id"] == invocation):
                return {"acquired": True, "reason": "already_acquired", "job": _serialize(row, own_proof=True)}
            return _denied("busy", row)
        if row["completed_at"] is not None:
            if job_type != "ready_for_review" or not changed_revision:
                return _denied("completed", row)
            if eligible <= row["completed_at"]:
                raise LifecycleError("New ready revision must have fresh eligibility evidence.")
        if changed_revision and job_type == "post_merge_verification":
            raise LifecycleError("Post-merge job is bound to its original merge revision.")
        if not changed_revision:
            # Preserve the first eligibility timestamp for a revision.
            eligible = row["eligible_at"]
    if worker == "cloud-standby" and now - eligible < timedelta(seconds=CLOUD_DELAY_SECONDS):
        return _denied("too_soon", row)
    expires = now + timedelta(seconds=LEASE_SECONDS[job_type])
    if row is None:
        row = connection.execute("""
            INSERT INTO pr_lifecycle_jobs
                (pr_number, job_type, feedback_id, owner_login, actor, head_sha, eligible_at,
                 generation, worker_id, invocation_id, lease_expires_at, updated_at)
            VALUES (%s, %s, %s, %s, %s, %s, %s, 1, %s, %s, %s, %s)
            RETURNING *
        """, (pr_number, job_type, feedback_id, login, actor, head_sha, eligible,
              worker, invocation, expires, now)).fetchone()
    else:
        checkpoint = None if row["head_sha"] != head_sha else row["checkpoint"]
        verified = None if row["head_sha"] != head_sha else row["last_verified_action"]
        row = connection.execute("""
            UPDATE pr_lifecycle_jobs
               SET head_sha = %s, eligible_at = %s, generation = generation + 1,
                   worker_id = %s, invocation_id = %s, lease_expires_at = %s,
                   completed_at = NULL, checkpoint = %s, last_verified_action = %s, updated_at = %s
             WHERE pr_number = %s AND job_type = %s
             RETURNING *
        """, (head_sha, eligible, worker, invocation, expires, checkpoint, verified, now,
              pr_number, job_type)).fetchone()
    return {"acquired": True, "reason": "acquired", "job": _serialize(row, own_proof=True)}


def _mutate(connection, name, login, actor, pr_number, job_type, args):
    worker = _choice(args["worker_id"], "worker_id", WORKER_IDS)
    invocation = _invocation(args["invocation_id"])
    generation = _positive_int(args["generation"], "generation", 9_223_372_036_854_775_807)
    checkpoint = _checkpoint(args)
    now = _lock(connection)
    row = _get(connection, pr_number, job_type)
    _owned(row, login, actor)
    if (row["worker_id"], row["invocation_id"], row["generation"]) != (worker, invocation, generation):
        raise LifecycleError("Claim proof is stale or incorrect.")
    status = _feedback(connection, row["feedback_id"], login, actor)
    # Finish is the sole expired-lease exception: an unresolved action is not
    # released by expiry, and only the exact original invocation can resolve it.
    if name != "finish_pr_action" and not _active(row, now):
        raise LifecycleError("Lease has expired; stop writing and reconcile.")
    if name == "begin_pr_action":
        action = _choice(args["action"], "action", ACTIONS[job_type])
        if row["active_action"]:
            raise LifecycleError("An action is already in flight; reconcile without repeating it.")
        if ((action in ("mark_ready", "mark_fixed") and status != "in_progress")
                or (action in ("sync_fork", "close_feedback") and status != "fixed")):
            raise LifecycleError("Feedback status is not eligible for this action.")
        if action == "sync_fork":
            existing = connection.execute(
                "SELECT 1 FROM pr_lifecycle_jobs WHERE owner_login = %s AND active_action = 'sync_fork'",
                (login,),
            ).fetchone()
            if existing:
                raise LifecycleError("Fork sync is already locked for this contributor.")
        row = connection.execute("""
            UPDATE pr_lifecycle_jobs SET active_action = %s, action_started_at = %s,
                checkpoint = COALESCE(%s, checkpoint), updated_at = %s
            WHERE pr_number = %s AND job_type = %s RETURNING *
        """, (action, now, checkpoint, now, pr_number, job_type)).fetchone()
    elif name == "finish_pr_action":
        action = _choice(args["action"], "action", ACTIONS[job_type])
        if args["verified"] is not True:
            raise LifecycleError("verified must be true after observing the exact external outcome.")
        if row["active_action"] != action:
            raise LifecycleError("This action is not in flight; reconcile the current record.")
        if ((action == "mark_fixed" and status not in ("fixed", "closed"))
                or (action == "close_feedback" and status != "closed")):
            raise LifecycleError("Feedback outcome has not been verified; action remains locked.")
        row = connection.execute("""
            UPDATE pr_lifecycle_jobs SET active_action = NULL, action_started_at = NULL,
                last_verified_action = %s, checkpoint = COALESCE(%s, checkpoint), updated_at = %s
            WHERE pr_number = %s AND job_type = %s RETURNING *
        """, (action, checkpoint, now, pr_number, job_type)).fetchone()
    elif name == "renew_pr_claim":
        if status not in ("in_progress", "fixed", "closed"):
            raise LifecycleError("Feedback status is not eligible to renew.")
        row = connection.execute("""
            UPDATE pr_lifecycle_jobs SET lease_expires_at = %s,
                checkpoint = COALESCE(%s, checkpoint), updated_at = %s
            WHERE pr_number = %s AND job_type = %s RETURNING *
        """, (now + timedelta(seconds=LEASE_SECONDS[job_type]), checkpoint, now, pr_number, job_type)).fetchone()
    else:
        if row["active_action"]:
            raise LifecycleError("Cannot release or complete an unresolved action.")
        if name == "complete_pr_job":
            if job_type == "post_merge_verification" and status != "closed":
                raise LifecycleError("Post-merge completion requires closed feedback.")
            if job_type == "ready_for_review":
                if status not in ("in_progress", "fixed", "closed"):
                    raise LifecycleError("Feedback status is not eligible to complete.")
                if row["last_verified_action"] != "mark_ready":
                    raise LifecycleError("Ready completion requires a verified mark_ready action.")
        row = connection.execute("""
            UPDATE pr_lifecycle_jobs SET worker_id = NULL, invocation_id = NULL,
                lease_expires_at = NULL, completed_at = %s,
                checkpoint = COALESCE(%s, checkpoint), updated_at = %s
            WHERE pr_number = %s AND job_type = %s RETURNING *
        """, (now if name == "complete_pr_job" else None, checkpoint, now,
              pr_number, job_type)).fetchone()
    return {"job": _serialize(row, own_proof=True)}


def dispatch(name: str, args: dict, login: str) -> dict:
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
    actor = _actor(args["actor"])
    with get_connection() as connection:
        if name == "list_pr_jobs":
            limit = _positive_int(args.get("limit", 50), "limit", 200)
            rows = connection.execute("""
                SELECT * FROM pr_lifecycle_jobs WHERE owner_login = %s AND actor = %s
                ORDER BY updated_at DESC, pr_number, job_type LIMIT %s
            """, (login, actor, limit)).fetchall()
            return {"jobs": [_serialize(row) for row in rows]}
        pr_number = _positive_int(args["pr_number"], "pr_number")
        job_type = _choice(args["job_type"], "job_type", JOB_TYPES)
        if name == "get_pr_job":
            row = _get(connection, pr_number, job_type)
            if row is not None and (row["owner_login"] != login or row["actor"] != actor):
                row = None
            return {"job": _serialize(row)}
        if name == "claim_pr_job":
            return _claim(connection, login, actor, pr_number, job_type, args)
        return _mutate(connection, name, login, actor, pr_number, job_type, args)
