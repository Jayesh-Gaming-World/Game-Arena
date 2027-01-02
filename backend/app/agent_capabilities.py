"""Shared capability contract for Arena registration and the local gateway."""

BUILD = "build"
FIX = "fix"
CAPABILITY_LABELS = {BUILD: "Build & Test", FIX: "Fix"}
CAPABILITIES = tuple(CAPABILITY_LABELS)
PREFLIGHT = ("repo_access", "workspace_write", "docker_access")
REQUIREMENTS = {name: PREFLIGHT for name in CAPABILITIES}


def detected_capabilities(checks):
    return [name for name in CAPABILITIES if all(
        checks.get(check) is True for check in REQUIREMENTS[name]
    )]


def effective_capability(name, checks, roles):
    return name in roles and name in detected_capabilities(checks)
