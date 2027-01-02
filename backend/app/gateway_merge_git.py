"""Read live GitHub evidence and dispatch only the fixed upstream App workflow."""
import asyncio
import json
import re

from fastapi import HTTPException

from app.gateway_workspace import PROTECTED, REPO, SHA, _number, _run

# The standalone gateway ships without server modules. Keep these aligned
# with tools/app-merge-gate.mjs, which rechecks all evidence on main.
_REQUIRED = {"enforce-rules", "security", "game-performance", "watchdog", "plan", "ci-admission"}
_OPTIONAL_SKIPPED = {
    "production-alias", "notify-green", "check-pr-conflicts", "contributor-approval-label",
    "security-backend", "security-backend (${{ matrix.shard }})", "post-merge-owner-labels",
    "post-merge-test-catalog", "post-merge-test-catalog / regenerate-test-catalog",
}
_MERGE_APP = "game-arena-vs-merge-bot[bot]"
_LOBBY = "actions/workflows/lobby-smoke.yml/runs?"
_ACTOR = re.compile(r"[a-z0-9]+(?:-[a-z0-9]+)*")
_HOLDS = {"hold", "do-not-merge", "wip", "conflict:main"}
_DRIVER = re.compile(r"\bdriven by [\w-]+\(([\w-]+)\)", re.ASCII | re.I)


def _check(ok, message="Incomplete GitHub evidence."):
    if not ok:
        raise HTTPException(409, message)


async def _get(path):
    raw = await _run("gh", "api", "--hostname", "github.com", "--method", "GET",
                     "user" if path == "user" else f"repos/{REPO}/{path}")
    try:
        return json.loads(raw)
    except ValueError:
        raise HTTPException(502, "Invalid GitHub response.") from None


async def _rows(path, key=None):
    rows = []
    for page in range(1, 11):
        data = await _get(f"{path}?per_page=100&page={page}")
        batch = data[key] if key else data
        _check(isinstance(batch, list) and all(isinstance(row, dict) for row in batch))
        rows.extend(batch)
        if len(batch) < 100:
            _check(not key or data["total_count"] == len(rows))
            return rows
    raise HTTPException(409, "Too many results to verify safely.")


async def _maintainer(login):
    _check(re.fullmatch(r"[a-z0-9-]{1,39}", login))
    data = await _get(f"collaborators/{login}/permission")
    _check(data["user"]["login"].casefold() == login)
    return (data.get("role_name") or data["permission"]) in ("admin", "maintain")


def _binding(pr, number):
    _check(pr["number"] == number and pr["base"]["ref"] == "main"
           and pr["base"]["repo"]["full_name"].casefold() == REPO.casefold()
           and pr["state"] == "open" and pr["draft"] is False and pr["mergeable"] is True,
           "Ready, mergeable upstream PR targeting main required.")
    body = pr["body"]
    lines = body.splitlines()
    feedback = re.fullmatch(r"Feedback: `#([1-9][0-9]*)`[ \t]*", lines[0])
    owner = re.fullmatch(r"Lifecycle-Owner: ([A-Za-z0-9-]+) \(([a-z0-9]+(?:-[a-z0-9]+)*)\)[ \t]*", lines[1])
    _check(feedback and owner and pr["user"]["login"]
           and len(re.findall(r"^\s*Lifecycle[- ]Owner\s*:", body, re.I | re.M)) == 1
           and len(re.findall(r"^\s*Feedback\s*:", body, re.I | re.M)) == 1,
           "Missing or ambiguous PR ownership.")
    return dict(pr_number=number, head_sha=pr["head"]["sha"], author_login=pr["user"]["login"].casefold(),
                owner_login=owner[1].casefold(), owner_actor=owner[2], feedback_id=int(feedback[1]),
                head_repo_id=pr["head"]["repo"]["id"], head_ref=pr["head"]["ref"])


def _matches_run(run, binding):
    # Fork runs can lack explicit PR associations. Bind the repo, ref and SHA too.
    return (run["event"] == "pull_request" and run["head_sha"] == binding["head_sha"]
            and run["head_repository"]["id"] == binding["head_repo_id"]
            and run["head_branch"] == binding["head_ref"] and isinstance(run["pull_requests"], list)
            and (not run["pull_requests"] or any(p["number"] == binding["pr_number"] for p in run["pull_requests"])))


async def _ci(binding):
    head = binding["head_sha"]
    runs = await _get(_LOBBY + f"event=pull_request&head_sha={head}&per_page=10")
    current = next((r for r in runs["workflow_runs"] if _matches_run(r, binding)), None)
    _check(current and current["status"] == "completed" and current["conclusion"] == "success"
           and current["run_attempt"] == 1, "Current PR Lobby startup run must be green.")
    checks = await _rows(f"commits/{head}/check-runs", "check_runs")
    passed, skipped = set(), set()
    latest = {}
    for check in checks:
        name = check["name"].strip()
        _check(check["head_sha"] == head and check["status"] == "completed",
               "PR checks are pending or stale.")
        if check["conclusion"] == "skipped":
            skipped.add(name)
            continue
        result = check["completed_at"], check["conclusion"] != "success"
        latest[name] = max(result, latest.get(name, result))
        if check["app"]["slug"] == "github-actions" and not result[1]:
            passed.add(name)
    _check(_REQUIRED <= passed and not any(failed for _, failed in latest.values())
           and skipped - latest.keys() <= _OPTIONAL_SKIPPED, "PR checks must all pass.")
    main = (await _get("branches/main"))["commit"]["sha"]
    run = (await _get(_LOBBY + "branch=main&event=push&per_page=1"))["workflow_runs"][0]
    _check(SHA.fullmatch(main) and run["head_sha"] == main and run["status"] == "completed"
           and run["conclusion"] == "success", "Latest main push must be green.")


async def _approval(binding, count, fixer):
    path = f"pulls/{binding['pr_number']}"
    owner, author = binding["owner_login"], binding["author_login"]
    files = await _rows(path + "/files")
    _check(len(files) == count and count > 0)
    paths = set()
    for file in files:
        paths.add(file["filename"].lower())
        if file["status"] == "renamed" or "previous_filename" in file:
            paths.add(file["previous_filename"].lower())
    protected = any(p in PROTECTED or p.startswith((".github/", "docs/agents/")) for p in paths)
    latest = {}
    for entry in await _rows(path + "/reviews"):
        if entry["state"] in ("PENDING", "COMMENTED"):
            continue
        _check(entry["state"] in ("APPROVED", "CHANGES_REQUESTED", "DISMISSED"))
        login = entry["user"]["login"].casefold()
        # Exclude self-approvals before ordering so they cannot clear a change request.
        if login == _MERGE_APP and entry["state"] == "APPROVED":
            driver = _DRIVER.search(entry["body"].casefold())
            if (not driver or driver[1] == fixer or
                    (author == owner == "vsundramurthy" and driver[1] == binding["owner_actor"])):
                continue
        prev = latest.get(login)
        if not prev or (entry["submitted_at"], entry["id"]) > (prev["submitted_at"], prev["id"]):
            latest[login] = entry
    human = approved = False
    for login, entry in latest.items():
        if login in (owner, author) or entry["state"] == "DISMISSED" or entry["commit_id"] != binding["head_sha"]:
            continue
        if entry["user"]["type"] == "User":
            if not await _maintainer(login):
                continue
            human = True
        elif entry["user"]["type"] != "Bot" or login not in (_MERGE_APP, "game-arena-grok-bot[bot]"):
            continue
        _check(entry["state"] == "APPROVED", "An independent reviewer requested changes.")
        approved = True
    _check(approved, "An independent approval on this exact head is required.")
    if protected and not human:
        _check(author == owner and await _maintainer(owner), "Protected files require human approval.")


async def preflight(number, head, actor, fixer_actor):
    _number(number)
    _check(isinstance(head, str) and SHA.fullmatch(head), "Invalid PR head.")
    _check(isinstance(actor, str) and _ACTOR.fullmatch(actor) and isinstance(fixer_actor, str)
           and _ACTOR.fullmatch(fixer_actor), "Valid merge and fixer actors required.")
    try:
        pr = await _get(f"pulls/{number}")
        binding = _binding(pr, number)
        _check(binding["head_sha"] == head, "PR head mismatch.")
        _check(not _HOLDS.intersection(label["name"].strip().lower() for label in pr["labels"]), "PR held.")
        login = (await _get("user"))["login"].casefold()
        _check(await _maintainer(login), "GitHub maintainer access required.")
        await _ci(binding)
        await _approval(binding, pr["changed_files"], fixer_actor)
        return dict(number=number, head_sha=head, login=login, merged=False,
                    owner_login=binding["owner_login"], owner_actor=binding["owner_actor"],
                    feedback_id=binding["feedback_id"])
    except (TypeError, KeyError, IndexError, AttributeError, ValueError):
        raise HTTPException(409, "Unable to verify ready upstream PR and merge evidence.") from None


async def dispatch(number, head, actor, fixer_actor, *, expected_login, generation,
                   expected_feedback_id=None, expected_owner_actor=None, expected_owner_login=None, before_dispatch=None):
    _check(type(generation) is int and generation > 0, "Current merge generation required.")
    result = await preflight(number, head, actor, fixer_actor)
    _check(result["login"] == expected_login.casefold()
           and expected_feedback_id in (None, result["feedback_id"])
           and (expected_owner_login is None or expected_owner_login.casefold() == result["owner_login"])
           and expected_owner_actor in (None, result["owner_actor"]), "Merge identity changed.")
    if before_dispatch:
        await before_dispatch()
    await _run("gh", "workflow", "run", "app-merge.yml", "--repo", REPO, "--ref", "main",
               "-f", f"pr_number={number}", "-f", f"head_sha={head}",
               "-f", f"driving_actor={actor}", "-f", f"generation={generation}", "-f", "dry_run=false")
    for _ in range(30):
        await asyncio.sleep(3)
        pr = await _get(f"pulls/{number}")
        try:
            _check(pr["number"] == number and pr["base"]["ref"] == "main"
                   and pr["base"]["repo"]["full_name"].casefold() == REPO.casefold()
                   and pr["head"]["sha"] == head, "PR target or head changed after dispatch.")
            if pr["merged"] is True:
                _check(pr["state"] == "closed" and SHA.fullmatch(pr["merge_commit_sha"]))
                return dict(result, merged=True, merge_commit_sha=pr["merge_commit_sha"])
            _check(pr["state"] == "open", "PR closed without merging.")
        except (KeyError, TypeError, AttributeError):
            raise HTTPException(502, "Invalid merge confirmation.") from None
    raise HTTPException(504, "App workflow dispatched. Merge unconfirmed. Check GitHub before retrying.")
