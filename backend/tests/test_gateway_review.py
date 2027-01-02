import asyncio
import json
from types import SimpleNamespace as Obj
import unittest
from unittest.mock import AsyncMock, Mock, call

from fastapi import HTTPException

from app.agent_sandbox.recovery import Recovery
from app.agent_sandbox.turn import RecoveryTurn
from app.gateway_review import Review, STEPS
from app.gateway_workspace import Workspace


class ReviewTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.args = dict(number=449, head_sha="a"*40)
        self.policy = dict(actor="chatgpt", login="vsundramurthy", environment="local", enabled=True,
                           approved=True, availability="available", effective_roles=["review"])
        self.agent = Obj(actor="chatgpt", _rpc=AsyncMock(side_effect=self.rpc), tools=set(STEPS),
                         identity=dict(registered=True, maintainer=True, login="vsundramurthy"),
                         claim=None, _lock=asyncio.Lock(), _check_proof=Mock())
        self.pr = dict(**self.args, state="open", base="main", draft=False, mergeable=True)
        self.turn = Obj(agent=self.agent, scheduled=False, cfg=Obj(permissions={"github":"auto","arena":"ask"}),
                        workspace=Obj(_login=AsyncMock(return_value="vsundramurthy"),
                                      live_pr=AsyncMock(return_value=self.pr)))
        self.review = Review(self.turn)
        self.addAsyncCleanup(self.review.close)

    async def rpc(self, name, **args):
        if name == "get_agent_management_policy":
            self.assertEqual(args, {"actor": self.agent.actor, "environment": "local"})
            return dict(agent=self.policy, ci={"review_policy": "shadow_only"})
        if name == "sync_pr_workflow":
            return dict(workflow=dict(pr_number=449, head_sha="a"*40, state="review_requested",
                                      fixer_actor="claude", feedback_id=289))
        return dict(acquired=True, job={"generation": 3, "completed_at": "now"})

    async def test_role_is_distinct_from_app_driver(self):
        self.policy["actor"] = self.agent.actor = "ryan"
        self.assertIn("outside", await self.review.status())
        self.assertFalse(self.review.eligible)
        self.assertEqual(self.review.roles, ["review"])

    async def test_disabled_dependencies_cannot_claim(self):
        self.agent.tools.remove("renew_pr_claim")
        with self.assertRaises(HTTPException):
            await self.review.call("github_claim_review", self.args)

    async def test_dry_run_then_one_post_and_complete(self):
        await self.review.call("github_claim_review", self.args)
        self.review.dispatch = AsyncMock()
        self.review.evidence = AsyncMock(return_value="verified-url")
        await self.review.call("github_submit_review", dict(self.args, verdict="approved", body="OK"))
        self.assertEqual(self.review.dispatch.await_args_list,
                         [call(True, "approved", "OK"), call(False, "approved", "OK")])
        self.assertEqual(self.agent._rpc.await_args.kwargs["review_url"], "verified-url")
        self.assertIsNone(self.review.proof)

    async def test_changed_head_blocks_post(self):
        await self.review.call("github_claim_review", self.args)
        self.review.dispatch = AsyncMock(side_effect=lambda *args: self.pr.update(head_sha="f"*40))
        with self.assertRaises(HTTPException):
            await self.review.call("github_submit_review", dict(self.args, verdict="approved", body="OK"))
        self.review.dispatch.assert_awaited_once_with(True, "approved", "OK")

    async def test_bad_query_is_recoverable_and_writes_still_stop(self):
        ws = Workspace("/unused")
        ws._verify = AsyncMock()
        turn = RecoveryTurn()
        turn.recovery = Recovery()
        result, status = await turn.recovering_call(ws.call, "files_search", {"query": "x"*257}, False)
        self.assertEqual(status, "failed")
        self.assertTrue(turn.deferred("github_submit_review", True))
        self.assertIn("256", json.loads(result)["error"])
        self.assertNotIn("x"*257, result)
        with self.assertRaises(HTTPException):
            await turn.recovering_call(ws.call, "files_write", {}, True)

    async def test_rejected_review_read_is_bounded_and_stale_head_stops(self):
        turn = RecoveryTurn()
        turn.recovery = Recovery()
        name = "arena__list_distributed_review_candidates"
        invoke = AsyncMock(side_effect=HTTPException(403, "Game Arena rejected list_distributed_review_candidates."))
        result, status = await turn.recovering_call(invoke, name, {}, False)
        self.assertEqual(status, "failed")
        self.assertIn("advisory", json.loads(result)["next_action"])
        with self.assertRaisesRegex(HTTPException, "Retry limit"):
            turn.recovery.before(name, {})
        invoke.side_effect = HTTPException(403, "PR head changed. Refresh github_get_pr and restart the review.")
        with self.assertRaisesRegex(HTTPException, "changed"):
            await turn.recovering_call(invoke, "github_pr_diff", {}, False)
