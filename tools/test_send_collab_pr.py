"""Run with python3 tools/test_send_collab_pr.py. All Git operations stay local."""
import io
import json
import os
from pathlib import Path
import runpy
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

SCRIPT = Path(__file__).resolve().with_name("send-collab-pr")


def git(*args):
    return subprocess.check_output(["git", *args], text=True).strip()


class Workflow(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.addCleanup(os.chdir, Path.cwd())
        os.chdir(tmp.name)
        self.root = Path.cwd()
        self.module = runpy.run_path(str(SCRIPT))["main"].__globals__
        self.up = self.module["UP"]
        self.repo = "another-dev/renamed-fork"
        self.states = ["OPEN", "MERGED"]
        self.builds = []
        self.created = []
        for path in ("fork", "up"):
            git("init", "-q", "--bare", "-b", "main", path)
        git("init", "-q", "-b", "main", "project")
        os.chdir("project")
        git("remote", "add", "origin", str(self.root / "fork"))
        git("remote", "add", "upstream", str(self.root / "up"))
        self.commit("base")
        for remote in ("origin", "upstream"):
            git("push", "-q", remote, "main")
        git("switch", "-qc", "feature/example")
        self.commit("feature")
        self.sha = git("rev-parse", "HEAD")
        self.real = self.module["run"]
        self.module.update(run=self.run_command, urlopen=self.response)

    def commit(self, message):
        git("-c", "user.name=Tester", "-c", "user.email=test@example.com",
            "commit", "--allow-empty", "-qm", message)

    def run_command(self, *args, **kwargs):
        if args[:3] == ("git", "remote", "get-url"):
            if args[-1] == "origin":
                return "git@github.com:" + self.repo + ".git"
            return "https://github.com/" + self.up
        if args[:2] == ("gh", "api"):
            return self.up
        if args[:3] == ("gh", "pr", "list"):
            return "[]"
        if args[:3] == ("gh", "pr", "create"):
            self.created.append(args[args.index("--head") + 1])
            self.assertTrue(git("ls-remote", "origin", "refs/heads/feature/example").startswith(self.sha))
            return "https://github.com/" + self.up + "/pull/42"
        if args[:3] == ("gh", "pr", "view"):
            state = self.states.pop(0)
            if state == "MERGED":
                git("push", "-q", "upstream", self.sha + ":refs/heads/main")
            return json.dumps(dict(state=state, baseRefName="main", mergedAt=True,
                                   mergeCommit={"oid": self.sha}))
        if args[0] in ("bash", "docker"):
            self.builds.append(args)
            return ""
        self.assertEqual(args[0], "git")
        return self.real(*args, **kwargs)

    def response(self, url, timeout):
        response = io.BytesIO(json.dumps({"revision": self.sha}).encode())
        response.status = 200
        return response

    def invoke(self, *args):
        with patch.object(sys, "argv", [str(SCRIPT), *args]), patch("time.sleep"), patch.dict(os.environ, ARENA_MAIN=""):
            self.module["main"]()

    def test_fork_and_resume(self):
        self.invoke("--sha", self.sha[:8])
        self.assertEqual(self.created, ["another-dev:feature/example"])
        self.assertEqual(git("branch", "--show-current"), "main")
        self.assertEqual(git("rev-parse", "HEAD"), self.sha)
        self.states.append("MERGED")
        self.invoke("--pr", "42", "--no-rebuild")
        self.assertEqual(len(self.builds), 2)
        self.assertEqual(len(self.created), 1)

    def test_direct_with_linked_main(self):
        self.repo = self.up
        git("remote", "set-url", "origin", str(self.root / "up"))
        git("worktree", "add", "-q", "../main checkout", "main")
        self.invoke("feature/example", "--no-rebuild")
        self.assertEqual(self.created, ["feature/example"])
        self.assertEqual(Path.cwd(), self.root / "main checkout")
        self.assertEqual(git("rev-parse", "HEAD"), self.sha)
        self.assertFalse(self.builds)

    def test_separate_clones(self):
        feature = Path.cwd()
        main = self.root / "server"
        git("clone", "-q", str(self.root / "fork"), str(main))
        git("-C", str(main), "remote", "add", "upstream", str(self.root / "up"))
        os.chdir(self.root)
        self.invoke("feature/example", "--repo", str(feature), "--main-dir", str(main),
                    "--sha", self.sha, "--title", "Example", "--body", "Test")
        self.assertEqual(Path.cwd(), main)
        self.assertEqual(git("rev-parse", "HEAD"), self.sha)
        self.assertEqual(git("-C", str(feature), "branch", "--show-current"), "feature/example")
        self.assertEqual(len(self.builds), 2)

    def test_closed(self):
        self.states = ["CLOSED"]
        with self.assertRaisesRegex(SystemExit, "closed"):
            self.invoke("--pr", "42")
        self.assertEqual(git("branch", "--show-current"), "feature/example")
        self.assertFalse(self.builds)

    def test_diverged_fork(self):
        self.commit("fork only")
        git("push", "-q", "origin", "HEAD:main")
        with self.assertRaises(subprocess.CalledProcessError):
            self.invoke("--pr", "42")
        self.assertTrue(git("ls-remote", "origin", "refs/heads/main").startswith(git("rev-parse", "HEAD")))
        self.assertFalse(self.builds)

    def test_wrong_sha(self):
        with self.assertRaisesRegex(SystemExit, "changed since review"):
            self.invoke("--sha", "0000000000000000000000000000000000000000")
        self.assertFalse(self.created)


if __name__ == "__main__":
    unittest.main()
