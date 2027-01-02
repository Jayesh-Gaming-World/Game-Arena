"""Check database selection without installing dependencies or connecting to Postgres."""
import ast
import os
from pathlib import Path
import runpy
import sys
import types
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




class WorkerDatabaseTests(unittest.TestCase):
    """Parallel runs (feedback #250) give each xdist worker its own database."""

    def run_guard(self, worker):
        env = {"DATABASE_URL": "production", "TEST_DATABASE_URL": LOCAL}
        if worker is not None:
            env["PYTEST_XDIST_WORKER"] = worker
        with patch.dict(os.environ, env):
            os.environ.pop("PYTEST_XDIST_WORKER", None) if worker is None else None
            runpy.run_path(str(GUARD), run_name="__main__")
            return os.environ["DATABASE_URL"]

    def test_single_process_keeps_base_database(self):
        self.assertEqual(self.run_guard(None), LOCAL)

    def test_worker_gets_its_own_database(self):
        # The guard preflight runs before dependencies are installed, so stub psycopg.
        fake_psycopg = types.ModuleType("psycopg")
        fake_psycopg.connect = lambda *args, **kwargs: None
        fake_sql = types.ModuleType("psycopg.sql")
        fake_psycopg.sql = fake_sql
        with patch.dict(sys.modules, {"psycopg": fake_psycopg, "psycopg.sql": fake_sql}), \
                patch.object(fake_psycopg, "connect") as connect:
            connect.return_value.__enter__.return_value.execute.return_value.fetchone.return_value = (1,)
            for worker in ("gw0", "gw3", "gw11"):
                self.assertEqual(self.run_guard(worker), LOCAL + "_" + worker)
            created = connect.call_args_list
        self.assertEqual([call.args[0] for call in created], [LOCAL] * 3)

    def test_repeat_selection_rechecks_guard_without_reprovisioning(self):
        fake = types.ModuleType("psycopg")
        fake.sql = types.ModuleType("psycopg.sql")
        with patch.dict(sys.modules, {"psycopg": fake}), patch.object(fake, "connect", create=True) as connect, \
                patch.dict(os.environ, TEST_DATABASE_URL=LOCAL, PYTEST_XDIST_WORKER="gw1"):
            select = runpy.run_path(str(GUARD), run_name="__main__")["select_test_database"]
            os.environ.update(DATABASE_URL="production", PGOPTIONS="unsafe")
            select()
            self.assertEqual(os.environ["DATABASE_URL"], LOCAL + "_gw1")
            self.assertNotIn("PGOPTIONS", os.environ)
            self.assertEqual(connect.call_count, 1)
            os.environ["TEST_DATABASE_URL"] = LOCAL + "?dbname=production"
            with self.assertRaises(RuntimeError):
                select()
            os.environ.update(TEST_DATABASE_URL=LOCAL, PYTEST_XDIST_WORKER="gw2")
            select()
            self.assertEqual(os.environ["DATABASE_URL"], LOCAL + "_gw2")
            self.assertEqual(connect.call_count, 2)

    def test_rejects_unexpected_worker_ids(self):
        for worker in ("", "gw", "GW0", "gw0;drop", "../gw1", "gw1234"):
            with self.subTest(worker=worker), self.assertRaises(RuntimeError):
                self.run_guard(worker)


if __name__ == "__main__":
    unittest.main()
