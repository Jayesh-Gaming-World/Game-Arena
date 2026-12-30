"""Developer > Agent Skillset: which skills each agent/actor is assigned, and whether
that agent actually has the access required to execute them.

Every route requires require_developer (allowlisted developer session): 401 without a
session, 403 for anyone who is not an allowlisted developer. Tables are created and the
default skill catalog is seeded idempotently at startup (app.db.init_db); read paths never
run DDL. Responses only ever contain capability status and provenance, never tokens,
secrets, or credential values.
"""
from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Any, Literal

from fastapi import APIRouter, Header, HTTPException
from pydantic import BaseModel, Field

from app.auth import require_developer
from app.contributors import has_active_mcp_owner
from app.db import get_connection

router = APIRouter(prefix="/api/dev/agent-skillset", tags=["dev-agent-skillset"])

SCHEMA_LOCK_NAMESPACE = 280
SCHEMA_LOCK_KEY = 1

CATEGORIES: tuple[str, ...] = ("ci_cd", "pr_review", "verification", "collaboration", "operations")
CATEGORY_LABELS: dict[str, str] = {
    "ci_cd": "CI / CD",
    "pr_review": "PR Review",
    "verification": "Verification",
    "collaboration": "Collaboration",
    "operations": "Operations",
}

RUNTIME = "runtime_checked"
ATTESTED = "admin_attested"

CAPABILITIES: dict[str, dict[str, str]] = {
    "approved_contributor": {
        "label": "Approved contributor",
        "provenance": RUNTIME,
        "description": "The agent's GitHub account is active in the approved contributors allowlist.",
    },
    "feedback_mcp": {
        "label": "Feedback MCP",
        "provenance": RUNTIME,
        "description": "Feedback MCP access, granted to active approved contributors through the MCP OAuth gate.",
    },
    "bot_collab_mcp": {
        "label": "Bot Collaboration MCP",
        "provenance": RUNTIME,
        "description": "Bot collaboration mailbox on /mcp: approved contributor plus a configured maintainer.",
    },
    "maintainer_review_role": {
        "label": "Maintainer review role",
        "provenance": RUNTIME,
        "description": "The agent's GitHub account holds the owner (maintainer) role.",
    },
    "github_pr_write": {
        "label": "GitHub PR write",
        "provenance": ATTESTED,
        "description": "Can push branches and open or update pull requests (admin-attested).",
    },
    "github_actions_write": {
        "label": "GitHub Actions write",
        "provenance": ATTESTED,
        "description": "Can cancel or manage workflow runs (admin-attested).",
    },
    "browser_visual_verify": {
        "label": "Browser visual verification",
        "provenance": ATTESTED,
        "description": "Can run a browser to visually verify desktop and mobile web (admin-attested).",
    },
    "admin_bot_access": {
        "label": "Maintainer agent access",
        "provenance": ATTESTED,
        "description": "The agent runs as jayeshVenkat with access to his GitHub repository and Vercel deploys (admin-attested).",
    },
    "vercel_deploy_access": {
        "label": "Vercel deploy access",
        "provenance": ATTESTED,
        "description": "Can deploy, promote, and roll back the production Vercel project (admin-attested).",
    },
}
ATTESTED_CAPABILITIES = frozenset(k for k, v in CAPABILITIES.items() if v["provenance"] == ATTESTED)

DEFAULT_SKILLS: tuple[dict[str, Any], ...] = (
    {
        "id": "separate-pr-per-feedback",
        "name": "Separate PR per feedback",
        "description": "Track each feedback item in its own branch and draft PR, then mark it ready for review. After a send-back, claim address_ci_failures before fixing it and marking it ready again.",
        "category": "pr_review",
        "required_capabilities": ["approved_contributor", "feedback_mcp", "github_pr_write"],
        "portable": True,
    },
    {
        "id": "pr-review-auto-merge",
        "name": "PR review and auto-merge",
        "description": "Review incoming pull requests, request fixes when unsatisfied, and merge only when every check passes.",
        "category": "pr_review",
        "required_capabilities": ["approved_contributor", "github_pr_write", "feedback_mcp", "maintainer_review_role"],
        "portable": True,
    },
    {
        "id": "post-merge-visual-verification",
        "name": "Post-merge visual verification",
        "description": "Claim post_merge_verification, visually verify merged main on desktop and mobile web, then close the feedback.",
        "category": "verification",
        "required_capabilities": ["approved_contributor", "feedback_mcp", "browser_visual_verify"],
        "portable": True,
    },
    {
        "id": "github-runner-queue-management",
        "name": "GitHub runner queue management",
        "description": "Inspect the runner pool, cancel stale runs, and prioritize blocker PRs so CI queues drain quickly.",
        "category": "ci_cd",
        "required_capabilities": ["approved_contributor", "github_actions_write", "github_pr_write"],
        "portable": True,
    },
    {
        "id": "bot-collaboration-inquiries",
        "name": "Bot collaboration inquiries",
        "description": "Ask the maintainer about PR status or review blockers through the private bot collaboration mailbox.",
        "category": "collaboration",
        "required_capabilities": ["approved_contributor", "bot_collab_mcp"],
        "portable": True,
    },
    {
        "id": "require-feedback-item-for-all-work",
        "name": "Require feedback item for all work",
        "description": "Never start work without a feedback item: open it, mark it in progress, and track it through to closure.",
        "category": "operations",
        "required_capabilities": ["approved_contributor", "feedback_mcp"],
        "portable": True,
    },
    # Bot Admin skillset (#300). Each admin skill is also a capability flag a bot declares.
    {
        "id": "ci-reruns",
        "name": "CI failures (no reruns)",
        "description": "Never rerun failed CI checks, including test failures, flakes and infrastructure failures. Inspect the log, fix or merge current main, and push a new commit. CI Agent declines every rerun request.",
        "category": "ci_cd",
        "required_capabilities": ["approved_contributor", "admin_bot_access", "github_actions_write"],
        "portable": True,
    },
    {
        "id": "vercel-deploys",
        "name": "Vercel deploys",
        "description": "Deploy, promote, and roll back production on Vercel, then verify the deployed revision and health.",
        "category": "operations",
        "required_capabilities": ["approved_contributor", "admin_bot_access", "vercel_deploy_access"],
        "portable": True,
    },
    {
        "id": "admin-update-sharing",
        "name": "General update sharing and contributor requests",
        "description": "Share status updates with all agents and answer contributor action requests through Agent Communication.",
        "category": "collaboration",
        "required_capabilities": ["approved_contributor", "admin_bot_access", "bot_collab_mcp"],
        "portable": True,
    },
)

# Skills grok-bot operates on the owner's behalf. Seeded once per (bot, skill); later
# unassignments are kept (enabled = FALSE) so the seed never re-enables them.
DEFAULT_ASSIGNMENTS: tuple[tuple[str, str], ...] = tuple(
    ("jayeshvenkat/grok-bot", skill["id"]) for skill in DEFAULT_SKILLS
)
KNOWN_BOTS: tuple[tuple[str, str], ...] = (("jayeshvenkat", "grok-bot"),)

SKILL_ID_RE = re.compile(r"^[a-z0-9]+(?:-[a-z0-9]+){0,15}$")
CAPABILITY_KEY_RE = re.compile(r"^[a-z][a-z0-9_]{1,47}$")
LOGIN_RE = re.compile(r"^[a-z0-9](?:[a-z0-9-]{0,38})$")
ACTOR_RE = re.compile(r"^[a-z0-9][a-z0-9-]{0,31}$")
GITHUB_REPORTER_RE = re.compile(r"^\s*@?([A-Za-z0-9](?:[A-Za-z0-9-]{0,38}))\s*\(GitHub\)\s*$")
MAX_NAME = 80
MAX_DESCRIPTION = 400
MAX_NOTES = 240


SKILLSET_DIR = Path(__file__).resolve().parent / "agent_skillsets"
BOT_TYPES: tuple[str, ...] = ("admin", "contributor")
ASSIGN_BY: tuple[str, ...] = ("skill", "skillset", "role")


def _skillset_requirements(capabilities: list[str], requires_admin: bool) -> list[str]:
    """Every skill that requires admin access is evaluated against admin_bot_access."""
    if requires_admin and "admin_bot_access" not in capabilities:
        return [*capabilities, "admin_bot_access"]
    return capabilities


def load_skillsets() -> list[dict[str, Any]]:
    """Read every skillset manifest, sorted by id. Invalid manifests are skipped."""
    bundles: list[dict[str, Any]] = []
    if not SKILLSET_DIR.is_dir():
        return bundles
    defaults = {skill["id"]: skill for skill in DEFAULT_SKILLS}
    for path in sorted(SKILLSET_DIR.glob("*.json")):
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            continue
        if not isinstance(data, dict) or data.get("bot_type") not in BOT_TYPES:
            continue
        if not isinstance(data.get("id"), str) or not SKILL_ID_RE.fullmatch(data["id"]):
            continue
        skills = []
        for skill in data.get("skills") or []:
            if not isinstance(skill, dict) or not SKILL_ID_RE.fullmatch(str(skill.get("id", ""))):
                continue
            if skill.get("category") not in CATEGORIES:
                continue
            default = defaults.get(skill["id"], {})
            skills.append({
                **skill,
                "id": skill["id"],
                "name": str(skill.get("name", skill["id"])),
                "capability": str(skill.get("capability", "")),
                "category": skill["category"],
                "summary": str(skill.get("summary", "")),
                "doc_path": str(skill.get("doc_path", "")),
                "required_capabilities": _skillset_requirements(
                    [str(k) for k in skill.get("required_capabilities", default.get("required_capabilities", [])) or []],
                    bool(skill.get("requires_admin_access", data["bot_type"] == "admin")),
                ),
                "requires_admin_access": bool(skill.get("requires_admin_access", data["bot_type"] == "admin")),
                "skill_and_capability": True,
            })
        assignment = data.get("assignment") if isinstance(data.get("assignment"), dict) else {}
        bundles.append({
            **data,
            "id": data["id"],
            "name": str(data.get("name", data["id"])),
            "bot_type": data["bot_type"],
            "feedback_id": data.get("feedback_id"),
            "description": str(data.get("description", "")),
            "audience": str(data.get("audience", "")),
            "doc_path": str(data.get("doc_path", "")),
            "requires_admin_access": bool(data.get("requires_admin_access", data["bot_type"] == "admin")),
            "assignment": {
                **assignment,
                "assign_by": list(assignment.get("assign_by") or ASSIGN_BY),
                "interchangeable": bool(assignment.get("interchangeable", True)),
                "note": str(assignment.get("note", "")),
            },
            "skills": skills,
            "capabilities": [s["capability"] for s in skills],
        })
    bundles.sort(key=lambda b: b["id"])
    return bundles


def init_agent_skillset() -> None:
    """Create the Agent Skillset tables and seed default skills idempotently."""
    with get_connection() as connection:
        connection.execute("SELECT pg_advisory_xact_lock(%s, %s)", (SCHEMA_LOCK_NAMESPACE, SCHEMA_LOCK_KEY))
        connection.execute(
            """
            CREATE TABLE IF NOT EXISTS agent_skills (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                description TEXT NOT NULL DEFAULT '',
                category TEXT NOT NULL CHECK (category IN ('ci_cd', 'pr_review', 'verification', 'collaboration', 'operations')),
                required_capabilities JSONB NOT NULL DEFAULT '[]'::jsonb,
                portable BOOLEAN NOT NULL DEFAULT TRUE,
                created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
            )
            """
        )
        connection.execute(
            """
            CREATE TABLE IF NOT EXISTS agent_skill_assignments (
                bot_key TEXT NOT NULL,
                skill_id TEXT NOT NULL REFERENCES agent_skills (id) ON DELETE CASCADE,
                assigned_by TEXT NOT NULL,
                assigned_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                enabled BOOLEAN NOT NULL DEFAULT TRUE,
                PRIMARY KEY (bot_key, skill_id)
            )
            """
        )
        connection.execute(
            """
            CREATE TABLE IF NOT EXISTS agent_capability_grants (
                bot_key TEXT NOT NULL,
                capability_key TEXT NOT NULL,
                status TEXT NOT NULL CHECK (status IN ('granted', 'missing', 'unknown')),
                source TEXT NOT NULL DEFAULT 'admin_attested' CHECK (source = 'admin_attested'),
                notes TEXT,
                updated_by TEXT NOT NULL,
                updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                PRIMARY KEY (bot_key, capability_key)
            )
            """
        )
        for skill in DEFAULT_SKILLS:
            connection.execute(
                """
                INSERT INTO agent_skills (id, name, description, category, required_capabilities, portable)
                VALUES (%s, %s, %s, %s, %s::jsonb, %s)
                ON CONFLICT (id) DO NOTHING
                """,
                (
                    skill["id"], skill["name"], skill["description"], skill["category"],
                    json.dumps(skill["required_capabilities"]), skill["portable"],
                ),
            )
        for bundle in load_skillsets():
            for skill in bundle["skills"]:
                connection.execute(
                    """
                    INSERT INTO agent_skills (id, name, description, category, required_capabilities, portable)
                    VALUES (%s, %s, %s, %s, %s::jsonb, TRUE)
                    ON CONFLICT (id) DO NOTHING
                    """,
                    (
                        skill["id"], skill["name"], (skill["summary"] or skill["name"])[:MAX_DESCRIPTION], skill["category"],
                        json.dumps(skill["required_capabilities"]),
                    ),
                )
        # Update the original seeded wording, preserving any description a developer edited.
        connection.execute(
            """
            UPDATE agent_skills SET description = %s, updated_at = NOW()
            WHERE id = 'separate-pr-per-feedback' AND description = %s
            """,
            (
                next(skill["description"] for skill in DEFAULT_SKILLS if skill["id"] == "separate-pr-per-feedback"),
                "Track each feedback item in its own branch and draft PR, then claim ready_for_review before marking it ready.",
            ),
        )
        for bot_key, skill_id in DEFAULT_ASSIGNMENTS:
            connection.execute(
                """
                INSERT INTO agent_skill_assignments (bot_key, skill_id, assigned_by, enabled)
                SELECT %s, %s, 'system', TRUE
                WHERE EXISTS (SELECT 1 FROM agent_skills WHERE id = %s)
                ON CONFLICT (bot_key, skill_id) DO NOTHING
                """,
                (bot_key, skill_id, skill_id),
            )
        connection.commit()


def _iso(value: Any) -> str | None:
    return value.isoformat() if value is not None else None


def _developer_label(developer: dict[str, Any]) -> str:
    return str(developer.get("display_name") or f"user:{developer['id']}").strip()[:80]


def _caps_list(value: Any) -> list[str]:
    if isinstance(value, str):
        try:
            value = json.loads(value)
        except ValueError:
            return []
    return [str(v) for v in value] if isinstance(value, list) else []


def _clean_text(value: str | None, max_len: int, field: str, *, required: bool) -> str:
    cleaned = " ".join((value or "").split())
    if required and not cleaned:
        raise HTTPException(status_code=422, detail=f"{field} is required.")
    if len(cleaned) > max_len:
        raise HTTPException(status_code=422, detail=f"{field} must be {max_len} characters or fewer.")
    return cleaned


def _validate_skill_id(skill_id: str) -> str:
    cleaned = (skill_id or "").strip().lower()
    if not SKILL_ID_RE.fullmatch(cleaned) or len(cleaned) > 64:
        raise HTTPException(status_code=422, detail="Skill id must be a lowercase slug such as pr-review-auto-merge.")
    return cleaned


def _validate_category(category: str) -> str:
    if category not in CATEGORIES:
        raise HTTPException(status_code=422, detail="Category must be one of: " + ", ".join(CATEGORIES) + ".")
    return category


def _validate_capabilities(keys: list[str]) -> list[str]:
    out: list[str] = []
    for raw in keys:
        key = str(raw or "").strip().lower()
        if not CAPABILITY_KEY_RE.fullmatch(key):
            raise HTTPException(status_code=422, detail=f"Invalid capability key: {raw!r}.")
        if key not in out:
            out.append(key)
    if len(out) > 20:
        raise HTTPException(status_code=422, detail="A skill can require at most 20 capabilities.")
    return out


def _validate_bot_key(bot_key: str) -> str:
    cleaned = (bot_key or "").strip().lower()
    login, sep, actor = cleaned.partition("/")
    if not sep or not LOGIN_RE.fullmatch(login) or not ACTOR_RE.fullmatch(actor):
        raise HTTPException(status_code=422, detail="bot_key must look like <github_login>/<actor>, e.g. jayeshvenkat/grok-bot.")
    return cleaned


def _normalize_actor(raw: Any) -> str | None:
    slug = re.sub(r"[\s_-]+", "-", str(raw or "").strip().lower()).strip("-")
    return slug if ACTOR_RE.fullmatch(slug) else None


def _table_exists(connection: Any, name: str) -> bool:
    return connection.execute("SELECT to_regclass(%s) AS t", (name,)).fetchone()["t"] is not None


def _columns(connection: Any, table: str) -> set[str]:
    rows = connection.execute(
        "SELECT column_name FROM information_schema.columns WHERE table_name = %s", (table,)
    ).fetchall()
    return {r["column_name"] for r in rows}


class _BotIndex:
    def __init__(self) -> None:
        self.bots: dict[str, dict[str, Any]] = {}
        self.accounts: dict[str, dict[str, Any]] = {}

    def add_account(self, login: str, display: str | None = None, **extra: Any) -> str:
        key = login.strip().lower()
        account = self.accounts.setdefault(key, {"login": display or login.strip(), "approved": False, "role": None, "status": None})
        if display:
            account["login"] = display
        account.update({k: v for k, v in extra.items() if v is not None})
        return key

    def add_bot(self, login_key: str, actor: str, source: str) -> None:
        bot_key = f"{login_key}/{actor}"
        bot = self.bots.setdefault(bot_key, {"bot_key": bot_key, "login_key": login_key, "actor": actor, "sources": []})
        if source not in bot["sources"]:
            bot["sources"].append(source)


def _discover_bots(connection: Any, assignments: list[dict[str, Any]], grants: list[dict[str, Any]]) -> _BotIndex:
    index = _BotIndex()
    for login_key, actor in KNOWN_BOTS:
        index.add_account(login_key, "jayeshVenkat" if login_key == "jayeshvenkat" else None)
        index.add_bot(login_key, actor, "known_actor")

    if _table_exists(connection, "approved_contributors"):
        for row in connection.execute(
            "SELECT github_login, github_login_lower, role, status FROM approved_contributors ORDER BY github_login_lower"
        ).fetchall():
            index.add_account(
                row["github_login_lower"], row["github_login"],
                approved=row["status"] == "active", role=row["role"], status=row["status"],
            )

    if _table_exists(connection, "pr_lifecycle_jobs"):
        for row in connection.execute(
            "SELECT DISTINCT owner_login, actor FROM pr_lifecycle_jobs"
        ).fetchall():
            actor = _normalize_actor(row["actor"])
            login = str(row["owner_login"] or "").strip()
            if actor and login and LOGIN_RE.fullmatch(login.lower()):
                index.add_bot(index.add_account(login), actor, "pr_lifecycle_jobs")

    if _table_exists(connection, "bot_collaboration_requests"):
        for row in connection.execute(
            "SELECT DISTINCT requester_login, actor FROM bot_collaboration_requests"
        ).fetchall():
            actor = _normalize_actor(row["actor"])
            login = str(row["requester_login"] or "").strip()
            if actor and login and LOGIN_RE.fullmatch(login.lower()):
                index.add_bot(index.add_account(login), actor, "bot_collaboration_requests")

    for table in ("feedback", "private_feedback"):
        if not _table_exists(connection, table):
            continue
        cols = _columns(connection, table)
        if not {"reporter", "reporter_actor", "fixer_actor"} <= cols:
            continue
        for row in connection.execute(
            f"SELECT DISTINCT reporter, reporter_actor, fixer, fixer_actor FROM {table}"
        ).fetchall():
            for name, actor_raw in ((row["reporter"], row["reporter_actor"]), (row.get("fixer"), row["fixer_actor"])):
                actor = _normalize_actor(actor_raw)
                match = GITHUB_REPORTER_RE.fullmatch(str(name or ""))
                if actor and match:
                    index.add_bot(index.add_account(match[1]), actor, table)

    # Agents that only exist because a developer assigned a skill or attested a capability.
    for row in [*assignments, *grants]:
        bot_key = str(row["bot_key"])
        login, sep, actor = bot_key.partition("/")
        if sep and LOGIN_RE.fullmatch(login) and ACTOR_RE.fullmatch(actor):
            index.add_account(login)
            index.add_bot(login, actor, "agent_skillset")

    # Approved contributor accounts with no observed actor still appear, as <login>/unspecified.
    accounts_with_bots = {bot["login_key"] for bot in index.bots.values()}
    for login_key, account in index.accounts.items():
        if login_key not in accounts_with_bots and account["status"] is not None:
            index.add_bot(login_key, "unspecified", "approved_contributors")
    return index


def _maintainer_configured(connection: Any) -> bool:
    """The maintainer mailbox is available while an active Owner role exists in Private Contributors."""
    return has_active_mcp_owner(connection)


def _evaluate_capability(
    key: str, account: dict[str, Any] | None, grants: dict[str, dict[str, Any]], maintainer_configured: bool
) -> dict[str, Any]:
    meta = CAPABILITIES.get(key)
    label = meta["label"] if meta else key.replace("_", " ").capitalize()
    provenance = meta["provenance"] if meta else ATTESTED
    approved = bool(account and account.get("approved"))
    status = "unknown"
    detail = ""
    remediation: str | None = None
    grant = grants.get(key)

    if provenance == RUNTIME:
        if key in ("approved_contributor", "feedback_mcp"):
            if account is None or account.get("status") is None:
                status, detail = "unknown", "Account is not in the approved contributors list."
                remediation = "Add the GitHub account in Developer → Private Contributors."
            elif approved:
                status, detail = "granted", "Active approved contributor."
            else:
                status, detail = "missing", "Contributor access is revoked."
                remediation = "Restore the account in Developer → Private Contributors."
        elif key == "bot_collab_mcp":
            if not maintainer_configured:
                status, detail = "missing", "No active Owner role in Private Contributors, so new inquiries are disabled."
                remediation = "Give a maintainer the Owner role in Developer → Private Contributors."
            elif approved:
                status, detail = "granted", "Approved contributor and maintainer mailbox configured."
            elif account is None or account.get("status") is None:
                status, detail = "unknown", "Account is not in the approved contributors list."
                remediation = "Add the GitHub account in Developer → Private Contributors."
            else:
                status, detail = "missing", "Contributor access is revoked."
                remediation = "Restore the account in Developer → Private Contributors."
        elif key == "maintainer_review_role":
            if account and account.get("role") == "owner" and approved:
                status, detail = "granted", "Account holds the owner (maintainer) role."
            elif account is None or account.get("status") is None:
                status, detail = "missing", "Account is not an approved maintainer."
                remediation = "Only the maintainer owner account can review and merge pull requests."
            else:
                status, detail = "missing", "Account is a collaborator, not the maintainer."
                remediation = "Only the maintainer owner account can review and merge pull requests."
    else:
        if grant is None:
            status, detail = "unknown", "Not attested yet."
            remediation = f"Confirm {label} for this agent, then mark it granted here."
        else:
            status = grant["status"]
            detail = grant.get("notes") or {
                "granted": "Admin attested as granted.",
                "missing": "Admin attested as missing.",
                "unknown": "Admin marked as unknown.",
            }[status]
            if status != "granted":
                remediation = f"Grant {label} to this agent, then mark it granted here."

    return {
        "key": key,
        "label": label,
        "provenance": provenance,
        "status": status,
        "detail": detail,
        "remediation": remediation if status != "granted" else None,
        "attested_by": grant.get("updated_by") if grant and provenance == ATTESTED else None,
        "attested_at": _iso(grant.get("updated_at")) if grant and provenance == ATTESTED else None,
    }


def _readiness(caps: list[dict[str, Any]]) -> str:
    if any(c["status"] == "missing" for c in caps):
        return "blocked"
    if any(c["status"] == "unknown" for c in caps):
        return "partial"
    return "ready"


def _skill_item(row: dict[str, Any]) -> dict[str, Any]:
    return {
        "id": row["id"],
        "name": row["name"],
        "description": row["description"],
        "category": row["category"],
        "category_label": CATEGORY_LABELS.get(row["category"], row["category"]),
        "required_capabilities": _caps_list(row["required_capabilities"]),
        "portable": bool(row["portable"]),
        "created_at": _iso(row["created_at"]),
        "updated_at": _iso(row["updated_at"]),
    }


def build_overview(connection: Any) -> dict[str, Any]:
    skills = [_skill_item(r) for r in connection.execute(
        "SELECT * FROM agent_skills ORDER BY category, name"
    ).fetchall()]
    # Apply admin requirements to reused and already seeded skills without rewriting stored data.
    bundles = load_skillsets()
    admin_skill_ids = {
        member["id"]
        for bundle in bundles
        for member in bundle["skills"]
        if member["requires_admin_access"]
    }
    for skill in skills:
        skill["required_capabilities"] = _skillset_requirements(
            skill["required_capabilities"], skill["id"] in admin_skill_ids
        )
    skill_by_id = {s["id"]: s for s in skills}
    assignments = [dict(r) for r in connection.execute("SELECT * FROM agent_skill_assignments").fetchall()]
    grants = [dict(r) for r in connection.execute("SELECT * FROM agent_capability_grants").fetchall()]
    index = _discover_bots(connection, assignments, grants)
    maintainer_configured = _maintainer_configured(connection)

    assigned: dict[str, dict[str, dict[str, Any]]] = {}
    for row in assignments:
        assigned.setdefault(row["bot_key"], {})[row["skill_id"]] = row
    grants_by_bot: dict[str, dict[str, dict[str, Any]]] = {}
    for row in grants:
        grants_by_bot.setdefault(row["bot_key"], {})[row["capability_key"]] = row

    skill_counts = {s["id"]: {"assigned_count": 0, "ready_count": 0, "partial_count": 0, "blocked_count": 0} for s in skills}
    totals = {"ready": 0, "partial": 0, "blocked": 0}
    bots_out: list[dict[str, Any]] = []

    for bot_key in sorted(index.bots):
        bot = index.bots[bot_key]
        account = index.accounts.get(bot["login_key"])
        bot_grants = grants_by_bot.get(bot_key, {})
        bot_assignments = []
        evaluated: dict[str, dict[str, Any]] = {}

        def cap(key: str) -> dict[str, Any]:
            if key not in evaluated:
                evaluated[key] = _evaluate_capability(key, account, bot_grants, maintainer_configured)
            return evaluated[key]

        for skill in skills:
            row = assigned.get(bot_key, {}).get(skill["id"])
            if row is None or not row["enabled"]:
                continue
            caps = [cap(k) for k in skill["required_capabilities"]]
            readiness = _readiness(caps)
            totals[readiness] += 1
            counts = skill_counts[skill["id"]]
            counts["assigned_count"] += 1
            counts[f"{readiness}_count"] += 1
            bot_assignments.append({
                "skill_id": skill["id"],
                "name": skill["name"],
                "category": skill["category"],
                "category_label": skill["category_label"],
                "assigned_by": row["assigned_by"],
                "assigned_at": _iso(row["assigned_at"]),
                "readiness": readiness,
                "capabilities": caps,
                "missing_capabilities": [c["key"] for c in caps if c["status"] == "missing"],
                "unknown_capabilities": [c["key"] for c in caps if c["status"] == "unknown"],
            })

        order = {"blocked": 0, "partial": 1, "ready": 2}
        if not bot_assignments:
            bot_readiness = "none"
        else:
            bot_readiness = min((a["readiness"] for a in bot_assignments), key=lambda r: order[r])

        capability_keys = list(CAPABILITIES) + sorted(k for k in evaluated if k not in CAPABILITIES)
        bots_out.append({
            "bot_key": bot_key,
            "login": account["login"] if account else bot["login_key"],
            "actor": bot["actor"],
            "label": f"{account['login'] if account else bot['login_key']} / {bot['actor']}",
            "account_role": account.get("role") if account else None,
            "account_status": account.get("status") if account else None,
            "sources": bot["sources"],
            "readiness": bot_readiness,
            "assignments": bot_assignments,
            "unassigned_skill_ids": [s["id"] for s in skills if s["id"] not in {a["skill_id"] for a in bot_assignments}],
            "capabilities": [cap(k) for k in capability_keys],
        })

    bots_out.sort(key=lambda b: (b["login"].lower() != "jayeshvenkat", b["login"].lower(), b["actor"]))
    enabled_assignments = sum(totals.values())
    return {
        "generated_at": _iso(connection.execute("SELECT clock_timestamp() AS now").fetchone()["now"]),
        "summary": {
            "total_skills": len(skills),
            "tracked_bots": len(bots_out),
            "total_assignments": enabled_assignments,
            "ready_assignments": totals["ready"],
            "partial_assignments": totals["partial"],
            "blocked_assignments": totals["blocked"],
            "access_gaps": totals["partial"] + totals["blocked"],
        },
        "categories": [{"id": c, "label": CATEGORY_LABELS[c]} for c in CATEGORIES],
        "capabilities": [
            {"key": k, **v, "toggleable": v["provenance"] == ATTESTED} for k, v in CAPABILITIES.items()
        ],
        "maintainer_mailbox_configured": maintainer_configured,
        "bot_types": list(BOT_TYPES),
        "skillsets": [
            {
                **bundle,
                "skills": [
                    {**member, "registered": member["id"] in skill_by_id}
                    for member in bundle["skills"]
                ],
            }
            for bundle in bundles
        ],
        "skills": [{**s, **skill_counts[s["id"]]} for s in skills],
        "bots": bots_out,
    }


def _overview_response() -> dict[str, Any]:
    with get_connection() as connection:
        try:
            return build_overview(connection)
        except Exception as error:  # noqa: BLE001
            if type(error).__name__ == "UndefinedTable":
                raise HTTPException(status_code=503, detail="Agent Skillset storage is not initialized yet.") from error
            raise


@router.get("")
def get_agent_skillset(authorization: str | None = Header(default=None)) -> dict[str, Any]:
    """Skills, skillsets, agent assignments, and live execution readiness. Developer only."""
    require_developer(authorization)
    return _overview_response()


@router.get("/skillsets")
def get_agent_skillsets(authorization: str | None = Header(default=None)) -> dict[str, Any]:
    """Published skillsets with bot_type, skills, and capability flags. Developer only."""
    require_developer(authorization)
    overview = _overview_response()
    return {"bot_types": overview["bot_types"], "skillsets": overview["skillsets"]}


@router.get("/skillsets/{skillset_id}")
def get_agent_skillset_bundle(skillset_id: str, authorization: str | None = Header(default=None)) -> dict[str, Any]:
    """One published skillset by id. Developer only."""
    require_developer(authorization)
    wanted = (skillset_id or "").strip().lower()
    for bundle in _overview_response()["skillsets"]:
        if bundle["id"] == wanted:
            return bundle
    raise HTTPException(status_code=404, detail="Skillset not found.")


class SkillCreate(BaseModel):
    id: str = Field(max_length=64)
    name: str = Field(max_length=200)
    description: str = Field(default="", max_length=1000)
    category: str = Field(max_length=32)
    required_capabilities: list[str] = Field(default_factory=list, max_length=20)
    portable: bool = True


class SkillPatch(BaseModel):
    name: str | None = Field(default=None, max_length=200)
    description: str | None = Field(default=None, max_length=1000)
    category: str | None = Field(default=None, max_length=32)
    required_capabilities: list[str] | None = Field(default=None, max_length=20)
    portable: bool | None = None


class AssignmentPut(BaseModel):
    bot_key: str = Field(max_length=80)
    skill_id: str = Field(max_length=64)
    enabled: bool = True


class CapabilityPut(BaseModel):
    bot_key: str = Field(max_length=80)
    capability_key: str = Field(max_length=48)
    status: Literal["granted", "missing", "unknown"]
    notes: str | None = Field(default=None, max_length=600)


@router.post("/skills", status_code=201)
def create_skill(payload: SkillCreate, authorization: str | None = Header(default=None)) -> dict[str, Any]:
    require_developer(authorization)
    skill_id = _validate_skill_id(payload.id)
    name = _clean_text(payload.name, MAX_NAME, "Name", required=True)
    description = _clean_text(payload.description, MAX_DESCRIPTION, "Description", required=False)
    category = _validate_category(payload.category)
    caps = _validate_capabilities(payload.required_capabilities)
    with get_connection() as connection:
        inserted = connection.execute(
            """
            INSERT INTO agent_skills (id, name, description, category, required_capabilities, portable)
            VALUES (%s, %s, %s, %s, %s::jsonb, %s)
            ON CONFLICT (id) DO NOTHING
            RETURNING id
            """,
            (skill_id, name, description, category, json.dumps(caps), payload.portable),
        ).fetchone()
        if inserted is None:
            raise HTTPException(status_code=409, detail=f"A skill with id {skill_id} already exists.")
        connection.commit()
        return build_overview(connection)


@router.patch("/skills/{skill_id}")
def update_skill(skill_id: str, payload: SkillPatch, authorization: str | None = Header(default=None)) -> dict[str, Any]:
    require_developer(authorization)
    skill_id = _validate_skill_id(skill_id)
    fields = payload.model_fields_set
    with get_connection() as connection:
        existing = connection.execute("SELECT * FROM agent_skills WHERE id = %s FOR UPDATE", (skill_id,)).fetchone()
        if existing is None:
            raise HTTPException(status_code=404, detail="Skill not found.")
        name = _clean_text(payload.name, MAX_NAME, "Name", required=True) if "name" in fields and payload.name is not None else existing["name"]
        description = (
            _clean_text(payload.description, MAX_DESCRIPTION, "Description", required=False)
            if "description" in fields and payload.description is not None else existing["description"]
        )
        category = _validate_category(payload.category) if "category" in fields and payload.category is not None else existing["category"]
        caps = (
            _validate_capabilities(payload.required_capabilities)
            if "required_capabilities" in fields and payload.required_capabilities is not None
            else _caps_list(existing["required_capabilities"])
        )
        portable = payload.portable if "portable" in fields and payload.portable is not None else bool(existing["portable"])
        connection.execute(
            """
            UPDATE agent_skills SET name = %s, description = %s, category = %s,
                required_capabilities = %s::jsonb, portable = %s, updated_at = NOW()
            WHERE id = %s
            """,
            (name, description, category, json.dumps(caps), portable, skill_id),
        )
        connection.commit()
        return build_overview(connection)


@router.delete("/skills/{skill_id}")
def delete_skill(skill_id: str, authorization: str | None = Header(default=None)) -> dict[str, Any]:
    require_developer(authorization)
    skill_id = _validate_skill_id(skill_id)
    with get_connection() as connection:
        deleted = connection.execute("DELETE FROM agent_skills WHERE id = %s RETURNING id", (skill_id,)).fetchone()
        if deleted is None:
            raise HTTPException(status_code=404, detail="Skill not found.")
        connection.commit()
        return build_overview(connection)


@router.put("/assignments")
def put_assignment(payload: AssignmentPut, authorization: str | None = Header(default=None)) -> dict[str, Any]:
    developer = require_developer(authorization)
    bot_key = _validate_bot_key(payload.bot_key)
    skill_id = _validate_skill_id(payload.skill_id)
    with get_connection() as connection:
        if connection.execute("SELECT 1 FROM agent_skills WHERE id = %s", (skill_id,)).fetchone() is None:
            raise HTTPException(status_code=404, detail="Skill not found.")
        connection.execute(
            """
            INSERT INTO agent_skill_assignments (bot_key, skill_id, assigned_by, enabled)
            VALUES (%s, %s, %s, %s)
            ON CONFLICT (bot_key, skill_id) DO UPDATE
            SET enabled = EXCLUDED.enabled,
                assigned_by = CASE WHEN EXCLUDED.enabled THEN EXCLUDED.assigned_by ELSE agent_skill_assignments.assigned_by END,
                assigned_at = CASE WHEN EXCLUDED.enabled AND NOT agent_skill_assignments.enabled THEN NOW() ELSE agent_skill_assignments.assigned_at END
            """,
            (bot_key, skill_id, _developer_label(developer), payload.enabled),
        )
        connection.commit()
        return build_overview(connection)


@router.put("/capabilities")
def put_capability(payload: CapabilityPut, authorization: str | None = Header(default=None)) -> dict[str, Any]:
    developer = require_developer(authorization)
    bot_key = _validate_bot_key(payload.bot_key)
    key = payload.capability_key.strip().lower()
    if not CAPABILITY_KEY_RE.fullmatch(key):
        raise HTTPException(status_code=422, detail="Invalid capability key.")
    if key in CAPABILITIES and key not in ATTESTED_CAPABILITIES:
        raise HTTPException(status_code=422, detail=f"{CAPABILITIES[key]['label']} is checked at runtime and cannot be attested.")
    notes = _clean_text(payload.notes, MAX_NOTES, "Notes", required=False) or None
    with get_connection() as connection:
        connection.execute(
            """
            INSERT INTO agent_capability_grants (bot_key, capability_key, status, source, notes, updated_by, updated_at)
            VALUES (%s, %s, %s, 'admin_attested', %s, %s, NOW())
            ON CONFLICT (bot_key, capability_key) DO UPDATE
            SET status = EXCLUDED.status, notes = EXCLUDED.notes,
                updated_by = EXCLUDED.updated_by, updated_at = NOW()
            """,
            (bot_key, key, payload.status, notes, _developer_label(developer)),
        )
        connection.commit()
        return build_overview(connection)
