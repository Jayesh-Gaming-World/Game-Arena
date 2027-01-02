"""No live tools are needed to verify the per-run recovery limits."""
import json
import unittest

from fastapi import HTTPException

from app.agent_sandbox.recovery import Recovery


class RecoveryTest(unittest.TestCase):
    def setUp(self):
        self.run_state = Recovery()

    def test_safe_preflight_only(self):
        denied = HTTPException(403, "Commit local edits before changing branches.")
        body = json.loads(self.run_state.failure("git_checkout_pr", {"number": 9}, denied, mutating=True))
        self.assertFalse(body["ok"])
        self.assertTrue(body["recoverable"])
        self.assertEqual(body["code"], "dirty_workspace")
        self.assertIn("git_status", body["next_action"])
        with self.assertRaises(HTTPException):
            self.run_state.failure("git_push", {}, denied, mutating=True)

    def test_failure_is_scoped_and_redacted(self):
        for name, exc, code in (
            ("files_read", HTTPException(403, "Workspace action denied."), "invalid_input"),
            ("files_search", HTTPException(422, {"secret": 42}), "invalid_input"),
            ("github_checks", HTTPException(504, "secret"), "read_failed"),
        ):
            result = self.run_state.failure(name, {"path": "secret"}, exc, mutating=False)
            self.assertEqual(json.loads(result)["code"], code)
            self.assertNotIn("secret", result)

    def test_terminal_errors_do_not_echo_details(self):
        for exc, mutating, expected in (
            (HTTPException(409, "The PR must be Draft on the claimed head."), True, "Draft"),
            (HTTPException(403, "Draft changed."), True, "Draft"),
            (HTTPException(403, "Job binding changed. Local work was preserved."), True, "Workspace"),
            (HTTPException(403, "This operation needs a verified Arena claim."), True, "claim"),
            (HTTPException(403, "secret"), False, "Access"),
            (HTTPException(504, "secret"), True, "unknown"),
            (RuntimeError("secret"), True, "unknown"),
        ):
            with self.assertRaises(HTTPException) as caught:
                self.run_state.failure("git_push", {}, exc, mutating=mutating)
            self.assertIn(expected, caught.exception.detail)
            self.assertNotIn("secret", caught.exception.detail)

    def test_identical_retry_stops_before_execution_even_with_reordered_keys(self):
        self.run_state.failure("files_read", {"path": "x", "offset": 0}, HTTPException(404), mutating=False)
        with self.assertRaises(HTTPException):
            self.run_state.before("files_read", {"offset": 0, "path": "x"})

    def test_command_diagnostics_and_retry(self):
        name, args = "docker_test", {"path": "backend/tests/test_example.py"}
        log = "Exit 1\nAssertionError: secret\n1 failed\n" + "token=secret\n" * 300
        result = json.loads(self.run_state.command_failed(name, args, log))
        self.assertIn("AssertionError", result["output"])
        self.assertIn("1 failed", result["output"])
        self.assertNotIn("secret", result["output"])
        self.run_state.before("files_write", {})
        self.run_state.before(name, args)
        with self.assertRaises(HTTPException):
            self.run_state.command_failed(name, args, log)
        with self.assertRaises(HTTPException):
            self.run_state.before(name, args)

    def test_changing_arguments_does_not_avoid_run_limit(self):
        for offset in range(4):
            self.run_state.failure("files_read", {"offset": offset}, HTTPException(404), mutating=False)
        with self.assertRaises(HTTPException):
            self.run_state.failure("files_read", {"offset": 5}, HTTPException(404), mutating=False)


def test_missing_visible_file_recoverable_but_permission_revocation_stops():
    import pytest
    from app.agent_sandbox.recovery import Recovery
    from fastapi import HTTPException
    recovery = Recovery()
    error = HTTPException(403, "File unavailable. Check files_list or use github_pr_file for PR source.")
    assert '"invalid_input"' in recovery.failure("files_read", {}, error, mutating=False)
    with pytest.raises(HTTPException):
        recovery.failure("files_read", {}, HTTPException(403, "Permission revoked."), mutating=False)
