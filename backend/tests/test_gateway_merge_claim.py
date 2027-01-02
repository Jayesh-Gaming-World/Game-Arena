"""Synthetic Feedback MCP responses. No account, database or network required."""
from datetime import datetime, timedelta, timezone
from unittest import IsolatedAsyncioTestCase

from app.gateway_merge_claim import MergeClaimError, merge_claim


HEAD = "a" * 40
TARGET = dict(pr_number=24, head_sha=HEAD, feedback_id=99)
ENFORCED = "distributed_enforced"


class MergeTest(IsolatedAsyncioTestCase):
    def setUp(self):
        self.calls = []
        self.mode = "shadow_only"
        self.agent = dict(actor="ci-agent", environment="local", login="Owner", enabled=True,
                          approved=True, maintainer=True, availability="busy", effective_roles=["ci"])
        self.expiry = (datetime.now(timezone.utc) + timedelta(minutes=4)).isoformat()
        self.override = {}
        self.paused = False

    async def call(self, name, args):
        self.calls.append(name)
        if name == "get_agent_management_policy":
            return dict(agent=self.agent, ci=dict(review_policy=self.mode, paused=self.paused))
        if name == "claim_pr_job":
            self.assertEqual(args["job_type"], "pr_merge")
            self.assertEqual(args["worker_id"], "local-primary")
            self.proof = {k: v for k, v in args.items() if k not in ("feedback_id", "eligible_at")}
            self.proof["generation"] = 4
            self.job = dict(**self.proof, feedback_id=99, owner_login="owner", active_action=None,
                            repository="Jayesh-Gaming-World/Game-Arena", completed_at=None,
                            last_verified_action=None, lease_expires_at=self.expiry)
            return dict(job={**self.job, **self.override}, acquired=True, reason="acquired")
        if name == "begin_pr_action":
            self.assertEqual(args, dict(**self.proof, action="merge"))
            return dict(job=dict(self.job, active_action="merge", action_started_generation=4))
        if name == "finish_pr_action":
            self.assertEqual(args, dict(**self.proof, action="merge", verified=True))
            self.job.update(last_verified_action="merge")
            return dict(job={**self.job, **self.override})
        if name == "complete_pr_job":
            self.assertEqual(args, self.proof)
            return dict(job=dict(self.job, invocation_id=None, worker_id=None, completed_at=self.expiry))
        if name == "reserve_distributed_merge":
            self.invocation = args["invocation_id"]
        self.assertEqual(args["invocation_id"], self.invocation)
        if name != "reserve_distributed_merge":
            self.assertEqual(args["generation"], 5)
        reservation = dict(**TARGET, ci_login="owner", ci_actor="ci-agent", ci_environment="local",
                           route="distributed", generation=5, state="reserved", review_generation=4,
                           lease_expires_at=self.expiry)
        if name == "reconcile_distributed_merge":
            self.assertNotIn("head_sha", args)
            return dict(reservation=dict(reservation, state="merged"))
        self.assertEqual(args["head_sha"], HEAD)
        review = dict(**TARGET, generation=4, policy_mode=ENFORCED, state="verdict_submitted",
                      verdict="approved")
        return dict(reservation=reservation, mode=self.mode, acquired=True,
                    review={**review, **self.override},
                    reason="renewed" if name == "renew_distributed_merge" else None)

    def claim(self):
        return merge_claim(self.call, "ci-agent", 24, HEAD, 99, login="owner")

    async def test_merge(self):
        async with self.claim() as proof:
            self.assertEqual(proof, dict(**TARGET, generation=4, mode=self.mode))
            self.assertEqual(self.calls[-1], "begin_pr_action")
        self.assertEqual(self.calls[-2:], ["finish_pr_action", "complete_pr_job"])

    async def test_uncertain_write_stays_locked(self):
        with self.assertRaises(TimeoutError):
            async with self.claim():
                raise TimeoutError()
        self.assertEqual(self.calls[-1], "begin_pr_action")

    async def test_fenced_finish_never_completes(self):
        with self.assertRaises(MergeClaimError):
            async with self.claim():
                self.override = dict(generation=5)
        self.assertEqual(self.calls[-1], "finish_pr_action")

    async def test_stale_claim(self):
        for field, value in (("generation", True), ("active_action", "merge"), ("head_sha", "b"*40),
                             ("invocation_id", "other"), ("feedback_id", 100), ("last_verified_action", "merge"),
                             ("lease_expires_at", "2020-01-01T00:00:00+00:00")):
            with self.subTest(field=field), self.assertRaises(MergeClaimError):
                self.override = {field: value}
                async with self.claim():
                    self.fail()
        self.assertNotIn("begin_pr_action", self.calls)

    async def test_policy(self):
        agent = self.agent
        for field, value in (("login", "someone"), ("enabled", False), ("maintainer", False),
                             ("effective_roles", ["merge"]), ("availability", "inactive")):
            with self.subTest(field=field), self.assertRaises(MergeClaimError):
                self.agent = {**agent, field: value}
                async with self.claim():
                    self.fail()
            self.assertEqual(self.calls.pop(), "get_agent_management_policy")
        self.agent = agent
        self.paused = True
        with self.assertRaises(MergeClaimError):
            async with self.claim():
                self.fail()
        self.assertEqual(self.calls, ["get_agent_management_policy"])

    async def test_enforced(self):
        self.mode = ENFORCED
        async with self.claim() as proof:
            self.assertEqual(proof, dict(**TARGET, generation=5, mode=self.mode))
        self.assertEqual(self.calls, ["get_agent_management_policy", "reserve_distributed_merge",
                                      "renew_distributed_merge", "reconcile_distributed_merge"])

    async def test_distributed_uncertainty_reconciles_once(self):
        self.mode = ENFORCED
        with self.assertRaises(TimeoutError):
            async with self.claim():
                raise TimeoutError()
        self.assertEqual(self.calls.count("reconcile_distributed_merge"), 1)

    async def test_shadow_verdict_never_authorizes_enforced(self):
        self.mode = ENFORCED
        self.override = dict(policy_mode="shadow_only")
        with self.assertRaises(MergeClaimError):
            async with self.claim():
                self.fail()
        self.assertEqual(self.calls[-1], "reserve_distributed_merge")
