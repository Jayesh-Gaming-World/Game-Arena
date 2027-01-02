"""Feedback #432. One-time workflow import for the eight open PRs observed on 2026-12-31.

Only consume server-verified upstream PR bindings, under the lifecycle transaction
lock. GitHub creation and timeline dates describe time in Draft, never agent time.
No GitHub writes, feedback updates, claim grants or invented execution proofs.
"""
from datetime import datetime
from typing import NamedTuple

from app import pr_lifecycle as jobs
from app.pr_workflow import RETRY, stop_pre_pr

OWNER = "vsundramurthy"
AUTHOR_ID = "1459567"


class Snapshot(NamedTuple):
    feedback_id: int
    head_sha: str
    owner_actor: str
    events: tuple[tuple[str, str], ...]


# /pulls/{number} and all pages of /issues/{number}/timeline. Each opening
# state follows from its first transition, or from the unchanged draft (#426).
# All observations identify the same GitHub account, with no agent attribution.
V1 = {
    422: Snapshot(411, "94798429f0518210f4f376bd59d6554a735fe6ff", "grok-bot", (
        ("2026-12-30T19:48:05Z", "opened_ready"),
        ("2026-12-30T20:07:32Z", "convert_to_draft"),
        ("2026-12-30T20:07:35Z", "ready_for_review"),
        ("2026-12-30T20:10:34Z", "convert_to_draft"),
        ("2026-12-30T20:10:36Z", "ready_for_review"),
        ("2026-12-31T07:16:08Z", "convert_to_draft"),
    )),
    423: Snapshot(412, "6ec497b918265024b0a787b9bcd7b415a9c2c55f", "chatgpt", (
        ("2026-12-30T20:13:21Z", "opened_draft"),
        ("2026-12-30T20:13:36Z", "ready_for_review"),
    )),
    424: Snapshot(413, "58448c1ea3ea011348a8f1789b0f676d78d4de5f", "chatgpt", (
        ("2026-12-30T21:50:19Z", "opened_draft"),
        ("2026-12-30T21:50:45Z", "ready_for_review"),
        ("2026-12-31T07:49:02Z", "convert_to_draft"),
        ("2026-12-31T09:25:28Z", "ready_for_review"),
    )),
    426: Snapshot(418, "80aaa3f2b7b0a268170151df015913a2bae54b06", "chatgpt", (
        ("2026-12-31T04:39:53Z", "opened_draft"),
    )),
    427: Snapshot(419, "c8fd8849e7dae14a966d717cdc57f994b399ce50", "chatgpt", (
        ("2026-12-31T05:19:52Z", "opened_draft"),
        ("2026-12-31T05:20:03Z", "ready_for_review"),
    )),
    429: Snapshot(421, "80ad6cc20c06e213a78a3e65d262fbdbc9868b82", "chatgpt", (
        ("2026-12-31T05:36:04Z", "opened_draft"),
        ("2026-12-31T05:36:26Z", "ready_for_review"),
        ("2026-12-31T07:51:56Z", "convert_to_draft"),
        ("2026-12-31T09:21:16Z", "ready_for_review"),
        ("2026-12-31T09:41:10Z", "convert_to_draft"),
    )),
    431: Snapshot(423, "f9f25154c4b34e22000210d5656c23838ff5b6d3", "chatgpt", (
        ("2026-12-31T05:56:10Z", "opened_draft"),
        ("2026-12-31T05:56:31Z", "ready_for_review"),
        ("2026-12-31T08:59:48Z", "convert_to_draft"),
    )),
    437: Snapshot(430, "4ffddbc0ae30ea42ad896a8efe40b96de42f25bd", "chatgpt", (
        ("2026-12-31T09:28:34Z", "opened_draft"),
        ("2026-12-31T09:28:46Z", "ready_for_review"),
        ("2026-12-31T09:57:47Z", "convert_to_draft"),
    )),
}


def matches(live):
    """Recognize an exact, still-open binding. Never use this as a claim check."""
    snapshot = V1.get(live.get("pr_number"))
    return (snapshot is not None and live.get("state") in ("draft", "ready")
            and live.get("feedback_id") == snapshot.feedback_id
            and live.get("head_sha") == snapshot.head_sha
            and live.get("owner_login") == live.get("author_login") == OWNER
            and live.get("owner_actor") == snapshot.owner_actor
            and live.get("author_github_user_id") == AUTHOR_ID and live.get("author_type") == "User")


def _feedback_status(conn, live):
    if not matches(live):
        return None
    fid = live["feedback_id"]
    row = jobs._feedback_row(conn, fid)
    if not row:
        return None
    # These reports were unassigned before rollout. Preserve their status.
    if fid in (411, 412) and row["status"] == "open" and not row["fixer"] and not row["fixer_actor"]:
        return "open"
    if ((row["fixer"] or "").casefold() == f"{OWNER} (github)"
            and row["fixer_actor"] == live["owner_actor"]
            and (row["status"] == "in_progress" or (fid == 430 and row["status"] == "fixed"))):
        return row["status"]
    return None


def report_matches(conn, live):
    return _feedback_status(conn, live) is not None


def backfill(conn, live, now):
    """Insert the snapshot and observations exactly once, or defer to ordinary discovery."""
    status = _feedback_status(conn, live)
    if not status:
        return None
    number, fid, head = live["pr_number"], live["feedback_id"], live["head_sha"]
    # Completed legacy fixes can coexist with a later send-back. Do not
    # supersede active/incomplete work, a current review, or an uncertain merge.
    if conn.execute("""
        SELECT 1 FROM dev_lifecycle_log WHERE pr_number=%s
        UNION ALL SELECT 1 FROM pr_lifecycle_jobs WHERE pr_number=%s
            AND (feedback_id<>%s OR completed_at IS NULL OR active_action IS NOT NULL)
        UNION ALL SELECT 1 FROM distributed_review_claims WHERE pr_number=%s
            AND (state='claimed' OR (state='verdict_submitted' AND head_sha=%s))
        UNION ALL SELECT 1 FROM distributed_merge_reservations WHERE pr_number=%s AND state='reserved'
        LIMIT 1
    """, (number, number, fid, number, head, number)).fetchone():
        return None
    blocked = {"open": "feedback_unassigned", "fixed": "feedback_fixed"}.get(status)
    reason = blocked or ("convert_to_draft" if live["state"] == "ready" else None)
    actor = live["owner_actor"]
    row = conn.execute("""
        INSERT INTO pr_workflow(pr_number,feedback_id,owner_login,owner_actor,fixer_login,fixer_actor,
                                head_sha,state,last_checked_at,next_check_at,reason,updated_at)
        VALUES (%s,%s,%s,%s,%s,%s,%s,'change_requested',%s,%s,%s,%s)
        ON CONFLICT (pr_number) DO NOTHING RETURNING *
    """, (number, fid, OWNER, actor, OWNER, actor, head, now, now + RETRY if blocked else now,
          reason, now)).fetchone()
    if not row:
        return None
    stop_pre_pr(conn, fid, now, row["state"], number=number)
    previous = None
    for timestamp, event in V1[number].events:
        state = "draft" if event in ("opened_draft", "convert_to_draft") else "ready"
        # The timeline gives no commit IDs. head_sha binds the import to the
        # checked snapshot only. No work duration or claim is inferred.
        conn.execute("""
            INSERT INTO dev_lifecycle_log(feedback_id,pr_number,stage,action,from_state,to_state,
                                          github_login,performer_role,head_sha,details,created_at)
            VALUES (%s,%s,%s,%s,%s,%s,%s,'system',%s,%s,%s)
        """, (fid, number, "draft" if state == "draft" else "review", "backfill_github_" + event, previous, state,
              OWNER, head, "GitHub history v1. SHA identifies the import snapshot only.",
              datetime.fromisoformat(timestamp.replace("Z", "+00:00"))))
        previous = state
    conn.execute("""
        INSERT INTO dev_lifecycle_log(feedback_id,pr_number,stage,action,from_state,to_state,
                                      performer_role,head_sha,details,created_at)
        VALUES (%s,%s,'change','backfill_v1',%s,'change_requested','system',%s,%s,%s)
    """, (fid, number, live["state"], head, reason, now))
    return row
