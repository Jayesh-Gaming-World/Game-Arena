"""Developer-only readback of GitHub PR reviews. All observations are bounded,
cached and explicitly timestamped; this endpoint does not authorize merging.
"""
from datetime import datetime, timedelta, timezone
import logging
import re

import httpx
from fastapi import APIRouter, Header, Response
from psycopg.types.json import Jsonb

from app import dev_git_workflow as workflow
from app.auth import require_developer
from app.db import get_connection
from app.pr_lifecycle import REPOSITORY
from app.runtime_config import getenv

router = APIRouter(prefix="/api/dev", tags=["code-review"])
API = f"https://api.github.com/repos/{REPOSITORY}"
WEB = f"https://github.com/{REPOSITORY}/pull/"
LOGGER = logging.getLogger(__name__)

# Coexists with the existing workflow monitor (up to 48 public calls/hour).
# No authentication is required for the public repo. Greater refresh capacity
# is optional with a dedicated, already authorized server-side read credential.
PUBLIC_BUDGET = 8
AUTH_BUDGET = 480
REFRESH_SECONDS = 30
ENTRY_TTL = timedelta(minutes=5)
RECENT_MERGED = timedelta(days=30)
MAX_ROWS = 400
LEASE_SECONDS = 45
MAX_REVIEWS = 100
REVIEW_STATES = {"APPROVED", "CHANGES_REQUESTED", "COMMENTED", "DISMISSED"}


def init_code_review():
    with get_connection() as conn:
        conn.execute("""
            CREATE TABLE IF NOT EXISTS code_review_cache_guard (
                singleton BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (singleton),
                attempt BIGINT NOT NULL DEFAULT 0,
                lease_until TIMESTAMPTZ,
                next_fetch TIMESTAMPTZ,
                attempts TIMESTAMPTZ[] NOT NULL DEFAULT '{}'
            )
        """)
        conn.execute("INSERT INTO code_review_cache_guard(singleton) VALUES (TRUE) ON CONFLICT DO NOTHING")
        conn.execute("""
            CREATE TABLE IF NOT EXISTS code_review_cache (
                pr_number INTEGER PRIMARY KEY CHECK (pr_number > 0),
                head_sha TEXT,
                observed_at TIMESTAMPTZ,
                attempted_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
                payload JSONB NOT NULL DEFAULT '{}'::jsonb,
                failed BOOLEAN NOT NULL DEFAULT FALSE
            )
        """)


def _time(text):
    if not isinstance(text, str):
        return None
    try:
        value = datetime.fromisoformat(text.replace("Z", "+00:00"))
        return value if value.tzinfo else None
    except ValueError:
        return None


def _sha(text):
    return text.lower() if isinstance(text, str) and re.fullmatch(r"[0-9a-fA-F]{40}", text) else None


def _plain(value, cap=700):
    if not isinstance(value, str):
        return ""
    # Displayed as plain text, never evaluated as markup or instructions.
    return "".join(c if c >= " " or c in "\n\t" else " " for c in value).strip()[:cap]


def _review(raw, number):
    if not isinstance(raw, dict):
        return None
    ident, state = raw.get("id"), raw.get("state")
    submitted = _time(raw.get("submitted_at"))
    user = raw.get("user")
    reviewer = user.get("login") if isinstance(user, dict) else None
    if (type(ident) is not int or not 0 < ident <= 9_223_372_036_854_775_807
            or not isinstance(state, str) or state not in REVIEW_STATES or submitted is None):
        return None
    if not isinstance(reviewer, str) or not re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9-]{0,38}(?:\[bot\])?", reviewer):
        reviewer = "Unknown"
    kind = user.get("type") if isinstance(user, dict) else None
    return {"review_id": ident, "reviewer": reviewer, "reviewer_type": kind if kind in ("User", "Bot") else None,
            "review_state": state.lower(), "review_url": f"{WEB}{number}#pullrequestreview-{ident}",
            "summary": _plain(raw.get("body")), "reviewed_head_sha": _sha(raw.get("commit_id")),
            "submitted_at": submitted.isoformat(), "rules_applied": []}


def _timeline(raw):
    if not isinstance(raw, dict) or raw.get("event") not in ("ready_for_review", "converted_to_draft"):
        return None
    occurred = _time(raw.get("created_at"))
    return {"event": raw["event"], "occurred_at": occurred.isoformat()} if occurred else None


def _fetch_detail(client, pull, token):
    headers = {"Accept": "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28",
               "User-Agent": "Game-Arena-code-review-monitor"}
    if token:
        headers["Authorization"] = f"Bearer {token}"
    reviews = client.get(f"{API}/pulls/{pull.number}/reviews", headers=headers,
                         params={"per_page": MAX_REVIEWS, "page": 1})
    reviews.raise_for_status()
    timeline = client.get(f"{API}/issues/{pull.number}/timeline", headers=headers,
                          params={"per_page": 100, "page": 1})
    timeline.raise_for_status()
    raw_reviews, raw_events = reviews.json(), timeline.json()
    if not isinstance(raw_reviews, list) or not isinstance(raw_events, list) or len(raw_reviews) > MAX_REVIEWS or len(raw_events) > 100:
        raise ValueError("Invalid Github review inventory.")
    parsed = [review for item in raw_reviews if (review := _review(item, pull.number)) is not None]
    events = [event for item in raw_events if (event := _timeline(item)) is not None]
    expected_reviews = sum(isinstance(item, dict) and item.get("state") != "PENDING" for item in raw_reviews)
    unique = {r["review_id"]: r for r in parsed}
    # Truncated or malformed results cannot assert the most recent review or
    # prove that no earlier conversion happened.
    reviews_complete = ("next" not in reviews.links and len(unique) == expected_reviews
                        and all(isinstance(item, dict) for item in raw_reviews))
    expected_events = sum(isinstance(item, dict) and item.get("event") in ("ready_for_review", "converted_to_draft")
                          for item in raw_events)
    timeline_complete = ("next" not in timeline.links and all(isinstance(item, dict) for item in raw_events)
                         and len(events) == expected_events)
    return {"reviews": sorted(unique.values(), key=lambda r: (_time(r["submitted_at"]), r["review_id"])),
            "reviews_complete": reviews_complete,
            "events": sorted(events, key=lambda r: _time(r["occurred_at"])),
            "timeline_complete": timeline_complete}


def _eligible_pulls(snapshot, now):
    rows = []
    for pull in snapshot.pulls:
        if pull.state in ("draft", "ready"):
            rows.append(pull)
        elif pull.state == "merged":
            merged = _time(pull.merged_at)
            # Old cache rows may lack the merged timestamp; never imply a
            # historical PR is recent solely because its merge was observed.
            if merged and merged >= now - RECENT_MERGED:
                rows.append(pull)
    # Show open/ready then recently merged. The underlying inventory is bounded;
    # latest updates already land first and no author-specific API storm occurs.
    return sorted(rows, key=lambda p: (p.state == "merged", -p.number))[:MAX_ROWS]


def _entry_records(conn, pulls, *, details=True):
    if not pulls:
        return {}
    columns = "*" if details else "pr_number, head_sha, attempted_at, failed"
    return {row["pr_number"]: row for row in conn.execute(
        f"SELECT {columns} FROM code_review_cache WHERE pr_number=ANY(%s)",
        ([p.number for p in pulls],)).fetchall()}


def _due(pull, cached, now):
    if cached is None:
        return True
    # A changed head gets priority without repeatedly retrying an outage.
    if cached["failed"] and now - cached["attempted_at"] < ENTRY_TTL:
        return False
    return cached["head_sha"] != pull.head_sha or now - cached["attempted_at"] >= ENTRY_TTL


def _review_token():
    return getenv("CODE_REVIEW_GITHUB_TOKEN", "").strip() or getenv("GITHUB_TOKEN", "").strip()


def _refresh(pulls):
    token = _review_token()
    with get_connection() as conn:
        guard = conn.execute("SELECT *, clock_timestamp() AS now FROM code_review_cache_guard WHERE singleton FOR UPDATE").fetchone()
        now = guard["now"]
        if ((guard["lease_until"] and guard["lease_until"] > now)
                or (guard["next_fetch"] and guard["next_fetch"] > now)):
            return
        cached = _entry_records(conn, pulls, details=False)
        recent = [t for t in guard["attempts"] if t > now - timedelta(hours=1)]
        budget = AUTH_BUDGET if token else PUBLIC_BUDGET
        pending = [p for p in pulls if _due(p, cached.get(p.number), now)]
        # Never starve older open PRs for a stream of new heads. Once sampled,
        # rotate by last attempt, while preferring open PRs over merged rows.
        pending.sort(key=lambda p: (
            p.state == "merged", cached.get(p.number, {}).get("attempted_at") or datetime.min.replace(tzinfo=timezone.utc), -p.number))
        selected = pending[:min(3 if token else 1, max(0, (budget - len(recent)) // 2))]
        if not selected:
            return
        attempt = guard["attempt"] + 1
        conn.execute("""
            UPDATE code_review_cache_guard SET attempt=%s, lease_until=%s, next_fetch=%s, attempts=%s WHERE singleton
        """, (attempt, now + timedelta(seconds=LEASE_SECONDS),
              now + timedelta(seconds=REFRESH_SECONDS), recent + [now] * (2 * len(selected))))
    # No database lock or write transaction is held during GitHub reads.
    try:
        with httpx.Client(timeout=httpx.Timeout(2.0, connect=1.5), follow_redirects=False) as client:
            for pull in selected:
                payload, failed, rate_limited = None, False, False
                try:
                    payload = _fetch_detail(client, pull, token)
                except (httpx.HTTPError, ValueError, TypeError, RecursionError) as exc:
                    failed = True
                    code = exc.response.status_code if isinstance(exc, httpx.HTTPStatusError) else None
                    LOGGER.warning("Code Review GitHub read failed (%s)", f"HTTP {code}" if code else type(exc).__name__)
                    rate_limited = code in (403, 429)
                with get_connection() as conn:
                    state = conn.execute("SELECT attempt FROM code_review_cache_guard WHERE singleton FOR UPDATE").fetchone()
                    if state["attempt"] != attempt:
                        return
                    if failed:
                        conn.execute("""
                            INSERT INTO code_review_cache(pr_number, head_sha, failed)
                            VALUES (%s,%s,TRUE)
                            ON CONFLICT(pr_number) DO UPDATE SET attempted_at=clock_timestamp(), failed=TRUE
                        """, (pull.number, pull.head_sha))
                    else:
                        conn.execute("""
                            INSERT INTO code_review_cache(pr_number, head_sha, observed_at, payload, failed)
                            VALUES (%s,%s,clock_timestamp(),%s,FALSE)
                            ON CONFLICT(pr_number) DO UPDATE SET head_sha=EXCLUDED.head_sha, observed_at=EXCLUDED.observed_at,
                                attempted_at=clock_timestamp(),payload=EXCLUDED.payload,failed=FALSE
                        """, (pull.number, pull.head_sha, Jsonb(payload)))
                    if rate_limited:
                        conn.execute("UPDATE code_review_cache_guard SET next_fetch=clock_timestamp()+INTERVAL '15 minutes' WHERE singleton")
                if rate_limited:
                    break
    finally:
        with get_connection() as conn:
            conn.execute("UPDATE code_review_cache_guard SET lease_until=NULL WHERE singleton AND attempt=%s", (attempt,))
            # Keep bounded historical storage; no read-time schema changes.
            conn.execute("DELETE FROM code_review_cache WHERE attempted_at < clock_timestamp() - INTERVAL '45 days'")


def _checks(conn, pulls, now, github_status):
    results = {p.number: {"expected": None, "completed": None, "active": None, "observed_at": None}
               for p in pulls}
    # #285 owns these tables; never create them here. Read only immutable
    # exact-head expectations and fresh owner observations. Unknown != zero.
    if not pulls or github_status != "ok" or not conn.execute(
        "SELECT to_regclass('ci_queue_check_expectations') AS name"
    ).fetchone()["name"]:
        return results
    heads = {str(p.number): p.head_sha for p in pulls if p.head_sha}
    if not heads:
        return results
    for row in conn.execute("""
        SELECT entry_key, head_sha, expected_checks FROM ci_queue_check_expectations
        WHERE entry_key=ANY(%s) AND head_sha=ANY(%s)
    """, (list(heads), list(set(heads.values())))).fetchall():
        if heads.get(row["entry_key"]) == row["head_sha"]:
            results[int(row["entry_key"])]["expected"] = row["expected_checks"]
    if not conn.execute("SELECT to_regclass('ci_queue_observations') AS name").fetchone()["name"]:
        return results
    obs = conn.execute("SELECT observed_at, entries FROM ci_queue_observations WHERE singleton").fetchone()
    if not obs or not obs["observed_at"] or now - obs["observed_at"] > timedelta(minutes=2):
        return results
    for entry in obs["entries"]:
        number = entry.get("pr_number")
        result = results.get(number)
        if (result is not None and heads.get(str(number)) == entry.get("head_sha")
                and result["expected"] is not None and result["expected"] == entry.get("expected_checks")):
            result.update(completed=entry.get("completed_checks"), active=entry.get("active_checks"), observed_at=obs["observed_at"])
    return results


def _rules(conn, pulls, cached):
    heads = {(p.number, r["review_id"]): (r["reviewed_head_sha"], r["reviewer"]) for p in pulls
             for r in cached.get(p.number, {}).get("payload", {}).get("reviews", [])}
    if not heads or not all(conn.execute("SELECT to_regclass(%s) AS name", (table,)).fetchone()["name"]
                             for table in ("review_knowledge_rules", "review_knowledge_rounds", "review_knowledge_round_hits")):
        return {}
    rows = conn.execute("""
        SELECT rounds.pr_number, rounds.review_id, rounds.reviewer_actor, rounds.reviewer_login,
               r.id AS rule_id, r.rule, rounds.reviewed_sha
        FROM review_knowledge_rounds rounds
        LEFT JOIN review_knowledge_round_hits h ON rounds.pr_number=h.pr_number AND rounds.review_id=h.review_id
        LEFT JOIN review_knowledge_rules r ON r.id=h.rule_id
        WHERE rounds.pr_number=ANY(%s)
        ORDER BY rounds.pr_number, rounds.review_id, r.id
    """, ([p.number for p in pulls],)).fetchall()
    found = {}
    for row in rows:
        key = (row["pr_number"], row["review_id"])
        if key not in heads or not heads[key][0] or row["reviewed_sha"] != heads[key][0] or row["reviewer_login"].casefold() != heads[key][1].casefold():
            continue
        detail = found.setdefault(key, {"reviewer_actor": row["reviewer_actor"], "rules_applied": []})
        if row["rule_id"] is not None:
            detail["rules_applied"].append({"rule_id": row["rule_id"], "rule": _plain(row["rule"]),
                "source_url": f"{WEB}{row['pr_number']}#pullrequestreview-{row['review_id']}"})
    return found


def _review_state(pull, complete, reviews, stale):
    if pull.state == "merged":
        return "merged"
    if not complete or stale:
        return "unknown"
    # GitHub review comments do not supersede a reviewer's decision. An
    # approval on an old SHA is not a current-head approval. This readback
    # is not GitHub's branch protection/merge decision.
    decisions = {}
    for review in reviews:
        if review["review_state"] in ("approved", "changes_requested", "dismissed"):
            if review["reviewer"] == "Unknown":
                return "unknown"
            decisions[review["reviewer"].casefold()] = review
    if any(review["review_state"] == "changes_requested" for review in decisions.values()):
        return "changes_requested"
    if any(review["review_state"] == "approved" and pull.head_sha and review["reviewed_head_sha"] == pull.head_sha
           for review in decisions.values()):
        return "approved"
    return "awaiting_review"


def _row(pull, cache, now, github_status, checks, cited):
    payload = cache["payload"] if cache else {}
    observed = cache["observed_at"] if cache else None
    stale = (github_status != "ok" or not observed or cache["head_sha"] != pull.head_sha
             or cache["failed"] or now - observed > ENTRY_TTL)
    complete = payload.get("reviews_complete", False)
    raw_reviews = payload.get("reviews", [])
    reviews = [{**r, "reviewer_actor": None, "rules_applied": [],
                **cited.get((pull.number, r["review_id"]), {})} for r in raw_reviews]
    events = payload.get("events", [])
    converted = any(event["event"] == "converted_to_draft" for event in events)
    return {
        "pr_number": pull.number, "title": pull.title or f"PR #{pull.number}", "pr_url": f"{WEB}{pull.number}",
        "feedback_id": pull.feedback_id, "author": pull.login, "actor": pull.actor, "priority": pull.priority,
        "current_head_sha": pull.head_sha, "pr_state": pull.state,
        "review_state": _review_state(pull, complete, reviews, stale),
        "review_observed_at": observed, "review_stale": bool(stale), "review_complete": bool(complete),
        "latest_review": reviews[-1] if reviews and complete else None,
        "converted_to_draft": True if converted else (False if payload.get("timeline_complete") and not stale else None),
        "checks": checks, "rounds": [r for r in reviews if r["review_state"] in ("approved", "changes_requested")],
        "rules_applied": reviews[-1]["rules_applied"] if reviews and complete else [],
        "ready_events": events, "timeline_complete": bool(payload.get("timeline_complete")), "merged_at": pull.merged_at,
    }


@router.get("/code-review")
def code_review(response: Response, authorization: str | None = Header(default=None)):
    require_developer(authorization)
    response.headers["Cache-Control"] = "private, no-store"
    snapshot = workflow.github_snapshot()
    now = datetime.now(timezone.utc)
    pulls = _eligible_pulls(snapshot, now)
    if snapshot.status == "ok" and pulls:
        _refresh(pulls)
    with get_connection() as conn:
        cached = _entry_records(conn, pulls)
        checks = _checks(conn, pulls, now, snapshot.status)
        cited = _rules(conn, pulls, cached)
        rows = [_row(pull, cached.get(pull.number), now, snapshot.status, checks[pull.number], cited) for pull in pulls]
    return {"server_time": now, "github_status": snapshot.status, "github_observed_at": snapshot.observed_at,
            "github_complete": snapshot.complete, "rows": rows}
