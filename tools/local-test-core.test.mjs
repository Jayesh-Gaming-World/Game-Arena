import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import test from "node:test";
import { corePlan } from "./local-test-core.mjs";

const files = readdirSync(new URL(".", import.meta.url))
  .filter(name => name.endsWith(".test.mjs")).sort().map(name => "tools/" + name);
const nodeFiles = tasks => tasks.find(t => t.id === "node").args.filter(arg => arg.endsWith(".test.mjs"));

test("the full plan runs all Node tests once and verifies cache coverage from the complete pytest report", () => {
  const tasks = corePlan("full");
  assert.deepEqual(nodeFiles(tasks), files);
  const backend = tasks.find(t => t.id === "backend");
  assert.deepEqual(backend.args, ["bash", "tools/test-backend.sh"]);
  const cache = tasks.find(t => t.id === "cache-headers");
  assert.ok(tasks.indexOf(cache) > tasks.indexOf(backend));
  assert.deepEqual(cache.args, ["python3", "tools/verify-cache-header-results.py", backend.env.PYTEST_JUNITXML]);
  assert.deepEqual(tasks.find(t => t.id === "typescript").args,
    ["node", "client/node_modules/typescript/bin/tsc", "--noEmit", "-p", "client"]);
  assert.ok(tasks.some(t => t.args.includes("tools/test_send_collab_pr.py")));
  assert.ok(tasks.some(t => t.args.includes("tools/check-test-catalog.mjs")));
});

test("quick keeps watchdog, game performance, local tooling and targeted API smoke checks", () => {
  const tasks = corePlan("quick");
  const selected = nodeFiles(tasks);
  assert.ok(selected.length < files.length);
  assert.equal(new Set(selected).size, selected.length);
  assert.ok(selected.every(file => files.includes(file)));
  for (const file of files.filter(f => f.startsWith("tools/local-test"))) assert.ok(selected.includes(file), file);
  for (const suite of ["startup", "rollback", "game-loading", "game-performance", "loading-gate", "medium-quality",
                       "bowling", "signOut", "club-live"]) {
    assert.ok(selected.includes(`tools/${suite}.test.mjs`), suite);
  }
  const cases = tasks.find(t => t.id === "backend").args.slice(2);
  assert.ok(cases.length > 0);
  assert.equal(new Set(cases).size, cases.length);
  for (const selector of cases) {
    const [file, name] = selector.split("::");
    assert.match(file, /^backend\/tests\/test_\w+\.py$/);
    const source = readFileSync(new URL("../" + file, import.meta.url), "utf8");
    assert.ok(source.includes("def " + name + "("), selector);
  }
  assert.ok(cases.includes("backend/tests/test_api.py::test_create_score_and_leaderboard"));
  assert.ok(cases.includes("backend/tests/test_api.py::test_api_browser_policy"));
  assert.ok(cases.includes("backend/tests/test_api.py::test_browser_cookie_login_and_guest_feedback"));
  assert.ok(!tasks.some(t => t.id === "cache-headers"));
});

test("both modes guard the disposable database, avoid online installs and emit separate reports", () => {
  assert.throws(() => corePlan("quik"), /quick or full/);
  for (const mode of ["quick", "full"]) {
    const tasks = corePlan(mode);
    assert.equal(new Set(tasks.map(t => t.id)).size, tasks.length);
    assert.equal(tasks[0].id, "guard");
    assert.deepEqual(tasks[0].args, ["python3", "tools/check_db_guard.py"]);
    assert.ok(tasks.every(t => t.label && Number.isInteger(t.timeout) && t.timeout > 0));
    const backend = tasks.find(t => t.id === "backend");
    assert.equal(backend.env.PYTEST_JUNITXML, "/results/backend.xml");
    assert.equal(backend.env.PIP_NO_INDEX, "1");
    assert.ok(!("TEST_DATABASE_URL" in backend.env));
    assert.ok(!("PYTEST_XDIST_WORKERS" in backend.env));
    const node = tasks.find(t => t.id === "node");
    assert.deepEqual(node.args.slice(0, 2), ["node", "--test"]);
    assert.ok(node.args.includes("--test-reporter=junit"));
    assert.ok(node.args.includes("--test-reporter-destination=/results/node.xml"));
    for (const file of ["test-ios-package.mjs", "check-web-chunks.mjs", "check-packed-models.mjs"]) {
      assert.equal(tasks.filter(t => t.args.includes("tools/" + file)).length, 1);
    }
    backend.args.length = 0;
    assert.ok(corePlan(mode).find(t => t.id === "backend").args.length);
  }
});
