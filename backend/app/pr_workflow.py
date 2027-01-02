"""Durable PR queue. A GitHub hint can wake work, never authorize it.

All transitions run under the lifecycle advisory lock. External I/O is done
before that lock. The claim tables remain authoritative for worker proofs.
"""
from datetime import timedelta

from app import agent_management, agent_work, pr_lifecycle as jobs
from app.contributors import is_mcp_owner
from app.db import get_connection
from app.pr_lifecycle import LifecycleError

STAGES = {jobs.DRAFT: "draft", jobs.READY: "change", jobs.REVIEW: "review",
          jobs.MERGE: "merge", jobs.POST_MERGE: "validation"}
RETRY = timedelta(minutes=3)
TERMINAL = {"closed", "follow_up_required", "cancelled"}
BUILD = {"draft", "change"}


def initialize(conn):
    conn.execute("""
        CREATE TABLE IF NOT EXISTS pr_workflow (
            pr_number INTEGER PRIMARY KEY, feedback_id INTEGER NOT NULL,
            owner_login TEXT NOT NULL, owner_actor TEXT NOT NULL,
            fixer_login TEXT NOT NULL, fixer_actor TEXT NOT NULL,
            head_sha TEXT NOT NULL, state TEXT NOT NULL,
            last_checked_at TIMESTAMPTZ, next_check_at TIMESTAMPTZ NOT NULL,
            reason TEXT, updated_at TIMESTAMPTZ NOT NULL,
            generation BIGINT, worker_id TEXT, github_login TEXT, actor TEXT,
            performer_role TEXT, started_at TIMESTAMPTZ, last_renewed_at TIMESTAMPTZ,
            lease_expires_at TIMESTAMPTZ, source TEXT,
            CHECK ((state LIKE '%_in_progress') = (lease_expires_at IS NOT NULL))
        )
    """)
    conn.execute("CREATE INDEX IF NOT EXISTS pr_workflow_due ON pr_workflow (state,next_check_at)")
    conn.execute("""
        CREATE TABLE IF NOT EXISTS dev_lifecycle_log (
            id BIGSERIAL PRIMARY KEY, feedback_id INTEGER NOT NULL, pr_number INTEGER NOT NULL,
            stage TEXT NOT NULL, action TEXT NOT NULL, from_state TEXT, to_state TEXT NOT NULL,
            github_login TEXT, actor TEXT, worker_id TEXT, generation BIGINT, head_sha TEXT NOT NULL,
            performer_role TEXT NOT NULL CHECK (performer_role IN ('maintainer','contributor','system')),
            started_at TIMESTAMPTZ, last_renewed_at TIMESTAMPTZ, finished_at TIMESTAMPTZ,
            expired_at TIMESTAMPTZ, duration_seconds DOUBLE PRECISION, outcome TEXT,
            details TEXT, created_at TIMESTAMPTZ NOT NULL
        )
    """)
    conn.execute("CREATE INDEX IF NOT EXISTS dev_lifecycle_pr ON dev_lifecycle_log (pr_number,id DESC)")
    conn.execute("CREATE INDEX IF NOT EXISTS dev_lifecycle_feedback ON dev_lifecycle_log (feedback_id,id DESC)")
    conn.execute("""
        CREATE TABLE IF NOT EXISTS pr_workflow_hints (
            pr_number INTEGER PRIMARY KEY, due_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
        )
    """)


def _get(conn, number):
    return conn.execute("SELECT * FROM pr_workflow WHERE pr_number=%s", (number,)).fetchone()


MERGE_APP_LOGIN = "game-arena-vs-merge-bot[bot]"
MERGE_APP_ID = 6481788
MERGE_APP_INSTALLATION_ID = 199830389
MERGE_APP_OWNER_LOGIN = "vsundramurthy"


def was_builder(conn, pr_number, login):
    return conn.execute("""
        SELECT 1 FROM dev_lifecycle_log WHERE pr_number=%s AND github_login=%s
        AND stage IN ('draft','change') AND action IN ('claimed','takeover','head_changed') LIMIT 1
    """, (pr_number, login.casefold())).fetchone() is not None


def was_actor_builder(conn, pr_number, login, actor, *, head_sha=None):
    if head_sha:
        return conn.execute("""
            SELECT 1 FROM dev_lifecycle_log WHERE pr_number=%s AND github_login=%s AND actor=%s
            AND head_sha=%s AND stage IN ('draft','change')
            AND action IN ('claimed','takeover','head_changed') LIMIT 1
        """, (pr_number, login.casefold(), actor.casefold(), head_sha)).fetchone() is not None
    return conn.execute("""
        SELECT 1 FROM dev_lifecycle_log WHERE pr_number=%s AND github_login=%s AND actor=%s
        AND stage IN ('draft','change') AND action IN ('claimed','takeover','head_changed') LIMIT 1
    """, (pr_number, login.casefold(), actor.casefold())).fetchone() is not None


def feedback_status(conn, pr_number, feedback_id, owner_login, owner_actor):
    row = _get(conn, pr_number)
    if row:
        if (row["feedback_id"], row["owner_login"], row["owner_actor"]) != (feedback_id, owner_login, owner_actor):
            raise LifecycleError("PR ownership or feedback changed. Reconcile before acting.")
        owner_login, owner_actor = row["fixer_login"], row["fixer_actor"]
    return jobs._feedback(conn, feedback_id, owner_login, owner_actor)


def _stage(row):
    return row["state"].split("_", 1)[0]


def _record(conn, row, action, now, *, target=None, outcome=None, details=None, performer=None):
    dropped = outcome == "dropped"
    end = row["lease_expires_at"] if dropped else now if outcome else None
    elapsed = (end - row["started_at"]).total_seconds() if end and row["started_at"] else None
    login, actor, role = performer or (row["github_login"], row["actor"], row["performer_role"] or "system")
    conn.execute("""
        INSERT INTO dev_lifecycle_log
          (feedback_id,pr_number,stage,action,from_state,to_state,github_login,actor,worker_id,
           generation,head_sha,performer_role,started_at,last_renewed_at,finished_at,expired_at,
           duration_seconds,outcome,details,created_at)
        VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)
    """, (row["feedback_id"], row["pr_number"], _stage(row), action, row["state"],
          target or row["state"], login, actor, row["worker_id"], row["generation"], row["head_sha"],
          role, row["started_at"], row["last_renewed_at"], None if dropped else end,
          end if dropped else None, elapsed, outcome, details, now))


def _create(conn, live, state, now):
    number, fid = live["pr_number"], live["feedback_id"]
    owner, actor = live["owner_login"], live["owner_actor"]
    status = jobs._feedback(conn, fid, owner, actor)
    if status == "closed" and state == "validation_requested":
        state = "closed"
    row = conn.execute("""
        INSERT INTO pr_workflow(pr_number,feedback_id,owner_login,owner_actor,fixer_login,fixer_actor,
            head_sha,state,updated_at,next_check_at) VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s) RETURNING *
    """, (number, fid, owner, actor, owner, actor, live["head_sha"], state, now, now)).fetchone()
    _record(conn, row, "discovered", now)
    return row


def _move(conn, row, target, now, action, *, head=None, outcome=None, reason=None, due=None, performer=None):
    _record(conn, row, action, now, target=target, outcome=outcome, details=reason, performer=performer)
    return conn.execute("""
        UPDATE pr_workflow SET state=%s,head_sha=%s,updated_at=%s,next_check_at=%s,reason=%s,
            generation=NULL,worker_id=NULL,github_login=NULL,actor=NULL,performer_role=NULL,
            started_at=NULL,last_renewed_at=NULL,lease_expires_at=NULL,source=NULL
        WHERE pr_number=%s RETURNING *
    """, (target, head or row["head_sha"], now, due or now, reason, row["pr_number"])).fetchone()


def _expire(conn, row, now):
    if row and row["lease_expires_at"] and row["lease_expires_at"] <= now:
        return _move(conn, row, _stage(row)+"_requested", now, "expired", outcome="dropped",
                     reason="cooldown", due=row["lease_expires_at"] + RETRY)
    return row


def _waiting(row, now):
    return row["next_check_at"] > now


def _start(conn, row, stage, now, proof, performer, source, *, takeover=False):
    if _waiting(row, now):
        raise LifecycleError("Workflow cooldown or prerequisite retry is pending.")
    if row["lease_expires_at"] and (row["source"] != source or row["state"] != stage+"_in_progress"):
        raise LifecycleError("A different workflow claim is active.")
    login, actor, role = performer
    new = conn.execute("""
        UPDATE pr_workflow SET state=%s, generation=%s, worker_id=%s, github_login=%s, actor=%s,
          performer_role=%s, started_at=COALESCE(started_at,%s), lease_expires_at=%s,
          reason=NULL, updated_at=%s, source=%s, head_sha=%s WHERE pr_number=%s RETURNING *
    """, (stage+"_in_progress", proof["generation"], proof["worker_id"], login, actor, role,
          now, proof["lease_expires_at"], now, source, proof["head_sha"], row["pr_number"])).fetchone()
    event = "head_changed" if row["lease_expires_at"] else "takeover" if takeover else "claimed"
    _record(conn, {**new, "state": stage+"_requested" if not row["lease_expires_at"] else row["state"]},
            event, now, target=new["state"])
    return new


def _renew(conn, row, now, expires, role):
    new = conn.execute("""
        UPDATE pr_workflow SET last_renewed_at=%s,lease_expires_at=%s,updated_at=%s,performer_role=%s
        WHERE pr_number=%s RETURNING *
    """, (now, expires, now, role, row["pr_number"])).fetchone()
    _record(conn, new, "renewed", now)


def _check(conn, row, now, reason, performer, detail=None):
    blocked = reason and reason != "convert_to_draft"
    _record(conn, row, "deferred" if blocked else "checked", now, details=detail or reason, performer=performer)
    return conn.execute("""
        UPDATE pr_workflow SET last_checked_at=%s,next_check_at=%s,reason=%s,updated_at=%s
        WHERE pr_number=%s RETURNING *
    """, (now, now + RETRY if blocked else now, reason, now, row["pr_number"])).fetchone()


def _classify(live, row):
    state = live["state"]
    if state == "merged":
        return "validation_requested", live["merge_sha"], None
    head = live["head_sha"]
    if state == "closed":
        return "cancelled", head, None
    if state == "draft":
        change = (row and _stage(row) != "draft") or live["mergeable"] is False
        return ("change_requested" if change else "draft_requested"), head, None
    if (live["mergeable"] is False or live["ci"] == "failed" or live["verdict"] == "changes_requested"
            or (row and _stage(row) == "change" and row["head_sha"] == head)):
        return "change_requested", head, "convert_to_draft"
    merge = (row and _stage(row) == "merge" and row["head_sha"] == head and live["verdict"] == "approved")
    target = "merge_requested" if merge else "review_requested"
    if live["mergeable"] is not True or live["ci"] != "green":
        return target, head, "prerequisites"
    if merge and not (live["main_green"] and live["approvals"]):
        return target, head, "merge_prerequisites"
    return target, head, None


def _pending_action(conn, number):
    return conn.execute("""
        SELECT * FROM pr_lifecycle_jobs WHERE pr_number=%s AND active_action IS NOT NULL
    """, (number,)).fetchone()


def _retry_detail(live, reason):
    if reason == "prerequisites":
        if live["mergeable"] is not True:
            return "GitHub has not determined mergeability."
        return live.get("ci_blocker") or "Current-head CI has not been verified."
    if reason == "merge_prerequisites":
        blockers = []
        if not live["approvals"]:
            blockers.append(live.get("approval_blocker") or "Required approval is missing.")
        if not live["main_green"]:
            blockers.append(live.get("main_blocker") or "Main CI has not been verified.")
        return " ".join(blockers)


def _recover_closed_validation(conn, row, live, now):
    # Only repair the bookkeeping of an independently verified closure.
    # This path cannot close feedback or certify an unfinished validation.
    if (row["state"] != "validation_requested" or live["state"] != "merged"
            or row["head_sha"] != live["merge_sha"] or _pending_action(conn, row["pr_number"])
            or jobs._feedback_row(conn, row["feedback_id"])["status"] != "closed"):
        return None
    closed = conn.execute("""
        UPDATE pr_lifecycle_jobs SET worker_id=NULL,invocation_id=NULL,lease_expires_at=NULL,
               claimed_at=NULL,last_renewed_at=NULL,completed_at=%s,updated_at=%s
        WHERE pr_number=%s AND feedback_id=%s AND head_sha=%s AND job_type=%s
          AND last_verified_action='close_feedback' AND active_action IS NULL
          AND completed_at IS NULL AND lease_expires_at<=%s
        RETURNING generation
    """, (now, now, row["pr_number"], row["feedback_id"], row["head_sha"],
          jobs.POST_MERGE, now-RETRY)).fetchone()
    if closed:
        return _move(conn, dict(row, generation=closed["generation"]), "closed", now, "closure_reconciled")
    return None


def _retire_ready_after_merge(conn, row, live, now):
    # A verified merge of this exact head supersedes an interrupted Ready
    # handoff. Never replay the write or certify that the worker performed it.
    if (live["state"] != "merged" or not live["merge_sha"] or row["lease_expires_at"]
            or row["state"] not in ("draft_requested", "change_requested")
            or row["head_sha"] != live["head_sha"]):
        return
    retired = conn.execute("""
        UPDATE pr_lifecycle_jobs SET active_action=NULL,action_started_at=NULL,
            action_started_generation=NULL,action_retry_granted=false,action_retry_generation=NULL,
            worker_id=NULL,invocation_id=NULL,lease_expires_at=NULL,claimed_at=NULL,
            last_renewed_at=NULL,completed_at=%s,updated_at=%s
        WHERE pr_number=%s AND feedback_id=%s AND head_sha=%s AND job_type=%s
          AND completed_at IS NULL AND lease_expires_at<=%s
          AND (active_action='mark_ready' OR (active_action IS NULL AND last_verified_action='mark_ready'))
        RETURNING generation
    """, (now, now, row["pr_number"], row["feedback_id"], row["head_sha"],
          jobs.DRAFT if _stage(row) == "draft" else jobs.READY, now-RETRY)).fetchone()
    if retired:
        _record(conn, dict(row, generation=retired["generation"]), "ready_superseded_by_merge", now)


def _sync(conn, live, row, now, performer):
    if row and (row["state"] in TERMINAL or _waiting(row, now)):
        return row
    number = live["pr_number"]
    if row and conn.execute("""
        SELECT 1 FROM distributed_merge_reservations WHERE pr_number=%s AND state='reserved'
    """, (number,)).fetchone():
        return row
    if row:
        recovered = _recover_closed_validation(conn, row, live, now)
        if recovered:
            return recovered
        _retire_ready_after_merge(conn, row, live, now)
    if row and (_pending_action(conn, number) or conn.execute("""
        SELECT 1 FROM pr_lifecycle_jobs WHERE pr_number=%s AND completed_at IS NULL
        AND last_verified_action IN ('mark_ready','merge','close_feedback')
    """, (number,)).fetchone()):
        return row  # recovery always starts from the exact interrupted action
    target, head, reason = _classify(live, row)
    if row and row["lease_expires_at"]:
        # A verified superseding head or a send-back invalidates ongoing review.
        # A reserved GitHub mutation above is always reconciled first.
        if (row["source"] != "lifecycle" or _stage(row) not in ("review", "merge")
                or (row["head_sha"] == head and target not in ("change_requested","cancelled"))):
            return row
        conn.execute("""UPDATE pr_lifecycle_jobs SET worker_id=NULL,invocation_id=NULL,
                     lease_expires_at=NULL,claimed_at=NULL,last_renewed_at=NULL,updated_at=%s
                     WHERE pr_number=%s AND job_type=%s AND generation=%s AND active_action IS NULL""",
                     (now, number, jobs.MERGE if _stage(row) == "merge" else jobs.REVIEW, row["generation"]))
        row = _move(conn, row, target, now, "invalidated", outcome="released", head=head)
    if not row:
        row = _create(conn, {**live, "head_sha": head}, target, now)
    elif row["head_sha"] != head or row["state"] != target:
        row = _move(conn, row, target, now, "reconciled", head=head, performer=performer)
    return _check(conn, row, now, reason, performer, _retry_detail(live, reason))


def distributed_event(conn, stage, event, data, now):
    """Mirror the authoritative distributed claim without creating a second lock."""
    number = data["pr_number"]
    row = _expire(conn, _get(conn, number), now)
    if row is None:
        if stage == "merge":
            binding = conn.execute("SELECT * FROM distributed_review_claims WHERE pr_number=%s",
                                   (number,)).fetchone()
            if not binding:
                # Reconciliation of a pre-migration maintainer reservation.
                if event not in ("merged", "reconciled", "aborted"):
                    raise LifecycleError("Missing independent review.")
                binding = dict(data, owner_login=data["ci_login"], owner_actor=data["ci_actor"])
        else:
            binding = data
        row = _create(conn, binding, stage+"_requested", now)
    if row["feedback_id"] != data["feedback_id"]:
        raise LifecycleError("Different feedback for this workflow.")
    prefix = "ci" if stage == "merge" else "reviewer"
    performer = (data.get("recovery_login") or data[prefix+"_login"],
                 data.get("recovery_actor") or data[prefix+"_actor"], "maintainer")
    if (event == "claimed" and row["state"] == "review_in_progress" and row["source"] == "distributed"
            and row["head_sha"] != data["head_sha"]):
        row = _move(conn, row, "review_requested", now, "head_changed", head=data["head_sha"], outcome="released")
    if event in ("claimed", "reserved"):
        if row["state"] in TERMINAL or row["lease_expires_at"] or _waiting(row, now):
            raise LifecycleError("Workflow busy, complete or waiting for retry.")
        if stage == "merge" and (row["head_sha"] != data["head_sha"] or row["state"] != "merge_requested"):
            raise LifecycleError("Merge needs the current reviewed head.")
        proof = dict(data, worker_id=data[prefix+"_environment"])
        _start(conn, row, stage, now, proof, performer, "distributed", takeover=row["reason"] == "cooldown")
        return
    if event == "verdict_dismissed":
        if not row["lease_expires_at"] and row["head_sha"] == data["head_sha"] and row["state"] == "merge_requested":
            _move(conn, row, "review_requested", now, event, performer=performer)
        return
    if row["lease_expires_at"]:
        if (row["source"], _stage(row), row["generation"]) != ("distributed", stage, data["generation"]):
            raise LifecycleError("Workflow generation changed.")
    elif stage != "merge" or event not in ("merged", "reconciled", "aborted"):
        raise LifecycleError("Expired or missing distributed claim.")
    if event == "renewed":
        _renew(conn, row, now, data["lease_expires_at"], "maintainer")
        return
    target = {"released": "review_requested", "merged": "validation_requested",
              "aborted": "merge_requested", "reconciled": "review_requested" if data.get("observed_open") else "cancelled",
              "verdict_submitted": "merge_requested" if data.get("verdict") == "approved" else "change_requested"}[event]
    head = data.get("merge_commit_sha") or data.get("observed_head_sha")
    outcome = "released" if event in ("released", "aborted") else "completed"
    _move(conn, row, target, now, event, head=head, outcome=outcome if row["started_at"] else None,
          performer=performer)


def hint(event, payload):
    """Receive only signature-verified webhook hints. Early wakes never shorten a cooldown."""
    if (not isinstance(payload, dict) or not isinstance(payload.get("repository"), dict)
            or payload["repository"].get("full_name") != jobs.REPOSITORY):
        return
    main = event == "push" and payload.get("ref") == "refs/heads/main"
    run = payload.get("workflow_run") if event == "workflow_run" else None
    if isinstance(run, dict):
        main = run.get("head_branch") == "main" and run.get("event") == "push"
        pulls = run.get("pull_requests")
    elif event in ("pull_request", "pull_request_review"):
        pulls = [payload.get("pull_request")]
    else:
        pulls = []
    numbers = {p["number"] for p in (pulls if isinstance(pulls, list) else [])[:100]
               if isinstance(p, dict) and type(p.get("number")) is int and 0 < p["number"] <= 2147483647}
    if not numbers and not main:
        return
    with get_connection() as conn:
        now = jobs._lock(conn)
        for number in numbers:
            conn.execute("""INSERT INTO pr_workflow_hints(pr_number,due_at) VALUES (%s,%s)
                ON CONFLICT (pr_number) DO UPDATE SET due_at=EXCLUDED.due_at""", (number, now))
        conn.execute("""
            UPDATE pr_workflow SET next_check_at=%s, updated_at=%s
            WHERE reason IN ('prerequisites','merge_prerequisites','feedback_unassigned','feedback_fixed')
              AND (pr_number=ANY(%s) OR (%s AND state='merge_requested'))
        """, (now, now, list(numbers), main))


def _authorized(row, performer):
    return performer[2] == "maintainer" or (row["fixer_login"], row["fixer_actor"]) == performer[:2]


def _handoff(conn, row, performer, now):
    login, actor, _ = performer
    previous = f"{row['fixer_login']} ({row['fixer_actor']})"
    for table in ("private_feedback", "feedback"):
        changed = conn.execute(f"""
            UPDATE {table} SET fixer=%s, fixer_actor=%s, updated_at=clock_timestamp() WHERE id=%s AND status='in_progress'
              AND lower(fixer)=%s AND lower(fixer_actor)=%s RETURNING id
        """, (f"{login} (GitHub)", actor, row["feedback_id"],
              row["fixer_login"]+" (github)", row["fixer_actor"])).fetchone()
        if changed:
            break
    else:
        raise LifecycleError("Feedback assignment changed during handoff.")
    conn.execute("""UPDATE pr_lifecycle_jobs SET owner_login=%s,actor=%s WHERE pr_number=%s
                    AND job_type IN ('draft_build','address_ci_failures','ready_for_review')""",
                 (login, actor, row["pr_number"]))
    row = conn.execute("""UPDATE pr_workflow SET fixer_login=%s,fixer_actor=%s
                          WHERE pr_number=%s RETURNING *""", (login, actor, row["pr_number"])).fetchone()
    _record(conn, row, "fixer_changed", now, performer=performer, details="Previous fixer "+previous)
    return row


def _observe(number, stage, login):
    from app.workflow_evidence import observe
    return observe(number, stage=stage, login=login)


def _refresh(number, performer):
    with get_connection() as conn:
        previous = _get(conn, number)
        if previous and _waiting(previous, jobs._lock(conn)):
            if performer[2] != "system" and not _authorized(previous, performer):
                raise LifecycleError("Contributor access is limited to your own work.")
            return previous
    if not previous and performer[2] in ("system", "maintainer"):
        from app.workflow_backfill import V1, backfill
        if number in V1:
            from app.workflow_evidence import import_binding
            candidate = import_binding(number)
            if candidate:
                with get_connection() as conn:
                    now = jobs._lock(conn)
                    inserted = backfill(conn, candidate, now)
                    if inserted:
                        return inserted
    live = _observe(number, None, None)
    with get_connection() as conn:
        now = jobs._lock(conn)
        row = _expire(conn, _get(conn, number), now)
        if performer[2] != "system" and not _authorized(row or {"fixer_login": live["owner_login"], "fixer_actor": live["owner_actor"]}, performer):
            raise LifecycleError("Contributor access is limited to your own work.")
        if row and (not previous or row["updated_at"] != previous["updated_at"]):
            return row
        feedback_status(conn, number, live["feedback_id"], live["owner_login"], live["owner_actor"])
        return _sync(conn, live, row, now, performer)


def _discover(stage, performer, limit):
    """Process a bounded batch of webhook deliveries and overdue retries before listing."""
    maintainer = performer[2] == "maintainer"
    if not maintainer and stage in ("review", "merge"):
        raise LifecycleError("Maintainers only.")
    _reconcile_due(performer, limit=min(3, limit))
    with get_connection() as conn:
        now = jobs._lock(conn)
        rows = conn.execute("""
            SELECT * FROM pr_workflow WHERE state=%s AND next_check_at<=%s
            AND COALESCE(reason,'') NOT IN ('feedback_unassigned','feedback_fixed','prerequisites','merge_prerequisites')
            AND (%s OR (fixer_login=%s AND fixer_actor=%s))
            ORDER BY next_check_at,pr_number LIMIT %s
        """, (stage+"_requested", now, maintainer, *performer[:2], limit)).fetchall()
        return {"jobs": [jobs._serialize(row) for row in rows]}


class ReviewBlocked(LifecycleError):
    """Only caller-safe fields may cross the MCP boundary."""

    def __init__(self, code, message, action, *, last_active_at=None):
        super().__init__(message)
        self.details = {"error_code": code, "message": message, "next_action": action}
        if last_active_at is not None:
            self.details["last_active_at"] = last_active_at.isoformat()


def _independent(conn, live, performer, *, via_app=None):
    login, actor, role = performer
    if role != "maintainer":
        raise ReviewBlocked("REVIEW_NOT_INDEPENDENT", "An independent maintainer is required.",
                            "Ask an independent maintainer to review this head.")
    if (via_app == MERGE_APP_LOGIN
            and live.get("author_login") == MERGE_APP_OWNER_LOGIN
            and live.get("owner_login") == MERGE_APP_OWNER_LOGIN):
        row = _get(conn, live["pr_number"])
        fixer_login = row["fixer_login"] if row else live["owner_login"]
        fixer_actor = row["fixer_actor"] if row else live["owner_actor"]
        if ((login, actor) == (live["owner_login"], live["owner_actor"])
                or (login, actor) == (fixer_login, fixer_actor)
                or was_actor_builder(conn, live["pr_number"], login, actor, head_sha=live.get("head_sha"))
                or was_builder(conn, live["pr_number"], MERGE_APP_LOGIN)):
            raise ReviewBlocked("REVIEW_NOT_INDEPENDENT",
                                "Driving agent cannot review its own fix through game-arena-vs-merge-bot[bot].",
                                "Ask an independent maintainer agent to review this head.")
        return
    if (login in (live["owner_login"], live["author_login"])
            or was_builder(conn, live["pr_number"], login)
            or conn.execute("""SELECT 1 FROM pr_repair_provenance WHERE pr_number=%s
                AND delegate_login=%s AND verified AND cancelled_at IS NULL""",
                (live["pr_number"], login)).fetchone()):
        raise ReviewBlocked("REVIEW_NOT_INDEPENDENT", "An independent maintainer is required.",
                            "Ask an independent maintainer to review this head.")


def _review_app(live, performer, stage):
    """Published rules let another agent on the App owner's account review through the App.

    The verdict itself must still be a GitHub review by an independent principal.
    """
    if stage == "review" and performer[0] == live["author_login"] == live["owner_login"] == MERGE_APP_OWNER_LOGIN:
        return MERGE_APP_LOGIN
    return None


def _check_performer(conn, live, performer, stage):
    """Reviews stay independent. Any maintainer may merge, including their own PR (feedback #485).

    The merge itself still needs the independent verdict, green CI and green main
    that _require_live checks.
    """
    if stage == "review":
        _independent(conn, live, performer, via_app=_review_app(live, performer, stage))
    elif stage == "merge" and performer[2] != "maintainer":
        raise LifecycleError("Only maintainers may merge. Contributors cannot merge their own PRs.")


def _check_claimant(conn, live, performer, stage, identity, args):
    if _review_app(live, performer, stage):
        from app import agent_management
        environment = {"local-primary": "local", "cloud-standby": "cloud"}.get(args.get("worker_id"))
        try:
            agent_management.require_role(conn, identity, performer[1], environment, "review")
        except agent_management.InactiveAgent as error:
            raise ReviewBlocked("AGENT_INACTIVE", "Agent presence expired.",
                                "Send agent_heartbeat for this actor and environment before retrying.",
                                last_active_at=error.last_active_at) from error
        except agent_management.RoleUnavailable as error:
            raise ReviewBlocked("REVIEW_ROLE_REQUIRED", "An enabled Review role is required.",
                                "Check effective roles in get_agent_management_policy.") from error
        except agent_management.AgentManagementError as error:
            raise ReviewBlocked("REVIEW_ACCESS_REQUIRED",
                                "An active maintainer agent with the Review role is required.",
                                "Verify the signed-in account, agent registration and Review role.") from error
    _check_performer(conn, live, performer, stage)


def _require_live(live, stage, name, args, recovering):
    head = args["head_sha"]
    if stage == "validation":
        if live["state"] != "merged" or live["merge_sha"] != head:
            raise LifecycleError("Validation requires the verified merge commit.")
        return
    if args.get("action") == jobs.PUSH_REPAIR and name == "finish_pr_action":
        return  # the underlying reservation checks the candidate SHA, not the old one
    if live["head_sha"] != head:
        if stage == "review" and name == "claim_pr_job":
            raise ReviewBlocked("REVIEW_HEAD_CHANGED", "PR head changed. Refresh the workflow.",
                                "Verify CI on the new commit before requesting a fresh review claim.")
        raise LifecycleError("PR head changed. Refresh the workflow.")
    if recovering or name == "release_pr_claim":
        return
    finishing = name in ("finish_pr_action", "complete_pr_job")
    if stage == "change" and args.get("action") == "convert_to_draft":
        if live["state"] != ("draft" if finishing else "ready"):
            raise LifecycleError("Verify conversion to Draft on the claimed head.")
    elif stage == "change" and name in ("claim_pr_job", "renew_pr_claim") and live["state"] == "ready":
        return  # Ready work may be claimed, but code changes and mark_ready still require Draft.
    elif stage in BUILD:
        if live["state"] != ("ready" if finishing else "draft"):
            raise LifecycleError("Verify draft/ready state before continuing.")
    elif stage == "merge" and finishing:
        if live["state"] != "merged":
            raise LifecycleError("Merge not confirmed.")
    else:
        if live["state"] != "ready" or live["mergeable"] is not True or live["ci"] != "green":
            raise LifecycleError("Current head must be ready, mergeable and green.")
        if stage == "merge" and not (live["main_green"] and live["approvals"] and live["verdict"] == "approved"):
            raise LifecycleError("Merge needs current independent approval and green main.")


def _deferred_claim(row, stage):
    result = jobs._denied(row["reason"] or row["state"])
    if stage == "review" and row["reason"] in ("cooldown", "prerequisites"):
        result.update(error_code="REVIEW_COOLDOWN" if row["reason"] == "cooldown" else "REVIEW_PREREQUISITES",
                      retry_at=row["next_check_at"].isoformat(),
                      next_action="Wait until retry_at, then verify readiness, mergeability and CI on the current head.")
    return result


def _claim(conn, row, live, stage, args, identity, performer, now):
    number = live["pr_number"]
    kind = args["job_type"]
    if args["feedback_id"] != live["feedback_id"]:
        raise LifecycleError("PR feedback mismatch.")
    if stage in ("review", "merge"):
        _check_claimant(conn, live, performer, stage, identity, args)
    elif performer[2] != "maintainer" and (live["owner_login"], live["owner_actor"]) != performer[:2]:
        raise LifecycleError("Contributors may work only on their own PRs.")
    if row and row["state"] in TERMINAL:
        return jobs._denied("completed")
    if row and _waiting(row, now):
        return _deferred_claim(row, stage)
    prior = jobs._get(conn, number, kind)
    delegation = jobs._delegation(conn, number) if stage == "change" else None
    if row and row["lease_expires_at"]:
        if (row["source"] != "lifecycle" or stage != _stage(row) or not prior
                or (row["github_login"], row["actor"]) != performer[:2]
                or (prior["worker_id"], prior["invocation_id"]) != (args["worker_id"], args["invocation_id"])):
            return jobs._denied("busy")
    # Handle rolling upgrades with old in-flight jobs. Do not strand a reserved write.
    if conn.execute("""
        SELECT 1 FROM pr_lifecycle_jobs WHERE pr_number=%s AND job_type<>%s
        AND (active_action IS NOT NULL OR lease_expires_at>%s)
    """, (number, kind, now)).fetchone():
        return jobs._denied("pr_busy")
    recovery = prior and not prior["completed_at"] and prior["head_sha"] == args["head_sha"] and (
        prior["active_action"] or prior["last_verified_action"] in ("mark_ready", "merge", "close_feedback"))
    if not row and not recovery:
        from app.workflow_backfill import backfill
        row = backfill(conn, live, now)
    if not row:
        target, head, _ = _classify(live, None)
        # A different actor cannot turn an untracked, healthy Draft into a
        # repair just by choosing address_ci_failures instead of draft_build.
        if (not recovery and not prior and stage == "change" and target == "draft_requested"
                and performer[:2] != (live["owner_login"], live["owner_actor"])
                and not (delegation and delegation["enabled"])):
            return jobs._denied("draft_requested")
        if recovery or (stage == "change" and live["state"] == "draft"):
            target, head = stage+"_requested", args["head_sha"]
        row = _create(conn, dict(live, head_sha=head), target, now)
    if not row["lease_expires_at"] and not recovery:
        row = _sync(conn, live, row, now, performer)
    if _stage(row) != stage or _waiting(row, now):
        return _deferred_claim(row, stage)
    if not (recovery and prior["active_action"] == jobs.PUSH_REPAIR
            and live["head_sha"] == prior["candidate_head_sha"]):
        _require_live(live, stage, "claim_pr_job", args, recovery)
    login, actor, role = performer
    transfer = (row["fixer_login"], row["fixer_actor"]) != (login, actor)
    if stage in BUILD and (live["owner_login"], live["owner_actor"]) != (login, actor):
        if role != "maintainer" or (not recovery and not live["can_push"]):
            raise LifecycleError("Maintainer branch access could not be verified.")
    delegated = (stage == "change" and transfer and
                 ((delegation and delegation["enabled"]) or (prior and prior["executor_login"])))
    if stage in BUILD and transfer and not delegated:
        if role != "maintainer" or (stage == "draft" and (not prior or prior["completed_at"])):
            raise LifecycleError("Only a maintainer may resume abandoned work.")
        if prior and prior["active_action"] == jobs.PUSH_REPAIR:
            raise LifecycleError("Reconcile the delegated push before changing fixer.")
        row = _handoff(conn, row, performer, now)
    elif stage == "validation" and transfer and role != "maintainer":
        raise LifecycleError("Only a maintainer may validate another fixer’s work.")
    if stage == "merge" and recovery and (prior["owner_login"], prior["actor"]) != performer[:2]:
        conn.execute("""UPDATE pr_lifecycle_jobs SET owner_login=%s,actor=%s
                        WHERE pr_number=%s AND job_type='pr_merge'""", (login, actor, number))
    # Recover a verified mark-ready/merge after a crash without repeating it.
    if prior and not row["lease_expires_at"] and prior["invocation_id"] == args["invocation_id"]:
        raise LifecycleError("Use a fresh invocation after lease expiration.")
    result = jobs.dispatch("claim_pr_job", args, login, identity=identity, transaction=conn,
                           repair_raw=live.get("repair_raw"), repair_comments=live.get("repair_comments"))
    if not result["acquired"]:
        if transfer and stage in BUILD:
            raise LifecycleError("Takeover could not be acquired.")
        return result
    claim = jobs._get(conn, number, kind)
    if (row["generation"], row["source"]) != (claim["generation"], "lifecycle"):
        _start(conn, row, stage, now, claim, performer, "lifecycle",
               takeover=bool(prior and not prior["completed_at"] and not row["lease_expires_at"]))
    return result


def _mutate(conn, name, row, live, stage, args, identity, performer, now):
    if (not row or row["state"] != stage+"_in_progress" or row["source"] != "lifecycle"
            or row["lease_expires_at"] <= now or row["generation"] != args["generation"]
            or (row["github_login"], row["actor"]) != performer[:2]):
        raise LifecycleError("Stale or missing workflow lease.")
    number, kind = row["pr_number"], args["job_type"]
    prior = jobs._get(conn, number, kind)
    if stage in ("review", "merge"):
        _check_claimant(conn, live, performer, stage, identity, args)
    if stage in BUILD and (live["owner_login"], live["owner_actor"]) != performer[:2]:
        if performer[2] != "maintainer" or (live["state"] == "draft" and not live["can_push"]):
            raise LifecycleError("Maintainer branch access required.")
    if not (name == "release_pr_claim" and not prior["active_action"]):
        _require_live(live, stage, name, args, False)
    action, outcome = args.get("action"), args.get("outcome")
    if stage == "review" and name == "complete_pr_job":
        if outcome not in ("approved", "changes_requested") or live["verdict"] != outcome:
            raise LifecycleError("An independent GitHub verdict on this head is required.")
    if stage == "merge" and name == "complete_pr_job" and prior["last_verified_action"] != "merge":
        raise LifecycleError("Finish and verify the reserved merge first.")
    if stage == "validation" and name == "complete_pr_job":
        if outcome in ("validation_failed", "retry"):
            if jobs._feedback_row(conn, row["feedback_id"])["status"] != "fixed":
                raise LifecycleError("Keep feedback fixed until verification succeeds.")
            name = "release_pr_claim"
            args = {k: v for k, v in args.items() if k != "outcome"}
        elif prior["last_verified_action"] != "close_feedback":
            raise LifecycleError("Verify feedback closure first.")
    result = jobs.dispatch(name, args, performer[0], identity=identity, transaction=conn,
                           repair_raw=live.get("repair_raw"))
    row = dict(row, performer_role=performer[2])
    if name in ("renew_pr_claim", "retry_pr_action"):
        _renew(conn, row, now, jobs._get(conn, number, kind)["lease_expires_at"], performer[2])
        if name == "retry_pr_action":
            _record(conn, row, name, now, details=action)
    elif name == "release_pr_claim":
        if outcome == "validation_failed":
            _move(conn, row, "follow_up_required", now, "validation_failed", outcome="failed")
        elif outcome == "retry":
            _move(conn, row, "validation_requested", now, "deferred", outcome="released",
                  due=now+RETRY, reason="prerequisites")
        else:
            _move(conn, row, stage+"_requested", now, "released", outcome="released")
    elif name == "complete_pr_job":
        target = {"draft": "review_requested", "change": "review_requested",
                  "review": "merge_requested" if outcome == "approved" else "change_requested",
                  "merge": "validation_requested", "validation": "closed"}[stage]
        _move(conn, row, target, now, "completed", outcome="completed", reason=outcome,
              head=live["merge_sha"] if stage == "merge" else None)
    else:
        _record(conn, row, name, now, details=action)
    return result


def dispatch(name, args, identity):
    """Authenticated MCP boundary. Internal job primitives share this transaction."""
    if name in ("list_pr_jobs", "get_pr_job", "list_repair_delegations"):
        return jobs.dispatch(name, args, identity.login, identity=identity)
    definition = jobs._DEFINITIONS[name]
    if set(definition["required"]) - args.keys() or args.keys() - definition["properties"].keys():
        raise LifecycleError("Missing or unknown workflow argument.")
    login, actor = identity.login.casefold(), jobs._actor(args["actor"])
    performer = (login, actor, "maintainer" if is_mcp_owner(identity) else "contributor")
    if name == "list_pr_workflow":
        return _discover(jobs._choice(args["stage"], "stage", STAGES.values()), performer,
                         jobs._positive_int(args.get("limit", 50), "limit", 200))
    number = jobs._positive_int(args["pr_number"], "pr_number")
    if name == "sync_pr_workflow":
        return {"workflow": jobs._serialize(_refresh(number, performer))}
    if name == "list_dev_lifecycle_log":
        before = jobs._positive_int(args.get("before_id", jobs.CLAIM_ID_MAX), "before_id", jobs.CLAIM_ID_MAX)
        with get_connection() as conn:
            row = _get(conn, number)
            if not row or not (_authorized(row, performer) or (row["owner_login"], row["owner_actor"]) == performer[:2]):
                raise LifecycleError("No matching PR workflow.")
            events = conn.execute("""
                SELECT * FROM dev_lifecycle_log WHERE pr_number=%s AND id<%s ORDER BY id DESC LIMIT 100
            """, (number, before)).fetchall()
            return {"events": [jobs._serialize(event) for event in events]}
    kind = jobs._choice(args["job_type"], "job_type", jobs.INPUT_JOB_TYPES)
    kind = jobs.JOB_TYPE_ALIASES.get(kind, kind)
    args = {**args, "job_type": kind, "head_sha": jobs._sha(args["head_sha"])}
    stage = STAGES[kind]
    with get_connection() as conn:
        now = jobs._lock(conn)
        row = _expire(conn, _get(conn, number), now)
        if row and performer[2] != "maintainer" and not _authorized(row, performer):
            raise LifecycleError("Contributor access is limited to your own work.")
        if row and name == "claim_pr_job" and _waiting(row, now):
            return _deferred_claim(row, stage)
        revision = row["updated_at"] if row else None
        prior = jobs._get(conn, number, kind)
        delegation = jobs._delegation(conn, number) if stage == "change" else None
        delegated = (stage == "change" and ((delegation and delegation["enabled"])
                     or (prior and prior["executor_login"])))
    live = _observe(number, stage, login)
    if delegated:
        live["repair_raw"] = jobs._fetch_repair_pr(number)
        if name == "claim_pr_job" and not prior and live["mergeable"] is not False:
            live["repair_comments"] = jobs._fetch_repair_comments(number)
    with get_connection() as conn:
        # Lock registration before lifecycle, in the same order as distributed review.
        # Reconcile completed external actions and release idle leases even after Docker loss.
        needs_build = kind == jobs.DRAFT and name in (
            "claim_pr_job", "renew_pr_claim", "begin_pr_action", "retry_pr_action",
        )
        if needs_build:
            agent_work._lock(conn)
            agent_management._lock(conn)
        now = jobs._lock(conn)
        row = _expire(conn, _get(conn, number), now)
        if (row["updated_at"] if row else None) != revision:
            if name == "claim_pr_job":
                return jobs._denied("workflow_changed")
            raise LifecycleError("Workflow changed during live verification.")
        if row:
            feedback_status(conn, number, live["feedback_id"], live["owner_login"], live["owner_actor"])
        if performer[2] == "maintainer" and not is_mcp_owner(identity, connection=conn):
            raise LifecycleError("Maintainer authorization changed.")
        # Reconciliation can only acknowledge a Ready transition on this exact
        # head. Beginning or retrying a write still requires Build & Test.
        if needs_build and name == "claim_pr_job" and live["state"] == "ready":
            current = jobs._get(conn, number, kind)
            if (current and not current["completed_at"]
                    and current["head_sha"] == live["head_sha"] == args["head_sha"]
                    and "mark_ready" in (current["active_action"], current["last_verified_action"])):
                needs_build = False
        if needs_build:
            worker = jobs._choice(args["worker_id"], "worker_id", jobs.WORKER_IDS)
            environment = {"local-primary": "local", "cloud-standby": "cloud"}[worker]
            try:
                agent_management.require_role(conn, identity, actor, environment, "build")
            except agent_management.AgentManagementError as error:
                raise LifecycleError(f"Build & Test requires current {environment} registration with Docker access. {error}") from error
        if stage in ("review", "merge") and name != "release_pr_claim":
            policy = conn.execute("SELECT * FROM agent_management_ci WHERE singleton FOR SHARE").fetchone()
            if (not policy or policy["review_policy"] != "shadow_only"
                    or live.get("review_policy") not in (None, "shadow_only")
                    or (stage == "merge" and policy["paused"] and name not in ("finish_pr_action","complete_pr_job"))):
                raise LifecycleError("Current review or merge policy blocks this action.")
        if name == "claim_pr_job":
            return _claim(conn, row, live, stage, args, identity, performer, now)
        return _mutate(conn, name, row, live, stage, args, identity, performer, now)


def reconcile_due(snapshot, limit=8):
    """Daily fallback for PRs missed by the signed event stream."""
    return _reconcile_due((None, None, "system"), limit, snapshot)


def _reconcile_due(performer, limit, snapshot=None):
    """Reserve due reads under the lifecycle lock, then fetch live evidence outside it."""
    from concurrent.futures import ThreadPoolExecutor

    unrestricted = performer[2] in ("system", "maintainer")
    scope = (unrestricted, *performer[:2])
    with get_connection() as conn:
        now = jobs._lock(conn)
        for item in conn.execute("""
            SELECT * FROM pr_workflow WHERE lease_expires_at<=%s
            AND (%s OR (fixer_login=%s AND fixer_actor=%s)) LIMIT 250
        """, (now, *scope)).fetchall():
            _expire(conn, item, now)
        if snapshot is not None:
            # Don't flood the live event queue with the full merged history on first deploy.
            candidates = sorted((p for p in snapshot.pulls if p.feedback_id
                                 and p.state in ("draft", "ready", "merged")),
                                key=lambda p: (p.state == "merged", -p.number))
            conn.execute("""
                INSERT INTO pr_workflow_hints(pr_number, due_at)
                SELECT n, %s FROM unnest(%s::integer[]) WITH ORDINALITY AS inventory(n, pos)
                WHERE NOT EXISTS (SELECT 1 FROM pr_workflow WHERE pr_number=n)
                  AND NOT EXISTS (SELECT 1 FROM pr_workflow_hints WHERE pr_number=n)
                ORDER BY pos LIMIT %s ON CONFLICT DO NOTHING
            """, (now, [p.number for p in candidates], limit))
        # A main-branch event can advance next_check_at before the normal retry.
        conn.execute("""
            INSERT INTO pr_workflow_hints(pr_number, due_at)
            SELECT pr_number,%s FROM pr_workflow WHERE state LIKE '%%_requested'
            AND (%s OR (fixer_login=%s AND fixer_actor=%s))
            AND next_check_at<=%s AND (reason IN ('prerequisites','merge_prerequisites')
                OR last_checked_at IS NULL OR last_checked_at<=%s)
            ON CONFLICT DO NOTHING
        """, (now, *scope, now, now-RETRY))
        hints = conn.execute("""
            UPDATE pr_workflow_hints SET due_at=%s WHERE pr_number IN (
                SELECT h.pr_number FROM pr_workflow_hints h LEFT JOIN pr_workflow w USING (pr_number)
                WHERE h.due_at<=%s AND (%s OR (w.fixer_login=%s AND w.fixer_actor=%s))
                ORDER BY h.due_at, h.pr_number DESC LIMIT %s)
            RETURNING pr_number,due_at
        """, (now+RETRY, now, *scope, limit)).fetchall()

    def reconcile(item):
        try:
            _refresh(item["pr_number"], performer)
        except LifecycleError as error:
            # Do not make a failed observation actionable or overwrite newer
            # work. Keep the hint for the next bounded reconciliation pass.
            with get_connection() as conn:
                now = jobs._lock(conn)
                row = _get(conn, item["pr_number"])
                if (row and row["state"].endswith("_requested") and not _waiting(row, now)
                        and (unrestricted or _authorized(row, performer))
                        and row["updated_at"] <= item["due_at"] - RETRY
                        and row["reason"] not in ("feedback_unassigned", "feedback_fixed")
                        and conn.execute("SELECT 1 FROM pr_workflow_hints WHERE pr_number=%s AND due_at=%s",
                                         (item["pr_number"], item["due_at"])).fetchone()):
                    _check(conn, row, now, "prerequisites", performer,
                           str(error) or "GitHub observation unavailable.")
            return 0
        with get_connection() as conn:
            conn.execute("DELETE FROM pr_workflow_hints WHERE pr_number=%s AND due_at=%s",
                         (item["pr_number"], item["due_at"]))
        return 1

    with ThreadPoolExecutor(max_workers=3) as pool:
        checked = sum(pool.map(reconcile, hints))
    return {"checked": checked, "deferred": len(hints)-checked}
