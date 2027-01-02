"""Select a dedicated local clone for an owned draft without switching the actor clone."""
from pathlib import Path
import re
import tempfile

from fastapi import HTTPException

from app.gateway_workspace import ORIGIN, SHA, Workspace, _number, _run, require


def _binding(workspace):
    require(not workspace._metadata.is_symlink())
    try:
        binding = workspace.binding()
    except (OSError, ValueError):
        raise HTTPException(409, "Cannot read workspace binding.") from None
    require(isinstance(binding, dict), "Invalid workspace binding.")
    return binding


async def workspace_status(workspace):
    """Report only local state. Avoid even an optional Git index refresh."""
    await workspace._verify()
    branch = await workspace.branch()
    work = _binding(workspace)
    number = work.get("number") if work.get("actor") == workspace.actor and work.get("branch") == branch else None
    changes = await workspace._git("--no-optional-locks", "status", "--porcelain", "--untracked-files=normal")
    return dict(dirty=bool(changes), branch=branch, bound_pr=_number(number) if number is not None else None)


def _job_root(workspace, number, head):
    base = workspace.root.parent
    # A second checkout in one run must be a sibling, never nested inside a job.
    if base.parent.name == workspace.actor and base.parent.parent.name == ".jobs":
        base = base.parent.parent.parent
    for component in (".jobs", workspace.actor, f"pr-{number}"):
        base /= component
        require(not base.is_symlink(), "Unsafe job directory.")
        base.mkdir(mode=0o700, exist_ok=True)
    target = base / head
    require(not target.is_symlink(), "Unsafe job directory.")
    return target


async def checkout_job(workspace, number, expected_head, verify_claim):
    """Prepare in private, publishing only after checking the draft and claim again."""
    _number(number)
    require(isinstance(expected_head, str) and SHA.fullmatch(expected_head))
    require(re.fullmatch(r"[a-z][a-z0-9-]{0,31}", workspace.actor))
    await verify_claim()
    await workspace._verify()
    login = await workspace._login()
    pr = await workspace._draft(number, login)
    require(pr["head_sha"] == expected_head, "PR head changed.")
    await workspace._verify_fork(pr["repository"])
    branch = pr["branch"]
    remote = f"https://github.com/{pr['repository']}.git"
    ref = "refs/heads/" + branch
    binding = dict(number=number, owner=login, branch=branch, head_sha=expected_head)
    target = _job_root(workspace, number, expected_head)
    reuse = target.exists()
    with tempfile.TemporaryDirectory(dir=target.parent) as staging:
        job = Workspace(target if reuse else Path(staging) / "clone", actor=workspace.actor)
        if not reuse:
            await _run("git", "-c", "core.hooksPath=/dev/null", "clone", "--single-branch",
                       "--branch", "main", ORIGIN, str(job.root), timeout=240)
            job.root.chmod(0o700)
        await job._verify()
        if reuse:
            require(_binding(job) == dict(binding, actor=workspace.actor),
                    "Job binding changed. Local work was preserved.")
            refs = await job._git("ls-remote", "--exit-code", remote, ref)
            require(refs == f"{expected_head}\t{ref}", "Fork branch changed.")
        else:
            await job._git("fetch", "--no-tags", remote, ref)
            require(await job._git("rev-parse", "FETCH_HEAD") == expected_head, "Fork branch changed.")
            await job._git("switch", "--no-track", "-c", branch, "FETCH_HEAD")
            job._bind(**binding)
        status = await workspace_status(job)
        require(status["branch"] == branch and await job._git("rev-parse", "HEAD") == expected_head,
                "Job branch or commit changed. Local work was preserved.")
        current = await workspace._draft(number, login)
        require(current["branch"] == branch and current["head_sha"] == expected_head, "The claimed branch, head or Draft status changed.")
        await verify_claim()
        if not reuse:
            require(not target.exists() and not target.is_symlink(), "Job already exists. Retry.")
            job.root.rename(target)
            job = Workspace(target, actor=workspace.actor)
    action = "Resumed" if reuse else "Checked out"
    edits = " Local edits preserved." if status["dirty"] else ""
    return job, f"{action} PR #{number} on {branch} at {expected_head}.{edits}"
