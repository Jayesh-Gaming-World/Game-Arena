"""Developer > Agent Communication: read-only visibility into PR agent collaboration.

Every route requires require_developer (allowlisted developer session). Never
exposes mailbox data to guests, non-developer players, or other contributors,
and never makes unbudgeted GitHub API calls.
"""
from __future__ import annotations

from collections import Counter, defaultdict
from datetime import datetime, timedelta, timezone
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
from app.db import get_connection

router = APIRouter(prefix="/api/dev/agent-communication", tags=["dev-agent-communication"])

VALID_WINDOWS: dict[str, timedelta | None] = {
    "24h": timedelta(hours=24),
    "7d": timedelta(days=7),
    "30d": timedelta(days=30),
    "all": None,
}
VALID_STATUSES = frozenset(("all", "open", "claimed", "resolved", "expired"))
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

    actor_filter = actor.strip().casefold()

    with get_connection() as connection:
        maintainer_configured, maintainer_login = _active_maintainer(connection)
        has_table = connection.execute(
            "SELECT to_regclass('bot_collaboration_requests') AS tbl"
        ).fetchone()["tbl"]
        if not has_table:
            return _empty_response(window, maintainer_configured, maintainer_login)

        db_now: datetime = connection.execute("SELECT clock_timestamp() AS db_now").fetchone()["db_now"]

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
    }
