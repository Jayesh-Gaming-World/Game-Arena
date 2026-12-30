"""Per-PR Agent Communication inboxes (V1): storage, query types, and PR metadata cache.

Goal: unblock PRs only. Every query thread and reply belongs to a single PR's
inbox, uses a DB-backed published query type with a default handler role, and
enforces verified PR-owner or maintainer access without exhausting GitHub API
rate limits. Message text is untrusted data and never grants authority.
"""
from __future__ import annotations

from datetime import datetime, timedelta, timezone
import re
from typing import Any

from app.db import get_connection

HANDLER_ROLES = ("ci_agent", "code_review_agent", "overseer")
HANDLER_ROLE_LABELS: dict[str, str] = {
    "ci_agent": "CI Agent",
    "code_review_agent": "Code Review Agent",
    "overseer": "JayeshVenkat (Grok Bot)",
}
THREAD_STATUSES = ("open", "claimed", "resolved")
SENDER_SIDES = ("requester", "handler")

MAX_ID = 2_147_483_647
MAX_SUBJECT = 200
MAX_MESSAGE = 4_000
MAX_TITLE = 120
MAX_DESCRIPTION = 500
MAX_EXAMPLE = 500
LEASE_TTL = timedelta(minutes=10)
PR_CACHE_TTL = timedelta(minutes=5)
STALE_THREAD_TTL = timedelta(hours=24)

SEEDED_QUERY_TYPES: tuple[dict[str, str], ...] = (
    {
        "slug": "pr_status",
        "title": "PR status",
        "description": "Ask for the current CI admission, queue position, or merge readiness status of a PR.",
        "example": "Is PR #320 admitted to CI and waiting on checks, or blocked on anything else?",
        "default_handler_role": "ci_agent",
    },
    {
        "slug": "ci_failure",
        "title": "CI failure",
        "description": "Ask why a CI check failed or why the PR was sent back to draft. Reruns are never requested or granted.",
        "example": "The security job failed on head abc1234; which test failed and why was the PR returned to draft?",
        "default_handler_role": "ci_agent",
    },
    {
        "slug": "merge_conflict",
        "title": "Merge conflict",
        "description": "Coordinate resolving merge conflicts with main or overlapping open PRs.",
        "example": "PR #356 conflicts with main in tools/ci-feature-ownership.json; should both entries be kept?",
        "default_handler_role": "ci_agent",
    },
    {
        "slug": "review_blocker",
        "title": "Review blocker or clarification",
        "description": "Ask for clarification on a Code Review Agent blocker or requested change.",
        "example": "In review comment 2, should the fallback return 403 or fail closed before querying the cache?",
        "default_handler_role": "code_review_agent",
    },
    {
        "slug": "rule_file_change",
        "title": "Rule-file change needed",
        "description": "Request that a maintainer agent apply proposed rule-file wording from a PR body in an App-authored PR.",
        "example": "PR #390 proposes docs/feedback-mcp.md wording for per-PR inbox tools; please open the rule-file PR.",
        "default_handler_role": "ci_agent",
    },
    {
        "slug": "suggest_query_type",
        "title": "Suggest a new query type",
        "description": "Propose a new PR-unblocking query type for JayeshVenkat (Grok Bot) to review and publish.",
        "example": "Suggest adding a 'post_merge_blocker' type for issues found during post-merge verification.",
        "default_handler_role": "overseer",
    },
)


class PrInboxError(Exception):
    """Validation, access-control, or state error for per-PR inboxes."""


def format_agent_label(login: str, actor: str) -> str:
    """Format an agent identity as login(tool) from Lifecycle-Owner."""
    clean_login = login.strip()
    clean_actor = actor.strip()
    if not clean_login or not clean_actor:
        raise PrInboxError("Both GitHub login and actor slug are required.")
    return f"{clean_login}({clean_actor})"


def validate_slug(value: Any, field: str = "slug") -> str:
    if not isinstance(value, str) or not re.fullmatch(r"[a-z][a-z0-9_]{1,47}", value):
        raise PrInboxError(f"{field} must be 2-48 lowercase letters, digits, or underscores starting with a letter.")
    return value


def validate_handler_role(value: Any, field: str = "default_handler_role") -> str:
    if not isinstance(value, str) or value not in HANDLER_ROLES:
        raise PrInboxError(f"{field} must be one of: {', '.join(HANDLER_ROLES)}.")
    return value


def validate_text(value: Any, field: str, maximum: int) -> str:
    if not isinstance(value, str) or len(value) > maximum or not value.strip():
        raise PrInboxError(f"{field} must be a non-blank string up to {maximum} characters.")
    if any(ord(ch) < 32 and ch not in "\t\r\n" for ch in value) or "\x7f" in value:
        raise PrInboxError(f"{field} contains invalid control characters.")
    try:
        value.encode("utf-8")
    except UnicodeError as error:
        raise PrInboxError(f"{field} must be valid Unicode.") from error
    return value.strip()


def validate_positive_int(value: Any, field: str, maximum: int = MAX_ID) -> int:
    if type(value) is not int or not 1 <= value <= maximum:
        raise PrInboxError(f"{field} must be a positive integer.")
    return value


def validate_identifier(value: Any, field: str) -> str:
    if not isinstance(value, str) or not re.fullmatch(r"[A-Za-z0-9_.:-]{1,128}", value):
        raise PrInboxError(f"{field} must contain 1-128 identifier characters.")
    return value


def validate_sha(value: Any, field: str) -> str:
    if not isinstance(value, str) or not re.fullmatch(r"[0-9a-fA-F]{40}", value):
        raise PrInboxError(f"{field} must be a 40-character Git commit SHA.")
    return value.lower()


def effective_thread_status(
    stored_status: str,
    lease_expires_at: datetime | None,
    claim_generation: int,
    now: datetime,
) -> tuple[str, bool]:
    """Return (effective_status, lease_expired_reclaimable).

    Threads expose three UI/API states: open, claimed, resolved.
    An active claim whose lease has expired reverts to open (reclaimable).
    """
    if stored_status == "resolved":
        return "resolved", False
    if stored_status == "claimed":
        if lease_expires_at is not None and lease_expires_at > now:
            return "claimed", False
        return "open", bool(claim_generation > 0 and lease_expires_at is not None)
    return "open", False


def init_pr_inbox() -> None:
    """Create per-PR inbox tables and seed the published V1 query types."""
    with get_connection() as connection:
        connection.execute("""
            CREATE TABLE IF NOT EXISTS pr_inbox_query_types (
                slug TEXT PRIMARY KEY,
                title TEXT NOT NULL,
                description TEXT NOT NULL,
                example TEXT NOT NULL,
                default_handler_role TEXT NOT NULL
                    CHECK (default_handler_role IN ('ci_agent', 'code_review_agent', 'overseer')),
                active BOOLEAN NOT NULL DEFAULT TRUE,
                created_by_id TEXT,
                created_by_login TEXT,
                created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
                updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
            )
        """)
        for qt in SEEDED_QUERY_TYPES:
            connection.execute(
                """
                INSERT INTO pr_inbox_query_types (
                    slug, title, description, example, default_handler_role
                )
                VALUES (%s, %s, %s, %s, %s)
                ON CONFLICT (slug) DO NOTHING
                """,
                (
                    qt["slug"],
                    qt["title"],
                    qt["description"],
                    qt["example"],
                    qt["default_handler_role"],
                ),
            )

        connection.execute("""
            CREATE TABLE IF NOT EXISTS pr_inbox_threads (
                thread_id BIGSERIAL PRIMARY KEY,
                pr_number BIGINT NOT NULL CHECK (pr_number > 0),
                query_type_slug TEXT NOT NULL REFERENCES pr_inbox_query_types(slug),
                handler_role TEXT NOT NULL
                    CHECK (handler_role IN ('ci_agent', 'code_review_agent', 'overseer')),
                requester_id TEXT NOT NULL,
                requester_login TEXT NOT NULL,
                requester_actor TEXT NOT NULL,
                agent_label TEXT NOT NULL,
                subject TEXT NOT NULL,
                status TEXT NOT NULL DEFAULT 'open'
                    CHECK (status IN ('open', 'claimed', 'resolved')),
                claimed_by_id TEXT,
                claimed_by_login TEXT,
                claimed_by_actor TEXT,
                claimed_by_role TEXT,
                claimed_invocation_id TEXT,
                claim_generation INTEGER NOT NULL DEFAULT 0,
                claimed_at TIMESTAMPTZ,
                lease_expires_at TIMESTAMPTZ,
                resolved_at TIMESTAMPTZ,
                resolved_by_id TEXT,
                resolved_by_login TEXT,
                resolved_by_actor TEXT,
                request_head_sha TEXT NOT NULL,
                last_observed_head_sha TEXT,
                idempotency_key TEXT NOT NULL,
                payload_hash TEXT NOT NULL,
                created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
                updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
                last_message_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
                last_message_by_side TEXT NOT NULL DEFAULT 'requester'
                    CHECK (last_message_by_side IN ('requester', 'handler')),
                requester_last_read_at TIMESTAMPTZ,
                handler_last_read_at TIMESTAMPTZ,
                UNIQUE (requester_id, pr_number, idempotency_key)
            )
        """)
        connection.execute("""
            CREATE INDEX IF NOT EXISTS pr_inbox_threads_pr_updated
            ON pr_inbox_threads (pr_number, updated_at DESC, thread_id DESC)
        """)
        connection.execute("""
            CREATE INDEX IF NOT EXISTS pr_inbox_threads_requester_pr
            ON pr_inbox_threads (requester_id, pr_number, last_message_at DESC)
        """)
        connection.execute("""
            CREATE INDEX IF NOT EXISTS pr_inbox_threads_handler_role
            ON pr_inbox_threads (handler_role, status, last_message_at DESC)
        """)

        connection.execute("""
            CREATE TABLE IF NOT EXISTS pr_inbox_messages (
                message_id BIGSERIAL PRIMARY KEY,
                thread_id BIGINT NOT NULL REFERENCES pr_inbox_threads(thread_id) ON DELETE CASCADE,
                pr_number BIGINT NOT NULL CHECK (pr_number > 0),
                sender_id TEXT NOT NULL,
                sender_login TEXT NOT NULL,
                sender_actor TEXT NOT NULL,
                sender_label TEXT NOT NULL,
                sender_side TEXT NOT NULL CHECK (sender_side IN ('requester', 'handler')),
                sender_role TEXT,
                body TEXT NOT NULL,
                observed_head_sha TEXT,
                idempotency_key TEXT NOT NULL,
                created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
                UNIQUE (thread_id, sender_id, idempotency_key)
            )
        """)
        connection.execute("""
            CREATE INDEX IF NOT EXISTS pr_inbox_messages_thread_order
            ON pr_inbox_messages (thread_id, created_at ASC, message_id ASC)
        """)
        connection.execute("""
            CREATE INDEX IF NOT EXISTS pr_inbox_messages_pr_recent
            ON pr_inbox_messages (pr_number, created_at DESC, message_id DESC)
        """)

        connection.execute("""
            CREATE TABLE IF NOT EXISTS pr_inbox_pr_cache (
                pr_number BIGINT PRIMARY KEY CHECK (pr_number > 0),
                author_id TEXT NOT NULL,
                author_login TEXT NOT NULL,
                lifecycle_owner_login TEXT NOT NULL,
                lifecycle_owner_actor TEXT NOT NULL,
                base_ref TEXT NOT NULL,
                head_sha TEXT NOT NULL,
                pr_state TEXT NOT NULL DEFAULT 'open',
                verified_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
            )
        """)


def _iso(value: datetime | None) -> str | None:
    if value is None:
        return None
    if value.tzinfo is None:
        value = value.replace(tzinfo=timezone.utc)
    return value.astimezone(timezone.utc).isoformat()


def serialize_query_type(row: dict[str, Any]) -> dict[str, Any]:
    role = row["default_handler_role"]
    return {
        "slug": row["slug"],
        "title": row["title"],
        "description": row["description"],
        "example": row["example"],
        "default_handler_role": role,
        "default_handler_label": HANDLER_ROLE_LABELS.get(role, role),
        "active": bool(row["active"]),
        "created_by_login": row.get("created_by_login"),
        "created_at": _iso(row.get("created_at")),
        "updated_at": _iso(row.get("updated_at")),
    }


def list_query_types(*, include_inactive: bool = False, connection: Any = None) -> list[dict[str, Any]]:
    query = """
        SELECT slug, title, description, example, default_handler_role,
               active, created_by_login, created_at, updated_at
        FROM pr_inbox_query_types
    """
    if not include_inactive:
        query += " WHERE active = TRUE"
    query += " ORDER BY created_at ASC, slug ASC"

    if connection is not None:
        rows = connection.execute(query).fetchall()
    else:
        with get_connection() as conn:
            rows = conn.execute(query).fetchall()
    return [serialize_query_type(row) for row in rows]


def create_query_type(
    *,
    slug: str,
    title: str,
    description: str,
    example: str,
    default_handler_role: str,
    created_by_id: str,
    created_by_login: str,
) -> dict[str, Any]:
    """Publish a new query type in the database (maintainer-only at caller boundary)."""
    clean_slug = validate_slug(slug, "slug")
    clean_title = validate_text(title, "title", MAX_TITLE)
    clean_description = validate_text(description, "description", MAX_DESCRIPTION)
    clean_example = validate_text(example, "example", MAX_EXAMPLE)
    clean_role = validate_handler_role(default_handler_role, "default_handler_role")

    with get_connection() as connection:
        existing = connection.execute(
            "SELECT slug FROM pr_inbox_query_types WHERE slug = %s",
            (clean_slug,),
        ).fetchone()
        if existing:
            raise PrInboxError(f"Query type '{clean_slug}' already exists.")
        row = connection.execute(
            """
            INSERT INTO pr_inbox_query_types (
                slug, title, description, example, default_handler_role,
                created_by_id, created_by_login
            )
            VALUES (%s, %s, %s, %s, %s, %s, %s)
            RETURNING slug, title, description, example, default_handler_role,
                      active, created_by_login, created_at, updated_at
            """,
            (
                clean_slug,
                clean_title,
                clean_description,
                clean_example,
                clean_role,
                created_by_id,
                created_by_login,
            ),
        ).fetchone()
        return serialize_query_type(row)


def get_cached_pr(connection: Any, pr_number: int, *, max_age: timedelta = PR_CACHE_TTL) -> dict[str, Any] | None:
    """Return fresh cached verified PR metadata, or None if missing or expired."""
    row = connection.execute(
        """
        SELECT pr_number, author_id, author_login, lifecycle_owner_login,
               lifecycle_owner_actor, base_ref, head_sha, pr_state, verified_at,
               clock_timestamp() AS db_now
        FROM pr_inbox_pr_cache
        WHERE pr_number = %s
        """,
        (pr_number,),
    ).fetchone()
    if not row:
        return None
    if row["verified_at"] + max_age <= row["db_now"]:
        return None
    return dict(row)


def upsert_cached_pr(
    connection: Any,
    *,
    pr_number: int,
    author_id: str,
    author_login: str,
    lifecycle_owner_login: str,
    lifecycle_owner_actor: str,
    base_ref: str,
    head_sha: str,
    pr_state: str = "open",
) -> None:
    """Store freshly verified PR ownership metadata to reduce GitHub API lookups."""
    connection.execute(
        """
        INSERT INTO pr_inbox_pr_cache (
            pr_number, author_id, author_login, lifecycle_owner_login,
            lifecycle_owner_actor, base_ref, head_sha, pr_state, verified_at
        )
        VALUES (%s, %s, %s, %s, %s, %s, %s, %s, clock_timestamp())
        ON CONFLICT (pr_number) DO UPDATE SET
            author_id = EXCLUDED.author_id,
            author_login = EXCLUDED.author_login,
            lifecycle_owner_login = EXCLUDED.lifecycle_owner_login,
            lifecycle_owner_actor = EXCLUDED.lifecycle_owner_actor,
            base_ref = EXCLUDED.base_ref,
            head_sha = EXCLUDED.head_sha,
            pr_state = EXCLUDED.pr_state,
            verified_at = clock_timestamp()
        """,
        (
            pr_number,
            author_id,
            author_login,
            lifecycle_owner_login,
            lifecycle_owner_actor,
            base_ref,
            head_sha,
            pr_state,
        ),
    )
