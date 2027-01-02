"""Native agent review. The repository App is the only verdict writer."""
import asyncio
from contextlib import suppress
from datetime import datetime, timezone
import json
import re
import secrets

from fastapi import HTTPException

from app.gateway_workspace import REPO, SHA, _number, _run, require

REVIEW_TOOLS = {"github_claim_review", "github_submit_review"}
# A conservative preflight only. The upstream workflow independently checks every dispatch.
DRIVERS = {"vsundramurthy": {"chatgpt", "claude", "grok-bot"}, "jayeshvenkat": {"grok-bot"}}
POLICY = "get_agent_management_policy"
STEPS = {POLICY, "sync_pr_workflow", "claim_pr_job", "renew_pr_claim", "release_pr_claim", "complete_pr_job"}


async def review_result(group, mutating, invoke, name, args):
    try:
        return await invoke(name, args)
    except HTTPException as exc:
        # Keep permission checks, revocations and all side effects fail-closed.
        if mutating or group not in {"github", "files", "arena"}:
            raise
        if group == "arena":
            if not str(exc.detail).startswith("Game Arena rejected "):
                raise
            reason = "Arena rejected this read. Check the active actor, roles and tool access."
            if name == "arena__list_distributed_review_candidates":
                reason = "Candidate hints unavailable. Check local Review eligibility. Use native GitHub reads for advisory work."
        else:
            reason = str(exc.detail)
            if reason == "Workspace action denied.":
                reason = "Use a permitted repository-relative source path or a positive PR number."
        return json.dumps({"tool": name, "error": reason, "ok": False, "instructions":
                           "No evidence returned. Correct the input or report the gap. Never infer approval."})


class Review:
    def __init__(self, turn):
        self.turn = turn
        self.eligible = False
        self.proof = self.task = None
        self.lost = False

    def permitted(self, tool):
        a, t = self.turn.agent, self.turn
        if tool not in a.tools or (hasattr(a, "_permits") and not a._permits(tool)):
            return False
        if hasattr(t, "limits"):
            limits = t.runtime.store.agent_permissions()
            mode = limits.tool_mode("arena", "arena__"+tool, t.cfg, tool != POLICY)
            # Never silently bundle an explicit per-tool confirmation.
            if any(table.get("arena__"+tool) == "ask" for table in (limits.tools, t.cfg.tool_modes)):
                return False
            return mode != "disabled" and (mode != "ask" or (
                tool != POLICY and limits.group_mode("arena", t.cfg) == "ask"))
        return t.cfg.permissions.get("arena") in ("ask", "auto")

    async def status(self):
        self.eligible = False
        a, t = self.turn.agent, self.turn
        if not a or not a.identity.get("registered") or not a.identity.get("maintainer"):
            return "Advisory only. Registered maintainer required"
        if not self.permitted(POLICY):
            return "Advisory only. Enable agent management policy lookup"
        try:
            policy = await a._rpc(POLICY, actor=a.actor, environment="local")
            row = policy["agent"]
            login = a.identity["login"]
            if ((row["actor"], row["login"], row["environment"]) != (a.actor, login, "local")
                    or row["enabled"] is not True or row["approved"] is not True
                    or row["availability"] not in ("available", "busy")):
                return "Advisory only. Verify active agent registration"
            roles = row["effective_roles"]
            if not isinstance(roles, list):
                return "Advisory only. Invalid role data"
            self.roles = [r for r in roles if r in ("review", "merge", "ci", "build", "test", "fix")]
            if "review" not in roles or policy["ci"]["review_policy"] != "shadow_only":
                return "Advisory only. App reviews require Review role and shadow_only policy"
        except (KeyError, HTTPException, TypeError):
            return "Advisory only. Live policy unavailable"
        if a.actor not in DRIVERS.get(login.casefold(), ()):
            return "Review role active. Advisory only. This actor is outside the GitHub App driver list"
        if (t.scheduled or not all(self.permitted(k) for k in STEPS)
                or t.cfg.permissions.get("github") not in ("ask", "auto", "inherit")):
            return "Advisory only. Interactive GitHub and Arena review permissions required"
        if hasattr(t, "limits") and any(t.limits.tool_mode("github", k, t.cfg, True) == "disabled"
                                        for k in REVIEW_TOOLS):
            return "Advisory only. Enable both GitHub review actions"
        self.eligible = True
        return "Subject to independent exact-head claim, confirmation and App gates"

    async def verify(self, number, sha):
        t, a = self.turn, self.turn.agent
        if hasattr(t, "check_profile"):
            t.check_profile()
            for name in REVIEW_TOOLS:
                t.check_permission("github", name, True, True)
        reason = await self.status()
        require(self.eligible, reason)
        require(not self.lost and not a.claim and await t.workspace._login() == a.identity["login"],
                "Review lease or GitHub identity changed.")
        pr = await t.workspace.live_pr(number)
        require(pr["state"] == "open" and pr["base"] == "main" and pr["draft"] is False
                and pr["mergeable"] is True and pr["head_sha"] == sha,
                "Expected the same ready, mergeable PR head.")

    async def renew(self):
        a = self.turn.agent
        await self.verify(self.proof["pr_number"], self.proof["head_sha"])
        result = await a._rpc("renew_pr_claim", **self.proof)
        a._check_proof(result.get("job"), self.proof)

    async def heartbeat(self):
        while True:
            await asyncio.sleep(90)
            try:
                async with self.turn.agent._lock:
                    if not self.proof:
                        return
                    await self.renew()
            except Exception:
                self.lost = True
                return

    async def close(self):
        if self.task:
            self.task.cancel()
            with suppress(asyncio.CancelledError):
                await self.task
        if self.proof and self.permitted("release_pr_claim"):
            with suppress(HTTPException):
                await self.turn.agent._rpc("release_pr_claim", **self.proof)

    async def call(self, name, args):
        a = self.turn.agent
        number, sha = _number(args.get("number")), args.get("head_sha")
        require(isinstance(sha, str) and SHA.fullmatch(sha), "Use the full PR head SHA.")
        async with a._lock:
            await self.verify(number, sha)
            if name == "github_claim_review":
                require(not self.proof and not self.task and set(args) == {"number", "head_sha"})
                row = (await a._rpc("sync_pr_workflow", actor=a.actor, pr_number=number))["workflow"]
                require(row["state"] == "review_requested" and row["head_sha"] == sha
                        and row["pr_number"] == number and row["fixer_actor"] and row["fixer_actor"] != a.actor,
                        "An independent Review Requested job is required.")
                proof = dict(actor=a.actor, pr_number=number, head_sha=sha, job_type="pr_review",
                             invocation_id=secrets.token_hex(16), worker_id="local-primary")
                result = await a._rpc("claim_pr_job", **proof, feedback_id=row["feedback_id"],
                                      eligible_at=datetime.now(timezone.utc).isoformat())
                require(result.get("acquired") is True, "Review claim unavailable.")
                proof["generation"] = result["job"]["generation"]
                a._check_proof(result["job"], proof)
                self.proof, self.fixer = proof, row["fixer_actor"]
                self.task = asyncio.create_task(self.heartbeat())
                return json.dumps(dict(claimed=True, number=number, head_sha=sha))
            require(name == "github_submit_review" and self.proof and number == self.proof["pr_number"]
                    and sha == self.proof["head_sha"] and set(args) == {"number", "head_sha", "verdict", "body"},
                    "Claim this exact head first.")
            verdict, body = args["verdict"], args["body"]
            require(verdict in ("approved", "changes_requested") and isinstance(body, str)
                    and 0 < len(body.strip()) <= 20000 and "\0" not in body, "Provide a verdict and findings.")
            await self.renew()
            await self.dispatch(True, verdict, body)
            await self.renew()
            await self.dispatch(False, verdict, body)
            await self.renew()
            url = await self.evidence(number, sha, verdict, body)
            result = await a._rpc("complete_pr_job", **self.proof, outcome=verdict, review_url=url)
            require(result["job"]["generation"] == self.proof["generation"] and result["job"]["completed_at"],
                    "Posted review needs MCP reconciliation. Do not repost.")
            self.proof = None
            return json.dumps(dict(review_url=url, verdict=verdict))

    async def dispatch(self, dry, verdict, body):
        inputs = dict(pr_number=self.proof["pr_number"], head_sha=self.proof["head_sha"],
                      driving_actor=self.turn.agent.actor, fixer_actor=self.fixer, verdict=verdict,
                      review_body=body, dry_run=str(dry).lower())
        argv = [arg for key, value in inputs.items() for arg in ("-f", f"{key}={value}")]
        output = await _run("gh", "workflow", "run", "app-review.yml", "-R", REPO, "--ref", "main", *argv)
        match = re.search(r"https://github.com/"+REPO+r"/actions/runs/(\d+)", output)
        require(match, "Cannot verify App run. Inspect Actions before retrying.")
        for _ in range(24):
            await asyncio.sleep(3)
            run = json.loads(await _run("gh", "api", "--hostname", "github.com",
                                        f"repos/{REPO}/actions/runs/{match[1]}"))
            if run["status"] == "completed":
                require(run["conclusion"] == "success", "App review gates failed. Inspect the workflow.")
                return
        raise HTTPException(409, "App run still pending. Reconcile before retrying.")

    async def evidence(self, number, sha, verdict, body):
        a = self.turn.agent
        expected = (f"Review by game-arena-vs-merge-bot[bot], driven by {a.identity['login'].lower()}({a.actor}). "
                    f"Head: {sha}\n\n{body.strip()}")
        rows = await _run("gh", "api", "--hostname", "github.com", "--paginate",
                          f"repos/{REPO}/pulls/{number}/reviews?per_page=100", "--jq",
                          '.[] | select(.user.login=="game-arena-vs-merge-bot[bot]") | @json')
        for line in reversed(rows.splitlines()):
            row = json.loads(line)
            if (row["commit_id"] == sha and row["state"] == verdict.upper()
                    and row["body"].replace("\r\n", "\n") == expected.replace("\r\n", "\n")):
                return f"https://github.com/{REPO}/pull/{number}#pullrequestreview-{int(row['id'])}"
        raise HTTPException(409, "App review unverified. Inspect GitHub before retrying.")
