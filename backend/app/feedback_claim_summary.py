"""Read-only lease summaries for feedback the caller is already allowed to see."""

from app.db import column_exists


def active_claims(connection, feedback_ids) -> dict[int, dict]:
    """Report live workers, never the assigned fixer or an expired reservation."""
    ids = list(feedback_ids)
    if not ids:
        return {}

    # Lazy import: the PR workflow imports the feedback models.
    from app.pr_workflow import STAGES
    from app.pr_lifecycle import JOB_TYPE_ALIASES

    sources = """
        SELECT feedback_id, pr_number, job_type, COALESCE(executor_actor, actor) AS actor, lease_expires_at
        FROM pr_lifecycle_jobs WHERE worker_id IS NOT NULL AND completed_at IS NULL
        UNION ALL
        SELECT feedback_id, pr_number, 'review', reviewer_actor, lease_expires_at
        FROM distributed_review_claims WHERE state='claimed'
        UNION ALL
        SELECT feedback_id, pr_number, 'merge', ci_actor, lease_expires_at
        FROM distributed_merge_reservations WHERE state='reserved'
    """
    # During rollout the pre-PR tracker may not be installed yet.
    if column_exists(connection, "pre_pr_work", "lease_expires_at"):
        sources += """
            UNION ALL
            SELECT feedback_id, NULL, 'pre_pr', actor, lease_expires_at FROM pre_pr_work
        """
    rows = connection.execute(f"""
        SELECT DISTINCT ON (feedback_id) feedback_id, pr_number, job_type, actor, lease_expires_at
        FROM ({sources}) leases
        WHERE feedback_id = ANY(%s) AND lease_expires_at > statement_timestamp()
        ORDER BY feedback_id, pr_number IS NULL, lease_expires_at DESC, pr_number, job_type
    """, (ids,))
    claims = {}
    for row in rows:
        kind = JOB_TYPE_ALIASES.get(row["job_type"], row["job_type"])
        claim = {"stage": STAGES.get(kind, kind), "actor": row["actor"],
                 "expires_at": row["lease_expires_at"].isoformat()}
        if row["pr_number"] is not None:
            claim["pr_number"] = row["pr_number"]
        claims[row["feedback_id"]] = claim
    return claims
