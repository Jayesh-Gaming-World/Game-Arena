"""Inventory of operations. Visibility here never authorizes execution."""
from app.gateway_workspace import Workspace


def operations(runtime):
    groups = {}
    for group, _, tool in Workspace.definitions():
        groups.setdefault(group, []).append(tool.function.name)
    for tool in runtime.local.snapshot()["tools"]:
        if tool["group"] == "browser":
            groups.setdefault("browser", []).append(tool["name"])
    catalog = getattr(runtime.tools, "catalog", {})
    groups["arena"] = sorted("arena__" + name for name in catalog if runtime.tools.permits(name))
    return groups
