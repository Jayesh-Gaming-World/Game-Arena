"""Dispatch constrained operations without exposing host processes to model input."""
import re
from fastapi import HTTPException

from .commands import COMMANDS, inspect_workspace

# Only application execution, builds and checks may enter the Docker shell.
# Expressions, expansions and shell chaining are never sent to the host.
_APP = re.compile(
    r"(?:npm (?:run (?:build|test|dev|start|lint|check)|test|start)|"
    r"python3? -m (?:pytest|uvicorn)|pytest|node --test|uvicorn)"
    r"(?: [A-Za-z0-9_./=:,-]+)*"
)


def route(command):
    if not isinstance(command, str) or not 0 < len(command) <= 8000:
        raise HTTPException(422, "Supply one workspace command.")
    parts = command.split(maxsplit=1)
    if parts and parts[0] in COMMANDS:
        return "workspace"
    if _APP.fullmatch(command):
        return "docker"
    raise HTTPException(403, "Use a supported workspace command, an app build or test, or a dedicated tool.")


async def terminal(workspace, command):
    if route(command) == "docker":
        return await workspace._docker("terminal_run", {"command": command})
    return "Exit 0\n" + await inspect_workspace(workspace, command)


def operation(action, value):
    if action == "build":
        return "docker", "docker_build", {}
    if action == "test":
        return "docker", "docker_test", {"path": value}
    if value in ("git status", "git diff"):
        return "github", value.replace(" ", "_"), {}
    route(value)
    return "terminal", "terminal_run", {"command": value}
