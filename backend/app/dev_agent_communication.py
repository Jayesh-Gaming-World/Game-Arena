"""Developer > Agent Communication: read-only visibility into PR agent collaboration.

Every route requires require_developer (allowlisted developer session). Never
exposes mailbox data to guests, non-developer players, or other contributors,
and never makes unbudgeted GitHub API calls.
"""
from __future__ import annotations

from collections import Counter, defaultdict
from datetime import datetime, timedelta, timezone
import re
from statistics import median
from typing import Any

from fastapi import APIRouter, Header, HTTPException, Query

from app.auth import require_developer
from app.bot_collaboration import (
    MAX_OUTSTANDING,
    REPOSITORY,
    REQUEST_TTL,
    TOPICS,
)
from app import pr_inbox
from app.db import get_connection

router = APIRouter(prefix="/api/dev/agent-communication", tags=["dev-agent-communication"])

VALID_WINDOWS: dict[str, timedelta | None] = {
    "24h": timedelta(hours=24),
    "7d": timedelta(days=7),
    "30d": timedelta(days=30),
    "all": None,
}
VALID_STATUSES = frozenset(("all", "open", "claimed", "resolved", "expired"))
VALID_SCOPES = frozenset(("active", "closed", "all"))
_PR_NUM_RE = re.compile(r"(?:pull/|\bPR\s*#?)(\d+)", re.I)
VALID_TOPICS = frozenset(("all", *TOPICS))
WAITING_WARNING_THRESHOLD = timedelta(minutes=30)
NEAR_CAP_THRESHOLD = max(1, MAX_OUTSTANDING - 2)

TOPIC_LABELS: dict[str, str] = {
    "pr_status": "PR Status",
    "review_blocker": "Review Blocker",
    "clarify_review": "Clarify Review",
    "review_timing": "Review Timing",
    "action_required": "Action Required",
}


def _iso(value: datetime | None) -> str | None:
    if value is None:
        return None
    if value.tzinfo is None:
        value = value.replace(tzinfo=timezone.utc)
    return value.astimezone(timezone.utc).isoformat()


def _classify_status(row: dict[str, Any], db_now: datetime) -> tuple[str, bool, bool]:
    """Return (status, lease_expired_reclaimable, waiting_over_30m)."""
    if row["response"] is not None:
        return "resolved", False, False
    if row["created_at"] + REQUEST_TTL <= db_now:
        return "expired", False, False
    lease_expires_at = row["lease_expires_at"]
    if lease_expires_at is not None and lease_expires_at > db_now:
        return "claimed", False, False
    lease_expired = bool(
        int(row["generation"] or 0) > 0
        and lease_expires_at is not None
        and lease_expires_at <= db_now
    )
    waiting_over_30m = (db_now - row["created_at"]) >= WAITING_WARNING_THRESHOLD
    return "open", lease_expired, waiting_over_30m


def _stale_head_status(
    request_head_sha: str,
    observed_head_sha: str | None,
    cached_pr_head_sha: str | None,
) -> str:
    if observed_head_sha:
        if cached_pr_head_sha and cached_pr_head_sha.lower() != observed_head_sha.lower():
            return "moved_after_reply"
        if observed_head_sha.lower() != request_head_sha.lower():
            return "moved_before_reply"
        return "current"
    if cached_pr_head_sha:
        if cached_pr_head_sha.lower() != request_head_sha.lower():
            return "moved_since_ask"
        return "current"
    return "unknown"


def _load_cached_pr_context(connection: Any, pr_numbers: set[int]) -> dict[int, dict[str, Any]]:
    """Read cached PR head SHAs and states from local Postgres tables only (zero GitHub calls)."""
    if not pr_numbers:
        return {}
    context: dict[int, dict[str, Any]] = {}

    has_lifecycle = connection.execute(
        "SELECT to_regclass('pr_lifecycle_jobs') AS tbl"
    ).fetchone()["tbl"]
    if has_lifecycle:
        rows = connection.execute(
            """
            SELECT DISTINCT ON (pr_number) pr_number, head_sha, feedback_id
            FROM pr_lifecycle_jobs
            WHERE pr_number = ANY(%s)
            ORDER BY pr_number, updated_at DESC
            """,
            (list(pr_numbers),),
        ).fetchall()
        for row in rows:
            pr_num = int(row["pr_number"])
            context[pr_num] = {
                "cached_pr_head_sha": row["head_sha"],
                "feedback_id": int(row["feedback_id"]) if row["feedback_id"] is not None else None,
                "pr_state": None,
            }

    has_wf_cache = connection.execute(
        "SELECT to_regclass('workflow_github_cache') AS tbl"
    ).fetchone()["tbl"]
    if has_wf_cache:
        cache_row = connection.execute(
            "SELECT pulls FROM workflow_github_cache WHERE singleton"
        ).fetchone()
        pulls = cache_row["pulls"] if cache_row and isinstance(cache_row["pulls"], list) else []
        for pull in pulls:
            if not isinstance(pull, dict):
                continue
            pr_num = pull.get("number")
            if isinstance(pr_num, int) and pr_num in pr_numbers:
                entry = context.setdefault(
                    pr_num,
                    {"cached_pr_head_sha": None, "feedback_id": None, "pr_state": None},
                )
                if isinstance(pull.get("pr_state"), str):
                    entry["pr_state"] = pull["pr_state"]
                if entry["feedback_id"] is None and isinstance(pull.get("feedback_id"), int):
                    entry["feedback_id"] = pull["feedback_id"]

    return context


def _active_maintainer(connection: Any) -> tuple[bool, str]:
    """Read live active Owners without changing contributor or authorization data."""
    exists = connection.execute(
        "SELECT to_regclass('approved_contributors') AS tbl"
    ).fetchone()["tbl"]
    if not exists:
        return False, "Unassigned"
    rows = connection.execute(
        """
        SELECT github_login_lower FROM approved_contributors
        WHERE role = 'owner' AND status = 'active'
        ORDER BY github_login_lower
        """
    ).fetchall()
    logins = [str(row["github_login_lower"]) for row in rows]
    return bool(logins), ", ".join(logins) if logins else "Unassigned"




def _extract_pr_number(pr_details: str | None) -> int | None:
    if not pr_details:
        return None
    match = _PR_NUM_RE.search(pr_details)
    if not match:
        return None
    try:
        num = int(match.group(1))
        return num if num > 0 else None
    except ValueError:
        return None


def _build_pr_inboxes(
    connection: Any,
    db_now: datetime,
    *,
    scope: str,
    pr_number_filter: int | None,
) -> dict[str, Any]:
    """Assemble per-PR inboxes (threads + legacy inquiries + active/closed PR metadata)."""
    has_threads = connection.execute("SELECT to_regclass('pr_inbox_threads') AS tbl").fetchone()["tbl"]
    has_types = connection.execute("SELECT to_regclass('pr_inbox_query_types') AS tbl").fetchone()["tbl"]
    has_legacy = connection.execute("SELECT to_regclass('bot_collaboration_requests') AS tbl").fetchone()["tbl"]
    has_lifecycle = connection.execute("SELECT to_regclass('pr_lifecycle_jobs') AS tbl").fetchone()["tbl"]
    has_wf_cache = connection.execute("SELECT to_regclass('workflow_github_cache') AS tbl").fetchone()["tbl"]
    has_fb = connection.execute("SELECT to_regclass('feedback') AS tbl").fetchone()["tbl"]
    has_pfb = connection.execute("SELECT to_regclass('private_feedback') AS tbl").fetchone()["tbl"]

    query_types = pr_inbox.list_query_types(connection=connection) if has_types else []

    # 1. Load all per-PR inbox threads & messages.
    threads_by_pr: dict[int, list[dict[str, Any]]] = defaultdict(list)
    total_open = 0
    total_claimed = 0
    total_resolved = 0

    if has_threads:
        thread_rows = connection.execute(
            """
            SELECT t.*, qt.title AS query_type_title
            FROM pr_inbox_threads t
            JOIN pr_inbox_query_types qt ON qt.slug = t.query_type_slug
            ORDER BY t.last_message_at DESC, t.thread_id DESC
            """
        ).fetchall()
        thread_ids = [int(r["thread_id"]) for r in thread_rows]
        messages_by_thread: dict[int, list[dict[str, Any]]] = {tid: [] for tid in thread_ids}
        if thread_ids:
            msg_rows = connection.execute(
                """
                SELECT * FROM pr_inbox_messages
                WHERE thread_id = ANY(%s)
                ORDER BY created_at ASC, message_id ASC
                """,
                (thread_ids,),
            ).fetchall()
            for m in msg_rows:
                messages_by_thread[int(m["thread_id"])].append(m)
        for r in thread_rows:
            message_rows = messages_by_thread[int(r["thread_id"])]
            latest_message_id = int(message_rows[-1]["message_id"]) if message_rows else None
            messages = [
                {
                    **pr_inbox._serialize_message(m),
                    **pr_inbox.serialize_inbox_message_nudge(m, r, latest_message_id),
                }
                for m in message_rows
            ]
            serialized = pr_inbox._serialize_thread(r, db_now, messages)
            st = serialized["status"]
            if st == "open":
                total_open += 1
            elif st == "claimed":
                total_claimed += 1
            elif st == "resolved":
                total_resolved += 1
            threads_by_pr[int(r["pr_number"])].append(serialized)

    # 2. Load legacy bot_collaboration_requests so existing inquiries stay readable in their PR's inbox.
    legacy_by_pr: dict[int, list[dict[str, Any]]] = defaultdict(list)
    if has_legacy:
        leg_rows = connection.execute(
            """
            SELECT * FROM bot_collaboration_requests
            ORDER BY created_at DESC, request_id DESC
            """
        ).fetchall()
        for r in leg_rows:
            leg = pr_inbox._serialize_legacy_inquiry(r, db_now)
            st = leg["status"]
            if st == "open":
                total_open += 1
            elif st == "claimed":
                total_claimed += 1
            elif st == "resolved":
                total_resolved += 1
            legacy_by_pr[int(r["pr_number"])].append(leg)

    # 3. Collect PR metadata from workflow cache, pr_lifecycle_jobs, and feedback tables.
    pr_meta: dict[int, dict[str, Any]] = {}
    feedback_to_pr: dict[int, int] = {}

    def _ensure_pr(pr_num: int) -> dict[str, Any]:
        return pr_meta.setdefault(
            pr_num,
            {
                "pr_number": pr_num,
                "pr_url": f"https://github.com/{REPOSITORY}/pull/{pr_num}",
                "pr_title": None,
                "pr_state": None,
                "feedback_id": None,
                "feedback_status": None,
                "owner_label": None,
                "cached_head_sha": None,
            },
        )

    if has_wf_cache:
        cache_row = connection.execute(
            "SELECT pulls FROM workflow_github_cache WHERE singleton"
        ).fetchone()
        pulls = cache_row["pulls"] if cache_row and isinstance(cache_row["pulls"], list) else []
        for pull in pulls:
            if not isinstance(pull, dict):
                continue
            pr_num = pull.get("number")
            if not isinstance(pr_num, int) or pr_num <= 0:
                continue
            entry = _ensure_pr(pr_num)
            if isinstance(pull.get("title"), str) and pull["title"].strip():
                entry["pr_title"] = pull["title"].strip()
            if isinstance(pull.get("pr_state"), str):
                entry["pr_state"] = pull["pr_state"]
            if isinstance(pull.get("feedback_id"), int):
                entry["feedback_id"] = pull["feedback_id"]
                feedback_to_pr[pull["feedback_id"]] = pr_num
            owner_login = pull.get("owner_login") or pull.get("author")
            actor = pull.get("actor")
            if isinstance(owner_login, str) and owner_login.strip():
                entry["owner_label"] = (
                    f"{owner_login.strip()}({actor.strip()})"
                    if isinstance(actor, str) and actor.strip()
                    else owner_login.strip()
                )

    if has_lifecycle:
        lc_rows = connection.execute(
            """
            SELECT DISTINCT ON (pr_number) pr_number, feedback_id, owner_login, actor, head_sha
            FROM pr_lifecycle_jobs
            ORDER BY pr_number, updated_at DESC
            """
        ).fetchall()
        for r in lc_rows:
            pr_num = int(r["pr_number"])
            entry = _ensure_pr(pr_num)
            if entry["feedback_id"] is None and r["feedback_id"]:
                entry["feedback_id"] = int(r["feedback_id"])
            if r["feedback_id"]:
                feedback_to_pr.setdefault(int(r["feedback_id"]), pr_num)
            if entry["owner_label"] is None and r["owner_login"]:
                entry["owner_label"] = (
                    f"{r['owner_login']}({r['actor']})" if r["actor"] else str(r["owner_login"])
                )
            if r["head_sha"]:
                entry["cached_head_sha"] = str(r["head_sha"])

    if has_fb or has_pfb:
        parts = []
        if has_pfb:
            parts.append("SELECT id, message, status, pr_details, fixer, fixer_actor, 0 AS src FROM private_feedback")
        if has_fb:
            parts.append("SELECT id, message, status, pr_details, fixer, fixer_actor, 1 AS src FROM feedback")
        fb_rows = connection.execute(
            f"""
            SELECT DISTINCT ON (id) id, message, status, pr_details, fixer, fixer_actor
            FROM ({" UNION ALL ".join(parts)}) AS combined
            WHERE status IN ('in_progress', 'fixed', 'deployed', 'closed')
            ORDER BY id, src
            """
        ).fetchall()
        for r in fb_rows:
            fb_id = int(r["id"])
            pr_num = _extract_pr_number(r.get("pr_details")) or feedback_to_pr.get(fb_id)
            if not pr_num:
                continue
            entry = _ensure_pr(pr_num)
            entry["feedback_id"] = fb_id
            entry["feedback_status"] = str(r["status"])
            if entry["pr_title"] is None and isinstance(r.get("message"), str) and r["message"].strip():
                entry["pr_title"] = r["message"].strip()[:160]
            if entry["owner_label"] is None and r.get("fixer"):
                fixer_raw = str(r["fixer"]).split("(")[0].strip()
                if fixer_raw:
                    entry["owner_label"] = (
                        f"{fixer_raw}({r['fixer_actor']})"
                        if r.get("fixer_actor")
                        else fixer_raw
                    )

    # Ensure every PR that has threads or legacy inquiries is represented.
    for pr_num in set(threads_by_pr.keys()) | set(legacy_by_pr.keys()):
        entry = _ensure_pr(pr_num)
        if entry["owner_label"] is None:
            if threads_by_pr[pr_num]:
                entry["owner_label"] = threads_by_pr[pr_num][0]["agent_label"]
            elif legacy_by_pr[pr_num]:
                entry["owner_label"] = legacy_by_pr[pr_num][0]["agent_label"]

    if pr_number_filter is not None and pr_number_filter not in pr_meta:
        _ensure_pr(pr_number_filter)

    active_pr_count = 0
    closed_pr_count = 0
    all_inboxes: list[dict[str, Any]] = []

    for pr_num, entry in pr_meta.items():
        threads = threads_by_pr.get(pr_num, [])
        legacy = legacy_by_pr.get(pr_num, [])
        o_cnt = sum(1 for t in threads if t["status"] == "open") + sum(1 for l in legacy if l["status"] == "open")
        c_cnt = sum(1 for t in threads if t["status"] == "claimed") + sum(1 for l in legacy if l["status"] == "claimed")
        r_cnt = sum(1 for t in threads if t["status"] == "resolved") + sum(1 for l in legacy if l["status"] == "resolved")

        fb_status = entry["feedback_status"]
        pr_state = (entry["pr_state"] or "").lower()
        if fb_status in ("in_progress", "fixed", "deployed"):
            is_closed = False
        elif fb_status == "closed":
            is_closed = True
        elif pr_state in ("closed", "merged"):
            is_closed = True
        else:
            is_closed = False

        if is_closed:
            closed_pr_count += 1
        else:
            active_pr_count += 1

        timestamps = [
            t.get("last_message_at") or t.get("created_at") for t in threads
        ] + [
            l.get("replied_at") or l.get("created_at") for l in legacy
        ]
        latest = max((ts for ts in timestamps if ts), default=None)

        inbox_item = {
            **entry,
            "is_closed": is_closed,
            "open_count": o_cnt,
            "claimed_count": c_cnt,
            "resolved_count": r_cnt,
            "thread_count": len(threads) + len(legacy),
            "latest_activity_at": latest,
            "threads": threads,
            "legacy_inquiries": legacy,
        }
        all_inboxes.append(inbox_item)

    if pr_number_filter is not None:
        filtered_inboxes = [item for item in all_inboxes if item["pr_number"] == pr_number_filter]
    elif scope == "active":
        filtered_inboxes = [item for item in all_inboxes if not item["is_closed"]]
    elif scope == "closed":
        filtered_inboxes = [item for item in all_inboxes if item["is_closed"]]
    else:
        filtered_inboxes = all_inboxes

    # Sort: PRs with open/claimed queries first, then newest activity, then PR number desc.
    filtered_inboxes.sort(
        key=lambda item: (
            1 if (item["open_count"] + item["claimed_count"]) > 0 else 0,
            item["open_count"],
            item["claimed_count"],
            item["latest_activity_at"] or "",
            item["pr_number"],
        ),
        reverse=True,
    )

    return {
        "scope": scope,
        "query_types": query_types,
        "inbox_totals": {
            "open_count": total_open,
            "claimed_count": total_claimed,
            "resolved_count": total_resolved,
            "active_pr_count": active_pr_count,
            "closed_pr_count": closed_pr_count,
        },
        "pr_inboxes": filtered_inboxes,
    }


def _empty_response(window: str, maintainer_configured: bool, maintainer_login: str) -> dict[str, Any]:
    return {
        "window": window,
        "generated_at": _iso(datetime.now(timezone.utc)),
        "summary": {
            "total_in_window": 0,
            "open_count": 0,
            "open_over_30m_count": 0,
            "claimed_count": 0,
            "expired_lease_count": 0,
            "resolved_count": 0,
            "median_response_seconds": None,
            "expired_count": 0,
            "mailbox_health": {
                "status": "healthy" if maintainer_configured else "unconfigured",
                "maintainer_configured": maintainer_configured,
                "maintainer_login": maintainer_login,
                "max_outstanding_cap": MAX_OUTSTANDING,
                "near_cap_threshold": NEAR_CAP_THRESHOLD,
                "expired_count": 0,
                "accounts_near_cap": [],
            },
        },
        "available_actors": [],
        "inquiries": [],
        "insights": {
            "bots": [],
            "topics": [
                {
                    "topic": topic,
                    "label": TOPIC_LABELS.get(topic, topic),
                    "count": 0,
                    "resolved_count": 0,
                    "open_count": 0,
                    "expired_count": 0,
                    "share_pct": 0.0,
                }
                for topic in TOPICS
            ],
        },
    }


@router.get("")
def get_agent_communication(
    window: str = Query(default="7d"),
    status: str = Query(default="all"),
    topic: str = Query(default="all"),
    actor: str = Query(default="all"),
    scope: str = Query(default="active"),
    pr_number: int | None = Query(default=None, ge=1),
    limit: int = Query(default=100, ge=1, le=200),
    authorization: str | None = Header(default=None),
) -> dict[str, Any]:
    require_developer(authorization)

    if window not in VALID_WINDOWS:
        raise HTTPException(status_code=400, detail=f"Invalid window: {window}")
    if status not in VALID_STATUSES:
        raise HTTPException(status_code=400, detail=f"Invalid status: {status}")
    if topic not in VALID_TOPICS:
        raise HTTPException(status_code=400, detail=f"Invalid topic: {topic}")
    if scope not in VALID_SCOPES:
        raise HTTPException(status_code=400, detail=f"Invalid scope: {scope}")

    actor_filter = actor.strip().casefold()

    with get_connection() as connection:
        maintainer_configured, maintainer_login = _active_maintainer(connection)
        db_now: datetime = connection.execute("SELECT clock_timestamp() AS db_now").fetchone()["db_now"]
        pr_inbox_payload = _build_pr_inboxes(
            connection, db_now, scope=scope, pr_number_filter=pr_number
        )
        maintainer_logins = [s.strip() for s in maintainer_login.split(",") if s.strip() and s.strip() != "Unassigned"]
        has_table = connection.execute(
            "SELECT to_regclass('bot_collaboration_requests') AS tbl"
        ).fetchone()["tbl"]
        if not has_table:
            empty = _empty_response(window, maintainer_configured, maintainer_login)
            empty.update({
                "maintainer_configured": maintainer_configured,
                "maintainer_logins": maintainer_logins,
                **pr_inbox_payload,
            })
            return empty

        # Live active outstanding counts per requester (for the 10-open cap across 7-day TTL).
        active_rows = connection.execute(
            """
            SELECT requester_id, requester_login, actor, COUNT(*) AS active_count
            FROM bot_collaboration_requests
            WHERE response IS NULL
              AND created_at > %s - INTERVAL '7 days'
            GROUP BY requester_id, requester_login, actor
            """,
            (db_now,),
        ).fetchall()

        active_by_requester: dict[str, int] = defaultdict(int)
        active_by_bot: dict[tuple[str, str], int] = defaultdict(int)
        requester_meta: dict[str, tuple[str, str]] = {}
        for row in active_rows:
            cnt = int(row["active_count"])
            req_id = str(row["requester_id"])
            req_login = str(row["requester_login"])
            bot_actor = str(row["actor"])
            active_by_requester[req_id] += cnt
            active_by_bot[(bot_actor, req_login)] += cnt
            requester_meta.setdefault(req_id, (req_login, bot_actor))

        accounts_near_cap = [
            {
                "requester_login": requester_meta[req_id][0],
                "actor": requester_meta[req_id][1],
                "active_count": cnt,
                "cap": MAX_OUTSTANDING,
            }
            for req_id, cnt in sorted(active_by_requester.items(), key=lambda kv: (-kv[1], kv[0]))
            if cnt >= NEAR_CAP_THRESHOLD
        ]

        # All distinct actors in DB for the filter selector.
        actor_rows = connection.execute(
            "SELECT DISTINCT actor FROM bot_collaboration_requests ORDER BY actor ASC"
        ).fetchall()
        available_actors = [str(r["actor"]) for r in actor_rows]

        # Windowed rows for summary KPIs, insights, and filtered inquiries.
        delta = VALID_WINDOWS[window]
        if delta is not None:
            since = db_now - delta
            rows = connection.execute(
                """
                SELECT *
                FROM bot_collaboration_requests
                WHERE created_at >= %s
                ORDER BY created_at DESC, request_id DESC
                """,
                (since,),
            ).fetchall()
        else:
            rows = connection.execute(
                """
                SELECT *
                FROM bot_collaboration_requests
                ORDER BY created_at DESC, request_id DESC
                """
            ).fetchall()

        pr_numbers = {int(r["pr_number"]) for r in rows}
        pr_context = _load_cached_pr_context(connection, pr_numbers)

    open_count = 0
    open_over_30m_count = 0
    claimed_count = 0
    expired_lease_count = 0
    resolved_count = 0
    expired_count = 0
    resolved_durations: list[int] = []

    bot_buckets: dict[tuple[str, str], dict[str, Any]] = {}
    topic_buckets: dict[str, dict[str, int]] = {
        t: {"count": 0, "resolved": 0, "open": 0, "expired": 0}
        for t in TOPICS
    }

    inquiries: list[dict[str, Any]] = []

    for row in rows:
        row_status, lease_expired, waiting_over_30m = _classify_status(row, db_now)
        age_seconds = max(0, int((db_now - row["created_at"]).total_seconds()))
        response_seconds = (
            max(0, int((row["replied_at"] - row["created_at"]).total_seconds()))
            if row["replied_at"] is not None
            else None
        )

        if row_status == "open":
            open_count += 1
            if waiting_over_30m:
                open_over_30m_count += 1
            if lease_expired:
                expired_lease_count += 1
        elif row_status == "claimed":
            claimed_count += 1
        elif row_status == "resolved":
            resolved_count += 1
            if response_seconds is not None:
                resolved_durations.append(response_seconds)
        elif row_status == "expired":
            expired_count += 1

        # Agent insights aggregation
        bot_key = (str(row["actor"]), str(row["requester_login"]))
        bucket = bot_buckets.setdefault(
            bot_key,
            {
                "actor": bot_key[0],
                "requester_login": bot_key[1],
                "total_asks": 0,
                "resolved_count": 0,
                "open_count": 0,
                "claimed_count": 0,
                "expired_count": 0,
                "response_seconds": [],
                "topics": Counter(),
            },
        )
        bucket["total_asks"] += 1
        bucket[f"{row_status}_count"] += 1
        if response_seconds is not None:
            bucket["response_seconds"].append(response_seconds)
        bucket["topics"][str(row["topic"])] += 1

        # Topic breakdown aggregation
        t_key = str(row["topic"])
        tb = topic_buckets.setdefault(t_key, {"count": 0, "resolved": 0, "open": 0, "expired": 0})
        tb["count"] += 1
        if row_status == "resolved":
            tb["resolved"] += 1
        elif row_status in ("open", "claimed"):
            tb["open"] += 1
        elif row_status == "expired":
            tb["expired"] += 1

        # Apply list filters
        if status != "all" and row_status != status:
            continue
        if topic != "all" and t_key != topic:
            continue
        if actor_filter and actor_filter != "all":
            if (
                str(row["actor"]).casefold() != actor_filter
                and str(row["requester_login"]).casefold() != actor_filter
            ):
                continue
        if pr_number is not None and int(row["pr_number"]) != pr_number:
            continue
        if len(inquiries) >= limit:
            continue

        pr_num = int(row["pr_number"])
        ctx = pr_context.get(pr_num, {})
        cached_sha = ctx.get("cached_pr_head_sha")
        stale_status = _stale_head_status(
            str(row["request_head_sha"]),
            row["observed_head_sha"],
            cached_sha,
        )

        inquiries.append(
            {
                "request_id": int(row["request_id"]),
                "pr_number": pr_num,
                "pr_url": f"https://github.com/{REPOSITORY}/pull/{pr_num}",
                "pr_state": ctx.get("pr_state"),
                "feedback_id": ctx.get("feedback_id"),
                "requester_login": str(row["requester_login"]),
                "actor": str(row["actor"]),
                "responder_login": row["responder_login"],
                "target_label": row["responder_login"] or maintainer_login,
                "topic": t_key,
                "topic_label": TOPIC_LABELS.get(t_key, t_key),
                "status": row_status,
                "lease_expired_reclaimable": lease_expired,
                "waiting_over_30m": waiting_over_30m,
                "question": str(row["question"]),
                "response": row["response"],
                "request_head_sha": str(row["request_head_sha"]),
                "observed_head_sha": row["observed_head_sha"],
                "cached_pr_head_sha": cached_sha,
                "stale_head_status": stale_status,
                "created_at": _iso(row["created_at"]),
                "claimed_at": _iso(row["claimed_at"]),
                "lease_expires_at": _iso(row["lease_expires_at"]),
                "replied_at": _iso(row["replied_at"]),
                "expires_at": _iso(row["created_at"] + REQUEST_TTL),
                "age_seconds": age_seconds,
                "response_seconds": response_seconds,
                "audit": {
                    "request_id": int(row["request_id"]),
                    "idempotency_key": str(row["idempotency_key"]),
                    "generation": int(row["generation"] or 0),
                    "invocation_id": row["invocation_id"],
                },
            }
        )

    total_in_window = len(rows)
    median_response_seconds = int(round(median(resolved_durations))) if resolved_durations else None

    if not maintainer_configured:
        health_status = "unconfigured"
    elif expired_count > 0 or accounts_near_cap or expired_lease_count > 0:
        health_status = "warning"
    else:
        health_status = "healthy"

    bots_out = []
    for key, b in sorted(bot_buckets.items(), key=lambda kv: (-kv[1]["total_asks"], kv[0])):
        top_topic = b["topics"].most_common(1)[0][0] if b["topics"] else None
        resp_list = b["response_seconds"]
        bots_out.append(
            {
                "actor": b["actor"],
                "requester_login": b["requester_login"],
                "active_open_count": active_by_bot.get(key, 0),
                "max_outstanding_cap": MAX_OUTSTANDING,
                "total_asks": b["total_asks"],
                "resolved_count": b["resolved_count"],
                "open_count": b["open_count"],
                "claimed_count": b["claimed_count"],
                "expired_count": b["expired_count"],
                "resolution_rate": (
                    round((b["resolved_count"] / b["total_asks"]) * 100.0, 1)
                    if b["total_asks"] > 0
                    else None
                ),
                "median_wait_seconds": int(round(median(resp_list))) if resp_list else None,
                "top_topic": top_topic,
                "top_topic_label": TOPIC_LABELS.get(top_topic, top_topic) if top_topic else None,
            }
        )

    topics_out = []
    for t_key in TOPICS:
        tb = topic_buckets[t_key]
        share = round((tb["count"] / total_in_window) * 100.0, 1) if total_in_window > 0 else 0.0
        topics_out.append(
            {
                "topic": t_key,
                "label": TOPIC_LABELS.get(t_key, t_key),
                "count": tb["count"],
                "resolved_count": tb["resolved"],
                "open_count": tb["open"],
                "expired_count": tb["expired"],
                "share_pct": share,
            }
        )

    return {
        "window": window,
        "generated_at": _iso(db_now),
        "summary": {
            "total_in_window": total_in_window,
            "open_count": open_count,
            "open_over_30m_count": open_over_30m_count,
            "claimed_count": claimed_count,
            "expired_lease_count": expired_lease_count,
            "resolved_count": resolved_count,
            "median_response_seconds": median_response_seconds,
            "expired_count": expired_count,
            "mailbox_health": {
                "status": health_status,
                "maintainer_configured": maintainer_configured,
                "maintainer_login": maintainer_login,
                "max_outstanding_cap": MAX_OUTSTANDING,
                "near_cap_threshold": NEAR_CAP_THRESHOLD,
                "expired_count": expired_count,
                "accounts_near_cap": accounts_near_cap,
            },
        },
        "available_actors": available_actors,
        "inquiries": inquiries,
        "insights": {
            "bots": bots_out,
            "topics": topics_out,
        },
        "maintainer_configured": maintainer_configured,
        "maintainer_logins": maintainer_logins,
        **pr_inbox_payload,
    }
