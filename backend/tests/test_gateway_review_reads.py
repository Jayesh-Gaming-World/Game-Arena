import json
import unittest
from unittest.mock import AsyncMock, patch

from fastapi import HTTPException
from app import gateway_workspace as gw


class NativeReviewReads(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.ws = gw.Workspace("/unused")
        self.args = {"number": 449, "head_sha": "a" * 40}
        self.ws.head = AsyncMock(return_value=self.args["head_sha"])
        self.run = self.enterContext(patch.object(gw, "_run", new_callable=AsyncMock))

    async def test_diff_is_bounded_and_omits_secret_renames(self):
        self.run.return_value = json.dumps([
            dict(filename="normal", previous_filename=".env", patch="private"),
            *[dict(filename="safe", patch="x" * 16000)] * 4])
        text = await self.ws.call("github_pr_diff", self.args)
        self.assertNotIn("private", text)
        self.assertLessEqual(len(text), gw.LIMIT)
        page = json.loads(text)
        self.assertTrue(page["files"][1]["truncated"])
        self.assertEqual(page["next_offset"], 5)
        self.assertEqual(self.ws.head.await_count, 2)
        self.assertEqual(self.run.await_args.args[-1], f"repos/{gw.REPO}/pulls/449/files?per_page=5&page=1")

    async def test_verdict_keeps_original_commit(self):
        self.run.return_value = json.dumps([dict(commit_id="b"*40, state="APPROVED", user=None)])
        data = json.loads(await self.ws.call("github_pr_reviews", {**self.args, "offset": 5}))
        self.assertEqual(data["reviews"][0]["commit_id"], "b"*40)
        self.assertIsNone(data["next_offset"])
        self.assertTrue(self.run.await_args.args[-1].endswith("reviews?per_page=5&page=2"))

    async def test_reject_changed_head_before_or_during_fetch(self):
        self.run.return_value = "[]"
        self.ws.head.side_effect = ["b"*40, "a"*40, "c"*40]
        for _ in range(2):
            with self.assertRaisesRegex(HTTPException, "head changed"):
                await self.ws.call("github_pr_diff", self.args)
        self.run.assert_awaited_once()

    async def test_file_is_pinned_with_no_checkout(self):
        obj = {"text": "a"*8000 + "end", "isTruncated": False}
        self.run.return_value = json.dumps({"data": {"repository": {"object": obj}}})
        args = {**self.args, "path": "client/src/file.ts"}
        page = json.loads(await self.ws.call("github_pr_file", args))
        self.assertEqual(self.run.await_args.args[-1], "expr=" + args["head_sha"] + ":" + args["path"])
        page = json.loads(await self.ws.call("github_pr_file", {**args, "offset": page["next_offset"]}))
        self.assertEqual(page["text"], "end")
        self.assertIsNone(page["next_offset"])

    async def test_reject_invalid_parameters_before_fetch(self):
        for overrides in (dict(path=".env.local"), dict(path="../x"), dict(offset=-1), dict(head_sha="main")):
            with self.assertRaises(HTTPException):
                await self.ws.call("github_pr_file", {**self.args, "path": "file", **overrides})
        self.run.assert_not_awaited()

    async def test_inline_comments_preserve_thread_and_prior_commit_without_unsafe_paths(self):
        self.run.return_value = json.dumps([
            dict(path=".env", body="private"),
            dict(id=8, in_reply_to_id=7, path="client/file.ts", original_line=9, body="Fixed?",
                 commit_id="a"*40, original_commit_id="b"*40, user=dict(login="reviewer"))])
        text = await self.ws.call("github_pr_comments", self.args)
        self.assertNotIn("private", text)
        item = json.loads(text)["comments"][1]
        self.assertEqual(item["in_reply_to_id"], 7)
        self.assertEqual(item["original_commit_id"], "b"*40)
        self.assertEqual(item["author"], "reviewer")
        self.assertEqual(item["original_line"], 9)
        self.assertTrue(self.run.await_args.args[-1].endswith("comments?per_page=5&page=1"))
        self.assertEqual(self.ws.head.await_count, 2)
