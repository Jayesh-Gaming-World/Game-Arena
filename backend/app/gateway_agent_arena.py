"""Run-scoped Game Arena tools. The local broker alone holds MCP lease proofs."""
from __future__ import annotations

import asyncio
from contextlib import suppress
from datetime import datetime, timezone
import json
import re
import secrets
import time

from fastapi import HTTPException

from app.gateway_inference import ToolDefinition
from app.gateway_tools import ToolServers, _READS

_JOBS = {"draft_requested": "draft_build", "change_requested": "address_ci_failures"}
_ACTIONS = {"convert_to_draft", "mark_ready"}
_LEASE = {"claim_pr_job", "renew_pr_claim", "release_pr_claim", "complete_pr_job"}
_PRE_PR = {"start_pre_pr_work", "renew_pre_pr_work"}
_PRE_PR_INTERVAL = 60
_DESCRIPTIONS = {
    "claim_pr_job": "Claim one eligible Draft or Change Requested PR on your own writable fork.",
    "release_pr_claim": "Release your current claim without completing work.",
    "convert_to_draft": "Convert the claimed Ready PR to Draft before changing it.",
    "mark_ready": "After testing, mark the claimed Draft ready and request independent review.",
    "complete_pr_job": "Complete a verified mark-ready handoff if its final bookkeeping failed.",
}
_PR = {"type": "object", "properties": {"pr_number": {"type": "integer", "minimum": 1}},
       "required": ["pr_number"], "additionalProperties": False}


HEAD_VERIFY_SECONDS = 15.0
HEAD_POLL_SECONDS = 1.0


def _require(condition, detail="Game Arena authorization or claim changed. Refresh before continuing."):
    if not condition:
        raise HTTPException(409, detail)


def _expires(job):
    try:
        return datetime.fromisoformat(job["lease_expires_at"]).timestamp()
    except (KeyError, TypeError, ValueError, OverflowError):
        return 0


class ArenaAgent:
    def __init__(self, servers: ToolServers, actor: str, workspace_identity: dict, *,
                 live_pr=None, pr_action=None):
        self.servers, self.actor, self.workspace = servers, actor, workspace_identity
        self.live_pr, self.pr_action = live_pr, pr_action
        self.identity = {}
        self.tools = {}
        self.claim = self._task = self._row = None
        self._pre_task = self._pre_proof = None
        self._pre_expiry = 0
        self._lock = asyncio.Lock()
        self._closed = False

    async def _rpc(self, name, **arguments):
        _require(not self._closed and self.servers.rows.get("arena") is self._row
                 and self._row["expires"] > time.time() and name in self.tools)
        try:
            result = await self._session.rpc("tools/call", name=name, arguments=arguments)
        except HTTPException:
            self.servers.offline.add("arena")
            raise
        _require(self.servers.rows.get("arena") is self._row)
        value = result.get("structuredContent")
        _require(not result.get("isError") and isinstance(value, dict),
                 f"Game Arena rejected {name}. Check account permissions and current workflow state.")
        return value

    async def connect(self, register=False):
        _require(not self._closed and not self._task)
        if not self._row:
            self._row, self._session, tools = await self.servers.session("arena")
            self.tools = {t["name"]: t for t in tools if isinstance(t, dict) and isinstance(t.get("name"), str)}
        who = await self._rpc("who_am_i")
        _require(not self.identity or self.identity["login"] == who.get("github_user"))
        login = who.get("github_user")
        _require(isinstance(login, str) and login and "feedback:read" in who.get("scopes", []))
        write = bool(self._row.get("write") and who.get("role") == "writer"
                     and "feedback:write" in who["scopes"])
        self.identity = {"login": login, "maintainer": who.get("maintainer_authorized") is True,
                         "roles": [], "registered": False, "write_access": write}
        if register:
            _require(write and login.casefold() == (self.workspace.get("login") or "").casefold(),
                     "Sign in for Game Arena write access with your workspace GitHub account.")
            _require(isinstance(self.actor, str) and len(self.actor) <= 32
                     and re.fullmatch("[a-z0-9]+(?:-[a-z0-9]+)*", self.actor),
                     "Confirm a lowercase actor name of up to 32 characters.")
            await self._presence("register_agent")
            self._task = asyncio.create_task(self._heartbeat())
        return dict(self.identity)

    async def _presence(self, name, availability="busy"):
        checks = {key: self.workspace.get(key) is True
                  for key in ("repo_access", "workspace_write", "docker_access")}
        agent = (await self._rpc(name, actor=self.actor, environment="local",
                                 availability=availability, **checks)).get("agent") or {}
        _require(agent.get("actor") == self.actor and agent.get("environment") == "local"
                 and (agent.get("login") or "").casefold() == self.identity["login"].casefold()
                 and agent.get("enabled") is True and agent.get("approved") is True,
                 "This Game Arena agent must be enabled and approved.")
        self.identity.update(registered=True, roles=list(agent.get("effective_capabilities", [])))

    def _can_build(self):
        return (self.identity.get("registered") and self.workspace.get("docker_access") is True
                and self.workspace.get("repo_access") is True and self.workspace.get("workspace_write") is True
                and {"build", "test"} <= set(self.identity["roles"]) and self.live_pr
                and _LEASE <= self.tools.keys())

    def definitions(self):
        if self._closed:
            return []
        definitions = []
        for name, tool in self.tools.items():
            hints = tool.get("annotations") or {}
            read = (name in _READS and hints.get("readOnlyHint") is True and not hints.get("destructiveHint"))
            if not read and not (self.identity.get("registered") and name in ("list_pr_workflow", "sync_pr_workflow")):
                continue
            schema = tool.get("inputSchema")
            if not isinstance(schema, dict):
                continue
            schema = {**schema, "properties": {k: v for k, v in schema.get("properties", {}).items() if k != "actor"},
                      "required": [k for k in schema.get("required", []) if k != "actor"]}
            definitions.append(("arena", not read, ToolDefinition(type="function", function={
                "name": "arena__"+name, "description": str(tool.get("description", ""))[:1200],
                "parameters": schema})))
        if self._can_build():
            if _PRE_PR <= self.tools.keys() and not self.claim and not self._pre_proof:
                definitions.append(("arena", True, ToolDefinition(type="function", function={
                    "name": "arena__start_pre_pr_work",
                    "description": "Start work only on a feedback ID explicitly assigned by the user. "
                                   "Requires interactive confirmation. Never select open or stalled work automatically.",
                    "parameters": {"type": "object", "properties": {"feedback_id": {"type": "integer", "minimum": 1}},
                                   "required": ["feedback_id"], "additionalProperties": False}})))
            for name, description in _DESCRIPTIONS.items():
                if name in _ACTIONS and not (self.pr_action and {"begin_pr_action", "finish_pr_action"} <= self.tools.keys()):
                    continue
                definitions.append(("arena", True, ToolDefinition(type="function", function={
                    "name": "arena__"+name, "description": description, "parameters": _PR})))
        return definitions

    async def call(self, name, args, *, confirmed=False):
        read = False
        async with self._lock:
            permitted = {t.function.name: not mutating for _, mutating, t in self.definitions()}
            _require(isinstance(args, dict) and name in permitted,
                     "This Game Arena tool is not enabled.")
            tool = name.removeprefix("arena__")
            if tool == "start_pre_pr_work":
                fid = args.get("feedback_id")
                _require(confirmed is True and set(args) == {"feedback_id"} and type(fid) is int and 0 < fid < 2**31)
                await self._presence("agent_heartbeat")
                _require(self._can_build())
                proof = dict(feedback_id=fid, actor=self.actor, invocation_id=secrets.token_hex(16))
                await self._pre_request(proof, start=True)
                self._pre_task = asyncio.create_task(self._pre_heartbeat())
                value = {"feedback_id": fid, "heartbeat_seconds": _PRE_PR_INTERVAL}
            elif tool in _DESCRIPTIONS:
                number = args.get("pr_number")
                _require(set(args) == {"pr_number"} and type(number) is int and number > 0)
                if tool == "claim_pr_job":
                    await self._acquire(number)
                    value = {"acquired": True, **self.claim}
                elif tool in _ACTIONS:
                    value = await self._action(number, tool)
                else:
                    value = await self._end(number, tool)
            else:
                _require("actor" not in args)
                if "actor" in self.tools[tool]["inputSchema"].get("properties", {}):
                    args = {**args, "actor": self.actor}
                read = permitted[name]
                if not read:
                    value = await self._rpc(tool, **args)
        if read:
            # Keep independent network waits out of the claim/heartbeat lock.
            value = await self._rpc(tool, **args)
            _require(not self._closed and name in {t.function.name for _, m, t in self.definitions() if not m})
        text = json.dumps(value, ensure_ascii=False)[:16000]
        for key in ("token", "refresh"):
            if self._row.get(key):
                text = text.replace(self._row[key], "[redacted]")
        return text

    async def _pre_request(self, proof, *, start=False):
        # Only the local broker holds the invocation proof. A renewal can never start work.
        if start:
            result = await self._rpc("start_pre_pr_work", confirmed=True, **proof)
        else:
            _require(self._can_build() and self._pre_expiry > time.time())
            result = await self._rpc("renew_pre_pr_work", **proof)
        work = result.get("work") or {}
        generation = work.get("generation")
        _require(work.get("feedback_id") == proof["feedback_id"] and work.get("actor") == self.actor
                 and type(generation) is int and generation > 0 and (start or generation == proof["generation"])
                 and _expires(work) > time.time())
        self._pre_proof = {**proof, "generation": generation}
        self._pre_expiry = _expires(work)

    async def _pre_heartbeat(self):
        try:
            while True:
                await asyncio.sleep(_PRE_PR_INTERVAL)
                async with self._lock:
                    await self._pre_request(self._pre_proof)
        except HTTPException:
            # A lost lease must not silently turn into an untracked run.
            self._pre_expiry = 0

    def check_pre_work(self, feedback_id=None):
        if self._pre_proof:
            _require(self._pre_expiry > time.time() and self._can_build()
                     and (feedback_id is None or self._pre_proof["feedback_id"] == feedback_id),
                     "Pre-PR work expired or belongs to another feedback item. Stop and verify the assignment.")

    async def _stop_pre_work(self):
        if self._pre_task:
            self._pre_task.cancel()
            with suppress(asyncio.CancelledError):
                await self._pre_task
            self._pre_task = self._pre_proof = None

    async def draft_opened(self, binding):
        async with self._lock:
            if self._pre_proof:
                number = binding.get("number")
                _require(binding.get("feedback_id") == self._pre_proof["feedback_id"] and type(number) is int)
                await self._stop_pre_work()
                await self._rpc("sync_pr_workflow", actor=self.actor, pr_number=number)

    async def _live(self, number):
        pr = await self.live_pr(number)
        _require(pr.get("number") == number and pr.get("state") == "open" and pr.get("base") == "main"
                 and (pr.get("owner") or "").casefold() == self.identity["login"].casefold()
                 and re.fullmatch("[0-9a-f]{40}", pr.get("head_sha") or "")
                 and pr.get("branch") and pr["branch"].casefold() not in ("main", "master")
                 and (pr.get("repository") or "").casefold() == self.identity["login"].casefold()+"/game-arena"
                 and type(pr.get("draft")) is bool,
                 "A live open PR from the signed-in account targeting main is required.")
        return pr

    def _valid(self, number):
        _require(type(number) is int and self._can_build() and self.claim and self.claim["pr_number"] == number
                 and (self.claim["job_type"] != "address_ci_failures" or "fix" in self.identity["roles"])
                 and self._expiry > time.time() and not self._blocked,
                 "An active, unexpired claim without pending actions is required.")

    def _check_proof(self, job, proof):
        _require(job and _expires(job) > time.time()
                 and all(job.get(k) == v for k, v in proof.items() if k != "actor")
                 and (job.get("executor_actor") or job.get("actor")) == self.actor
                 and (job.get("executor_login") or job.get("owner_login") or "").casefold()
                 == self.identity["login"].casefold())

    def _accept(self, job, proof):
        self._check_proof(job, proof)
        _require(not job.get("active_action"))
        self._expiry = _expires(job)
        self._proof = proof
        self._blocked = False
        self.claim = {k: proof[k] for k in ("pr_number", "job_type", "head_sha")}
        self.claim.update(branch=self._branch, repository=self._repository, feedback_id=self._feedback)
        self._ready = job.get("last_verified_action") == "mark_ready"

    async def _pushed_head(self, number, expected_head):
        """Poll only the old PR head. Never replay Git or advance an unverified claim."""
        old = self.claim["head_sha"]
        _require(expected_head != old and re.fullmatch(r"[0-9a-f]{40}", expected_head or ""),
                 "A new commit is required before advancing the claim.")
        while True:
            self._valid(number)
            pr = await self._live(number)
            self._valid(number)
            _require(pr["draft"] and (pr["branch"], pr["repository"]) == (self._branch, self._repository),
                     "Push sent. The draft or source branch changed. Verify GitHub before continuing.")
            if pr["head_sha"] == expected_head:
                return pr
            _require(pr["head_sha"] == old,
                     "Push sent. GitHub reports another commit. Inspect the PR before continuing.")
            await asyncio.sleep(HEAD_POLL_SECONDS)

    async def _acquire(self, number, *, advance=False, expected_head=None):
        _require(self.claim is None or advance, "Finish or release the current claim first.")
        await self._presence("agent_heartbeat")
        _require(self._can_build())
        if advance:
            try:
                pr = await asyncio.wait_for(self._pushed_head(number, expected_head), HEAD_VERIFY_SECONDS)
            except asyncio.TimeoutError:
                raise HTTPException(504, "Push sent. GitHub did not confirm the PR head within 15 seconds. "
                                         "Check the PR and fork before continuing. Do not push again.") from None
            kind = self.claim["job_type"]
            invocation = self._proof["invocation_id"]
            previous = self._proof["generation"]
            self._blocked = True
        else:
            pr = await self._live(number)
            row = (await self._rpc("sync_pr_workflow", actor=self.actor, pr_number=number)).get("workflow") or {}
            kind = _JOBS.get(row.get("state"))
            _require(kind and row.get("pr_number") == number and row.get("head_sha") == pr["head_sha"]
                     and not row.get("lease_expires_at") and row.get("feedback_id")
                     and (pr["draft"] if kind == "draft_build" else "fix" in self.identity["roles"]),
                     "No eligible Draft or Change Requested job on this head.")
            self.check_pre_work(row["feedback_id"])
            self._branch, self._repository = pr["branch"], pr["repository"]
            self._feedback = row["feedback_id"]
            invocation, previous = secrets.token_hex(16), 0
        proof = dict(actor=self.actor, pr_number=number, job_type=kind, head_sha=pr["head_sha"],
                     invocation_id=invocation, worker_id="local-primary")
        result = await self._rpc("claim_pr_job", **proof, feedback_id=self._feedback,
                                 eligible_at=datetime.now(timezone.utc).isoformat())
        job = result.get("job") or {}
        _require(result.get("acquired") is True and type(job.get("generation")) is int
                 and job["generation"] > previous, "Game Arena did not grant a fresh claim.")
        self._accept(job, {**proof, "generation": job["generation"]})
        await self._stop_pre_work()

    async def _verify(self, number, draft):
        self._valid(number)
        pr = await self._live(number)
        _require(pr["head_sha"] == self.claim["head_sha"] and (draft is None or pr["draft"] == draft)
                 and (pr["branch"], pr["repository"]) == (self._branch, self._repository),
                 "The claimed branch, head or Draft status changed.")
        self._valid(number)

    async def _renew(self, number, draft=None):
        self._valid(number)
        await self._presence("agent_heartbeat")
        await self._verify(number, draft)
        self._blocked = True
        result = await self._rpc("renew_pr_claim", **self._proof)
        self._accept(result.get("job"), self._proof)

    async def check_claim(self, number):
        async with self._lock:
            await self._renew(number, True)
            return dict(self.claim)

    async def after_push(self, number, expected_head):
        async with self._lock:
            self._valid(number)
            await self._acquire(number, advance=True, expected_head=expected_head)
            return dict(self.claim)

    async def _action(self, number, action):
        await self._renew(number, action == "mark_ready")
        _require(action != "convert_to_draft" or self.claim["job_type"] == "address_ci_failures")
        self._blocked = True  # Never replay or release an uncertain external mutation.
        reserved = await self._rpc("begin_pr_action", **self._proof, action=action)
        self._check_proof(reserved.get("job"), self._proof)
        _require(reserved["job"].get("active_action") == action and self._expiry > time.time())
        await self.pr_action(number, action, self.claim["head_sha"])
        live = await self._live(number)
        _require(live["draft"] == (action == "convert_to_draft") and self._expiry > time.time()
                 and all(live[k] == self.claim[k] for k in ("head_sha", "branch", "repository")))
        result = await self._rpc("finish_pr_action", **self._proof, action=action, verified=True)
        self._accept(result.get("job"), self._proof)
        if action == "mark_ready":
            return await self._end(number, "complete_pr_job")
        return {"draft": True}

    async def _end(self, number, tool):
        complete = tool == "complete_pr_job"
        self._valid(number)
        _require(self._ready == complete, "Only a verified Ready action can be completed.")
        if complete:
            await self._verify(number, False)
        self._blocked = True
        result = await self._rpc(tool, **self._proof)
        job = result.get("job") or {}
        _require(job.get("generation") == self._proof["generation"] and not job.get("lease_expires_at")
                 and bool(job.get("completed_at")) == complete)
        self.claim = None
        return {"review_requested": True} if complete else {"released": True}

    async def _heartbeat(self):
        try:
            while True:
                await asyncio.sleep(110)
                async with self._lock:
                    if self.claim:
                        await self._renew(self.claim["pr_number"])
                    else:
                        await self._presence("agent_heartbeat")
        except HTTPException:
            self._blocked = True
            self.identity["registered"] = False

    async def close(self):
        async with self._lock:
            if self._closed:
                return
            await self._stop_pre_work()
            if self._task:
                self._task.cancel()
                with suppress(asyncio.CancelledError):
                    await self._task
            if self.claim and not self._blocked and not self._ready:
                with suppress(HTTPException):
                    await self._end(self.claim["pr_number"], "release_pr_claim")
            if self.identity.get("registered"):
                with suppress(HTTPException):
                    await self._presence("agent_heartbeat", "available")
            self._closed = True
