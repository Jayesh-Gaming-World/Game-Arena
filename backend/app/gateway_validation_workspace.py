"""Read merged PR evidence and isolate verification from the actor's working clone."""
import json
from pathlib import Path
import tempfile

from fastapi import HTTPException
from app.gateway_workspace import ORIGIN, REPO, SHA, Workspace, _number, _run, require


async def _api(path, query):
    raw = await _run("gh", "api", "--hostname", "github.com", f"repos/{path}", "--jq", query)
    try:
        return json.loads(raw)
    except ValueError:
        raise HTTPException(502, "Incomplete GitHub verification data.") from None


async def _main(repo):
    ref = await _api(f"{repo}/git/ref/heads/main", ".object")
    require(isinstance(ref, dict) and ref.get("type") == "commit"
            and SHA.fullmatch(str(ref.get("sha"))), "GitHub main revision unavailable.")
    return ref["sha"]


async def merged_pr(number):
    """Resolve a closed, merged upstream PR. Its branch tip is not its merge SHA."""
    path = f"{REPO}/pulls/{_number(number)}"
    data = await _api(path, "{number,state,merged,merge_commit_sha,title,changed_files,"
                      "base:.base.ref,repo:.base.repo.full_name,author:.user.login,head:.head.sha}")
    require(isinstance(data, dict) and data.get("number") == number and data.get("state") == "closed"
            and data.get("merged") is True and data.get("base") == "main" and data.get("repo") == REPO
            and SHA.fullmatch(str(data.get("merge_commit_sha"))) and SHA.fullmatch(str(data.get("head"))),
            "A verified merge into upstream main is required.")
    merge = data["merge_commit_sha"]
    tip = await _main(REPO)
    comparison = await _api(f"{REPO}/compare/{merge}...{tip}?per_page=1",
                            "{status,ancestor:.merge_base_commit.sha}")
    require(isinstance(comparison, dict) and comparison.get("status") in ("identical", "ahead")
            and comparison.get("ancestor") == merge, "Upstream main does not contain the merge.")
    count = data.get("changed_files")
    require(type(count) is int and 0 < count <= 3000, "Cannot verify the complete PR file list.")
    files, current_files, seen = [], [], set()
    for offset in range(0, count, 100):
        page = await _api(f"{path}/files?per_page=100&page={offset // 100 + 1}",
                          "map({filename,previous_filename,status})")
        require(isinstance(page, list) and len(page) == min(count - offset, 100),
                "Incomplete PR file list.")
        for row in page:
            require(isinstance(row, dict) and isinstance(row.get("filename"), str)
                    and row["filename"] and row["filename"] not in seen
                    and isinstance(row.get("status"), str), "Invalid PR file list.")
            seen.add(row["filename"])
            files.append(row["filename"])
            if row["status"] != "removed":
                current_files.append(row["filename"])
            if row.get("previous_filename"):
                require(isinstance(row["previous_filename"], str))
                files.append(row["previous_filename"])
    return dict(number=number, merge_sha=merge, main_sha=tip, head_sha=data["head"],
                files=files, current_files=current_files, author=data.get("author"), title=data.get("title"))


async def _verify_clone(job, pr):
    await job._verify()
    require(await job.branch() == "main" and await job._git("rev-parse", "HEAD") == pr["main_sha"]
            and not await job._git("status", "--porcelain", "--untracked-files=all", "--ignored"),
            "Verification requires a clean clone of the selected main revision.")


async def prepare_validation(workspace, pr):
    """Acquire no local state from a PR branch, even if the actor has staged edits."""
    require(type(workspace) is Workspace, "Post-merge verification requires a local workspace.")
    login = await workspace._login()
    tmp = tempfile.TemporaryDirectory(prefix="arena-validation-")
    try:
        job = Workspace(Path(tmp.name) / "source", actor=workspace.actor)
        await _run("git", "-c", "core.hooksPath=/dev/null", "clone", "--single-branch",
                   "--branch", "main", ORIGIN, str(job.root), timeout=240)
        await job._verify()
        await job._git("pull", "--ff-only", "origin", "main")
        await _verify_clone(job, pr)
        require(SHA.fullmatch(str(pr["merge_sha"])))
        await job._git("merge-base", "--is-ancestor", pr["merge_sha"], "HEAD")
        job.validation_login = login
        job.validation_directory = tmp
        return job
    except BaseException:
        tmp.cleanup()
        raise


def cleanup_validation(workspace):
    directory = getattr(workspace, "validation_directory", None)
    if directory is not None:
        directory.cleanup()
        workspace.validation_directory = None


async def verify_upstream(workspace, pr):
    """Verify the tested revision against upstream without accessing personal forks."""
    require(getattr(workspace, "validation_directory", None), "Missing isolated validation clone.")
    await _verify_clone(workspace, pr)
    require(await workspace._login() == workspace.validation_login, "GitHub account changed during validation.")
    require(await _main(REPO) == pr["main_sha"], "Upstream main advanced. Repeat verification.")
