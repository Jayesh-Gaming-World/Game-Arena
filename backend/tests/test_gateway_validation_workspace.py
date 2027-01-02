"""No GitHub network, real local Git clones, no actor branch changes."""
import tempfile
import unittest
from pathlib import Path
from unittest.mock import AsyncMock, patch

from fastapi import HTTPException

from app import gateway_workspace as gw
from app import gateway_validation_workspace as check


class MergeEvidenceTest(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.pr = dict(number=509, state="closed", merged=True, base="main", repo=gw.REPO,
                       merge_commit_sha="a"*40, head="b"*40, changed_files=101,
                       author="dev", title="Fixed")
        self.page = [dict(filename=f"file-{i}", status="modified") for i in range(100)]
        self.last = [dict(filename="final.py", previous_filename="client/old.tsx", status="renamed")]
        self.api = self.enterContext(patch.object(check, "_api", new_callable=AsyncMock))
        self.responses = [self.pr, dict(type="commit", sha="c"*40),
                          dict(status="ahead", ancestor="a"*40), self.page, self.last]

    async def test_full_paths_and_verified_merge(self):
        self.api.side_effect = self.responses
        evidence = await check.merged_pr(509)
        self.assertEqual(evidence["merge_sha"], "a"*40)
        self.assertEqual(evidence["main_sha"], "c"*40)
        self.assertEqual(len(evidence["files"]), 102)
        self.assertEqual(evidence["files"][-1], "client/old.tsx")
        self.assertIn("page=2", self.api.await_args.args[0])

    async def test_renamed_and_removed_paths_preserve_visual_evidence(self):
        self.pr["changed_files"] = 2
        self.api.side_effect = [*self.responses[:3], [
            dict(filename="backend/tests/test_new.py", previous_filename="backend/tests/test_old.py", status="renamed"),
            dict(filename="backend/tests/test_removed.py", status="removed"),
        ]]
        evidence = await check.merged_pr(509)
        self.assertEqual(evidence["current_files"], ["backend/tests/test_new.py"])
        self.assertEqual(evidence["files"], ["backend/tests/test_new.py", "backend/tests/test_old.py",
                                             "backend/tests/test_removed.py"])

    async def test_closed_unmerged_wrong_base_or_ancestor(self):
        for change in [dict(merged=False), dict(base="dev"), dict(repo="other/repo"), dict(changed_files=3001)]:
            self.api.side_effect = [{**self.pr, **change}, *self.responses[1:]]
            with self.assertRaises(HTTPException):
                await check.merged_pr(509)
        self.responses[2]["ancestor"] = "d"*40
        self.api.side_effect = self.responses
        with self.assertRaises(HTTPException):
            await check.merged_pr(509)

    async def test_incomplete_or_duplicated_file_list(self):
        for page in ([], self.page[:1]):
            self.api.side_effect = [*self.responses[:-1], page]
            with self.assertRaises(HTTPException):
                await check.merged_pr(509)


class SyncTest(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        base = Path(tmp.name)
        upstream = gw.Workspace(base / "upstream")
        upstream.root.mkdir()
        await upstream._git("init", "-b", "main")
        async def commit(name):
            await upstream._git("-c", "user.email=test@example.com", "-c", "user.name=test",
                                "commit", "--allow-empty", "-m", name)
            return await upstream._git("rev-parse", "HEAD")
        self.before = await commit("base")
        self.merge = await commit("merge")
        self.main = await commit("latest")
        self.pr = dict(merge_sha=self.merge, main_sha=self.main)
        self.actor = gw.Workspace(base / "ryan", actor="ryan")
        self.actor.root.mkdir()
        (self.actor.root / "notes").write_text("untouched")
        for module in (check, gw):
            self.enterContext(patch.object(module, "ORIGIN", str(upstream.root)))
        self.login = self.enterContext(patch.object(gw.Workspace, "_login", AsyncMock(return_value="dev")))
        self.job = await check.prepare_validation(self.actor, self.pr)
        self.addCleanup(check.cleanup_validation, self.job)
        self.api = self.enterContext(patch.object(check, "_main", AsyncMock(return_value=self.main)))
        self.update = self.enterContext(patch.object(check, "_run", new_callable=AsyncMock))

    async def test_upstream_only(self):
        await check.verify_upstream(self.job, self.pr)
        self.api.assert_awaited_once_with(gw.REPO)
        self.update.assert_not_awaited()
        check.cleanup_validation(self.job)
        self.assertFalse(self.job.root.exists())
        self.assertEqual((self.actor.root / "notes").read_text(), "untouched")

    async def test_login_changed(self):
        self.login.return_value = "other"
        with self.assertRaises(HTTPException):
            await check.verify_upstream(self.job, self.pr)

    async def test_advanced_main(self):
        self.api.return_value = "a"*40
        with self.assertRaises(HTTPException):
            await check.verify_upstream(self.job, self.pr)

    async def test_dirty_checkout(self):
        (self.job.root / "local").write_text("modified")
        with self.assertRaises(HTTPException):
            await check.verify_upstream(self.job, self.pr)
