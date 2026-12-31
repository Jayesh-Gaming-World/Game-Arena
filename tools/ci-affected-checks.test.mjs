// Feedback #222: pull requests run only the browser checks their changed files need.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { BROWSER_SUITES } from "./ci-browser-suites.mjs";
import { BROWSER_CHECKS, LOBBY_MATRIX, affectedChecks, affectedGateScope, backendTestsForPaths, classifyFile, developerFeatureScope } from "./ci-affected-checks.mjs";

import { planOutputs } from "./ci-affected-checks.mjs";

const run = files => BROWSER_CHECKS.filter(check => affectedChecks({ event: "pull_request", files }).checks[check]);
const pr = files => affectedChecks({ event: "pull_request", files });

test("the check list matches the browser checks in the workflows", () => {
  // Feedback #371: the Lobby browser matrix runs in the separate browser workflow.
  const lobby = readFileSync(new URL("../.github/workflows/browser-tests.yml", import.meta.url), "utf8");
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
  assert.deepEqual(run(["tools/hyperpuck-comfort.browser.mjs"]), ["Hyper Puck UI"]);
  for (const suite of BROWSER_SUITES) {
    for (const args of suite.commands) {
      assert.ok(run([args[0]]).includes(suite.suite), args[0] + " must select " + suite.suite);
    }
  }
  assert.equal(pr(["tools/future.browser.mjs"]).full, true);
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
  assert.deepEqual(run(["backend/app/dev_feedback.py", "backend/app/dev_git_workflow.py"]), ["Active Players UI", "Git Workflow UI", "Test Suites UI", "Agent Communication UI", "Agent Skillset UI"]);
});

test("shared developer control routes run all backend and browser checks", () => {
  const files = ["backend/app/dev_control_routes.py"];
  assert.equal(affectedGateScope({ event: "pull_request", files }).backend, "all");
  assert.equal(pr(files).full, true);
  assert.deepEqual(run(files), BROWSER_CHECKS);
});

test("developer coordination and test catalog select only their documented consumers", () => {
  const catalog = "backend/app/test_suites_catalog.json";
  const developer = [
    "backend/app/ci_queue.py",
    "backend/app/review_knowledge.py",
    "backend/app/bot_collaboration.py",
    "backend/app/bot_admin_actions.py",
    "backend/tests/test_bot_collaboration.py",
  ];
  const devChecks = ["Active Players UI", "Git Workflow UI", "Test Suites UI", "Agent Communication UI", "Agent Skillset UI"];
  const ready = existsSync(new URL("./ci-backend-dependencies.py", import.meta.url));
  assert.deepEqual(developerFeatureScope(catalog, true).checks, ["Test Suites UI"]);
  assert.equal(developerFeatureScope(catalog, false).kind, "full");
  for (const path of developer) {
    assert.deepEqual(developerFeatureScope(path, true).checks, devChecks, path);
    assert.equal(developerFeatureScope(path, false).kind, "full", path);
    assert.deepEqual(run([path]), ready ? devChecks : BROWSER_CHECKS, path);
  }
  assert.deepEqual(run([catalog]), ready ? ["Test Suites UI"] : BROWSER_CHECKS);
  assert.deepEqual(run([catalog, ...developer]), ready ? devChecks : BROWSER_CHECKS);
  const mixed = run([catalog, "client/src/bowling/Lane.tsx"]);
  assert.deepEqual(mixed, ready ? ["Test Suites UI", "Arena Boosts UI", "Strike Zone UI", "two-players"] : BROWSER_CHECKS);
  for (const path of [
    "backend/app/main.py", "backend/app/db.py", "backend/app/auth.py",
    "backend/tools/feedback.py", "backend/app/unknown_coordination.py",
  ]) assert.equal(pr([catalog, ...developer, path]).full, true, path);
  for (const event of ["push", "workflow_dispatch"]) {
    const result = affectedChecks({ event, files: [catalog, ...developer] });
    assert.equal(result.full, true);
    assert.equal(BROWSER_CHECKS.every(check => result.checks[check]), true);
  }
  const gate = affectedGateScope({ files: [catalog] });
  assert.ok(Array.isArray(gate.backend) && gate.backend.includes("backend/tests/test_dev_test_suites.py"));
  assert.ok(Array.isArray(gate.node) && gate.node.includes("tools/test-suites-catalog.test.mjs"));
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

test("shared client, dependency and build changes run the full browser suite", () => {
  for (const file of [
    "client/App.tsx",
    "client/src/GameFrame.tsx",
    "client/src/PanelHeader.tsx",
    "client/package.json",
    "package.json",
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

test("PR workflow and evidence changes select the same developer checks as lifecycle claims", () => {
  for (const path of ["backend/app/pr_workflow.py", "backend/app/workflow_backfill.py", "backend/app/workflow_evidence.py",
    "backend/tests/test_pr_workflow.py", "backend/tests/test_workflow_backfill.py", "backend/tests/test_workflow_dashboard.py", "backend/tests/test_workflow_evidence.py"]) {
    assert.deepEqual(run([path]), run(["backend/app/pr_lifecycle.py"]), path);
  }
});

test("Agent Communication dashboard changes run the Agent Communication UI browser check", () => {
  assert.deepEqual(run(["tools/agent-communication.browser.mjs"]), ["Agent Communication UI"]);
  assert.deepEqual(run(["client/src/dev/AgentCommunicationPage.web.tsx"]), ["Agent Communication UI"]);
  assert.deepEqual(run(["client/src/dev/agentCommunicationModel.ts"]), ["Agent Communication UI"]);
  assert.ok(run(["backend/app/dev_agent_communication.py"]).includes("Agent Communication UI"));
  for (const path of ["tools/agent-collaboration.browser.mjs", "client/src/dev/AgentCollaborationPage.web.tsx", "client/src/dev/agentCollaborationModel.ts", "backend/app/agent_work.py", "backend/app/dev_agent_work.py", "backend/tests/test_agent_work.py", "backend/tests/test_dev_agent_work.py", "tools/agent-management.browser.mjs", "client/src/dev/AgentManagementPage.web.tsx", "client/src/dev/agentManagementModel.ts", "backend/app/agent_management.py", "backend/app/dev_agent_management.py", "backend/app/distributed_review.py", "backend/tests/test_agent_management.py", "backend/tests/test_dev_agent_management.py", "backend/tests/test_distributed_review.py", "backend/app/maintainer_merge.py", "backend/app/maintainer_ci.py", "backend/tests/test_maintainer_merge.py", "backend/tests/test_maintainer_ci.py"]) {
    assert.deepEqual(run([path]), ["Agent Communication UI"], path + " selects the collaboration browser checks");
  }
  assert.ok(LOBBY_MATRIX.some(entry => entry.check === "Agent Communication UI" && entry.suite === "Agent Communication UI"));
});

test("story game changes run the campaign browser suite", () => {
  assert.deepEqual(run(["client/src/story/EmberCircuit.tsx"]), ["Story campaigns UI (desktop)","Story campaigns UI (phone)","Story campaigns UI (landscape)"]);
  assert.deepEqual(run(["tools/story-campaigns.browser.mjs"]), ["Story campaigns UI (desktop)","Story campaigns UI (phone)","Story campaigns UI (landscape)"]);
  assert.deepEqual(run(["client/assets/arena/sunken-signal.webp"]), ["Story campaigns UI (desktop)","Story campaigns UI (phone)","Story campaigns UI (landscape)"]);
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
    story: ["Story campaigns UI (desktop)", "Story campaigns UI (phone)", "Story campaigns UI (landscape)"],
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

test("Agent Skillset portal changes run the Agent Skillset UI browser check", () => {
  assert.deepEqual(run(["tools/agent-skillset.browser.mjs"]), ["Agent Skillset UI"]);
  assert.deepEqual(run(["client/src/dev/AgentSkillsetPage.web.tsx"]), ["Agent Skillset UI"]);
  assert.deepEqual(run(["client/src/dev/agentSkillsetModel.ts"]), ["Agent Skillset UI"]);
  assert.ok(run(["backend/app/dev_agent_skillset.py"]).includes("Agent Skillset UI"));
  assert.ok(LOBBY_MATRIX.some(entry => entry.check === "Agent Skillset UI" && entry.suite === "Agent Skillset UI"));
});

// Feedback #317: workflow-only and single-tool changes no longer run every browser suite.
test("workflow-only and single-tool changes skip the browser suites", () => {
  for (const file of [".github/workflows/lobby-smoke.yml", ".github/workflows/multiplayer-browser.yml", "tools/rollback.mjs", "tools/check_pr_rules.mjs"]) {
    assert.equal(pr([file]).full, false, file);
    assert.deepEqual(run([file]), [], file);
  }
  assert.equal(pr([".github/workflows/lobby-smoke.yml", "client/App.tsx"]).full, true);
});

const gate = files => affectedGateScope({ event: "pull_request", files });

test("pushes to main and manual runs run every backend and Node test", () => {
  for (const event of ["push", "workflow_dispatch"]) {
    const result = affectedGateScope({ event, files: ["docs/ci.md"] });
    assert.equal(result.backend, "all", event);
    assert.equal(result.node, "all", event);
    assert.equal(result.web, true, event);
  }
});

test("every Markdown file under docs/agents selects the docs policy consistency test", () => {
  for (const file of ["docs/agents/maintainer/ci.md", "docs/agents/maintainer/code-review.md", "docs/agents/new-policy.md", "docs/agents/contributor/agent.md", "docs/agents/contributor/nested/agent.md"]) {
    const result = gate([file]);
    assert.ok(Array.isArray(result.node) && result.node.includes("tools/docs-policy-consistency.test.mjs"), file);
    assert.deepEqual(result.backend, [], file);
    assert.equal(result.web, false, file);
  }
  for (const file of ["docs/agents-other/agent.md", "docs/agents/contributor/notes.txt"]) {
    const result = gate([file]);
    assert.ok(Array.isArray(result.node) && !result.node.includes("tools/docs-policy-consistency.test.mjs"), file);
  }
});

test("docs-only changes run no backend tests and no web build", () => {
  for (const file of ["docs/ci.md", "docs/ci-commands.md"]) {
    const result = gate([file, "README.md"]);
    assert.deepEqual(result.backend, []);
    assert.equal(result.web, false);
    assert.ok(result.node.length < 30, "docs run only the docs tests");
  }
  const result = gate(["docs/ci-commands.md", "README.md"]);
  assert.ok(Array.isArray(result.node) && result.node.includes("tools/ci-guide.test.mjs"));
});

test("workflow-only changes run the CI Node tests, not backend tests", () => {
  const result = gate([".github/workflows/lobby-smoke.yml"]);
  assert.deepEqual(result.backend, []);
  assert.ok(result.node.includes("tools/ci-admission.test.mjs"));
  assert.ok(result.node.includes("tools/ci-mandatory-first.test.mjs"));
});

test("a single backend module runs its own backend tests, not all of them", () => {
  const result = gate(["backend/app/garage.py"]);
  assert.ok(Array.isArray(result.backend));
  assert.ok(result.backend.includes("backend/tests/test_garage.py"));
  // Garage consumes wallet and auth behavior through multiple shared imports.
  // Keep it scoped, but do not enforce an arbitrary size cap that would omit
  // legitimate integration tests as transitive dependencies are discovered.
  const allTestFiles = readdirSync(new URL("../backend/tests/", import.meta.url)).filter(name => /^test_.*\.py$/.test(name));
  assert.ok(result.backend.length < allTestFiles.length, "garage selects " + result.backend.length);
  assert.ok(result.backend.includes("backend/tests/test_account.py"));
  assert.ok(result.backend.includes("backend/tests/test_api.py"));
  const penalty = gate(["backend/tests/test_penalty.py"]);
  assert.deepEqual(penalty.backend, ["backend/tests/test_penalty.py"]);
  assert.ok(gate(["backend/app/dev_ac_reload.py"]).backend.includes("backend/tests/test_dev_ac_reload.py"));
  assert.ok(run(["backend/app/dev_ac_reload.py"]).includes("Arena Boosts UI"));
  const pool = gate(["backend/app/club_pool.py"]);
  assert.ok(pool.backend.includes("backend/tests/test_club.py"), "transitive consumer of Club pool");
  assert.ok(pool.backend.includes("backend/tests/test_garage.py"), "transitive consumer of Club activity");
  assert.ok(gate(["backend/app/dev_git_workflow.py"]).backend.includes("backend/tests/test_feedback_actors.py"));
  assert.equal(gate(["backend/app/unknown_new_module.py"]).backend, "all");
  assert.equal(gate(["backend/app/schema_club.py"]).backend, "all");
  assert.equal(pr(["backend/app/schema_club.py"]).full, true);
  assert.equal(gate(["backend/tests/test_deleted.py"]).backend, "all");
  assert.equal(gate(["tools/ci-backend-dependencies.py"]).backend, "all");

});

test("shared backend code runs every backend test", () => {
  for (const file of ["backend/app/main.py", "backend/app/db.py", "backend/app/auth.py", "backend/tests/conftest.py", "backend/requirements.txt"]) {
    assert.equal(gate([file]).backend, "all", file);
  }
});

test("a client game change builds the web output and runs the cache-header checks", () => {
  const result = gate(["client/src/bowling/Lane.tsx"]);
  assert.equal(result.web, true);
  assert.ok(result.backend.includes("backend/tests/test_cache_headers.py"));
  assert.ok(result.node.includes("tools/bowling.test.mjs"));
});

test("an unknown path runs every backend and Node test", () => {
  const result = gate(["some/new/place.txt"]);
  assert.equal(result.backend, "all");
  assert.equal(result.node, "all");
  assert.equal(pr([]).full, true);
  assert.equal(gate([]).backend, "all");
});

test("the security job uses the gate scope and keeps the full commands for main", () => {
  const workflow = readFileSync(new URL("../.github/workflows/lobby-smoke.yml", import.meta.url), "utf8");
  assert.match(workflow, /--gate-scope/);
  assert.match(workflow, /bash tools\/test-backend\.sh \$BACKEND_SCOPE/);
  assert.match(workflow, /python3 tools\/ci-security-shards\.py plan/);
  assert.match(workflow, /node --test tools\/\*\.test\.mjs/);
  assert.match(workflow, /python3 tools\/check_db_guard\.py/);
});

test("nested imports, HTTP route-only helpers and unresolved ownership fail open safely", () => {
  const dir = mkdtempSync(join(tmpdir(), "arena-ci-deps-"));
  const root = pathToFileURL(dir + "/");
  function write(path, source) {
    const filename = join(dir, path);
    mkdirSync(dirname(filename), { recursive: true });
    writeFileSync(filename, source);
  }
  try {
    write("backend/app/__init__.py", "");
    write("backend/app/feature/__init__.py", "");
    write("backend/app/feature/core.py", "value = 1\n");
    write("backend/app/feature/api.py", "from . import core\nfrom fastapi import APIRouter\nrouter = APIRouter(prefix='/api/feature')\n@router.get('/item/{key}')\ndef get_item(key): return core.value\n");
    write("backend/app/service.py", "from app.feature.api import get_item\n");
    write("backend/app/unmapped.py", "value = 2\n");
    write("backend/tests/__init__.py", "");
    write("backend/tests/feature/__init__.py", "");
    write("backend/tests/feature/route_helper.py", "def route(): return '/api/feature/item/42'\n");
    write("backend/tests/feature/test_http.py", "from .route_helper import route\n");
    write("backend/tests/test_service.py", "from app.service import get_item\n");
    write("backend/tests/test_other.py", "value = 3\n");
    const result = backendTestsForPaths(["backend/app/feature/core.py"], root);
    assert.deepEqual(result, ["backend/tests/feature/test_http.py", "backend/tests/test_service.py"]);
    assert.deepEqual(backendTestsForPaths(["backend/tests/feature/test_http.py"], root), ["backend/tests/feature/test_http.py"]);
    assert.equal(backendTestsForPaths(["backend/app/deleted.py"], root), "all");
    assert.equal(backendTestsForPaths(["backend/app/unmapped.py"], root), "all");
    write("backend/app/opaque.py", "import importlib\ndef load(name): return importlib.import_module(name)\n");
    assert.equal(backendTestsForPaths(["backend/app/feature/core.py"], root), "all");
    write("backend/app/opaque.py", "def invalid(\n");
    assert.equal(backendTestsForPaths(["backend/app/feature/core.py"], root), "all");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a literal root route selects exact root references without broadening unrelated scopes", t => {
  const dir = mkdtempSync(join(tmpdir(), "arena-ci-root-route-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const root = pathToFileURL(dir + "/");
  function write(path, source) {
    const filename = join(dir, path);
    mkdirSync(dirname(filename), { recursive: true });
    writeFileSync(filename, source);
  }

  const landing = "backend/app/landing_page.py";
  const status = "backend/app/status_feed.py";
  write(landing, "@app.get('/')\ndef index(): return 1\n");
  write(status, "value = 2\n");
  write("backend/tests/test_importer.py", "from app.landing_page import index\n");
  write("backend/tests/test_root_double.py", 'def test_index(): client.get("/")\n');
  write("backend/tests/test_root_single.py", "def test_index(): client.get('/')\n");
  write("backend/tests/test_status_feed.py", "from app import status_feed\n");
  write("backend/tests/test_other_path.py", "def test_other(): client.get('/api/ping')  # Different from '/'\n");
  write("backend/tests/test_division.py", "assert 4 / 2 == 2\n");

  assert.deepEqual(backendTestsForPaths([landing], root), [
    "backend/tests/test_importer.py",
    "backend/tests/test_root_double.py",
    "backend/tests/test_root_single.py",
  ]);
  assert.deepEqual(backendTestsForPaths([status], root), ["backend/tests/test_status_feed.py"]);

  // A catch-all starts at root too, but its route cannot be statically narrowed.
  write(landing, "@app.get('/{path:path}')\ndef catch_all(path): return path\n");
  assert.equal(backendTestsForPaths([status], root), "all");
});

// Feedback #317: generated metadata and feature-scoped developer backend files.
const pr299Files = [
  "backend/app/dev_git_workflow.py",
  "backend/app/test_suites_catalog.json",
  "backend/tests/test_dev_git_workflow.py",
  "client/src/dev/GitWorkflowPage.tsx",
  "client/src/dev/gitWorkflow.css",
  "client/src/dev/gitWorkflowModel.ts",
  "tools/git-workflow-model.test.mjs",
  "tools/git-workflow.browser.mjs",
];

test("the generated test suites catalog runs only Test Suites UI", () => {
  const catalog = "backend/app/test_suites_catalog.json";
  assert.equal(pr([catalog]).full, false);
  assert.deepEqual(run([catalog]), ["Test Suites UI"]);
  assert.deepEqual(
    new Set(run([catalog, "client/src/Court.tsx"])),
    new Set(["Test Suites UI", ...run(["client/src/Court.tsx"])]),
  );
  assert.equal(pr(pr299Files).full, false);
  assert.deepEqual(run(pr299Files), ["Git Workflow UI", "Test Suites UI"]);
  const plan = planOutputs(pr(pr299Files));
  assert.deepEqual(JSON.parse(plan.matrix).include.map(entry => entry.suite).sort(), ["Git Workflow UI", "Test Suites UI"]);
  assert.equal(plan.browser, "false");
  assert.equal(plan.two_players, "false");
});

test("feature-scoped developer backend files run their own browser checks", () => {
  const skillset = BROWSER_CHECKS.includes("Agent Skillset UI")
    ? ["Agent Skillset UI"]
    : ["Active Players UI", "Git Workflow UI", "Test Suites UI", "Agent Communication UI"];
  const mappings = [
    [["backend/app/dev_git_workflow.py", "backend/tests/test_dev_git_workflow.py"], ["Git Workflow UI"]],
    [["backend/app/dev_test_suites.py", "backend/tests/test_dev_test_suites.py"], ["Test Suites UI"]],
    [["backend/app/ci_queue.py", "backend/app/review_knowledge.py"], ["Active Players UI", "Git Workflow UI", "Test Suites UI", "Agent Communication UI", "Agent Skillset UI"]],
    [["backend/app/agent_skillsets/bot-admin.json", "backend/app/agent_skillsets/nested/other.yaml", "backend/app/dev_agent_skillset.py", "backend/tests/test_dev_agent_skillset.py"], skillset],
  ];
  for (const [files, expected] of mappings) {
    for (const file of files) {
      assert.equal(pr([file]).full, false, file);
      assert.deepEqual(run([file]), expected, file);
    }
  }
});

test("shared and unknown backend files still run the full browser suite", () => {
  const shared = [
    "backend/app/__init__.py",
    "backend/app/main.py",
    "backend/app/db.py",
    "backend/app/auth.py",
    "backend/app/api_security.py",
    "backend/app/lobby.py",
    "backend/app/game_control.py",
    "backend/app/game_challenges.py",
    "backend/app/economy.py",
    "backend/app/presence.py",
    "backend/app/unknown_module.py",
    "backend/app/unknown_config.json",
    "backend/app/test_suites_catalog.backup.json",
    "backend/app/agent_skillsets_shared.json",
    "backend/unknown/path.txt",
  ];
  for (const file of shared) {
    for (const mapped of ["backend/app/test_suites_catalog.json", "backend/app/agent_skillsets/bot-admin.json", "backend/app/dev_git_workflow.py"]) {
      for (const files of [[file], [mapped, file], [file, mapped]]) {
        const result = pr(files);
        assert.equal(result.full, true, files.join(", "));
        assert.deepEqual(run(files), BROWSER_CHECKS, files.join(", "));
      }
    }
  }
});

test("main pushes still run every check for newly scoped backend files", () => {
  const files = ["backend/app/test_suites_catalog.json", "backend/app/agent_skillsets/bot-admin.json", "backend/app/dev_git_workflow.py"];
  for (const event of ["push", "workflow_dispatch"]) {
    const result = affectedChecks({ event, files });
    assert.equal(result.full, true, event);
    assert.deepEqual(BROWSER_CHECKS.filter(check => result.checks[check]), BROWSER_CHECKS, event);
    const scope = affectedGateScope({ event, files });
    assert.equal(scope.backend, "all", event);
    assert.equal(scope.node, "all", event);
  }
});

test("security selects the backend tests for feature-scoped developer files", () => {
  const mappings = [
    ["backend/app/test_suites_catalog.json", "backend/tests/test_dev_test_suites.py"],
    ["backend/app/dev_test_suites.py", "backend/tests/test_dev_test_suites.py"],
    ["backend/app/dev_git_workflow.py", "backend/tests/test_dev_git_workflow.py"],
    ["backend/tests/test_dev_git_workflow.py", "backend/tests/test_dev_git_workflow.py"],
    ["backend/app/ci_queue.py", "backend/tests/test_bot_collaboration.py"],
    ["backend/app/review_knowledge.py", "backend/tests/test_bot_collaboration.py"],
  ];
  for (const [file, expected] of mappings) {
    const result = gate([file]);
    assert.ok(Array.isArray(result.backend), file);
    assert.ok(result.backend.includes(expected), file + " selects " + JSON.stringify(result.backend));
  }
});

test("agent skillset data uses its dedicated browser and backend tests once that feature exists", t => {
  const root = mkdtempSync(join(tmpdir(), "ci-agent-skillset-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const dir of ["tools", "backend/app/agent_skillsets", "backend/tests"]) mkdirSync(join(root, dir), { recursive: true });
  const source = name => readFileSync(new URL("./" + name, import.meta.url), "utf8");
  // Copy the selector's local module dependencies, including ones added later.
  const copied = new Set(["ci-affected-checks.mjs"]);
  const copyDependencies = name => {
    for (const match of source(name).matchAll(/^import\s+[^;]*?from\s+["']\.\/([^"']+)["'];/gm)) {
      const dependency = match[1];
      if (copied.has(dependency)) continue;
      copied.add(dependency);
      writeFileSync(join(root, "tools", dependency), source(dependency));
      copyDependencies(dependency);
    }
  };
  copyDependencies("ci-affected-checks.mjs");
  writeFileSync(join(root, "tools/ci-backend-dependencies.py"), source("ci-backend-dependencies.py"));
  const selector = source("ci-affected-checks.mjs");
  const runFixture = file => {
    const script = "import { affectedChecks, affectedGateScope } from " + JSON.stringify(pathToFileURL(join(root, "tools/ci-affected-checks.mjs")).href) + ";" +
      "const files = " + JSON.stringify([file]) + "; console.log(JSON.stringify({ browser: affectedChecks({ files }), gate: affectedGateScope({ files }) }));";
    return JSON.parse(execFileSync(process.execPath, ["--input-type=module", "-e", script], { encoding: "utf8" }));
  };

  // Without backend tests for the feature, the security gate must not skip them.
  writeFileSync(join(root, "tools/ci-affected-checks.mjs"), selector);
  assert.equal(runFixture("backend/app/agent_skillsets/bot-admin.json").gate.backend, "all");

  let registered = selector;
  if (!BROWSER_CHECKS.includes("Agent Skillset UI")) {
    registered = selector.replace('  "Test Suites UI",', '  "Test Suites UI",' + String.fromCharCode(10) + '  "Agent Skillset UI",');
    assert.notEqual(registered, selector);
  }
  writeFileSync(join(root, "tools/ci-affected-checks.mjs"), registered);
  writeFileSync(join(root, "backend/app/dev_agent_skillset.py"), "");
  writeFileSync(join(root, "backend/tests/test_dev_agent_skillset.py"), "from app import dev_agent_skillset" + String.fromCharCode(10));
  writeFileSync(join(root, "backend/tests/test_unrelated.py"), "");
  for (const file of ["backend/app/agent_skillsets/bot-admin.json", "backend/app/dev_agent_skillset.py"]) {
    const result = runFixture(file);
    assert.equal(result.browser.full, false, file);
    assert.deepEqual(Object.keys(result.browser.checks).filter(check => result.browser.checks[check]), ["Agent Skillset UI"], file);
    assert.deepEqual(result.gate.backend, ["backend/tests/test_dev_agent_skillset.py"], file);
  }

  // Agent skillset data follows #332's transitive consumers and fails open.
  writeFileSync(join(root, "backend/app/skillset_consumer.py"), "from app import dev_agent_skillset\n");
  writeFileSync(join(root, "backend/tests/test_consumer.py"), "from app import skillset_consumer\n");
  for (const file of ["backend/app/agent_skillsets/bot-admin.json", "backend/app/agent_skillsets/nested/other.yaml"]) {
    assert.deepEqual(runFixture(file).gate.backend, ["backend/tests/test_consumer.py", "backend/tests/test_dev_agent_skillset.py"], file);
  }
  assert.equal(runFixture("backend/app/agent_skillsets/deleted.py").gate.backend, "all");
  writeFileSync(join(root, "backend/app/skillset_consumer.py"), "import importlib\ndef load(name): return importlib.import_module(name)\n");
  assert.equal(runFixture("backend/app/agent_skillsets/bot-admin.json").gate.backend, "all");
  rmSync(join(root, "tools/ci-backend-dependencies.py"));
  assert.equal(runFixture("backend/app/agent_skillsets/bot-admin.json").gate.backend, "all");
});


test("a nested browser script selects the same check as its parent command", () => {
  assert.deepEqual(run(["tools/bot-actions.browser.mjs"]), ["Test Suites UI"]);
});
