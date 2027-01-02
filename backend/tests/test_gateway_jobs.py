"""Exercise real clones and local refs without GitHub credentials or a network."""
import tempfile
from pathlib import Path
from unittest import IsolatedAsyncioTestCase
from unittest.mock import AsyncMock, patch

from fastapi import HTTPException

from app import gateway_workspace as gateway
from app.agent_sandbox import jobs


class CheckoutTests(IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.base = Path(tmp.name)
        self.actor = gateway.Workspace(self.base / "router")
        self.remote = gateway.Workspace(self.base / "remote")
        self.remote.root.mkdir()
        await self.remote._git("init", "-b", "main")
        await self.commit("upstream")
        await self.remote._git("switch", "-c", "fix/draft")
        self.head = await self.commit("fork")
        self.pr = dict(number=7, owner="alice", repository="alice/Game-Arena", branch="fix/draft",
                       state="open", draft=True, base="main", head_sha=self.head)
        self.claim = AsyncMock()
        self.fork = AsyncMock()
        run = gateway._run

        async def offline(*args, **kwargs):
            self.assertEqual(args[0], "git")
            urls = {jobs.ORIGIN: str(self.remote.root),
                    "https://github.com/alice/Game-Arena.git": str(self.remote.root)}
            local = [urls.get(arg, arg) for arg in args]
            self.assertFalse(any("://" in arg for arg in local))
            return await run(*local, **kwargs)

        for target, key, value in (
            (gateway, "_run", offline), (jobs, "_run", offline),
            (gateway, "ORIGIN", str(self.remote.root)),
            (gateway.Workspace, "_login", AsyncMock(return_value="alice")),
            (gateway.Workspace, "live_pr", AsyncMock(return_value=self.pr)),
            (gateway.Workspace, "_verify_fork", self.fork),
        ):
            replacement = patch.object(target, key, value)
            replacement.start()
            self.addCleanup(replacement.stop)
        await offline("git", "clone", "-b", "main", str(self.remote.root), str(self.actor.root))
        (self.actor.root / "original").write_text("keep me")

    async def commit(self, text):
        (self.remote.root / "source").write_text(text)
        await self.remote._git("add", "source")
        await self.remote._git("-c", "user.name=test", "-c", "user.email=test@example.org", "commit", "-m", text)
        return await self.remote._git("rev-parse", "HEAD")

    async def checkout(self, workspace=None):
        return await jobs.checkout_job(workspace or self.actor, 7, self.head, self.claim)

    async def test_isolate_and_resume_dirty_job(self):
        self.assertEqual(await jobs.workspace_status(self.actor), dict(dirty=True, branch="main", bound_pr=None))
        job, summary = await self.checkout()
        self.assertEqual(job.root, self.base / ".jobs" / "router" / "pr-7" / self.head)
        self.assertIn(self.head, summary)
        self.assertEqual((job.root / "source").read_text(), "fork")
        self.assertFalse((job.root / "original").exists())
        self.assertEqual(await jobs.workspace_status(job), dict(dirty=False, branch="fix/draft", bound_pr=7))
        self.fork.assert_awaited_once_with("alice/Game-Arena")
        (job.root / "source").write_text("unfinished")
        await job._git("add", "source")
        (job.root / "extra").write_text("new")
        resumed, summary = await self.checkout(job)
        self.assertIn("preserved", summary)
        self.assertEqual(resumed.root, job.root)
        self.assertEqual(await resumed._git("show", ":source"), "unfinished")
        self.assertEqual((resumed.root / "extra").read_text(), "new")
        self.head = self.pr["head_sha"] = await self.commit("updated")
        newer, _ = await self.checkout()
        self.assertNotEqual(newer.root, job.root)
        self.assertEqual((job.root / "source").read_text(), "unfinished")
        self.assertEqual((self.actor.root / "original").read_text(), "keep me")
        self.assertEqual(await self.actor.branch(), "main")
        self.assertEqual(self.actor.binding(), {})

    async def test_claim_loss_before_publication(self):
        self.claim.side_effect = [None, HTTPException(409, "lost")]
        with self.assertRaises(HTTPException):
            await self.checkout()
        self.assertFalse(list(self.base.glob(".jobs/router/pr-7/*")))

    async def test_fork_advanced_before_fetch(self):
        await self.commit("another")
        with self.assertRaises(HTTPException):
            await self.checkout()
        self.assertFalse(list(self.base.glob(".jobs/router/pr-7/*")))

    async def test_existing_job_with_wrong_binding_is_preserved(self):
        job, _ = await self.checkout()
        job._bind(branch="fix/draft", owner="alice", number=8, head_sha=self.head)
        with self.assertRaises(HTTPException):
            await self.checkout()
        self.assertEqual(job.binding()["number"], 8)

    async def test_reject_symlink_directory(self):
        (self.base / ".jobs").symlink_to(self.actor.root, target_is_directory=True)
        with self.assertRaises(HTTPException):
            await self.checkout()
        self.assertFalse((self.actor.root / "router").exists())

    async def test_turn_redirects_tools_and_checks_claim_before_writes(self):
        from types import SimpleNamespace
        from app.agent_sandbox.turn import RecoveryTurn
        turn = RecoveryTurn()
        turn.workspace = self.actor
        turn.agent = SimpleNamespace(claim=dict(pr_number=7, head_sha=self.head), check_claim=self.claim)
        with self.assertRaises(HTTPException):
            turn.guard_workspace("files_write", None)
        await turn.workspace_call("git_checkout_pr", {"number": 7})
        turn.guard_workspace("files_write", 7)
        self.assertIs(turn.agent.pr_action.__self__, turn.workspace)
        self.assertEqual(turn.workspace.binding()["number"], 7)
        self.assertIn("fix/draft", await turn.workspace_call("git_status", {}))
        self.assertEqual((self.actor.root / "original").read_text(), "keep me")
        with self.assertRaises(HTTPException):
            turn.guard_workspace("git_branch", None)

    async def test_profile_checkout_rechecks_revision_and_github_access(self):
        from types import SimpleNamespace
        from unittest.mock import Mock
        from app.gateway_agent import AgentTurn
        from app.gateway_merge import MERGE

        turn = AgentTurn.__new__(AgentTurn)
        turn.workspace = self.actor
        turn.runtime = SimpleNamespace(store=Mock())
        turn.cfg = SimpleNamespace(actor="router", permissions={"github": "ask"})
        turn.revision = 3
        turn.scheduled = False
        turn.agent = SimpleNamespace(claim=dict(pr_number=7, head_sha=self.head), check_claim=self.claim)
        turn.bindings = {name: ("github", True, True, None) for name in ("git_checkout_pr", MERGE)}
        await turn.workspace_call("git_checkout_pr", {"number": 7})
        turn.runtime.store.profile.assert_called_with("router", 3)
        self.assertEqual(turn.workspace.binding()["number"], 7)
        turn.check_permission("github", MERGE, True, True)
        turn.cfg.permissions["github"] = "read"
        for name in turn.bindings:
            with self.assertRaises(HTTPException):
                turn.check_permission("github", name, True, True)
