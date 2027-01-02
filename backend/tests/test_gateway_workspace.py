"""All GitHub and Docker operations in this suite are intercepted before execution."""
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import AsyncMock, patch

from fastapi import HTTPException
from app import gateway_workspace as gw


class WorkspaceTest(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        (self.root / ".git").mkdir()
        self.ws = gw.Workspace(self.root, actor="router")
        self.branch = "feat/123-testing"
        self.sha = "a" * 40
        self.pr = dict(number=9, owner="octocat", repository="octocat/Game-Arena", state="open",
                       base="main", branch=self.branch, head_sha=self.sha, draft=True)
        self.ws.live_pr = AsyncMock(return_value=self.pr)
        self.ws._login = AsyncMock(return_value="octocat")
        self.ws._git = AsyncMock(side_effect=self.git)
        self.ws._bind(branch=self.branch, owner="octocat", number=9, head_sha=self.sha)
        self.run_tool = self.enterContext(patch.object(gw, "_run", new_callable=AsyncMock))
        self.run_tool.return_value = json.dumps({"parent": {"full_name": gw.REPO}, "permissions": {"push": True}})

    async def git(self, cmd, *args):
        return {"remote": gw.ORIGIN, "branch": self.branch, "rev-parse": "b" * 40,
                "ls-remote": self.sha + "\trefs/heads/" + self.branch, "log": self.sha,
                "ls-files": "client/a.py\0.env\0.git/config\0link\0", "show": "Upstream instructions"}.get(cmd, "")

    async def test_files_require_actor_branch_and_safe_visible_path(self):
        call = self.ws.call
        await call("files_write", dict(path="client/a.py", content="hello"))
        self.assertEqual(await call("files_read", dict(path="client/a.py")), "hello")
        self.assertEqual(await call("files_search", dict(query="hello")), "client/a.py:1: hello")
        self.assertEqual(await call("files_list", {}), "client/a.py")
        (self.root / "ignored").write_text("ignored")
        (self.root / "link").symlink_to(self.root / "ignored")
        os.link(self.root / "ignored", self.root / "linked")
        for name in ("../a", "/tmp/a", ".git/config", ".Env.local", "key.pem", "link", "linked", "ignored"):
            with self.assertRaises(HTTPException):
                await call("files_read", dict(path=name))
        for name in ("AGENTS.md", ".github/a", "docs/agents/a", ".git/config", "link", "linked", "secret.key"):
            with self.assertRaises(HTTPException):
                await call("files_write", dict(path=name, content="x"))
        self.ws.actor = "other"
        with self.assertRaises(HTTPException):
            await call("files_write", dict(path="client/a.py", content="x"))
        self.branch = "main"
        self.ws._bind(branch="main", owner="octocat")
        with self.assertRaises(HTTPException):
            await call("files_write", dict(path="client/a.py", content="x"))

    async def test_no_merge_or_raw_git_and_rules_read_from_upstream(self):
        for name in ("git", "github_merge", "git_reset"):
            with self.assertRaises(HTTPException):
                await self.ws.call(name, {})
        self.assertIn("Upstream instructions", await self.ws.rules())
        self.ws._git.assert_awaited_with("show", "origin/main:AGENTS.md")
        self.run_tool.assert_not_called()

    async def test_push_rechecks_owned_draft_head_and_fork_permissions(self):
        for override in (dict(draft=False), dict(state="closed"), dict(owner="another"), dict(repository=gw.REPO),
                         dict(branch="main"), dict(head_sha="c" * 40)):
            self.ws.live_pr.return_value = {**self.pr, **override}
            with self.assertRaises(HTTPException):
                await self.ws.call("git_push", {})
        self.ws.live_pr.return_value = self.pr
        self.run_tool.return_value = json.dumps({"permissions": {"push": False}})
        with self.assertRaises(HTTPException):
            await self.ws.call("git_push", {})
        self.assertFalse(any(c.args[0] == "push" for c in self.ws._git.await_args_list))
        self.run_tool.return_value = json.dumps({"parent": {"full_name": gw.REPO}, "permissions": {"push": True}})
        self.assertEqual(await self.ws.call("git_push", {}), "b" * 40)
        self.ws._git.assert_awaited_with("push", "https://github.com/octocat/Game-Arena.git",
                                        "HEAD:refs/heads/" + self.branch)
        self.assertEqual(self.ws.binding()["head_sha"], "b" * 40)

    async def test_ready_rejects_stale_or_mismatched_claim(self):
        for action, head in (("merge", self.sha), ("convert_to_draft", self.sha), ("mark_ready", "b" * 40)):
            with self.assertRaises(HTTPException):
                await self.ws.pr_action(9, action, head)
        self.run_tool.assert_not_called()
        self.ws.live_pr.side_effect = [self.pr, {**self.pr, "draft": False}]
        self.assertEqual(await self.ws.pr_action(9, "mark_ready", self.sha), "mark_ready")
        self.run_tool.assert_awaited_once_with("gh", "pr", "ready", "9", "--repo", gw.REPO)

    async def test_shell_runs_only_in_fresh_offline_snapshot(self):
        (self.root / ".env").write_text("secret")
        (self.root / "link").symlink_to(self.root / ".env")
        await self.ws.call("files_write", dict(path="client/a.py", content="ok"))
        with self.assertRaises(HTTPException):
            await self.ws.call("terminal_run", dict(command="echo hello; pwd"))
        self.run_tool.assert_not_called()
        command = "npm run build"

        async def inspect(*argv, **kwargs):
            self.assertEqual(argv[0], "docker")
            if argv[1] == "run":
                self.assertEqual(argv[argv.index("--network") + 1], "none")
                self.assertIn("--cap-drop=ALL", argv)
                self.assertIn("--read-only", argv)
                self.assertIn("--pull=never", argv)
                self.assertIn("npm_config_offline=true", argv[-5])
                self.assertIn("npx-cli.js", argv[-5])
                self.assertEqual(argv[-3:], ("sh", "-c", command))
                self.assertIn(gw.IMAGE, argv)
                mount = argv[argv.index("--mount") + 1]
                self.assertTrue(mount.endswith(",readonly"))
                snapshot = Path(mount.split("src=")[1].split(",")[0])
                self.assertEqual(sorted(p.name for p in snapshot.rglob("*")), ["a.py", "client"])
                self.assertNotIn("docker.sock", " ".join(argv))
                return "Exit 0\nhello"
            self.assertEqual(argv[1:3], ("rm", "-f"))

        self.run_tool.side_effect = inspect
        self.assertEqual(await self.ws.call("terminal_run", dict(command=command)), "Exit 0\nhello")
        self.assertEqual(self.run_tool.await_count, 2)
        with self.assertRaises(HTTPException):
            await self.ws.call("docker_test", dict(path="backend/tests/test_me.py;pwd"))

    async def test_existing_pr_cannot_be_updated_through_a_new_branch_binding(self):
        self.ws._bind(owner="octocat", branch=self.branch, head_sha=self.sha, feedback_id=123)
        self.run_tool.side_effect = [self.run_tool.return_value, "1"]
        with self.assertRaises(HTTPException):
            await self.ws.call("git_push", {})
        self.assertFalse(any(c.args[0] == "push" for c in self.ws._git.await_args_list))

    async def test_new_draft_header_and_upstream_destination(self):
        self.ws._bind(owner="octocat", branch=self.branch, head_sha="b" * 40, feedback_id=123)
        url = "https://github.com/" + gw.REPO + "/pull/10"
        self.run_tool.side_effect = [self.run_tool.return_value, "0", json.dumps(
            {"draft": True, "head": {"sha": "b" * 40}, "number": 10, "html_url": url})]
        self.assertEqual(await self.ws.call("github_open_draft", dict(title="Example", body="Tests passed")), url)
        argv = self.run_tool.await_args.args
        self.assertIn("repos/" + gw.REPO + "/pulls", argv)
        self.assertIn("title=Example (#123)", argv)
        self.assertIn("draft=true", argv)
        self.assertIn(f"body=Feedback: `#123`\nLifecycle-Owner: octocat (router)\nRules: {self.sha}\n\nTests passed", argv)
        self.assertEqual(self.ws.binding()["number"], 10)


class TargetedEditTest(unittest.IsolatedAsyncioTestCase):
    async def test_edit_only_one_visible_utf8_fragment(self):
        with tempfile.TemporaryDirectory() as tmp:
            ws = gw.Workspace(Path(tmp))
            ws._verify = AsyncMock()
            ws._checked_branch = AsyncMock()
            ws._git = AsyncMock(return_value="a.py\0")
            path = Path(tmp) / "a.py"
            path.write_bytes(b"aaa\r\nbeta\r\n")
            path.chmod(0o700)
            async def edit(old, new="value"):
                await ws.call("files_write", dict(path="a.py", old_text=old, content=new))
            for fragment in ("", "aa", "missing"):
                with self.assertRaises(HTTPException):
                    await edit(fragment)
            with self.assertRaises(HTTPException):
                await edit("beta", "x"*256000)
            self.assertEqual(path.read_bytes(), b"aaa\r\nbeta\r\n")
            await edit("beta", "two")
            self.assertEqual(path.read_bytes(), b"aaa\r\ntwo\r\n")
            self.assertTrue(os.access(path, os.X_OK))
            ws._git.return_value = ""
            with self.assertRaises(HTTPException):
                await edit("two")
            with self.assertRaises(HTTPException):
                await ws.call("files_write", dict(path="AGENTS.md", old_text="a", content="x"))
            self.assertEqual(path.read_bytes(), b"aaa\r\ntwo\r\n")
