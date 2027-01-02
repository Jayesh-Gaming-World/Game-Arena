"""Administrative closure for a cancelled PR. Never records a merge or a validation."""
import json
import os
import re

from app import auth, pr_lifecycle as jobs, pr_workflow as workflow, workflow_evidence
from app.contributors import is_mcp_owner
from app.db import get_connection
from tools.feedback import _update


class ObsoleteError(ValueError):
    pass


def dashboard_maintainer(conn, developer):
    """Map verified Developer emails to pinned GitHub IDs, never to display names."""
    if developer["provider"] != "google":
        return None
    try:
        mapping = json.loads(os.getenv("DEV_MAINTAINER_GITHUB_IDS", "{}"))
    except ValueError:
        return None
    if not isinstance(mapping, dict) or not mapping:
        return None
    emails = conn.execute("""
        SELECT lower(trim(email)) AS email FROM user_identities
        WHERE user_id=%s AND provider='google' AND email_verified IS TRUE FOR SHARE
    """, (developer["id"],)).fetchall()
    ids = [mapping[e["email"]] for e in emails
           if e["email"] in auth.developer_emails() and e["email"] in mapping]
    if len(ids) != 1 or not isinstance(ids[0], str) or not re.fullmatch(r"[1-9][0-9]{0,19}", ids[0]):
        return None
    owners = conn.execute("""
        SELECT github_login_lower FROM approved_contributors
        WHERE mcp_github_user_id=%s AND role='owner' AND status='active' FOR SHARE
    """, (ids[0],)).fetchall()
    return owners[0]["github_login_lower"] if len(owners) == 1 else None


def _eligible(conn, pr_number, feedback_id, head_sha):
    row = workflow._get(conn, pr_number)
    if not row or (row["feedback_id"], row["head_sha"], row["state"]) != (feedback_id, head_sha, "cancelled"):
        raise ObsoleteError("Refresh the dashboard. The cancelled PR, feedback or head changed.")
    return row


def close_obsolete(*, pr_number, feedback_id, head_sha, reason, actor, identity=None, developer=None):
    if not isinstance(reason, str) or not 1 <= len(reason.strip()) <= 500 or "\x00" in reason:
        raise ObsoleteError("Provide a reason of 1 to 500 characters.")
    reason = reason.strip()

    def authorize(conn):
        if identity is not None and developer is None and is_mcp_owner(identity, connection=conn):
            return identity.login.casefold()
        if developer is not None and identity is None:
            login = dashboard_maintainer(conn, developer)
            if login:
                return login
        raise PermissionError("Active maintainer access required.")

    with get_connection() as conn:
        login = authorize(conn)
        _eligible(conn, pr_number, feedback_id, head_sha)
    try:
        live = workflow_evidence.observe(pr_number, stage="cancelled")
    except jobs.LifecycleError as exc:
        raise ObsoleteError("Live PR or ownership verification failed. Refresh and retry.") from exc
    if (live["state"] != "closed" or live["merge_sha"] is not None or live["pr_number"] != pr_number
            or live["feedback_id"] != feedback_id or live["head_sha"] != head_sha):
        raise ObsoleteError("GitHub must confirm the same closed, unmerged PR and feedback.")

    def guard(conn, changes):
        now = jobs._lock(conn)
        if authorize(conn) != login:
            raise PermissionError("Maintainer identity changed.")
        row = _eligible(conn, pr_number, feedback_id, head_sha)
        try:
            status = workflow.feedback_status(conn, pr_number, feedback_id, live["owner_login"], live["owner_actor"])
        except jobs.LifecycleError as exc:
            raise ObsoleteError("Feedback ownership changed.") from exc
        if status != "in_progress":
            raise ObsoleteError("Only in-progress feedback can be closed as obsolete.")
        if conn.execute("""
            SELECT 1 FROM pr_workflow WHERE feedback_id=%s AND pr_number<>%s
            UNION ALL SELECT 1 FROM pr_lifecycle_jobs WHERE (feedback_id=%s OR pr_number=%s)
              AND (job_type='post_merge_verification' OR active_action IS NOT NULL
                   OR lease_expires_at>%s OR (completed_at IS NULL AND last_verified_action IS NOT NULL))
            UNION ALL SELECT 1 FROM distributed_merge_reservations WHERE pr_number=%s AND state='reserved'
        """, (feedback_id, pr_number, feedback_id, pr_number, now, pr_number)).fetchone():
            raise ObsoleteError("Another linked PR, validation, claim or pending action requires reconciliation.")
        report = jobs._stored_report(conn, feedback_id)
        if jobs.linked_pr_numbers(report["pr_details"]) - {pr_number}:
            raise ObsoleteError("Feedback references another pull request.")
        changes["pr_details"] = report["pr_details"] or (
            f"https://github.com/Jayesh-Gaming-World/Game-Arena/pull/{pr_number} closed unmerged as obsolete.")
        workflow._record(conn, row, "closed_obsolete", now, outcome="obsolete", details=reason,
                         performer=(login, actor, "maintainer"))

    result = _update(feedback_id, {"status": "closed", "pr_details": None}, resolution_guard=guard)
    return {"id": result.id, "status": result.status}
