// Feedback #222: pull requests run only the browser checks their changed files need.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { BROWSER_CHECKS, affectedChecks, classifyFile } from "./ci-affected-checks.mjs";

const run = files => BROWSER_CHECKS.filter(check => affectedChecks({ event: "pull_request", files }).checks[check]);
const pr = files => affectedChecks({ event: "pull_request", files });

test("the check list matches the browser checks in the workflows", () => {
  const lobby = readFileSync(new URL("../.github/workflows/lobby-smoke.yml", import.meta.url), "utf8");
  const matrix = [...lobby.matchAll(/- check: (.+)/g)].map(match => match[1].trim());
  assert.deepEqual(BROWSER_CHECKS, [...matrix, "browser", "two-players"]);
});

test("pushes to main and manual runs always run the full browser suite", () => {
  for (const event of ["push", "workflow_dispatch"]) {
    const result = affectedChecks({ event, files: ["docs/ci.md"] });
    assert.equal(result.full, true);
    assert.deepEqual(BROWSER_CHECKS.filter(check => result.checks[check]), BROWSER_CHECKS);
  }
});

test("a Fast Hoops-only change runs the Fast Hoops suites and the boosts check that covers it", () => {
  const result = pr(["client/src/Court.tsx", "client/src/hoopsHands.ts"]);
  assert.equal(result.full, false);
  assert.deepEqual(run(["client/src/Court.tsx"]), ["Fast Hoops UI", "Fast Hoops idle UI", "Arena Boosts UI"]);
});

test("a dedicated browser test file runs the check that executes it", () => {
  assert.deepEqual(run(["tools/strike-camera.browser.mjs"]), ["Strike Zone UI"]);
  assert.deepEqual(run(["tools/club-duel-final.browser.mjs"]), ["two-players"]);
  assert.deepEqual(run(["tools/turbo-live.browser.mjs"]), ["two-players"]);
});

test("docs-only changes skip every browser suite", () => {
  const result = pr(["docs/ci.md", "README.md", "CONTRIBUTING.md"]);
  assert.equal(result.full, false);
  assert.deepEqual(run(["docs/ci.md", "README.md"]), []);
});

test("Node unit tests alone do not start browser suites", () => {
  assert.deepEqual(run(["tools/bowling.test.mjs", "tools/ci-guide.test.mjs"]), []);
});

test("developer backend changes run the developer page checks, not game suites", () => {
  assert.deepEqual(run(["backend/app/dev_feedback.py", "backend/app/dev_git_workflow.py"]), ["Active Players UI", "Git Workflow UI"]);
});

test("shared gameplay, auth or lobby backend changes run the full browser suite", () => {
  for (const file of ["backend/app/auth.py", "backend/app/main.py", "backend/app/db.py", "backend/app/presence.py"]) {
    assert.equal(pr([file]).full, true, file);
  }
});

test("club changes run the two-player browser check", () => {
  assert.ok(run(["client/src/club/Club.tsx"]).includes("two-players"));
  assert.ok(run(["backend/app/club.py"]).includes("two-players"));
});

test("shared client, dependency and workflow changes run the full browser suite", () => {
  for (const file of [
    "client/App.tsx",
    "client/src/GameFrame.tsx",
    "client/src/PanelHeader.tsx",
    "client/package.json",
    "package.json",
    ".github/workflows/lobby-smoke.yml",
    "tools/build-web.ts",
    "tools/ci-affected-checks.mjs",
  ]) {
    assert.equal(pr([file]).full, true, file);
  }
});

test("an unknown path runs the full browser suite", () => {
  assert.equal(pr(["some/new/place.txt"]).full, true);
  assert.equal(classifyFile("client/src/BrandNewSharedThing.tsx").kind, "full");
});

test("an empty change list runs the full browser suite", () => {
  assert.equal(pr([]).full, true);
});

test("a docs change plus a game change runs that game's checks only", () => {
  assert.equal(pr(["docs/ci.md", "client/src/bowling/Lane.tsx"]).full, false);
  assert.deepEqual(run(["docs/ci.md", "client/src/bowling/Lane.tsx"]), ["Strike Zone UI"]);
});

test("a game change plus a shared change runs the full browser suite", () => {
  assert.equal(pr(["client/src/Court.tsx", "client/App.tsx"]).full, true);
});

test("lobby art changes run the lobby checks", () => {
  assert.deepEqual(run(["client/src/WinterArena.tsx"]), ["Lobby smoke", "Lobby startup performance", "Dialog regressions"]);
});
