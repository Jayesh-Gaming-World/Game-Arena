// Feedback #213: the two-player end-screen check only protects Club duels while CI runs it.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { affectedChecks } from "./ci-affected-checks.mjs";

const root = new URL("../", import.meta.url);
const file = "tools/club-duel-final.browser.mjs";
const workflow = readFileSync(new URL(".github/workflows/multiplayer-browser.yml", root), "utf8");

test("the Multiplayer browser workflow runs the Club duel end-screen check", () => {
  assert.ok(existsSync(new URL(file, root)));
  assert.match(workflow, /NODE_PATH: \$\{\{ runner\.temp \}\}\/browser\/node_modules/);
  assert.match(workflow, /group: \[[^\]]*club-duel-final[^\]]*\]/);
  assert.match(workflow, /^ +club-duel-final\)\n +node tools\/club-duel-final\.browser\.mjs http:\/\/127\.0\.0\.1:8046$/m);
  // Lobby startup calls this workflow after the mandatory checks; path scoping
  // decides inside the job so the check still reports success when it is not needed.
  assert.match(workflow, /\n  workflow_call:\n/);
  assert.doesNotMatch(workflow, /\n    paths:\n/);
  // Feedback #371: browser-tests.yml calls the Multiplayer browser workflow.
  assert.match(readFileSync(new URL(".github/workflows/browser-tests.yml", root), "utf8"), /uses: \.\/.github\/workflows\/multiplayer-browser\.yml/);
  assert.doesNotMatch(readFileSync(new URL(".github/workflows/lobby-smoke.yml", root), "utf8"), /multiplayer-browser\.yml/);
  assert.match(workflow, /node tools\/ci-affected-checks\.mjs/);
  for (const changed of [file, "client/src/club/Club.tsx"]) {
    assert.equal(affectedChecks({ event: "pull_request", files: [changed] }).checks["two-players"], true, changed);
  }
});

test("the Multiplayer browser workflow runs the full two-player suite on main", () => {
  const lobby = readFileSync(new URL(".github/workflows/lobby-smoke.yml", root), "utf8");
  assert.match(lobby, /\n  push:\n    branches: \[main, backend-test-isolation\]\n/);
  assert.match(lobby, /\n  workflow_dispatch:\n/);
  assert.doesNotMatch(workflow, /\n  pull_request:\n|\n  push:\n/);
});
