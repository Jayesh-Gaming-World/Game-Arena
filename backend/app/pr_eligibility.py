"""Advisory PR eligibility. Never use discovery, normalization, or claim paths here."""
from app import agent_management as management, agent_work, github_verification, pr_workflow as flow
from app.db import get_connection

REQUIRED = {"draft": {"build", "test"}, "change": {"build", "test", "fix"},
            "review": {"review"}, "merge": {"merge"}, "validation": {"ci"}}
MAX_ROWS = 100
MAX_LIVE = 3


def _snapshot(identity, args):
    with get_connection() as conn:
        conn.execute("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY")
        agent_work._authorize(conn, identity, lock=False)
        agent = agent_work._agent(conn, identity, args)
        config = management.config_for_agent(conn, agent, lock=False)
        if not config["approved"] or not config["enabled"]:
            raise management.AgentManagementError("Agent not approved or disabled.")
        login, actor = agent["login_lower"], agent["actor"]
        owner = config["maintainer"]
        now = agent_work._now(conn)
        policy = management.ci_policy(conn, lock=False)
        active = conn.execute("""
            SELECT count(*) AS n FROM pr_workflow WHERE github_login=%s AND actor=%s
            AND lease_expires_at>%s
        """, (login, actor, now)).fetchone()["n"]
        active += conn.execute("""
            SELECT count(*) AS n FROM distributed_review_claims
            WHERE reviewer_agent_id=%s AND state='claimed' AND lease_expires_at>%s
        """, (agent["agent_id"], now)).fetchone()["n"]
        busy = (agent["reported_busy"] or active >= config["concurrency_limit"]
                or bool(agent_work._live_claim(conn, agent["agent_id"], now)))
        rows = conn.execute("""
            SELECT w.*,
              EXISTS (SELECT 1 FROM pr_lifecycle_jobs j WHERE j.pr_number=w.pr_number
                AND (j.active_action IS NOT NULL OR j.lease_expires_at>%s
                  OR j.feedback_id<>w.feedback_id OR (j.completed_at IS NULL
                    AND j.last_verified_action IN ('mark_ready','merge','close_feedback'))))
              OR EXISTS (SELECT 1 FROM distributed_merge_reservations m
                WHERE m.pr_number=w.pr_number AND m.state='reserved')
              OR EXISTS (SELECT 1 FROM distributed_review_claims r WHERE r.pr_number=w.pr_number
                AND r.policy_mode='distributed_enforced' AND r.state='claimed' AND r.lease_expires_at>%s)
              AS reserved,
              EXISTS (SELECT 1 FROM pr_lifecycle_jobs j WHERE j.pr_number=w.pr_number
                AND j.completed_at IS NOT NULL AND (
                    (w.state LIKE 'draft%%' AND j.job_type='draft_build')
                    OR (w.state LIKE 'validation%%' AND j.job_type='post_merge_verification')
                    OR (j.head_sha=w.head_sha AND j.review_outcome='approved_merged'
                        AND ((j.job_type='pr_review' AND w.state LIKE 'review%%')
                          OR (j.job_type='pr_merge' AND w.state LIKE 'merge%%'))))) AS finished,
              EXISTS (SELECT 1 FROM pr_lifecycle_jobs j WHERE j.pr_number=w.pr_number
                AND j.job_type='draft_build' AND j.completed_at IS NULL) AS resumable,
              EXISTS (SELECT 1 FROM pr_repair_delegations d WHERE d.pr_number=w.pr_number AND d.enabled)
                AS delegated
            FROM pr_workflow w WHERE NOT (state=ANY(%s))
              AND (%s OR (owner_login=%s AND owner_actor=%s AND fixer_login=%s AND fixer_actor=%s))
            ORDER BY next_check_at, pr_number LIMIT %s
        """, (now, now, list(flow.TERMINAL), owner, login, actor, login, actor, MAX_ROWS + 1)).fetchall()
        performer = (login, actor, "maintainer" if owner else "contributor")
        results = []
        for row in rows[:MAX_ROWS]:
            stage = flow._stage(row)
            if stage not in REQUIRED:
                continue
            item = dict(pr_number=row["pr_number"], stage=stage, status="blocked")
            results.append(item)
            expiry = row["lease_expires_at"]
            due = row["next_check_at"]
            if expiry and expiry > now:
                item.update(status="claimed", until=expiry.isoformat())
            elif row["finished"]:
                item["reason"] = "Stage already completed"
            elif row["reserved"]:
                item["reason"] = "Pending action or reservation"
            elif expiry and expiry + flow.RETRY > now:
                item.update(status="cooldown", until=(expiry + flow.RETRY).isoformat())
            elif due > now:
                item.update(status="cooldown" if row["reason"] == "cooldown" else "retry",
                            until=due.isoformat())
            elif row["reason"] in ("hold", "held", "on_hold", "feedback_unassigned", "feedback_fixed"):
                item["reason"] = "Hold or feedback blocker"
            elif not agent_work._is_active(agent, now):
                item["reason"] = "Inactive agent"
            elif busy:
                item["reason"] = "Agent busy"
            elif not REQUIRED[stage].issubset(config["effective_roles"]):
                item["reason"] = "Role not assigned"
            elif stage in ("merge", "review") and (not owner or policy["review_policy"] == "distributed_enforced"):
                item["reason"] = "Independent review policy"
            elif stage in ("merge", "validation") and policy["paused"]:
                item["reason"] = "CI paused"
            elif stage == "draft" and (row["fixer_login"], row["fixer_actor"]) != performer[:2] and not row["resumable"]:
                item["reason"] = "Owner only"
            elif stage == "change" and row["delegated"] and (row["fixer_login"], row["fixer_actor"]) != performer[:2]:
                item["reason"] = "Verify repair delegation"
            else:
                item["status"] = "unverified"
                item["row"] = row
        return performer, now, results, len(rows) > MAX_ROWS


def _verify(row, stage, performer):
    with github_verification.advisory_preview(row["head_sha"]):
        live = flow._observe(row["pr_number"], stage, performer[0])
    if any(row[k] != live[k] for k in ("pr_number", "feedback_id", "owner_login", "owner_actor")):
        return "Ownership changed"
    target, head, reason = flow._classify(live, row)
    if head != row["head_sha"] or target != stage + "_requested":
        return "Workflow or head changed"
    if reason in ("prerequisites", "merge_prerequisites"):
        return "Waiting for checks or approval"
    if stage in flow.BUILD and not live["can_push"]:
        return "Branch access unverified"
    flow._require_live(live, stage, "claim_pr_job", {"head_sha": head}, False)
    with get_connection() as conn:
        conn.execute("SET TRANSACTION READ ONLY")
        current = flow._get(conn, row["pr_number"])
        if not current or any(current[k] != row[k] for k in current):
            return "Workflow changed"
        if stage in ("review", "merge"):
            flow._check_performer(conn, live, performer, stage)
        found = conn.execute("""
            SELECT status, fixer, fixer_actor FROM private_feedback WHERE id=%s
            UNION ALL SELECT status, fixer, fixer_actor FROM feedback WHERE id=%s LIMIT 1
        """, (row["feedback_id"], row["feedback_id"])).fetchone()
        allowed = ("in_progress", "fixed") if stage == "validation" else ("in_progress",)
        if (not found or found["status"] not in allowed
                or (found["fixer"] or "").casefold() != row["fixer_login"] + " (github)"
                or (found["fixer_actor"] or "").casefold() != row["fixer_actor"]):
            return "Feedback not eligible"
    return None


def preview(identity, args):
    performer, now, items, truncated = _snapshot(identity, args)
    candidates = [item for item in items if "row" in item]
    # Rotate checks at the three-minute gateway cadence. Never advertise unchecked rows as eligible.
    offset = (int(now.timestamp() // 180) * MAX_LIVE) % max(1, len(candidates))
    for index, item in enumerate(candidates[offset:] + candidates[:offset]):
        row = item.pop("row")
        if index >= MAX_LIVE:
            item["reason"] = "Awaiting live check"
            continue
        try:
            reason = _verify(row, item["stage"], performer)
        except (flow.LifecycleError, OSError, TimeoutError):
            item["reason"] = "Live verification unavailable"
        else:
            if reason:
                item["status"], item["reason"] = "blocked", reason
            else:
                item["status"] = "eligible"
    return dict(actor=performer[1], environment=args["environment"], server_time=now.isoformat(),
                jobs=items, truncated=truncated, github_quota=github_verification.quota_snapshot())
