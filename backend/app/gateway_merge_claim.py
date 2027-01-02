"""Keep MCP merge proofs inside the local gateway, across one conditional GitHub write."""
from contextlib import asynccontextmanager
from datetime import datetime, timezone
import re
import secrets


class MergeClaimError(RuntimeError):
    """A merge lease or its verified handoff could not be established."""


def _require(ok):
    if not ok:
        raise MergeClaimError("Merge authorization or reservation changed. Reconcile before retrying.")


def _match(row, **fields):
    _require(isinstance(row, dict) and all(
        key in row and type(row[key]) is type(value) and row[key] == value
        for key, value in fields.items()))


def _generation(row):
    value = row.get("generation")
    _require(type(value) is int and value > 0)
    return value


def _live(row):
    try:
        expiry = datetime.fromisoformat(row["lease_expires_at"].replace("Z", "+00:00"))
        _require(expiry > datetime.now(timezone.utc))
    except (KeyError, AttributeError, TypeError, ValueError, OverflowError):
        raise MergeClaimError("Cannot verify merge lease expiry.") from None


async def _policy(call, local, login):
    policy = await call("get_agent_management_policy", local)
    _require(isinstance(policy, dict))
    agent, ci = policy.get("agent"), policy.get("ci")
    _match(agent, **local, enabled=True, approved=True, maintainer=True)
    roles = agent.get("effective_roles")
    _require(isinstance(roles, list) and "ci" in roles
             and agent.get("availability") in ("available", "busy")
             and isinstance(agent.get("login"), str) and agent["login"]
             and (login is None or agent["login"].casefold() == login.casefold()))
    _match(ci, paused=False)
    mode = ci.get("review_policy")
    _require(mode in ("shadow_only", "distributed_enforced"))
    return mode, agent["login"].casefold()


@asynccontextmanager
async def merge_claim(call, actor, number, head, feedback_id, *, login=None):
    """Exit normally only after independent GitHub read-back confirms the exact merge.

    The server checks current approvals, CI, main and PR eligibility on both
    claim and reservation. Never release a shadow action on an uncertain write.
    """
    _require(type(number) is int and number > 0 and type(feedback_id) is int and feedback_id > 0
             and isinstance(head, str) and re.fullmatch("[0-9a-f]{40}", head))
    local = dict(actor=actor, environment="local")
    mode, owner = await _policy(call, local, login)
    target = dict(pr_number=number, head_sha=head, feedback_id=feedback_id)
    invocation = secrets.token_hex(24)
    if mode == "distributed_enforced":
        async with _distributed(call, local, owner, target, invocation) as generation:
            yield dict(**target, generation=generation, mode=mode)
        return

    proof = dict(actor=actor, job_type="pr_merge", worker_id="local-primary",
                 invocation_id=invocation, pr_number=number, head_sha=head)
    result = await call("claim_pr_job", dict(**proof, feedback_id=feedback_id,
                                             eligible_at=datetime.now(timezone.utc).isoformat()))
    _match(result, acquired=True, reason="acquired")
    job = result.get("job")
    expected = dict(**target, job_type="pr_merge", actor=actor, owner_login=owner,
                    repository="Jayesh-Gaming-World/Game-Arena")
    _match(job, **expected, worker_id=proof["worker_id"], invocation_id=invocation,
           active_action=None, last_verified_action=None, completed_at=None)
    _live(job)
    generation = _generation(job)
    proof["generation"] = expected["generation"] = generation
    active = dict(**expected, worker_id=proof["worker_id"], invocation_id=invocation, completed_at=None)
    _require(await _policy(call, local, owner) == (mode, owner))
    action = dict(**proof, action="merge")
    begun = await call("begin_pr_action", action)
    _require(isinstance(begun, dict))
    locked = begun.get("job")
    _match(locked, **active, active_action="merge", action_started_generation=generation,
           last_verified_action=None)
    _live(locked)
    yield dict(**target, generation=generation, mode=mode)
    finished = await call("finish_pr_action", dict(**action, verified=True))
    _require(isinstance(finished, dict))
    _match(finished.get("job"), **active, active_action=None, last_verified_action="merge")
    completed = await call("complete_pr_job", proof)
    _require(isinstance(completed, dict))
    job = completed.get("job")
    _match(job, **expected, worker_id=None, invocation_id=None, active_action=None,
           last_verified_action="merge")
    _require(job.get("completed_at"))


@asynccontextmanager
async def _distributed(call, local, owner, target, invocation):
    mode = "distributed_enforced"
    proof = dict(**local, pr_number=target["pr_number"], invocation_id=invocation)
    expected = dict(**target, ci_login=owner, ci_actor=local["actor"], ci_environment="local",
                    route="distributed")
    for tool in ("reserve_distributed_merge", "renew_distributed_merge"):
        result = await call(tool, dict(**proof, head_sha=target["head_sha"]))
        _match(result, mode=mode, acquired=True)
        _require(result.get("reason") == ("renewed" if "generation" in proof else None))
        reservation, review = result.get("reservation"), result.get("review")
        _match(review, **target, policy_mode=mode, state="verdict_submitted", verdict="approved")
        _match(reservation, **expected, state="reserved")
        _match(reservation, review_generation=_generation(review))
        _live(reservation)
        proof["generation"] = expected["generation"] = _generation(reservation)
        expected["review_generation"] = review["generation"]
    # The distributed endpoint observes GitHub itself, even on uncertain writes.
    try:
        yield proof["generation"]
    finally:
        result = await call("reconcile_distributed_merge", proof)
    _require(isinstance(result, dict))
    _match(result.get("reservation"), **expected, state="merged")
