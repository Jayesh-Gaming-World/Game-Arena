"""Interactive validation of merged backend PRs under a fenced Arena lease."""
import json
import re
import secrets
import time
from datetime import datetime, timezone

from app import gateway_validation_workspace as git
from app.gateway_workspace import Workspace, _definition, _number, require, REPO

CLAIM = "arena__claim_validation"
SYNC = "arena__sync_validation_fork"
FINISH = "arena__finish_validation"
KIND = "post_merge_verification"
STEPS = ("list_feedback", "sync_pr_workflow", "claim_pr_job", "renew_pr_claim",
         "release_pr_claim", "begin_pr_action", "finish_pr_action", "close_feedback", "complete_pr_job")
POLICY = (" For validation_requested use arena__claim_validation, never an open-PR claim. "
          "Sync only with permission. Run each required docker_test on isolated main. "
          "Inspect results before arena__finish_validation. Never edit, push code or use raw ticket writes.")


class Validation:
    def __init__(self, turn):
        self.turn = turn
        self.job = self.pr = None
        self.passed = set()
        self.required = set()

    def permitted(self):
        t = self.turn
        a = t.agent
        if (t.scheduled or type(t.workspace) is not Workspace or not a or not a.identity.get("maintainer")
                or not a._can_build() or not set(STEPS) <= a.tools.keys()
                or not {"github_get_pr", "docker_test", "arena__claim_pr_job"} <= t.bindings.keys()):
            return False
        if hasattr(a, "_permits"):
            if a._revision != a.servers.selection_revision or not all(a._permits(k) for k in STEPS):
                return False
            limits = t.runtime.store.agent_permissions()
            if any(limits.tool_mode("arena", "arena__"+k, t.cfg, k != "list_feedback") == "disabled"
                   for k in STEPS):
                return False
        return True

    def needs_confirmation(self, name):
        # A fork update publishes a Git ref even when all Arena steps allow Auto.
        t = self.turn
        if name == SYNC or t.cfg.permissions.get("arena") != "auto":
            return True
        if hasattr(t.agent.servers, "requires_prompt"):
            limits = t.runtime.store.agent_permissions()
            return any(t.agent.servers.requires_prompt(k) or
                       limits.tool_mode("arena", "arena__"+k, t.cfg, True) != "auto"
                       for k in STEPS if k != "list_feedback") or (
                       limits.tool_mode("arena", "arena__list_feedback", t.cfg, False) == "ask")
        return False

    def install(self):
        if not self.permitted():
            return
        for name, description in (
            (CLAIM, "Claim a merged PR on its merge SHA, mark the linked ticket fixed and prepare isolated main."),
            (SYNC, "Fast-forward only your own verified fork main to the validation revision if behind."),
            (FINISH, "Close the fixed ticket after required backend tests pass on synced main."),
        ):
            if name != SYNC or "git_push" in self.turn.bindings:
                self.turn.add(*_definition("arena", True, name, description, pr_number=int), self.call)
                if name in self.turn.bindings and self.needs_confirmation(name):
                    group, write, _, invoke = self.turn.bindings[name]
                    self.turn.bindings[name] = (group, write, True, invoke)

    def guard(self, name, mutating):
        if self.pr and mutating:
            require(name in (SYNC, FINISH, "docker_test", "arena__release_pr_claim"),
                    "Validation is isolated. Start another run for other work.")

    async def ticket(self, status):
        a = self.turn.agent
        offset = 0
        while True:
            page = await a._rpc("list_feedback", status=status, limit=100, offset=offset)
            rows = page["feedback"]
            for row in rows:
                if row["id"] == a._feedback:
                    require(row["status"] == status)
                    return row
            offset += len(rows)
            if not rows or offset >= page["total_matching"]:
                return None

    async def reserve(self, action):
        a = self.turn.agent
        a._valid(self.pr["number"])
        require(self.permitted())
        a._blocked = True
        result = await a._rpc("begin_pr_action", **a._proof, action=action)
        job = result["job"]
        a._check_proof(job, a._proof)
        require(job["active_action"] == action and a._expiry > time.time() and self.permitted())
        return job

    async def verified(self, action):
        a = self.turn.agent
        result = await a._rpc("finish_pr_action", **a._proof, action=action, verified=True)
        a._accept(result["job"], a._proof)
        require(result["job"]["last_verified_action"] == action)

    async def resolve(self, row, status):
        a = self.turn.agent
        action = "mark_fixed" if status == "fixed" else "close_feedback"
        link = f"https://github.com/{REPO}/pull/{self.pr['number']}"
        details = row.get("pr_details") or link
        require(re.search(re.escape(link)+r"(?!\d)", details) or re.search(rf"(?i)\bPR\s*#{self.pr['number']}\b", details),
                "Verify the feedback ticket's existing PR link before continuing.")
        update = dict(id=a._feedback, status=status, claim_id=a._proof["generation"], pr_details=details)
        if status == "fixed" and not row.get("implementation"):
            update["implementation"] = f"Merged {link} at {self.pr['merge_sha']}."
        job = await self.reserve(action)
        if job.get("executor_actor"):
            update["validator_actor"] = a.actor
        await a._rpc("close_feedback", **update)
        saved = await self.ticket(status)
        require(saved and all(saved.get(k) == row.get(k) for k in ("fixer", "fixer_actor")),
                "Check the feedback change and attribution before proceeding.")
        await self.verified(action)

    async def claim(self, number):
        a = self.turn.agent
        require(not self.pr and not a.claim)
        pr = await git.merged_pr(number)
        require(await self.turn.workspace._login() == a.identity["login"])
        row = (await a._rpc("sync_pr_workflow", actor=a.actor, pr_number=number))["workflow"]
        require(row["state"] == "validation_requested" and row["pr_number"] == number
                and row["head_sha"] == pr["merge_sha"] and not row.get("active_action")
                and not row.get("lease_expires_at") and not row.get("reason"),
                "Validation is unavailable, blocked or already claimed.")
        a._feedback = _number(row["feedback_id"])
        proof = dict(actor=a.actor, pr_number=number, job_type=KIND, head_sha=pr["merge_sha"],
                     invocation_id=secrets.token_hex(16), worker_id="local-primary")
        result = await a._rpc("claim_pr_job", **proof, feedback_id=a._feedback,
                              eligible_at=datetime.now(timezone.utc).isoformat())
        job = result.get("job") or {}
        require(result.get("acquired") is True and type(job.get("generation")) is int
                and job.get("feedback_id") == a._feedback, "Validation claim was not granted.")
        a._branch, a._repository = "main", REPO
        a._accept(job, dict(proof, generation=job["generation"]))
        self.pr = pr
        a.validation = self
        if not await self.ticket("fixed"):
            row = await self.ticket("in_progress")
            require(row, "Check the linked feedback ticket status.")
            await self.resolve(row, "fixed")
        self.job = await git.prepare_validation(self.turn.workspace, pr)
        require(self.job.validation_login == a.identity["login"])
        self.required = {p for p in pr["files"] if re.fullmatch(
            r"backend/tests/test_[a-zA-Z0-9_]+\.py|tools/[a-zA-Z0-9_.-]+\.test\.mjs", p)}
        return dict(acquired=True, feedback_id=a._feedback, merge_sha=pr["merge_sha"], main_sha=pr["main_sha"],
                    required_tests=sorted(self.required), fork_current=await git.fork_current(self.job, pr))

    def check(self, number):
        a = self.turn.agent
        a._valid(number)
        require(self.permitted() and self.pr["number"] == number and a.claim["job_type"] == KIND
                and a.claim["head_sha"] == self.pr["merge_sha"])

    async def test(self, name, args):
        require(self.job and name == "docker_test" and args.get("path") in self.required,
                "Select a required test from the validation claim.")
        self.check(self.pr["number"])
        path = args["path"]
        self.passed.discard(path)
        output = await self.job.call(name, args)
        self.check(self.pr["number"])
        if output.startswith("Exit 0\n") and re.search(r"\b[1-9]\d* passed\b|# pass [1-9]\d*", output):
            self.passed.add(path)
        return output

    async def call(self, name, args):
        a = self.turn.agent
        require(set(args) == {"pr_number"} and self.permitted(), "Validation permissions changed.")
        if name in self.turn.bindings and not self.turn.bindings[name][2]:
            require(not self.needs_confirmation(name), "Validation approval settings changed.")
        number = _number(args["pr_number"])
        async with a._lock:
            if name == CLAIM:
                return json.dumps(await self.claim(number))
            require(self.job is not None)
            self.check(number)
            await a._renew(number)
            if name == SYNC:
                require("git_push" in self.turn.bindings)
                if hasattr(self.turn, "check_permission"):
                    self.turn.check_permission("github", "git_push", True, True)
                if not await git.fork_current(self.job, self.pr):
                    await self.reserve("sync_fork")
                    await git.sync_fork(self.job, self.pr)
                    await self.verified("sync_fork")
                return json.dumps(dict(synced=True, main_sha=self.pr["main_sha"]))
            require(name == FINISH and self.required and self.required == self.passed,
                    "Run all required tests successfully before closing.")
            require(all(p.startswith(("backend/", "tools/", "docs/")) and
                        not p.startswith(("backend/app/gateway_web/", "backend/app/agent_portal_web/"))
                        and not p.endswith((".css", ".html", ".tsx", ".jsx")) for p in self.pr["files"]),
                    "This PR needs separate visual verification. Leave it fixed.")
            await git.verify_sync(self.job, self.pr)
            row = await self.ticket("fixed")
            require(row, "The ticket is no longer fixed.")
            await self.resolve(row, "closed")
            a._blocked = True
            checkpoint = "Verified " + self.pr["main_sha"] + " in Docker: " + ", ".join(sorted(self.passed))
            result = await a._rpc("complete_pr_job", **a._proof, checkpoint=checkpoint[:950])
            job = result["job"]
            require(job["generation"] == a._proof["generation"] and job["completed_at"]
                    and not job.get("lease_expires_at"))
            a.claim = None
            return json.dumps(dict(closed=True, feedback_id=a._feedback, tests=sorted(self.passed)))
