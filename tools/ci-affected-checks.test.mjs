// Feedback #222: pull requests run only the browser checks their changed files need.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { BROWSER_CHECKS, LOBBY_MATRIX, affectedChecks, classifyFile } from "./ci-affected-checks.mjs";

const run = files => BROWSER_CHECKS.filter(check => affectedChecks({ event: "pull_request", files }).checks[check]);
const pr = files => affectedChecks({ event: "pull_request", files });

test("the check list matches the browser checks in the workflows", () => {
  const lobby = readFileSync(new URL("../.github/workflows/lobby-smoke.yml", import.meta.url), "utf8");
  // Feedback #237: the plan job builds the dynamic matrix from LOBBY_MATRIX.
  const matrix = new Set(LOBBY_MATRIX.map(entry => entry.suite));
  assert.deepEqual(new Set(BROWSER_CHECKS), new Set([...matrix, "browser", "two-players"]));
  for (const suite of matrix) assert.ok(LOBBY_MATRIX.some(entry => entry.check === suite), suite + " retains its check name");
  assert.match(lobby, /matrix: \$\{\{ fromJson\(needs\.plan\.outputs\.matrix\) \}\}/);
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
  assert.deepEqual(run(["client/src/Court.tsx"]), ["Fast Hoops UI", "Fast Hoops idle UI", "Arena Boosts UI", "Hardcore UI", "two-players"]);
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
  assert.deepEqual(run(["backend/app/dev_feedback.py", "backend/app/dev_git_workflow.py"]), ["Active Players UI", "Git Workflow UI", "Test Suites UI", "Agent Communication UI"]);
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
  assert.deepEqual(run(["docs/ci.md", "client/src/bowling/Lane.tsx"]), ["Arena Boosts UI", "Strike Zone UI", "two-players"]);
});

test("a game change plus a shared change runs the full browser suite", () => {
  assert.equal(pr(["client/src/Court.tsx", "client/App.tsx"]).full, true);
});

test("lobby art changes run the lobby checks", () => {
  assert.deepEqual(run(["client/src/WinterArena.tsx"]), ["Lobby smoke", "Lobby startup performance", "Dialog regressions"]);
});

// Review of PR #260: every game source folder runs each cross-game check that exercises it.
const includesAll = (files, checks) => {
  const selected = run(files);
  for (const check of checks) assert.ok(selected.includes(check), files.join(", ") + " should run " + check + "; selected: " + (selected.join(", ") || "none"));
};

test("Hyper Puck source runs Arena Boosts UI and two-players as well as its own checks", () => {
  for (const file of ["client/src/hyperpuck/HyperPuck.tsx", "client/src/hyperpuck/online.ts", "client/src/hyperpuck/onlineStore.ts", "backend/app/hyper_puck_online.py", "client/assets/arena/hyper-puck.webp"]) {
    assert.equal(pr([file]).full, false, file);
    includesAll([file], ["Hyper Puck UI", "Arena Boosts UI", "two-players"]);
  }
});

test("Hyper Puck V2 source runs its own check; no cross-game suite opens the archived V2 game", () => {
  assert.deepEqual(run(["client/src/hyperpuck2/HyperPuckV2.tsx", "client/src/hyperpuck2/engine.ts"]), ["Hyper Puck V2 UI"]);
});

test("Strike Zone source runs Arena Boosts UI, which buys a boost in strike-zone", () => {
  includesAll(["client/src/bowling/Lane.tsx"], ["Strike Zone UI", "Arena Boosts UI", "two-players"]);
  includesAll(["client/assets/arena/strike-zone.webp"], ["Strike Zone UI", "Arena Boosts UI"]);
});

test("Cricket source runs Arena Boosts UI and two-players, which both open cricket-smash", () => {
  includesAll(["client/src/cricket/World.tsx"], ["Lobby smoke", "Dialog regressions", "Hardcore UI", "Arena Boosts UI", "two-players"]);
});

test("Club source runs Arena Boosts UI, which plays pool-masters and the Club reward retry", () => {
  includesAll(["client/src/club/Club.tsx"], ["Lobby smoke", "Dialog regressions", "two-players", "Arena Boosts UI"]);
  includesAll(["backend/app/club.py"], ["two-players", "Arena Boosts UI"]);
});

test("Club duel code shared with the other arena games runs those games' checks", () => {
  for (const file of ["client/src/club/arenaDuel.ts", "client/src/club/duel.ts"]) {
    includesAll([file], ["Fast Hoops UI", "Fast Hoops idle UI", "Arena Boosts UI", "Hyper Puck UI", "Strike Zone UI", "Turbo Rush UI", "Hardcore UI", "two-players"]);
  }
});

test("every game source folder runs the cross-game checks that open that game", () => {
  const expected = {
    "client/src/Court.tsx": ["Fast Hoops UI", "Fast Hoops idle UI", "Arena Boosts UI", "Hardcore UI", "two-players"],
    "client/src/Bullseye.tsx": ["Arena Boosts UI", "Hardcore UI", "two-players"],
    "client/src/GalaxyBlitz.tsx": ["Arena Boosts UI", "Hardcore UI", "two-players"],
    "client/src/cricket/CricketSmash.tsx": ["Arena Boosts UI", "Hardcore UI", "two-players", "Dialog regressions"],
    "client/src/hyperpuck/Stage.web.tsx": ["Hyper Puck UI", "Arena Boosts UI", "two-players"],
    "client/src/hyperpuck2/render.ts": ["Hyper Puck V2 UI"],
    "client/src/bowling/StrikeZone.tsx": ["Strike Zone UI", "Arena Boosts UI", "two-players"],
    "client/src/TurboRush.tsx": ["Turbo Rush UI", "Turbo Tracks UI", "Arena Boosts UI", "Hardcore UI", "Arena Shop UI", "two-players"],
    "client/src/garage/GaragePanel.tsx": ["Turbo Rush UI", "Arena Shop UI", "Arena Boosts UI", "two-players"],
    "client/src/penalty/PenaltyKings.tsx": ["Arena Boosts UI", "Hardcore UI", "two-players"],
    "client/src/club/Field.tsx": ["two-players", "Arena Boosts UI", "Dialog regressions"],
  };
  for (const [file, checks] of Object.entries(expected)) {
    assert.equal(pr([file]).full, false, file);
    includesAll([file], checks);
  }
});

test("Test Suites dashboard changes run the Test Suites UI browser check", () => {
  assert.deepEqual(run(["tools/test-suites.browser.mjs"]), ["Test Suites UI"]);
  assert.deepEqual(run(["client/src/dev/TestSuitesPage.web.tsx"]), ["Test Suites UI"]);
  assert.deepEqual(run(["client/src/dev/testSuitesModel.ts"]), ["Test Suites UI"]);
  assert.ok(run(["backend/app/dev_test_suites.py"]).includes("Test Suites UI"));
  assert.ok(LOBBY_MATRIX.some(entry => entry.check === "Test Suites UI" && entry.suite === "Test Suites UI"));
});

test("Agent Communication dashboard changes run the Agent Communication UI browser check", () => {
  assert.deepEqual(run(["tools/agent-communication.browser.mjs"]), ["Agent Communication UI"]);
  assert.deepEqual(run(["client/src/dev/AgentCommunicationPage.web.tsx"]), ["Agent Communication UI"]);
  assert.deepEqual(run(["client/src/dev/agentCommunicationModel.ts"]), ["Agent Communication UI"]);
  assert.ok(run(["backend/app/dev_agent_communication.py"]).includes("Agent Communication UI"));
  assert.ok(LOBBY_MATRIX.some(entry => entry.check === "Agent Communication UI" && entry.suite === "Agent Communication UI"));
});

test("story game changes run the campaign browser suite", () => {
  assert.deepEqual(run(["client/src/story/EmberCircuit.tsx"]), ["Story campaigns UI"]);
  assert.deepEqual(run(["tools/story-campaigns.browser.mjs"]), ["Story campaigns UI"]);
  assert.deepEqual(run(["client/assets/arena/sunken-signal.webp"]), ["Story campaigns UI"]);
});

test("localized shell game features run their game and dependent cross-game checks", () => {
  const lobby = ["Lobby smoke", "Lobby startup performance", "Dialog regressions"];
  const expected = {
    "fast-hoops": ["Fast Hoops UI", "Fast Hoops idle UI", "Arena Boosts UI", "Hardcore UI", "two-players"],
    bullseye: ["Arena Boosts UI", "Hardcore UI", "two-players"],
    galaxy: ["Arena Boosts UI", "Hardcore UI", "two-players"],
    "turbo-rush": ["Turbo Rush UI", "Turbo Tracks UI", "Arena Boosts UI", "Hardcore UI", "Arena Shop UI", "two-players"],
    "strike-zone": ["Strike Zone UI", "Arena Boosts UI", "two-players"],
    "penalty-kings": ["Arena Boosts UI", "Hardcore UI", "two-players"],
    story: ["Story campaigns UI"],
  };
  for (const [name, checks] of Object.entries(expected)) {
    const file = "client/src/gameFeatures/" + name + ".ts";
    if (["bullseye", "galaxy", "turbo-rush", "strike-zone"].includes(name)) {
      assert.deepEqual(run([file.replace(".ts", ".progress.ts")]).sort(), [...new Set([...lobby, ...checks])].sort(), file);
    }
    assert.equal(pr([file]).full, false, file);
    assert.deepEqual(run([file]).sort(), [...new Set([...lobby, ...checks])].sort(), file);
  }
  for (const file of ["client/src/gameCatalog.ts", "client/src/gameInstructions.ts", "client/src/gameFeatures/story.progress.ts", "client/src/gameFeatures/new-game.ts", "client/src/gameFeatures/shared.ts"]) {
    assert.equal(pr([file]).full, true, file);
  }
  const mixed = ["client/src/gameFeatures/fast-hoops.ts", "client/src/gameFeatures/story.ts"];
  assert.equal(pr(mixed).full, false);
  includesAll(mixed, [...expected["fast-hoops"], ...expected.story, ...lobby]);
  assert.equal(pr([...mixed, "client/App.tsx"]).full, true);
});
