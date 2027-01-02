"""Central tool ceilings shared by the OAuth gateway and the Developer page."""
import hashlib
import json
import secrets
from typing import Literal

from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, Field, StrictInt
from psycopg.types.json import Jsonb

from app.db import get_connection
from app.contributors import is_approved_contributor, is_mcp_owner
from app import mcp_oauth

Mode = Literal["disabled", "read", "ask", "auto"]
ROLES = ("contributor", "maintainer")


class Update(BaseModel):
    model_config = ConfigDict(extra="forbid")
    revision: StrictInt = Field(ge=0, lt=2**53)
    policies: dict[Literal["maintainer", "contributor"], dict[str, Mode]]


def catalog():
    from app.feedback_mcp import TOOLS_BY_NAME
    from app.gateway_workspace import Workspace
    groups = {}
    for group, _, tool in Workspace.definitions():
        groups.setdefault(group, []).append(tool.function.name)
    actions = "open read click type scroll screenshot tabs switch wait close".split()
    groups["browser"] = ["browser_" + action for action in actions]
    groups["arena"] = sorted(set(TOOLS_BY_NAME) | {"mark_ready", "convert_to_draft"})
    return groups


def init_schema(conn):
    conn.execute("""
        CREATE TABLE IF NOT EXISTS agent_tool_policy (
            singleton BOOLEAN PRIMARY KEY CHECK (singleton),
            revision BIGINT NOT NULL, policies JSONB NOT NULL
        )
    """)
    conn.execute("""
        CREATE TABLE IF NOT EXISTS agent_tool_policy_history (
            revision BIGINT PRIMARY KEY, actor TEXT NOT NULL,
            at TIMESTAMPTZ NOT NULL DEFAULT now(), changes JSONB NOT NULL
        )
    """)
    conn.execute("""
        CREATE TABLE IF NOT EXISTS agent_tool_confirmations (
            digest TEXT PRIMARY KEY, expires_at TIMESTAMPTZ NOT NULL
        )
    """)
    conn.execute("""
        INSERT INTO agent_tool_policy VALUES (TRUE,0,'{"maintainer":{},"contributor":{}}')
        ON CONFLICT DO NOTHING
    """)


def _current(conn, lock=False):
    row = conn.execute("SELECT revision, policies FROM agent_tool_policy WHERE singleton" +
                       (" FOR UPDATE" if lock else "")).fetchone()
    if not row or set(row["policies"]) != set(ROLES):
        raise HTTPException(503, "Tool policy unavailable.")
    return row


def gateway_identity(request):
    header = request.headers.get("authorization")
    if header is None:
        return None
    scheme, _, token = header.partition(" ")
    identity = (mcp_oauth.verify_access_token(token, mcp_oauth.public_origin(request))
                if scheme.lower() == "bearer" and token and mcp_oauth.configured() else None)
    if not identity or mcp_oauth.READ not in identity.scopes or not is_approved_contributor(identity.login):
        raise HTTPException(401, "Reconnect Game Arena.")
    return identity


def snapshot(*, developer=None, identity=None, update=None, compact=False):
    with get_connection() as conn:
        editor = developer is not None or bool(identity and is_mcp_owner(identity, connection=conn))
        role = "maintainer" if editor else "contributor"
        if update and not editor:
            raise HTTPException(403, "Only maintainers can update central tool permissions.")
        row = _current(conn, lock=bool(update))
        revision, policies = row["revision"], row["policies"]
        if update:
            groups = catalog()
            allowed = set(groups) | {g+"."+name for g, names in groups.items() for name in names}
            if set(update.policies) != set(ROLES) or any(set(p) - allowed for p in update.policies.values()):
                raise HTTPException(422, "Unknown tool, group or missing role.")
            if update.revision != revision:
                raise HTTPException(409, "Permissions changed. Reload before saving.")
            changes = []
            for target in ROLES:
                old, new = policies[target], update.policies[target]
                for key in sorted(old.keys() | new.keys()):
                    if old.get(key) != new.get(key):
                        changes.append(f"{target} {key} {old.get(key,'inherit')} → {new.get(key,'inherit')}")
            if changes:
                revision += 1
                policies = update.policies
                actor = (f"developer:{developer['id']}" if developer else
                         f"github:{identity.login} ({identity.user_id})")
                conn.execute("UPDATE agent_tool_policy SET revision=%s, policies=%s WHERE singleton",
                             (revision, Jsonb(policies)))
                conn.execute("INSERT INTO agent_tool_policy_history (revision,actor,changes) VALUES (%s,%s,%s)",
                             (revision, actor, Jsonb(changes)))
        if not editor:
            policies = {"contributor": policies["contributor"], "maintainer": {}}
        if not identity and not developer:
            policies["contributor"] = {k: v for k, v in policies["contributor"].items()
                                       if k.split(".")[0] != "arena"}
        result = dict(revision=revision, role=role, can_edit=editor, policies=policies)
        if identity:
            result["account"] = {"github_user": identity.login, "role": identity.role,
                                 "scopes": sorted(identity.scopes), "maintainer_authorized": editor}
        if not compact:
            result["groups"] = catalog()
            if not identity and not developer:
                # A disconnected gateway only needs ceilings for local tools.
                result["groups"].pop("arena")
            result["history"] = conn.execute("""
                SELECT revision, actor, at, changes FROM agent_tool_policy_history
                ORDER BY revision DESC LIMIT 20
            """).fetchall() if editor else []
        return result


def arena_rule(policy, tool):
    from app.tool_ceiling import rule
    hints = tool.get("annotations", {})
    write = not hints.get("readOnlyHint") or hints.get("destructiveHint")
    return rule(policy, "arena", tool["name"], write)


def arena_policy(identity):
    with get_connection() as conn:
        role = "maintainer" if is_mcp_owner(identity, connection=conn) else "contributor"
        row = _current(conn)
        return row["revision"], row["policies"][role]


def _digest(identity, revision, name, args, nonce):
    return hashlib.sha256(json.dumps([identity.user_id, revision, name, args, nonce],
                                     sort_keys=True, separators=(",", ":")).encode()).hexdigest()


class Confirmation(BaseModel):
    model_config = ConfigDict(extra="forbid")
    revision: StrictInt
    name: str
    arguments: dict


def confirm(identity, data):
    from app.feedback_mcp import TOOLS_BY_NAME
    if not identity:
        raise HTTPException(401, "Sign in to confirm a tool.")
    revision, policy = arena_policy(identity)
    tool = TOOLS_BY_NAME.get(data.name)
    if (revision != data.revision or not tool or arena_rule(policy, tool) != "ask"
            or tool["securitySchemes"][0]["scopes"][0] not in identity.scopes):
        raise HTTPException(409, "Tool or permissions changed.")
    nonce = secrets.token_urlsafe(32)
    with get_connection() as conn:
        conn.execute("DELETE FROM agent_tool_confirmations WHERE expires_at <= now()")
        conn.execute("INSERT INTO agent_tool_confirmations VALUES (%s, now()+interval '30 seconds')",
                     (_digest(identity, revision, data.name, data.arguments, nonce),))
    return {"receipt": nonce}


def permitted(identity, tool, args, receipt):
    revision, policy = arena_policy(identity)
    action = arena_rule(policy, tool)
    if action != "ask":
        return action == "allow"
    if not isinstance(receipt, str) or len(receipt) != 43:
        return False
    with get_connection() as conn:
        return bool(conn.execute("""
            DELETE FROM agent_tool_confirmations WHERE digest=%s AND expires_at > now() RETURNING 1
        """, (_digest(identity, revision, tool["name"], args, receipt),)).fetchone())
