"""Check database selection without installing dependencies or connecting to Postgres."""
import ast
import os
from pathlib import Path
import runpy
import unittest
from unittest.mock import patch

GUARD = Path(__file__).resolve().parents[1] / "backend/tests/conftest.py"
LOCAL = "postgres://arena_ci:local_ci_only@127.0.0.1:5432/arena_test"


class DatabaseGuardTests(unittest.TestCase):
    def test_all_app_clients_require_database_guard(self):
        # Even when pytest skips conftest, fixtures must fail before app startup.
        for path in GUARD.parent.glob("test_*.py"):
            tree = ast.parse(path.read_text())
            for node in tree.body:
                if isinstance(node, ast.FunctionDef) and node.name == "client":
                    with self.subTest(module=path.name):
                        self.assertIn("disposable_database", [arg.arg for arg in node.args.args])

    def test_refuses_unsafe_targets(self):
        for url in ("", LOCAL.replace("arena_test", "minibasketball"),
                    LOCAL.replace("127.0.0.1", "remote.example"),
                    LOCAL.replace("5432", "65536"), LOCAL + "?host=remote",
                    LOCAL + "?dbname=production", LOCAL + "\n"):
            with self.subTest(url=url), patch.dict(os.environ, {
                "DATABASE_URL": LOCAL, "TEST_DATABASE_URL": url
            }), self.assertRaises(RuntimeError):
                runpy.run_path(str(GUARD), run_name="__main__")

    def test_overrides_inherited_settings(self):
        overrides = dict.fromkeys(("PGHOSTADDR", "PGSERVICE", "PGOPTIONS"), "unsafe")
        with patch.dict(os.environ, overrides, DATABASE_URL="production", TEST_DATABASE_URL=LOCAL):
            runpy.run_path(str(GUARD), run_name="__main__")
            self.assertEqual(os.environ["DATABASE_URL"], LOCAL)
            self.assertFalse(overrides.keys() & os.environ.keys())


if __name__ == "__main__":
    unittest.main()
