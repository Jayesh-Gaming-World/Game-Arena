import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { BROWSER_SUITES, HARDCORE_SHARDS, LOBBY_MATRIX, browserCommands, hardcoreCasePlan } from "./ci-browser-suites.mjs";
import { BROWSER_CHECKS, affectedChecks, planOutputs } from "./ci-affected-checks.mjs";

// This baseline is the previous workflow's entire command list. Changing it
// intentionally requires a review of how each old case is covered.
const oldCommands = {
  "Lobby smoke": ["dialogs --smoke"],
  "Lobby startup performance": ["lobby-startup"],
  "Dialog regressions": ["dialogs"],
  "Account Info UI": ["account-info"],
  "Active Players UI": ["active-players"],
  "Git Workflow UI": ["git-workflow"],
  "Test Suites UI": ["test-suites"],
  "Arena Shop UI": ["shop"],
  "Fast Hoops UI": ["fast-hoops"],
  "Fast Hoops idle UI": ["hoops-idle"],
  "Arena Boosts UI": ["boosts", "arena-boost", "reload-ac", "gamer-id", "ac-economy"],
  "Hyper Puck UI": ["hyperpuck-idle", "hyperpuck-comfort"],
  "Hyper Puck V2 UI": ["hyper-puck-v2"],
  "Strike Zone UI": ["strike-camera"],
  "Turbo Rush UI": ["turbo-idle", "garage"],
  "Story campaigns UI": ["story-campaigns"],
  "Turbo Tracks UI": ["turbo-tracks"],
};

const oldName = ([path, ...args]) => [path.replace(/^tools\//, "").replace(/\.browser\.mjs$/, ""), ...args].join(" ");
test("every non-Hardcore legacy command remains exactly once with the same arguments", () => {
  assert.deepEqual(
    Object.fromEntries(BROWSER_SUITES.filter(entry => entry.suite !== "Hardcore UI")
      .map(entry => [entry.check, browserCommands(entry.check).map(oldName)])),
    oldCommands,
  );
  assert.throws(() => browserCommands("missing"));
  assert.throws(() => browserCommands("Lobby smoke; echo unsafe"));
});

test("each legacy logical check has a retained original name and every planned job is unique", () => {
  const logical = BROWSER_CHECKS.filter(check => check !== "browser" && check !== "two-players");
  assert.deepEqual(new Set(LOBBY_MATRIX.map(entry => entry.suite)), new Set(logical));
  for (const suite of logical) assert.ok(LOBBY_MATRIX.some(entry => entry.check === suite && entry.suite === suite));
  assert.equal(new Set(LOBBY_MATRIX.map(entry => entry.check)).size, LOBBY_MATRIX.length);
  assert.deepEqual(LOBBY_MATRIX.map(entry => entry.seconds), LOBBY_MATRIX.map(entry => entry.seconds).sort((a, b) => b - a));
});

const plan = options => JSON.parse(planOutputs(affectedChecks(options)).matrix).include;
test("a Hardcore source change schedules every shard exactly once, not just the original check", () => {
  const expected = LOBBY_MATRIX.filter(entry => entry.suite === "Hardcore UI");
  assert.equal(expected.length, HARDCORE_SHARDS.length);
  for (const path of ["client/src/HardcoreControls.tsx", "tools/hardcore.browser.mjs"]) {
    assert.deepEqual(plan({ files: [path] }), expected);
  }
  assert.deepEqual(plan({ files: ["docs/ci.md"] }), []);
  for (const event of ["push", "workflow_dispatch"]) assert.deepEqual(plan({ event }), LOBBY_MATRIX);
  assert.deepEqual(plan({ files: ["client/App.tsx"] }), LOBBY_MATRIX);
  assert.deepEqual(plan({ files: ["tools/ci-browser-suites.mjs"] }), LOBBY_MATRIX);
});

const views = ["desktop", "phone", "landscape"].map(name => ({ name }));
const arcade = ["galaxy-blitz", "turbo-rush"].map(slug => ({ slug }));
const caseId = entry => [entry.type, entry.view.name, entry.game?.slug, entry.bowling ? "bowling" : "", entry.slowPlayback ? "slow" : ""].filter(Boolean).join(":");
const legacyLayout = [
  "layout:desktop", "layout:phone", "layout:landscape", "layout:short-phone",
  "layout:desktop:bowling", "layout:desktop:bowling:slow",
];
const legacyFull = [
  ...legacyLayout,
  "slow-countdown:desktop", "arcade:desktop:galaxy-blitz", "arcade:desktop:turbo-rush", "cricket:desktop",
  "slow-countdown:phone", "arcade:phone:galaxy-blitz", "arcade:phone:turbo-rush", "cricket:phone",
  "slow-countdown:landscape", "arcade:landscape:galaxy-blitz", "arcade:landscape:turbo-rush", "cricket:landscape",
  "solo-only:desktop",
];

test("all 19 original Hardcore cases remain, including short phone and slow playback", () => {
  assert.deepEqual(hardcoreCasePlan(views, arcade).map(caseId), legacyFull);
  assert.deepEqual(hardcoreCasePlan(views, arcade, { layoutOnly: true }).map(caseId), legacyLayout);
  const plannedShards = BROWSER_SUITES.filter(entry => entry.suite === "Hardcore UI")
    .flatMap(entry => browserCommands(entry.check).map(([script, arg]) => {
      assert.equal(script, "tools/hardcore.browser.mjs");
      assert.match(arg, /^--shard=/);
      return arg.slice("--shard=".length);
    }));
  assert.deepEqual(new Set(plannedShards), new Set(HARDCORE_SHARDS));
  assert.equal(plannedShards.length, HARDCORE_SHARDS.length);
  const sharded = plannedShards.flatMap(shard => {
    const cases = hardcoreCasePlan(views, arcade, { shard });
    assert.ok(cases.length, shard + " cannot be empty");
    return cases.map(caseId);
  });
  assert.deepEqual(sharded.sort(), [...legacyFull].sort());
  assert.equal(new Set(sharded).size, sharded.length);
  assert.throws(() => hardcoreCasePlan(views, arcade, { shard: "missing" }));
  assert.throws(() => hardcoreCasePlan(views, arcade, { shard: "desktop", layoutOnly: true }));
  assert.throws(() => hardcoreCasePlan([...views, { name: "another-viewport" }], arcade));
});

test("multiplayer-only shard planner changes select only the aggregate multiplayer suite", () => {
  const result = affectedChecks({ files: ["tools/multiplayer-ci-plan.mjs"] });
  assert.deepEqual(Object.entries(result.checks).filter(([, selected]) => selected).map(([check]) => check), ["two-players"]);
  assert.deepEqual(JSON.parse(planOutputs(result).matrix).include, []);
});

// Feedback #282: the Lobby startup matrix is declared statically so GitHub
// registers every shard check from the start of the run. It must list exactly
// the LOBBY_MATRIX entries, in the same order, or the two drift apart.
test("the static Lobby startup matrix matches LOBBY_MATRIX exactly (#282)", () => {
  const workflow = readFileSync(new URL("../.github/workflows/lobby-smoke.yml", import.meta.url), "utf8");
  const lobbyStart = workflow.indexOf("\n  lobby:\n");
  assert.ok(lobbyStart >= 0, "lobby job exists");
  const lobby = workflow.slice(lobbyStart + 1);
  const block = lobby.match(/\n      matrix:\n        include:\n((?:          - \{[^\n]*\}\n)+)/);
  assert.ok(block, "lobby declares a static matrix include list");
  const entries = block[1].trimEnd().split("\n").map(line => {
    const m = line.match(/^          - \{ check: (".*?"), suite: (".*?"), seconds: (\d+), minutes: (\d+) \}$/);
    assert.ok(m, "unrecognised static matrix entry: " + line);
    return { check: JSON.parse(m[1]), suite: JSON.parse(m[2]), seconds: Number(m[3]), minutes: Number(m[4]) };
  });
  assert.deepEqual(entries, LOBBY_MATRIX.map(({ check, suite, seconds, minutes }) => ({ check, suite, seconds, minutes })));
  assert.doesNotMatch(workflow, /fromJson\(needs\.plan\.outputs\.matrix\)/, "the matrix must not be built dynamically from plan outputs");
  // Each static shard runs only when plan selected it; otherwise it skips without a runner.
  assert.match(lobby, /contains\(needs\.plan\.outputs\.selected, format\('\|\{0\}\|', matrix\.check\)\)/);
  assert.match(workflow, /^      selected: \$\{\{ steps\.plan\.outputs\.selected \}\}$/m);
  for (const entry of LOBBY_MATRIX) assert.ok(!entry.check.includes("|"), entry.check + " must not contain the | delimiter");
});

test("plan outputs list the selected Lobby shard checks between | delimiters (#282)", () => {
  const docs = planOutputs(affectedChecks({ event: "pull_request", files: ["docs/ci.md"] }));
  assert.equal(docs.selected, "||");
  const strike = planOutputs(affectedChecks({ event: "pull_request", files: ["client/src/bowling/StrikeZone.tsx"] }));
  const selected = strike.selected.split("|").filter(Boolean);
  assert.deepEqual(selected, JSON.parse(strike.matrix).include.map(entry => entry.check));
  assert.ok(selected.includes("Strike Zone UI"));
  assert.ok(strike.selected.startsWith("|") && strike.selected.endsWith("|"));
  for (const event of ["push", "workflow_dispatch"]) {
    const full = planOutputs(affectedChecks({ event, files: ["docs/ci.md"] }));
    assert.deepEqual(full.selected.split("|").filter(Boolean), LOBBY_MATRIX.map(entry => entry.check));
  }
});
