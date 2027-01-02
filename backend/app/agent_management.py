"""Configuration for registered agents, not an authorization or merge bypass.

The agent registry records client-reported preflight. This module stores a
separate developer-assigned policy. Every protected operation still requires
its existing authenticated authorization, exact-head and lifecycle checks.
"""
from __future__ import annotations

from typing import Any

from psycopg.types.json import Jsonb

from app import agent_work
from app.contributors import is_mcp_owner
from app.db import get_connection
from app.mcp_oauth import Identity

ROLES = (*agent_work.CAPABILITIES, "ci", "review", "merge")
ROLE_LABELS = {**agent_work.CAPABILITY_LABELS, "ci": "CI", "review": "Review", "merge": "Merge"}
REVIEW_POLICIES = ("shadow_only", "distributed_enforced")
DEFAULT_REVIEW_POLICY = "shadow_only"
MAINTAINER_ROLES = ("ci", "review", "merge")
MAX_CONCURRENCY = 10
MAX_CI_RUNNING = 15
DEFAULT_CI_RUNNING = 3
LOCK_NAMESPACE, LOCK_KEY = 398, 1
AUDIT_LIMIT = 100


class AgentManagementError(Exception):
    """Invalid, unauthorized, or unavailable management policy."""


class InactiveAgent(AgentManagementError):
    def __init__(self, last_active_at):
        super().__init__("Refresh agent presence before claiming new work.")
        self.last_active_at = last_active_at


class RoleUnavailable(AgentManagementError):
    """The registered agent lacks the effective role."""


class AgentManagementConflict(AgentManagementError):
    """The editor used a stale configuration revision."""


def _lock(connection) -> None:
    connection.execute("SELECT pg_advisory_xact_lock(%s, %s)", (LOCK_NAMESPACE, LOCK_KEY))


def init_agent_management() -> None:
    with get_connection() as connection:
        _lock(connection)
        # No FK to the transient registry: audit survives retirements, and
        # a reused ordinal agent_id never inherits an old subject's roles.
        connection.execute("""
            CREATE TABLE IF NOT EXISTS agent_management_config (
                github_user_id TEXT NOT NULL,
                login_lower TEXT NOT NULL,
                actor TEXT NOT NULL,
                environment TEXT NOT NULL CHECK (environment IN ('local','cloud')),
                roles TEXT[] NOT NULL,
                enabled BOOLEAN NOT NULL,
                concurrency_limit INTEGER NOT NULL CHECK (concurrency_limit BETWEEN 1 AND 10),
                revision BIGINT NOT NULL CHECK (revision > 0),
                updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
                PRIMARY KEY (github_user_id, actor, environment)
            )
        """)
        # Retain even empty explicit policies. Deleting a test-only row would
        # implicitly give a Docker-capable agent both build and fix permissions.
        if not connection.execute("""
            SELECT 1 FROM pg_constraint WHERE conrelid='agent_management_config'::regclass
              AND conname='agent_management_config_roles_v2_check'
        """).fetchone():
            connection.execute("""
                UPDATE agent_management_config
                SET roles=array_remove(roles, 'test'), revision=revision+1, updated_at=clock_timestamp()
                WHERE 'test'=ANY(roles)
            """)
            connection.execute("""
                ALTER TABLE agent_management_config
                    DROP CONSTRAINT IF EXISTS agent_management_config_roles_check,
                    ADD CONSTRAINT agent_management_config_roles_v2_check
                        CHECK (roles <@ ARRAY['build','fix','ci','review','merge']::TEXT[])
            """)
        connection.execute("""
            CREATE TABLE IF NOT EXISTS agent_management_ci (
                singleton BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (singleton),
                paused BOOLEAN NOT NULL DEFAULT FALSE,
                max_running INTEGER NOT NULL CHECK (max_running BETWEEN 1 AND 15),
                revision BIGINT NOT NULL CHECK (revision >= 0),
                review_policy TEXT NOT NULL DEFAULT 'shadow_only' CHECK (review_policy IN ('shadow_only', 'distributed_enforced')),
                review_policy_activated_at TIMESTAMPTZ
            )
        """)
        connection.execute("""ALTER TABLE agent_management_ci ADD COLUMN IF NOT EXISTS review_policy TEXT NOT NULL DEFAULT 'shadow_only' CHECK (review_policy IN ('shadow_only', 'distributed_enforced'))""")
        connection.execute("ALTER TABLE agent_management_ci ADD COLUMN IF NOT EXISTS review_policy_activated_at TIMESTAMPTZ")
        connection.execute("""
            INSERT INTO agent_management_ci(singleton, paused, max_running, revision)
            VALUES (TRUE,FALSE,%s,0) ON CONFLICT (singleton) DO NOTHING
        """, (DEFAULT_CI_RUNNING,))
        connection.execute("""
            CREATE TABLE IF NOT EXISTS agent_management_audit (
                event_id BIGSERIAL PRIMARY KEY,
                actor_user_id TEXT NOT NULL,
                event TEXT NOT NULL CHECK (event IN ('agent_configured','ci_configured')),
                agent_id BIGINT,
                subject JSONB,
                old JSONB NOT NULL,
                new JSONB NOT NULL,
                created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
            )
        """)


def _subject(row: dict) -> tuple[str, str, str, str]:
    return (row["github_user_id"], row["login_lower"], row["actor"], row["environment"])


def _live_contributor(connection, row: dict, *, lock: bool = True) -> dict | None:
    # A revoked, renamed, or ID-mismatched principal gets no effective roles.
    return connection.execute("""
        SELECT role FROM approved_contributors WHERE github_login_lower = %s
        AND status = 'active' AND (mcp_github_user_id IS NULL OR mcp_github_user_id = %s)
    """ + (" FOR SHARE" if lock else ""), (row["login_lower"], row["github_user_id"])).fetchone()


def config_for_agent(connection, row: dict, *, lock: bool = True) -> dict:
    """Read assigned and effective roles for a server-read registry row.

    Missing configuration keeps preflight-qualified build/fix available.
    Elevated roles are always explicit. A client cannot promote itself by
    editing preflight or by supplying an arbitrary actor name.
    """
    contributor = _live_contributor(connection, row, lock=lock)
    maintainer = contributor is not None and contributor["role"] == "owner"
    stored = connection.execute("""
        SELECT roles,enabled,concurrency_limit,revision FROM agent_management_config
        WHERE github_user_id=%s AND login_lower=%s AND actor=%s AND environment=%s
    """ + (" FOR SHARE" if lock else ""), _subject(row)).fetchone()
    detected = agent_work.capabilities_for(row)
    configured = (dict(stored) if stored else
                  dict(roles=detected, enabled=True, concurrency_limit=1, revision=0))
    allowed = set(detected)
    if maintainer and row["repo_access"] is True:
        allowed.update(MAINTAINER_ROLES)
    effective = [role for role in ROLES if role in configured["roles"] and role in allowed]
    if contributor is None or not configured["enabled"]:
        effective = []
    return {"roles": list(configured["roles"]), "effective_roles": effective,
            "enabled": configured["enabled"], "concurrency_limit": configured["concurrency_limit"],
            "config_revision": configured["revision"], "maintainer": maintainer,
            "approved": contributor is not None}


def require_role(connection, identity: Identity, actor: str, environment: str, role: str,
                 *, require_active: bool = True) -> dict:
    """Require the live MCP writer's registered role; caller checks GitHub separately."""
    if role not in ROLES:
        raise AgentManagementError("Unknown assigned role.")
    # Owner authorization may take FOR UPDATE to pin identity. Acquire it
    # before the writer guard takes a shared lock on the same contributor.
    if role in MAINTAINER_ROLES and not is_mcp_owner(identity, connection=connection):
        raise AgentManagementError("An authenticated active maintainer is required.")
    try:
        agent_work._authorize(connection, identity)
        row = agent_work._agent(connection, identity, {"actor": actor, "environment": environment})
    except agent_work.AgentWorkError as error:
        raise AgentManagementError(str(error)) from error
    config = config_for_agent(connection, row)
    if role not in config["effective_roles"]:
        raise RoleUnavailable(f"Agent does not have an enabled, qualified {role} role.")
    if require_active and not agent_work._is_active(row, agent_work._now(connection)):
        raise InactiveAgent(row["last_active_at"])
    return {**row, **config}


def ci_policy(connection, *, lock: bool = True) -> dict:
    row = connection.execute(
        "SELECT paused,max_running,revision,review_policy,review_policy_activated_at FROM agent_management_ci WHERE singleton"
        + (" FOR SHARE" if lock else "")
    ).fetchone()
    if row is None:
        raise AgentManagementError("CI management policy is unavailable.")
    data = dict(row)
    data["review_policy_activated_at"] = agent_work._iso(data["review_policy_activated_at"])
    return data


def _snapshot(connection) -> dict:
    now = agent_work._now(connection)
    rows = connection.execute("""
        SELECT a.*, EXISTS(SELECT 1 FROM agent_work_requests r
          WHERE r.executor_agent_id=a.agent_id AND r.status='in_progress'
          AND r.lease_expires_at>%s) AS busy
        FROM agent_work_agents a ORDER BY (a.last_active_at>%s) DESC,
          a.last_active_at DESC,a.agent_id LIMIT %s
    """, (now, now-agent_work.PRESENCE_TTL, agent_work.MAX_LIST)).fetchall()
    agents = []
    for row in rows:
        config = config_for_agent(connection, row, lock=False)
        item = agent_work._serialize_agent(row, now, row["busy"], agent_work._capability_policy(row, config))
        agents.append({**item, **config})
    audit = connection.execute("""
        SELECT event_id,actor_user_id,event,agent_id,subject,old,new,created_at
        FROM agent_management_audit ORDER BY event_id DESC LIMIT %s
    """, (AUDIT_LIMIT,)).fetchall()
    return {"agents": agents, "ci": ci_policy(connection,lock=False), "roles": list(ROLES),
            "role_labels": ROLE_LABELS, "audit": audit, "server_time": now.isoformat(), "can_edit": True}


def developer_snapshot() -> dict:
    with get_connection() as connection:
        return _snapshot(connection)


def _bounded(value: Any, name: str, low: int, high: int) -> int:
    if type(value) is not int or not low <= value <= high:
        raise AgentManagementError(f"{name} must be an integer from {low} to {high}.")
    return value


def _bool(value: Any, name: str) -> bool:
    if type(value) is not bool:
        raise AgentManagementError(f"{name} must be a boolean.")
    return value


def _roles(value: Any) -> list[str]:
    if not isinstance(value, list) or any(not isinstance(v, str) or v not in ROLES for v in value):
        raise AgentManagementError("roles must be an array of known role names.")
    if len(value) != len(set(value)):
        raise AgentManagementError("roles must not contain duplicates.")
    return [role for role in ROLES if role in value]


def _audit(connection, admin_user_id: str, event: str, old: dict, new: dict,
           agent: dict | None = None) -> None:
    # Audit identity comes only from the verified Developer session.
    if not isinstance(admin_user_id, str) or not admin_user_id.isdecimal():
        raise AgentManagementError("A verified Developer session is required.")
    subject = None if agent is None else {key: agent[key] for key in ("github_user_id", "login", "actor", "environment")}
    connection.execute("""
        INSERT INTO agent_management_audit(actor_user_id,event,agent_id,subject,old,new)
        VALUES (%s,%s,%s,%s,%s,%s)
    """, (admin_user_id,event, None if agent is None else agent["agent_id"],
          Jsonb(subject) if subject is not None else None,Jsonb(old),Jsonb(new)))


def update_agent(agent_id: int, *, roles: list, enabled: bool, concurrency_limit: int,
                 revision: int, admin_user_id: str) -> dict:
    agent_id = _bounded(agent_id,"agent_id",1,agent_work.MAX_ID)
    roles = _roles(roles)
    enabled = _bool(enabled,"enabled")
    concurrency_limit = _bounded(concurrency_limit,"concurrency_limit",1,MAX_CONCURRENCY)
    revision = _bounded(revision,"revision",0,agent_work.MAX_GENERATION-1)
    with get_connection() as connection:
        _lock(connection)
        row = connection.execute("SELECT * FROM agent_work_agents WHERE agent_id=%s FOR SHARE",(agent_id,)).fetchone()
        if row is None:
            raise AgentManagementError("Agent not registered.")
        config = config_for_agent(connection,row)
        if not config["approved"]:
            raise AgentManagementError("Revoked agents cannot be configured.")
        if revision != config["config_revision"]:
            raise AgentManagementConflict("Agent settings changed; refresh and retry.")
        # Persist only roles genuinely eligible now or already assigned. A
        # downgrade in preflight does not prevent removing/disabling a role.
        allowed = set(agent_work.capabilities_for(row))
        if config["maintainer"] and row["repo_access"]:
            allowed.update(MAINTAINER_ROLES)
        if any(role not in allowed and role not in config["roles"] for role in roles):
            raise AgentManagementError("Cannot assign an unqualified capability or maintainer role.")
        old = {"roles": config["roles"],"enabled":config["enabled"],
               "concurrency_limit":config["concurrency_limit"],"revision":revision}
        new = {"roles":roles,"enabled":enabled,"concurrency_limit":concurrency_limit,"revision":revision}
        if old == new:
            return _snapshot(connection)
        new["revision"] += 1
        connection.execute("""
            INSERT INTO agent_management_config(github_user_id,login_lower,actor,environment,roles,enabled,concurrency_limit,revision)
            VALUES (%s,%s,%s,%s,%s,%s,%s,%s)
            ON CONFLICT (github_user_id,actor,environment) DO UPDATE SET login_lower=EXCLUDED.login_lower,
              roles=EXCLUDED.roles, enabled=EXCLUDED.enabled, concurrency_limit=EXCLUDED.concurrency_limit,
              revision=EXCLUDED.revision,updated_at=clock_timestamp()
        """, (*_subject(row), roles, enabled, concurrency_limit, new["revision"]))
        _audit(connection, admin_user_id,"agent_configured",old,new,row)
        return _snapshot(connection)


def update_ci_policy(*, paused: bool, max_running: int, revision: int, admin_user_id: str,
                     review_policy: str | None = None) -> dict:
    paused = _bool(paused,"paused")
    max_running = _bounded(max_running,"max_running",1,MAX_CI_RUNNING)
    revision = _bounded(revision,"revision",0,agent_work.MAX_GENERATION-1)
    if review_policy is not None and review_policy not in REVIEW_POLICIES:
        raise AgentManagementError("Unknown review_policy.")
    with get_connection() as connection:
        _lock(connection)
        old = ci_policy(connection)
        if revision != old["revision"]:
            raise AgentManagementConflict("CI settings changed; refresh and retry.")
        target_policy = old["review_policy"] if review_policy is None else review_policy
        now = agent_work._now(connection)
        if target_policy == "distributed_enforced":
            activated_at = now if old["review_policy"] != "distributed_enforced" or old["review_policy_activated_at"] is None else old["review_policy_activated_at"]
        else:
            activated_at = None
        activated_iso = agent_work._iso(activated_at) if not isinstance(activated_at, str) else activated_at
        new = {"paused":paused,"max_running":max_running,"revision":revision,
               "review_policy":target_policy,"review_policy_activated_at":activated_iso}
        if old == new:
            return _snapshot(connection)
        new["revision"] += 1
        connection.execute(
            "UPDATE agent_management_ci SET paused=%s,max_running=%s,revision=%s,review_policy=%s,review_policy_activated_at=%s WHERE singleton",
            (paused,max_running,new["revision"],target_policy,activated_at)
        )
        _audit(connection,admin_user_id,"ci_configured",old,new)
        return _snapshot(connection)


TOOL_DEFINITIONS = [agent_work._tool(
    "get_agent_management_policy", "Read assigned agent roles and CI policy",
    "Read this registered agent's policy, effective eligibility, and global CI pause/limit. "
    "Assignment is not GitHub permission and cannot override current main-red or protected review gates.",
    agent_work._ACTOR, agent_work._ACTOR_KEYS, True), agent_work._tool(
    "list_eligible_pr_jobs", "Preview PR job eligibility",
    "Read this registered agent's visible PR stages, blockers and retry times. "
    "Advisory only. No claim, reconciliation, queue updates or reservations.",
    agent_work._ACTOR, agent_work._ACTOR_KEYS, True)]


def dispatch(name: str, arguments: dict, identity: Identity) -> dict:
    if name == "list_eligible_pr_jobs" and set(arguments) == set(agent_work._ACTOR_KEYS):
        from app.pr_eligibility import preview
        try:
            return preview(identity, arguments)
        except agent_work.AgentWorkError as error:
            raise AgentManagementError(str(error)) from error
    if name != "get_agent_management_policy" or set(arguments) != set(agent_work._ACTOR_KEYS):
        raise AgentManagementError("Unexpected management tool or arguments.")
    with get_connection() as connection:
        try:
            agent_work._authorize(connection,identity)
            row = agent_work._agent(connection,identity,arguments)
        except agent_work.AgentWorkError as error:
            raise AgentManagementError(str(error)) from error
        now = agent_work._now(connection)
        config = config_for_agent(connection, row)
        busy = bool(agent_work._live_claim(connection, row["agent_id"], now))
        presence = agent_work._serialize_agent(row, now, busy, agent_work._capability_policy(row, config))
        return {"agent": {**presence, **config}, "ci": ci_policy(connection),
                "role_labels": ROLE_LABELS, "server_time": now.isoformat()}
