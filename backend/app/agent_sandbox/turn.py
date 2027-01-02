"""Bind workspace tools to the current turn, never to another job's checkout."""
import json
import re

from fastapi import HTTPException

from app.gateway_workspace import Workspace
from .jobs import checkout_job, workspace_status


class RecoveryTurn:
    recovery_pending = False
    job_number = None

    async def workspace_call(self, name, args):
        if name != "git_checkout_pr" or type(self.workspace) is not Workspace:
            return await self.workspace.call(name, args)
        if set(args) != {"number"} or not self.agent or not self.agent.claim:
            raise HTTPException(403, "This operation needs a verified Arena claim.")
        number = args["number"]
        head = self.agent.claim["head_sha"]

        async def verify():
            await self.agent.check_claim(number)
            if self.agent.claim["head_sha"] != head:
                raise HTTPException(409, "PR head changed.")
            if hasattr(self, "check_profile"):
                self.check_profile()
                self.check_permission("github", name, True, self.bindings[name][2])

        job, summary = await checkout_job(self.workspace, number, head, verify)
        for key in ("rules_cache", "machine_health"):
            if hasattr(self.workspace, key):
                setattr(job, key, getattr(self.workspace, key))
        self.workspace = job
        self.job_number = number
        self.agent.live_pr, self.agent.pr_action = job.live_pr, job.pr_action
        return summary

    def guard_workspace(self, name, number):
        claim = getattr(self.agent, "claim", None)
        if name == "git_branch" and (claim or self.job_number):
            raise HTTPException(409, "Finish the current job before creating a branch.")
        if claim and (number != claim["pr_number"] or
                      (type(self.workspace) is Workspace and self.job_number != number)):
            raise HTTPException(409, "Use git_checkout_pr for the claimed job before editing.")

    async def recovering_call(self, invoke, name, args, mutating):
        if name == "arena__claim_pr_job" and type(self.workspace) is Workspace:
            # Internal preflight only. Never expose disabled Git reads to the model.
            await workspace_status(self.workspace)
        try:
            output = await invoke(name, args)
        except HTTPException as exc:
            result = self.recovery.failure(name, args, exc, mutating=mutating)
        else:
            if name not in {"terminal_run", "docker_test", "docker_build"} or not re.match(
                    r"^Exit -?[1-9][0-9]*\n", output):
                return output, "done"
            result = self.recovery.command_failed(name, args, output)
        self.recovery_pending = True
        return result, "failed"

    def deferred(self, name, mutating):
        if self.recovery_pending and (mutating or name in {"terminal_run", "docker_test", "docker_build"}):
            return json.dumps(dict(ok=False, code="deferred", next_action="Not executed. Replan after the failed tool."))
