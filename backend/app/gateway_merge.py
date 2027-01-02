"""Interactive GitHub App merges. A dry run cannot reserve or dispatch."""
from datetime import datetime, timezone
import json
import re
import time

from fastapi import HTTPException

from app import gateway_merge_git as git
from app.gateway_merge_claim import MergeClaimError, merge_claim, _policy

CHECK = "github_check_merge_pr"
MERGE = "github_merge_pr"
POLICY = "get_agent_management_policy"
QUEUE = "list_pr_workflow"
# docs/agents/maintainer/ci.md, dedicated App drivers
DRIVERS = {"vsundramurthy": {"chatgpt", "claude", "grok-bot"}, "jayeshvenkat": {"grok-bot"}}
STEPS = {
    "shadow_only": ("claim_pr_job", "begin_pr_action", "finish_pr_action", "complete_pr_job"),
    "distributed_enforced": ("reserve_distributed_merge", "renew_distributed_merge", "reconcile_distributed_merge"),
}


def require(ok, message):
    if not ok:
        raise HTTPException(403, message)


class AppMerge:
    def __init__(self, turn):
        self.turn = turn

    def enabled(self, name):
        t = self.turn
        a = t.agent
        if t.scheduled or not a or name not in a.tools or not a.identity.get("registered"):
            return False
        if not (a.identity.get("write_access") and a.identity.get("maintainer")):
            return False
        if hasattr(a, "_permits") and not a._permits(name):
            return False
        if hasattr(t, "limits"):
            limits = t.runtime.store.agent_permissions()
            key = "arena__" + name
            if any(table.get(key) == "ask" for table in (limits.tools, t.cfg.tool_modes)):
                return False
            return limits.tool_mode("arena", key, t.cfg, name not in (POLICY, QUEUE)) != "disabled"
        return t.cfg.permissions.get("arena") in ("ask", "auto")

    async def rpc(self, name, args):
        require(self.enabled(name), f"Enable Arena {name} for this agent.")
        data = await self.turn.agent._rpc(name, **args)
        if name == POLICY:
            row = data["agent"]
            require(row["repo_access"] is True and "merge" in row["effective_roles"],
                    "Live repository access and Merge role required.")
        return data

    async def call(self, name, args):
        try:
            return await self._run(name, args)
        except MergeClaimError as exc:
            raise HTTPException(409, str(exc)) from None
        except HTTPException as exc:
            if name != CHECK:
                raise
            return json.dumps({"dry_run": True, "merged": False, "blockers": [exc.detail]})
        except (KeyError, TypeError, ValueError):
            raise HTTPException(409, "Incomplete App merge evidence. Refresh the workflow and check GitHub.") from None

    async def _run(self, name, args):
        if (name not in (MERGE, CHECK) or set(args) != {"number", "head_sha"}
                or type(args["number"]) is not int or args["number"] < 1
                or not isinstance(args["head_sha"], str) or not re.fullmatch("[a-f0-9]{40}", args["head_sha"])):
            raise HTTPException(422, "Supply the PR number and exact 40-character head_sha.")
        number, head = args["number"], args["head_sha"]
        t = self.turn
        actor = t.cfg.actor
        a = t.agent
        require(a and actor == a.actor and not t.scheduled, "Interactive registered agent required.")
        login = a.identity["login"].casefold()
        mode, _ = await _policy(self.rpc, dict(actor=actor, environment="local"), login)
        jobs = (await self.rpc(QUEUE, dict(actor=actor, stage="merge", limit=200)))["jobs"]
        job = next((j for j in jobs if j["pr_number"] == number), None)
        require(job and job["state"] == "merge_requested" and job["head_sha"] == head
                and job["repository"] == "Jayesh-Gaming-World/Game-Arena",
                "No pending merge for this exact commit. Check review and workflow state.")
        if job.get("next_check_at"):
            require(datetime.fromisoformat(job["next_check_at"].replace("Z", "+00:00")) <= datetime.now(timezone.utc),
                    "Merge retry is due at " + job["next_check_at"])
        fixer, fid = job["fixer_actor"], job["feedback_id"]
        require(fixer and job["owner_actor"] and type(fid) is int and fid > 0, "Feedback ownership is missing.")
        blockers = []
        if actor not in DRIVERS.get(login, ()):
            blockers.append("This actor is outside the documented GitHub App driver list.")
        for step in STEPS[mode]:
            if not self.enabled(step):
                blockers.append("Arena permission unavailable for " + step)
        if name == MERGE:
            require(not blockers, " ".join(blockers))
        try:
            info = await git.preflight(number, head, actor, fixer)
            require((info["login"].casefold(), info["owner_login"].casefold(), info["owner_actor"], info["feedback_id"])
                    == (login, job["owner_login"].casefold(), job["owner_actor"], fid),
                    "GitHub login, PR owner or feedback differs from Arena.")
        except HTTPException as exc:
            if name == MERGE:
                raise
            blockers.append(str(exc.detail))
        if name == CHECK:
            return json.dumps(dict(dry_run=True, number=number, head_sha=head, merged=False, blockers=blockers,
                                   reservation_checked=False, app_gates_pending=True))

        started = time.monotonic()

        async def check_dispatch():
            require(await _policy(self.rpc, dict(actor=actor, environment="local"), login) == (mode, login),
                    "Review policy changed while verifying the merge.")
            require(all(self.enabled(step) for step in STEPS[mode]), "Merge permissions changed.")
            # Leave time for read-back within the five-minute lease.
            require(time.monotonic() - started < 90, "Verification took too long. Reconcile the reservation.")
            if hasattr(t, "check_profile"):
                t.check_profile()
                t.check_permission("github", MERGE, True, True)

        async with merge_claim(self.rpc, actor, number, head, fid, login=login) as claim:
            result = await git.dispatch(number, head, actor, fixer, expected_login=login,
                                        generation=claim["generation"], before_dispatch=check_dispatch,
                                        expected_owner_login=job["owner_login"],
                                        expected_feedback_id=fid, expected_owner_actor=job["owner_actor"])
            require(result["merged"] is True and result["head_sha"] == head, "Merge not verified. Reconcile before retrying.")
        return json.dumps(result)
