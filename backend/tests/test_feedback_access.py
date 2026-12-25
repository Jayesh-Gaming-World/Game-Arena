import os
import unittest
from unittest.mock import patch

from app.feedback_access import is_reader, is_reviewer


class FeedbackAccessTests(unittest.TestCase):
    @patch.dict(os.environ, {}, clear=True)
    def test_separate_permissions_and_rotation(self):
        reader, reviewer = "r" * 64, "w" * 64
        self.assertFalse(is_reader(reader))
        self.assertFalse(is_reviewer(reviewer))
        os.environ.update(FEEDBACK_READ_TOKEN=reader, FEEDBACK_REVIEW_TOKEN=reviewer)
        self.assertTrue(is_reader(reader))
        self.assertTrue(is_reviewer(reviewer))
        self.assertFalse(is_reviewer(reader))
        self.assertFalse(is_reader(reviewer))
        for bad in (None, "", "wrong", "é", reader[:-1]):
            self.assertFalse(is_reader(bad))
        os.environ["FEEDBACK_READ_TOKEN"] = "n" * 64
        self.assertFalse(is_reader(reader))
        self.assertTrue(is_reader("n" * 64))

    @patch.dict(os.environ, {}, clear=True)
    def test_weak_or_shared_secret_fails_closed(self):
        for value in ("", "short", " " * 64):
            os.environ["FEEDBACK_READ_TOKEN"] = value
            self.assertFalse(is_reader(value))
        value = "x" * 64
        os.environ.update(FEEDBACK_READ_TOKEN=value, FEEDBACK_REVIEW_TOKEN=value)
        self.assertFalse(is_reader(value))
        self.assertFalse(is_reviewer(value))
