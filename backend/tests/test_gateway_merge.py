import json
import unittest
from contextlib import asynccontextmanager
from types import SimpleNamespace as Obj
from unittest.mock import AsyncMock, patch

from fastapi import HTTPException
from app import gateway_merge as m
from app.gateway_agent import AgentTurn
from app.gateway_workspace import Workspace

HEAD = "a"*40
ARGS = dict(number=449, head_sha=HEAD)


class MergeTool(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        login = "vsundramurthy"
        self.job = dict(pr_number=449, feedback_id=289, owner_login=login, owner_actor="claude", fixer_actor="claude",
                        state="merge_requested", repository="Jayesh-Gaming-World/Game-Arena", head_sha=HEAD)
        self.record = dict(actor="chatgpt", login=login, approved=True, maintainer=True, enabled=True, environment="local",
                           effective_roles=["ci", "merge"], repo_access=True, availability="busy")
        self.events = []

        async def rpc(name, **args):
            self.events.append(name)
            if name == m.POLICY:
                return dict(agent=self.record, ci=dict(paused=False, review_policy="shadow_only"))
            assert name == m.QUEUE
            return dict(jobs=[self.job])

        @asynccontextmanager
        async def claim(*args, **kwargs):
            self.events.append("claim")
            yield {"generation": 17}
            self.events.append("complete")

        a = Obj(actor="chatgpt", tools={m.POLICY, m.QUEUE, *m.STEPS["shadow_only"]}, _rpc=rpc,
                identity=dict(registered=True, maintainer=True, login=login, write_access=True))
        self.t = Obj(agent=a, cfg=Obj(actor=a.actor, permissions={"arena":"auto","github":"auto"}), scheduled=False)
        self.broker = m.AppMerge(self.t)
        self.enterContext(patch.object(m, "merge_claim", claim))
        self.enterContext(patch.object(m.git, "preflight", AsyncMock(return_value=dict(self.job, login=login))))
        self.enterContext(patch.object(m.git, "dispatch", AsyncMock(return_value=dict(merged=True, head_sha=HEAD))))

    def test_interactive_approval(self):
        t = self.t
        t.bindings, t.body = {}, Obj(tools=[])
        entry = next(e for e in Workspace.definitions() if e[2].function.name == m.MERGE)
        AgentTurn.add(t, *entry, None)
        assert t.bindings[m.MERGE][1:3] == (True, True)
        t.bindings.clear()
        t.scheduled = True
        t.cfg.unattended_writes = True
        AgentTurn.add(t, *entry, None)
        assert not t.bindings

    async def test_check_is_read_only(self):
        self.record["actor"] = self.t.agent.actor = self.t.cfg.actor = "ryan"
        result = json.loads(await self.broker.call(m.CHECK, ARGS))
        assert result["dry_run"] and "driver" in result["blockers"][0]
        assert self.events == [m.POLICY, m.QUEUE]
        with self.assertRaises(HTTPException):
            await self.broker.call(m.MERGE, ARGS)
        m.git.dispatch.assert_not_awaited()

    async def test_blocked(self):
        async def blocked(**args):
            with self.assertRaises(HTTPException):
                await self.broker.call(m.MERGE, dict(ARGS, **args))
            m.git.dispatch.assert_not_awaited()
            assert "claim" not in self.events
        await blocked(actor="other")
        await blocked(head_sha="b"*40)
        self.t.scheduled = True
        await blocked()
        self.t.scheduled = False
        self.record["effective_roles"] = ["ci"]
        await blocked()
        self.record["effective_roles"].append("merge")
        self.t.agent.tools.remove("finish_pr_action")
        await blocked()

    async def test_verified_completion(self):
        assert json.loads(await self.broker.call(m.MERGE, ARGS))["merged"]
        assert self.events[-2:] == ["claim", "complete"]
        m.git.dispatch.assert_awaited_once()
        assert m.git.dispatch.await_args.kwargs["generation"] == 17
        m.git.dispatch.return_value["merged"] = False
        with self.assertRaises(HTTPException):
            await self.broker.call(m.MERGE, ARGS)
        assert self.events[-1] == "claim"
