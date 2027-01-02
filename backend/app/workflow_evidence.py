"""Live read-only PR evidence for lifecycle handoffs. Never accept caller verdicts."""
import json
from pathlib import Path
import re
from urllib.parse import quote

from app import distributed_review as review, github_verification, maintainer_ci, maintainer_merge
from app.db import get_connection
from app.pr_lifecycle import LifecycleError

_APPROVERS = Path(__file__).resolve().parents[2] / "tools" / "maintainer-approvers.json"
_LOGIN = re.compile(r"[a-z0-9][a-z0-9-]{0,38}")
_APP = "game-arena-grok-bot[bot]"
_MERGE_APP = "game-arena-vs-merge-bot[bot]"
_DRIVER = re.compile(r"\bdriven by ([\w-]+)\(([\w-]+)\)", re.ASCII | re.IGNORECASE)


def _metadata(path):
    """Fetch only validated GitHub metadata paths. Never forward credentials on redirects."""
    try:
        result = github_verification.read(path, limit=review.MAX_BYTES, missing_ok=True)
    except github_verification.VerificationError as error:
        raise LifecycleError(str(error)) from error
    if not isinstance(result, dict):
        raise LifecycleError("GitHub permission verification unavailable.")
    return result


def _permission(repo, login, user_id=None):
    if not _LOGIN.fullmatch(login) or not re.fullmatch(r"[\w-]+/[\w.-]+", repo, re.ASCII):
        return None
    row = _metadata(f"repos/{repo}/collaborators/{login}/permission")
    user = row.get("user") or {}
    if (str(user.get("login", "")).casefold() != login
            or (user_id is not None and user.get("id") != user_id)):
        return None
    # GitHub exposes the maintain role under the legacy write permission.
    return row.get("role_name") or row.get("permission")


def _can_push(raw, login):
    """Check the live source branch, including fork opt-in and repository permissions."""
    repo = raw["head"]["repo"]
    name, ref = repo["full_name"], raw["head"]["ref"]
    if (not _LOGIN.fullmatch(login) or not re.fullmatch(r"[\w-]+/[\w.-]+", name, re.ASCII)
            or name.split("/")[1] in (".", "..") or ref == "main" or ".." in ref
            or repo.get("archived") or repo.get("disabled")):
        return False
    branch = _metadata(f"repos/{name}/branches/{quote(ref, safe='')}")
    if (branch.get("name") != ref or branch.get("protected") is not False
            or (branch.get("commit") or {}).get("sha") != raw["head"]["sha"]):
        return False
    owner = repo.get("owner") or {}
    if owner.get("type") == "User" and str(owner.get("login", "")).casefold() == login:
        return True
    write = {"admin", "maintain", "write"}
    if (name.casefold() != review.REPOSITORY.casefold() and repo.get("fork") is True
            and owner.get("type") == "User" and raw.get("maintainer_can_modify") is True
            and _permission(review.REPOSITORY, login) in write):
        return True
    return _permission(name, login) in write


def _trusted_human(login, user_id):
    try:
        config = json.loads(_APPROVERS.read_text(encoding="utf-8"))
        source = config["source"]
        if source == "logins":
            return login in {name.casefold() for name in config["logins"]}
        if source == "team":
            org, team = config["team"].split("/")
            if _LOGIN.fullmatch(login) and re.fullmatch(r"[\w-]+/[\w-]+", config["team"], re.ASCII):
                return _metadata(f"orgs/{org}/teams/{team}/memberships/{login}").get("state") == "active"
        if source == "collaborator-permission":
            return _permission(review.REPOSITORY, login, user_id) in config["collaboratorPermissions"]
    except (OSError, KeyError, ValueError, TypeError, AttributeError) as exc:
        raise LifecycleError("Approver configuration unavailable.") from exc
    raise LifecycleError("Unsupported approver configuration.")


def _independent_driver(conn, binding, entry):
    """The shared App is independent only when its named driving agent did not own or build this head."""
    from app.pr_workflow import _get, was_actor_builder

    match = _DRIVER.search(entry.get("body") or "")
    if not match:
        return False
    driver = match[1].casefold(), match[2].casefold()
    row = _get(conn, binding["pr_number"])
    return (driver != (binding["owner_login"], binding["owner_actor"])
            and not (row and driver == (row["fixer_login"], row["fixer_actor"]))
            and not was_actor_builder(conn, binding["pr_number"], *driver, head_sha=binding["head_sha"]))


def _independent_reviews(conn, binding, reviews):
    """Retain each independent principal's latest decisive review on this head."""
    from app.pr_workflow import was_builder

    number = binding["pr_number"]
    excluded = {binding["author_login"], binding["owner_login"]}
    excluded_ids = {binding["author_github_user_id"]}
    for row in conn.execute("""
            SELECT delegate_login, delegate_github_user_id FROM pr_repair_provenance
            WHERE pr_number=%s AND verified AND cancelled_at IS NULL
    """, (number,)).fetchall():
        excluded.add(row["delegate_login"])
        excluded_ids.add(row["delegate_github_user_id"])
    latest = {}
    for entry in reviews:
        if entry["state"] in ("PENDING", "COMMENTED"):
            continue
        user = entry["user"]
        uid = user["id"]
        if (type(uid) is not int or uid <= 0 or type(entry["id"]) is not int
                or not isinstance(entry["submitted_at"], str)
                or entry["state"] not in ("APPROVED", "CHANGES_REQUESTED", "DISMISSED")):
            raise LifecycleError("Invalid GitHub review evidence.")
        previous = latest.get(uid)
        if previous is None or (entry["submitted_at"], entry["id"]) > (previous["submitted_at"], previous["id"]):
            latest[uid] = entry
    eligible = []
    for uid, entry in latest.items():
        if entry["state"] == "DISMISSED" or entry["commit_id"] != binding["head_sha"]:
            continue
        user = entry["user"]
        login = user["login"].casefold()
        if login == _APP and user["type"] == "Bot":
            if not conn.execute("SELECT to_regclass('maintainer_apps') AS registry").fetchone()["registry"]:
                raise LifecycleError("Maintainer App registry unavailable.")
            app = conn.execute("""
                SELECT c.github_login_lower FROM maintainer_apps a JOIN approved_contributors c
                  ON lower(a.maintainer_login)=c.github_login_lower
                WHERE a.bot_user_id=%s AND a.active AND c.status='active' AND c.role='owner'
            """, (uid,)).fetchone()
            if not app:
                continue
            login = app["github_login_lower"]
        elif login == _MERGE_APP and user["type"] == "Bot":
            # Dedicated review/merge App (App ID 6481788, installation 199830389):
            # separate principal from vsundramurthy; never satisfies human approval.
            # Maintainers may merge their own PRs, so the review must name who drove it.
            if entry["state"] == "APPROVED" and not _independent_driver(conn, binding, entry):
                continue
        elif user["type"] != "User" or not _LOGIN.fullmatch(login):
            continue
        if login in excluded or str(uid) in excluded_ids or was_builder(conn, number, login):
            continue
        if user["type"] == "User" and not _trusted_human(login, uid):
            continue
        eligible.append(entry)
    return eligible


def _verdict(conn, binding, owner, eligible, policy):
    if policy["review_policy"] == review.MODE:
        if any(item["state"] == "CHANGES_REQUESTED" for item in eligible):
            return "changes_requested"
        return "approved" if eligible else None
    if policy["review_policy"] != review.ENFORCED_MODE:
        raise LifecycleError("Review policy unavailable.")
    row = review._read(conn, binding["pr_number"])
    if row and row["head_sha"] == binding["head_sha"] and review._verdict_is_current_policy(row, policy):
        review._check_snapshot(row, binding)
        review._verify_active_reviewer(conn, row, binding, owner, review._now(conn))
        return row["verdict"]
    return None


def _ready(raw, binding, result, *, check_main):
    number = binding["pr_number"]
    count = raw.get("changed_files")
    if type(count) is not int or count <= 0:
        raise LifecycleError("PR changed file count unavailable.")
    files = review._fetch_pr_files(number)
    protected = maintainer_merge._protected(files, count)
    try:
        result["ci_run_id"] = maintainer_ci.verify(binding, protected=protected)
        result["ci"] = "green"
    except maintainer_ci.SelectedJobFailed:
        result["ci"] = "failed"
        return
    except review.DistributedReviewError:
        # Incomplete evidence and missing approvals are not confirmed test failures.
        pass
    reviews = review._fetch_pr_reviews(number)
    with get_connection() as conn:
        owner = review._verify_pr_ownership(conn, binding)
        policy = review._policy(conn)
        result["review_policy"] = policy["review_policy"]
        eligible = _independent_reviews(conn, binding, reviews)
        result["verdict"] = _verdict(conn, binding, owner, eligible, policy)
        try:
            review._verified_protected_files(conn, binding, files=files, reviews=eligible)
            result["approvals"] = True
        except review.DistributedReviewError:
            pass
    if check_main and not policy["paused"]:
        try:
            result["main_run_id"] = review._verified_main_green()
            # A PR may be behind main. GitHub mergeability covers conflicts; main itself must be green.
            result["main_green"] = True
        except review.MainFailure as failed:
            if failed.approved_repair(eligible):
                result["main_fix_sha"] = failed.sha
                result["main_run_id"] = failed.run_id
        except review.DistributedReviewError:
            pass


def observe(pr_number, *, stage=None, login=None):
    """Return a live observation outside the workflow lock. A hint alone cannot authorize a write."""
    try:
        raw = review._fetch_pr(pr_number)
        binding = review._pr_binding(raw, pr_number, eligible=False)
        if (raw["state"] not in ("open", "closed") or type(raw["draft"]) is not bool
                or type(raw["merged"]) is not bool or (raw["merged"] and raw["state"] != "closed")):
            raise LifecycleError("Unknown PR state.")
        state = ("merged" if raw["merged"] else "closed" if raw["state"] == "closed"
                 else "draft" if raw["draft"] else "ready")
        merge_sha = raw.get("merge_commit_sha") if state == "merged" else None
        if state == "merged" and not re.fullmatch(r"[a-f0-9]{40}", merge_sha or ""):
            raise LifecycleError("Merged commit is not available.")
        with get_connection() as conn:
            statuses = ("in_progress", "fixed", "closed") if state in ("merged", "closed") else ("in_progress",)
            review._verify_pr_ownership(conn, binding, allowed_statuses=statuses)
        result = {**binding, "state": state, "merge_sha": merge_sha, "mergeable": raw.get("mergeable"),
                  "ci": "pending", "ci_run_id": None, "main_green": False, "main_run_id": None,
                  "approvals": False, "verdict": None, "review_policy": None, "can_push": False}
        if state == "ready" and stage in (None, "review", "merge") and raw.get("mergeable") is not False:
            _ready(raw, binding, result, check_main=stage != "review")
        elif login and ((state == "draft" and stage in (None, "draft", "change"))
                        or (state == "ready" and stage == "change")):
            result["can_push"] = _can_push(raw, login.casefold())
        else:
            return result
        # Never combine two heads, branches, bases or decisions during a long observation.
        again = review._fetch_pr(pr_number)
        if (review._pr_binding(again, pr_number, eligible=False) != binding
                or any(again.get(k) != raw.get(k) for k in ("state", "draft", "merged", "mergeable",
                                                           "body", "maintainer_can_modify"))
                or again["base"].get("sha") != raw["base"].get("sha")):
            raise LifecycleError("PR changed during verification. Refresh before acting.")
        return result
    except review.DistributedReviewError as error:
        # These domain errors are sanitized. Never surface raw HTTP or database exceptions.
        if isinstance(error.__cause__, LifecycleError):
            raise LifecycleError(str(error.__cause__)) from error
        raise LifecycleError(str(error)) from error
    except (KeyError, ValueError, TypeError, AttributeError) as error:
        raise LifecycleError("GitHub supplied incomplete PR verification data.") from error


def import_binding(number):
    """Read a snapshot candidate without granting ownership or write access."""
    try:
        raw = review._fetch_pr(number)
        if raw["state"] != "open" or raw["merged"] is not False or type(raw["draft"]) is not bool:
            return None
        return {**review._pr_binding(raw, number, eligible=False),
                "state": "draft" if raw["draft"] else "ready"}
    except (review.DistributedReviewError, KeyError, TypeError, AttributeError) as error:
        raise LifecycleError("Cannot verify the import candidate.") from error
