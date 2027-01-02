"""Exercise the portable terminal without invoking Git, Docker or a shell."""
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import AsyncMock, patch

from fastapi import HTTPException

from app.agent_sandbox.commands import inspect_workspace
from app.gateway_workspace import LIMIT, Workspace


class SandboxTest(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        (self.root / "src").mkdir()
        self.source = self.root / "src/file"
        self.source.write_text("first\nsecond line\nthird")
        self.ws = Workspace(self.root)
        self.ws._git = AsyncMock(return_value="src/file\0")
        self.enterContext(patch("app.gateway_workspace._run", side_effect=AssertionError))

    async def test_commands(self):
        for command, expected in (
            ("pwd", "/workspace"), ("ls", "src/"), ("ls src/", "file"),
            ("cat src/file", self.source.read_text()), ("head -n 1 src/file", "first\n"),
            ("grep -n 'second line' src/file", "2:second line"), ("grep . src/file", ""),
            ("wc -l src/file", "2 src/file"),
        ):
            with self.subTest(command=command):
                self.assertEqual(await inspect_workspace(self.ws, command), expected)

    async def test_reject_before_listing(self):
        for command in (
            None, "", " ", "sh", "git status", "env", "cat /etc/passwd", "ls /",
            "cat ../a", "ls src/..", "cat .Env.local", "ls .git", "cat credentials.json",
            "cat src/file > file", "pwd;ls", "ls | sh", "pwd\nls", "ls *", "cat $(pwd)",
            "cat $HOME", "ls `pwd`", "ls -la", "head -n 101 file", "wc file", "grep -f file",
            "grep ' file", "grep '' src/file", "cat src/file src/file", "ls " + "a" * 1024,
        ):
            with self.subTest(command=command), self.assertRaises(HTTPException):
                await inspect_workspace(self.ws, command)
        self.ws._git.assert_not_called()

    async def test_visibility_and_read_limits(self):
        secret = self.root / ".env"
        secret.write_text("hidden")
        (self.root / "ignored").write_text("hidden")
        (self.root / "link").symlink_to(secret)
        os.link(secret, self.root / "alias")
        self.ws._git.return_value += ".env\0link\0alias\0"
        self.assertEqual(await inspect_workspace(self.ws, "ls"), "src/")
        for path in ("link", "alias", "ignored"):
            with self.assertRaises(HTTPException):
                await inspect_workspace(self.ws, "cat " + path)
        self.source.write_text("a" * (LIMIT + 1))
        self.assertEqual(await inspect_workspace(self.ws, "cat src/file"), "a" * LIMIT)
        for content in (b"a" * 256001, b"\xff", b"\x1b[0m", b"\0"):
            self.source.write_bytes(content)
            with self.assertRaises(HTTPException):
                await inspect_workspace(self.ws, "cat src/file")

    async def test_directory_swap_after_listing(self):
        async def swapped():
            (self.root / "src").rename(self.root / "private")
            (self.root / "src").symlink_to(self.root / "private")
            yield "src/file", self.source

        self.ws._sources = swapped
        with self.assertRaises(HTTPException):
            await inspect_workspace(self.ws, "cat src/file")
