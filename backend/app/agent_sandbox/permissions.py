"""CLI access never supplies its own permissions, workspace or approval."""
from contextlib import closing
from fastapi import HTTPException


def actors(store):
    with closing(store.connect()) as db:
        return [row[0] for row in db.execute(
            "SELECT DISTINCT actor FROM registrations WHERE login IS NOT NULL ORDER BY actor")]


def permissions(runtime, actor, group, tool):
    if actor not in actors(runtime.store):
        raise HTTPException(403, "Register this agent in the portal first.")
    if group != "github" and tool not in runtime.local.allowed():
        raise HTTPException(403, "This local tool is disabled.")
    # Older gateways keep per-turn permissions only. Never assume Auto there.
    if not hasattr(runtime.store, "profiles"):
        return "ask", None
    row = next((p for p in runtime.store.profiles() if p["actor"] == actor), None)
    if not row:
        raise HTTPException(403, "Select an existing agent profile.")
    profile = runtime.store.profile(actor, row["revision"])
    if group != "github" and tool not in (profile.local_tools or []):
        raise HTTPException(403, "Enable this tool for the selected profile.")
    if hasattr(runtime.store, "agent_permissions"):
        mode = runtime.store.agent_permissions().tool_mode(group, tool, profile, group != "github")
    else:
        # Profile-only gateways still require interactive consent for CLI operations.
        access = profile.permissions.get(group)
        mode = "ask" if access in ("ask", "auto") or (group == "github" and access == "read") else "disabled"
    if mode == "disabled":
        raise HTTPException(403, "Agent permissions do not allow this operation.")
    return mode, row["revision"]
