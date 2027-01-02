"""Loopback-only CLI bridge, using the portal's existing CSRF and consent checks."""
from typing import Literal
from fastapi import HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field

from app.agent_sandbox.catalog import operations
from app.agent_sandbox.commands import COMMANDS
from app.agent_sandbox.dispatch import operation
from app.agent_sandbox.permissions import actors, permissions


class SandboxRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    action: Literal["status", "start", "logs", "exec", "test", "build"]
    actor: str | None = Field(default=None, pattern=r"^[a-z][a-z0-9]*(-[a-z0-9]+)*$", max_length=32)
    command: str | None = Field(default=None, min_length=1, max_length=8000)
    path: str | None = Field(default=None, min_length=1, max_length=512)


def install_sandbox(app, runtime, read):
    @app.post("/local/sandbox")
    async def sandbox(request: Request):
        return await run(runtime, await read(request, SandboxRequest))


async def run(runtime, req):
    actor, action = req.actor, req.action
    if ((req.command is not None) != (action == "exec") or (req.path is not None) != (action == "test")
            or (not actor and action != "status")):
        raise HTTPException(422, "Choose one command and its required arguments.")
    registered = actors(runtime.store)
    if actor is None:
        return dict(agents=registered, commands=COMMANDS, builds="docker", tests="docker",
                    operations=operations(runtime))
    if actor not in registered:
        raise HTTPException(403, "Register this agent in the portal first.")
    if action == "logs":
        return dict(activity=[{k: row[k] for k in ("at", "tool", "status")}
                              for row in runtime.store.recent() if row["actor"] == actor])
    workspace = runtime.workspace(actor)
    if hasattr(workspace, "binding_number"):
        raise HTTPException(403, "Use the portal for remote workspaces.")
    if action == "status":
        return dict(actor=actor, ready=workspace._ready(), commands=COMMANDS, builds="docker", tests="docker")
    with runtime.exclusive(actor):
        if action == "start":
            # Starting a sandbox never claims work or changes an agent's online state.
            info = await workspace.setup()
            return dict(actor=actor, ready=info["ready"], docker=info["docker_access"])
        group, tool, args = operation(action, req.command or req.path)
        runtime.store.log("CLI", actor, tool, "running", "Sandbox")
        ok = False
        try:
            mode, revision = permissions(runtime, actor, group, tool)
            if mode == "ask":
                try:
                    await runtime.local.confirm(actor, tool, args)
                except TimeoutError:
                    raise HTTPException(408, "Approval timed out. Open Agent Portal and retry.") from None
            if (mode, revision) != permissions(runtime, actor, group, tool):
                raise HTTPException(409, "Agent permissions changed. Retry the command.")
            output = await workspace.call(tool, args)
            ok = group == "github" or output.startswith("Exit 0\n")
            return dict(actor=actor, tool=tool, output=output, ok=ok)
        finally:
            runtime.store.log("CLI", actor, tool, "done" if ok else "failed", "Sandbox")
