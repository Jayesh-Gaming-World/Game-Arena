import test from "node:test";
import assert from "node:assert/strict";

import { affectedChecks, affectedGateScope, BROWSER_CHECKS } from "./ci-affected-checks.mjs";
import { BROWSER_SUITES } from "./ci-browser-suites.mjs";
import {
  auditRepository, expectedBrowserCommandOwners, featureForPath, readOwnershipManifest,
  simulateOwnership, unionCoverage, validateOwnershipManifest, withFeatureDependents,
} from "./ci-feature-ownership.mjs";

const manifest = readOwnershipManifest();
const copy = () => JSON.parse(JSON.stringify(manifest));
const fullChecks = [...BROWSER_CHECKS].sort();
const empty = { browserChecks: [], backend: [], node: [], web: false };
const find = (data, id) => data.features.find(f => f.id === id);

test("checked-in ci-feature-ownership.json validates against the real files and browser workflows", () => {
  // Keep this test selected on changes to .github/workflows/lobby-smoke.yml
  // and .github/workflows/multiplayer-browser.yml, even during audit-only rollout.
  const result = auditRepository(manifest);
  assert.ok(result.features > 0);
  assert.ok(result.browserCommands > 0);
  assert.ok(result.routes > 0);
  for (const entry of BROWSER_SUITES) {
    for (const [script] of entry.commands) {
      assert.ok(manifest.browserCommandOwners[script].includes(entry.suite), script);
    }
  }
  // Shared Hardcore scripts retain ownership of their logical suite, not just one shard.
  assert.deepEqual(manifest.browserCommandOwners["tools/hardcore.browser.mjs"], ["Hardcore UI"]);
  assert.deepEqual(manifest.browserCommandOwners["tools/hyperpuck-comfort.browser.mjs"], ["Hyper Puck UI"]);
});

test("nested feature ownership is segment bounded and transitive", () => {
  const data = copy();
  find(data, "strike-zone").paths.push("backend/app/features/bowling/");
  find(data, "strike-zone").backendTests.push("backend/tests/nested/test_bowling.py");
  assert.equal(validateOwnershipManifest(data), data);
  assert.equal(featureForPath(data, "backend/app/features/bowling/nested/physics.py").id, "strike-zone");
  assert.equal(featureForPath(data, "backend/app/features/bowling_helper.py"), undefined);
  assert.ok(withFeatureDependents(manifest, ["feedback"]).includes("mcp-control"));
  assert.ok(withFeatureDependents(manifest, ["feedback"]).includes("ci-queue"));
});

test("duplicate or overlapping paths cannot silently pick a winner", () => {
  const data = copy();
  find(data, "club").paths.push("client/src/bowling/nested/");
  assert.throws(() => validateOwnershipManifest(data), /ambiguous path/);
  assert.equal(simulateOwnership({manifest: data, files: ["client/src/bowling/nested/physics.ts"], baseline: empty}).safeCoverage.backend, "all");
  const duplicate = copy();
  find(duplicate, "review-knowledge").routeTests.push({path: "/api/dev/feedback", tests: ["backend/tests/test_dev_mode.py"]});
  assert.throws(() => validateOwnershipManifest(duplicate), /ambiguous route/);
});

test("unknown dependency, cyclic dependency and missing backend evidence are rejected", () => {
  const data = copy();
  find(data, "core").dependsOn.push("workflow-monitor");
  assert.throws(() => validateOwnershipManifest(data), /dependency cycle/);
  const bad = copy();
  find(bad, "story").dependsOn.push("new-undeclared");
  assert.throws(() => validateOwnershipManifest(bad), /unknown dependency/);
  const missing = copy();
  find(missing, "ac-reload").backendTests = [];
  assert.throws(() => validateOwnershipManifest(missing), /without backend test evidence/);
});

test("browser command ownership requires every logical suite and known command", () => {
  const data = copy();
  delete data.browserCommandOwners["tools/hyperpuck-comfort.browser.mjs"];
  assert.throws(() => validateOwnershipManifest(data), /unowned browser command/);
  const wrong = copy();
  wrong.browserCommandOwners["tools/dialogs.browser.mjs"] = ["Lobby smoke"];
  assert.throws(() => validateOwnershipManifest(wrong), /wrong logical suites/);
  const unknown = copy();
  unknown.browserCommandOwners["tools/startup.browser.mjs"] = ["not-a-check"];
  assert.throws(() => validateOwnershipManifest(unknown), /invalid entry/);
  assert.deepEqual(expectedBrowserCommandOwners()["tools/dialogs.browser.mjs"], ["Dialog regressions", "Lobby smoke"]);
});

test("route-only and dedicated backend evidence and browser command fixes are in the proposal", () => {
  const result = simulateOwnership({manifest, files: ["backend/app/dev_ac_reload.py", "tools/hyperpuck-comfort.browser.mjs"], baseline: empty});
  assert.deepEqual(result.features, ["ac-reload"]);
  assert.deepEqual(result.proposal.backend, ["backend/tests/test_dev_ac_reload.py"]);
  assert.deepEqual(result.proposal.browserChecks, ["Arena Boosts UI", "Hyper Puck UI"]);
  assert.deepEqual(result.safeCoverage, result.proposal);
});

test("safe coverage unions actual current selector rather than dropping its tests", () => {
  const files = ["backend/app/test_suites_catalog.json", "backend/app/dev_git_workflow.py"];
  const expectedBrowsers = BROWSER_CHECKS.filter(check => affectedChecks({files}).checks[check]);
  const expectedGate = affectedGateScope({files});
  const result = simulateOwnership({manifest, files});
  assert.equal(result.auditOnly, true);
  assert.ok(!result.failure);
  assert.ok(expectedBrowsers.every(check => result.safeCoverage.browserChecks.includes(check)));
  for (const category of ["backend", "node"]) {
    const safe = result.safeCoverage[category];
    if (expectedGate[category] === "all") assert.equal(safe, "all");
    else assert.ok(safe === "all" || expectedGate[category].every(path => safe.includes(path)));
  }
  assert.ok(!expectedGate.web || result.safeCoverage.web);
  assert.ok(result.features.includes("mcp-control"));
  assert.ok(result.proposal.backend.includes("backend/tests/test_dev_test_suites.py"));
});

test("coverage union preserves baseline-only tests, full sentinels, and web requirements", () => {
  assert.deepEqual(unionCoverage(
    { browserChecks: ["Lobby smoke"], backend: "all", node: ["a"], web: true },
    { browserChecks: ["Hyper Puck UI"], backend: ["b"], node: ["c"], web: false },
  ), { browserChecks: ["Hyper Puck UI", "Lobby smoke"], backend: "all", node: ["a", "c"], web: true });
});

test("empty, unknown, unsafe, main and manual changes always fail open", () => {
  const full = { browserChecks: fullChecks, backend: "all", node: "all", web: true };
  for (const files of [[], ["backend/new/unknown.py"], ["client/src/bowling/../unknown.ts"], ["/secret"], ["client/src/bowling/../"]]) {
    assert.deepEqual(simulateOwnership({manifest, files, baseline: empty}).safeCoverage, full);
  }
  for (const event of ["push", "workflow_dispatch"]) {
    assert.deepEqual(simulateOwnership({manifest, files: ["backend/app/dev_ac_reload.py"], event, baseline: empty}).safeCoverage, full);
  }
  assert.deepEqual(simulateOwnership({manifest, files: ["client/App.tsx"], baseline: empty}).safeCoverage, full);
});
