"""Opt-in release for the authenticated maintainer who owns a PR."""

from app import distributed_review as review, maintainer_ci
from app.distributed_review import DistributedReviewError


def _authority(connection, identity, args):
    # _ci_agent pins the OAuth principal to an active owner and checks presence.
    agent = review._ci_agent(connection, identity, args)
    if "merge" not in agent["effective_roles"]:
        raise DistributedReviewError("The same active maintainer needs both CI and Merge roles.")
    policy = review._policy(connection)
    if (policy["paused"] or policy["review_policy"] not in (review.MODE, review.ENFORCED_MODE)
            or (policy["review_policy"] == review.ENFORCED_MODE and not policy["review_policy_activated_at"])):
        raise DistributedReviewError("Release blocked by current CI policy.")
    return agent, policy


def _owned_pr(identity, args):
    raw = review._fetch_pr(args["pr_number"])
    binding = review._pr_binding(raw, args["pr_number"])
    login = identity.login.casefold()
    source = raw["head"]["repo"]["full_name"].casefold()
    if (binding["author_type"] != "User" or binding["author_github_user_id"] != identity.user_id
            or binding["author_login"] != login or binding["owner_login"] != login
            or binding["owner_actor"] != args["actor"] or binding["head_sha"] != args["head_sha"]
            or (source != review.REPOSITORY.casefold() and not source.startswith(login + "/"))):
        raise DistributedReviewError("Only the authenticated author and Lifecycle-Owner can release this head.")
    count = raw.get("changed_files")
    if type(count) is not int or count <= 0:
        raise DistributedReviewError("Unable to verify the changed file count.")
    return binding, raw["base"].get("sha"), count, raw["body"], source


def _protected(files, count):
    if len(files) != count:
        raise DistributedReviewError("Incomplete file list.")
    paths = set()
    for entry in files:
        if not isinstance(entry, dict) or not isinstance(entry.get("filename"), str) or not entry["filename"]:
            raise DistributedReviewError("Invalid PR file.")
        paths.add(entry["filename"])
        if entry.get("status") == "renamed" or "previous_filename" in entry:
            previous = entry.get("previous_filename")
            if not isinstance(previous, str) or not previous:
                raise DistributedReviewError("Invalid original PR path.")
            paths.add(previous)
    return any(review._is_rule_file(path) for path in paths)


def _check_reviews(connection, binding, reviews, now):
    number = binding["pr_number"]
    head = binding["head_sha"]
    current = review._read(connection, number)
    if review._active(current, now):
        raise DistributedReviewError("An independent review is already in progress.")
    if (current and current["head_sha"] == head and current["state"] == "verdict_submitted"
            and current["verdict"] == "changes_requested") or connection.execute("""
        SELECT 1 FROM pr_lifecycle_jobs WHERE pr_number=%s AND job_type='pr_review'
            AND head_sha=%s AND review_outcome='changes_requested'
    """, (number, head)).fetchone():
        raise DistributedReviewError("Resolve the requested changes before releasing this head.")

    latest = {}
    for entry in reviews:
        if not isinstance(entry, dict):
            raise DistributedReviewError("Invalid review data.")
        if entry.get("state") in ("COMMENTED", "PENDING"):
            continue
        user = entry.get("user")
        if (entry.get("state") not in ("APPROVED", "CHANGES_REQUESTED", "DISMISSED")
                or type(entry.get("id")) is not int or not isinstance(entry.get("submitted_at"), str)
                or not isinstance(user, dict) or type(user.get("id")) is not int
                or not isinstance(user.get("login"), str) or not isinstance(entry.get("commit_id"), str)):
            raise DistributedReviewError("Cannot verify a GitHub review.")
        if entry["commit_id"] != head:
            continue
        previous = latest.get(user["id"])
        if not previous or (entry["submitted_at"], entry["id"]) > (previous["submitted_at"], previous["id"]):
            latest[user["id"]] = entry
    if any(entry["state"] == "CHANGES_REQUESTED" for entry in latest.values()):
        raise DistributedReviewError("Outstanding GitHub change request on this head.")

    delegates = connection.execute("""
        SELECT delegate_login, delegate_github_user_id FROM pr_repair_provenance
        WHERE pr_number=%s AND verified AND cancelled_at IS NULL
    """, (number,)).fetchall()
    return [entry for entry in latest.values() if not any(
        entry["user"]["login"].casefold() == row["delegate_login"]
        or str(entry["user"]["id"]) == row["delegate_github_user_id"] for row in delegates
    )]


def _authorize_owner(connection, identity, args, binding):
    agent, policy = _authority(connection, identity, args)
    review._verify_pr_ownership(connection, binding)
    review._check_existing_lifecycle(connection, binding["pr_number"], review._now(connection))
    return agent, policy


def reserve(identity, args):
    """Validate public GitHub evidence outside the lock, then fence the exact release."""
    with review.get_connection() as connection:
        _authority(connection, identity, args)
    review._reserve_lookup(identity)
    snapshot = _owned_pr(identity, args)
    binding, base, count = snapshot[:3]
    with review.get_connection() as connection:
        agent, policy = _authorize_owner(connection, identity, args, binding)
    files = review._fetch_pr_files(binding["pr_number"])
    protected = _protected(files, count)
    ci_run_id = maintainer_ci.verify(binding, protected=protected)
    main_run_id = review._verified_main_green()
    reviews = review._fetch_pr_reviews(binding["pr_number"])
    if _owned_pr(identity, args) != snapshot or base != review._live_main_sha():
        raise DistributedReviewError("PR or main changed during release checks.")

    with review.get_connection() as connection:
        review._lock(connection)
        live, current = _authorize_owner(connection, identity, args, binding)
        if live["agent_id"] != agent["agent_id"] or current != policy:
            raise DistributedReviewError("Agent or CI policy changed during release checks.")
        now = review._now(connection)
        eligible = _check_reviews(connection, binding, reviews, now)
        touched = review._verified_protected_files(connection, binding, files=files, reviews=eligible)
        return review._store_reservation(connection, identity, live, args, {**binding, "ci_run_id": ci_run_id},
                                         main_run_id, touched, now, current, None)
