// Feedback #250: the security job runs backend pytest in parallel with
// pytest-xdist, one disposable database per worker, on the same single runner.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (path) => readFileSync(new URL("../" + path, import.meta.url), "utf8");

test("security stays one job named security and runs the backend script", () => {
  const workflow = read(".github/workflows/lobby-smoke.yml");
  const start = workflow.indexOf("\n  security:\n");
  assert.ok(start >= 0);
  const rest = workflow.slice(start + 1);
  const next = rest.search(/\n  [a-zA-Z0-9_-]+:\n/);
  const security = next >= 0 ? rest.slice(0, next) : rest;
  assert.match(security, /bash tools\/test-backend\.sh/);
  assert.match(security, /\|\| 'security' \}\}$/m, "security keeps the check name security except on unrelated label events");
  assert.doesNotMatch(security, /strategy:/, "security stays a single runner");
});

test("backend script runs pytest-xdist with a serial fallback", () => {
  const script = read("tools/test-backend.sh");
  assert.match(script, /PYTEST_XDIST_WORKERS:-auto/);
  assert.match(script, /python3 -m pytest -q -n "\$workers" --dist load/);
  assert.match(script, /python3 -m pytest -q\n/);
  assert.match(read("backend/requirements.txt"), /^pytest-xdist==/m);
});

test("conftest isolates each xdist worker in arena_test_<worker>", () => {
  const conftest = read("backend/tests/conftest.py");
  assert.match(conftest, /PYTEST_XDIST_WORKER/);
  assert.match(conftest, /f"\{BASE_DATABASE\}_\{worker\}"/);
  assert.ok(conftest.includes('/arena_test"'),
    "the configured TEST_DATABASE_URL must still be the disposable arena_test database");
});

test("CI docs describe parallel pytest and per-worker databases", () => {
  assert.match(read("docs/ci.md"), /## Parallel backend tests in `security`/);
  assert.match(read("docs/ci.md"), /arena_test_<worker>/);
  assert.match(read("docs/security-verification.md"), /arena_test_<worker>/);
});
