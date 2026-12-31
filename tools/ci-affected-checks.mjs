// Feedback #222: decide which browser checks a pull request needs.
//
// Pull requests run only the browser checks that cover the files they change.
// Pushes to main and manual runs always run every browser check.
// Anything this file does not recognise runs every browser check, so a new
// file or folder can never silently skip coverage.
import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
import { pathToFileURL, fileURLToPath } from "node:url";
import { BROWSER_SUITES, LOBBY_MATRIX, NESTED_BROWSER_SCRIPTS } from "./ci-browser-suites.mjs";
import { STORY_VIEWS } from "./story-campaign-views.mjs";
export { LOBBY_MATRIX };

const STORY_CHECKS = STORY_VIEWS.map(view => "Story campaigns UI (" + view.name + ")");

/** Every browser check CI runs, by its GitHub Actions check name. */
export const BROWSER_CHECKS = [
  "Lobby smoke",
  "Lobby startup performance",
  "Dialog regressions",
  "Account Info UI",
  "Active Players UI",
  "Git Workflow UI",
  "Test Suites UI",
  "Agent Communication UI",
  "Arena Shop UI",
  "Fast Hoops UI",
  "Fast Hoops idle UI",
  "Arena Boosts UI",
  "Hyper Puck UI",
  "Hyper Puck V2 UI",
  "Strike Zone UI",
  "Turbo Rush UI",
  "Turbo Tracks UI",
  "Hardcore UI",
  ...STORY_CHECKS,
  "browser",
  "two-players",
  "Agent Skillset UI",
];

/**
 * Plan outputs for the CI workflow (feedback #237).
 * matrix: JSON { include: [...] } with only the Lobby startup checks to run.
 * has_suites: "true" when the matrix is not empty, so an empty matrix never
 * reaches GitHub Actions (an empty matrix is an error).
 * browser / two_players: "true" when that separate browser check is needed.
 */
export function planOutputs(result) {
  const include = LOBBY_MATRIX.filter(entry => result.checks[entry.suite]);
  return {
    matrix: JSON.stringify({ include }),
    has_suites: include.length ? "true" : "false",
    browser: result.checks.browser ? "true" : "false",
    two_players: result.checks["two-players"] ? "true" : "false",
    reason: result.reason,
  };
}

/** Every Lobby startup check plus both separate browser checks. */
export function fullPlan() {
  return planOutputs({ full: true, reason: "running the full browser suite", checks: Object.fromEntries(BROWSER_CHECKS.map(c => [c, true])) });
}

const LOBBY = ["Lobby smoke", "Dialog regressions"];
const FAST_HOOPS = ["Fast Hoops UI", "Fast Hoops idle UI"];
const HYPER_PUCK = ["Hyper Puck UI", "Hyper Puck V2 UI"];
const TURBO = ["Turbo Rush UI", "Turbo Tracks UI"];
const BOOSTS = ["Arena Boosts UI"];
const HARDCORE = ["Hardcore UI"];
const SHOP = ["Arena Shop UI"];
const ACCOUNT = ["Account Info UI"];
const DEV_PAGES = ["Active Players UI", "Git Workflow UI", "Test Suites UI", "Agent Communication UI"];
const MULTIPLAYER = ["two-players"];
DEV_PAGES.push("Agent Skillset UI");

const uniq = lists => [...new Set(lists.flat())];

// Boosts, Hardcore and the shop appear inside several games, so a game change
// also runs the cross-game checks that exercise that game.
// Each game lists its own browser checks plus every cross-game check that opens it:
// Arena Boosts UI starts every game except Hyper Puck V2; Hardcore UI plays Galaxy
// Blitz, Turbo Rush and Cricket Smash and opens Fast Hoops, Bullseye and Penalty
// Kings; two-players checks the frame of every game except Hyper Puck V2 and plays
// the Club games, the Hyper Puck online queue and Turbo Rush live; the lobby dialog
// checks play the Club games and Cricket Smash.
const GAMES = {
  "fast-hoops": uniq([FAST_HOOPS, BOOSTS, HARDCORE, MULTIPLAYER]),
  bullseye: uniq([LOBBY, BOOSTS, HARDCORE, MULTIPLAYER]),
  galaxy: uniq([HARDCORE, BOOSTS, MULTIPLAYER]),
  cricket: uniq([HARDCORE, LOBBY, BOOSTS, MULTIPLAYER]),
  "hyper-puck": uniq([HYPER_PUCK, BOOSTS, MULTIPLAYER]),
  // Hyper Puck V2 is archived by default, so only its own check switches it on.
  "hyper-puck-v2": ["Hyper Puck V2 UI"],
  "story": STORY_CHECKS,
  "strike-zone": uniq([["Strike Zone UI"], BOOSTS, MULTIPLAYER]),
  "turbo-rush": uniq([TURBO, HARDCORE, SHOP, MULTIPLAYER, BOOSTS]),
  "penalty-kings": uniq([BOOSTS, MULTIPLAYER, HARDCORE]),
  "pool-masters": uniq([MULTIPLAYER, LOBBY, BOOSTS]),
};

// client/src/club/ also holds the duel and queue code that Fast Hoops, Bullseye,
// Galaxy Blitz, Turbo Rush, Strike Zone, Penalty Kings, Cricket Smash and Hyper Puck
// import, so a Club change runs every check those games run.
const SHARED_CLUB = uniq(["fast-hoops", "bullseye", "galaxy", "cricket", "hyper-puck", "strike-zone", "turbo-rush", "penalty-kings", "pool-masters"].map(name => GAMES[name]));

const game = (...names) => ({ kind: "scoped", checks: uniq(names.map(name => GAMES[name])), label: names.join(", ") });
const scoped = (label, checks) => ({ kind: "scoped", checks, label });
const none = label => ({ kind: "scoped", checks: [], label });
const full = label => ({ kind: "full", label });
const docs = { kind: "docs", label: "docs", checks: [] };

// Lobby cards and models are named after their game.
const ASSET_GAMES = [
  [/^fast-hoops|^hoops|^court|^backboard|^ball\.glb$|^hoop\.glb$/, "fast-hoops"],
  [/^bullseye|^dart/, "bullseye"],
  [/^galaxy/, "galaxy"],
  [/^cricket/, "cricket"],
  [/^hyper-puck|^hyper/, "hyper-puck"],
  [/^strike/, "strike-zone"],
  [/^(sunken-signal|ember-circuit|skybound-courier|echoes-archive)/, "story"],
  [/^turbo/, "turbo-rush"],
  [/^penalty/, "penalty-kings"],
  [/^pool|^mini-golf|^spin-clash|^arrow-legends/, "pool-masters"],
];

function assetGame(file) {
  const base = file.split("/").pop();
  const hit = ASSET_GAMES.find(([pattern]) => pattern.test(base));
  if (hit) return game(hit[1]);
  if (file.startsWith("client/assets/cricket/")) return game("cricket");
  if (file.startsWith("client/assets/galaxy/")) return game("galaxy");
  if (file.startsWith("client/assets/bullseye/")) return game("bullseye");
  return null;
}

const AGENT_SKILLSET = BROWSER_CHECKS.includes("Agent Skillset UI") ? ["Agent Skillset UI"] : DEV_PAGES;

// Ordered rules: the first match classifies the file.
const RULES = [
  // Documentation never changes the running app.
  [/^docs\//, docs],
  [/\.mdx?$/i, docs],
  [/^(LICENSE|NOTICE)$/i, docs],
  [/^\.github\/(PULL_REQUEST_TEMPLATE\.md|CODEOWNERS)$/, docs],
  [/^client\/(LICENSE|AGENTS\.md)$/, docs],

  // Shared CI, dependency and build inputs: run everything.
  [/^\.gitignore$|^client\/\.gitignore$|^client\/maven-mirror\.init\.gradle$/, none("repository metadata")],
  [/^client\/assets\/(android-icon-[a-z]+|icon|splash-icon|favicon)\.png$/, none("app icon")],
  // Feedback #317: workflow changes are checked by the CI Node tests in the
  // security job, not by every browser suite.
  [/^\.github\//, none("workflow or GitHub configuration")],
  [/^(package\.json|package-lock\.json|Dockerfile|docker-compose\.yml|vercel\.json|\.dockerignore)$/, full("shared build configuration")],
  [/^client\/(package\.json|package-lock\.json|tsconfig\.json|app\.json|metro\.config\.js|index\.ts|App\.tsx)$/, full("shared client entry or configuration")],
  [/^client\/(android|ios)\//, none("native-only project file")],

  // The selector itself and shared browser harnesses.
  [/^tools\/(ci-affected-checks|ci-browser-suites)(\.test)?\.mjs$/, full("path-scoping helper")],
  [/^tools\/ci-backend-dependencies\.py$/, full("backend dependency index")],
  [/^tools\/(build-web\.ts|pack-models\.mjs|check-packed-models\.mjs|check-web-chunks\.mjs|precompress\.mjs|startup-document\.mjs|startup\.mjs|startup\.html|game-catalog-fixture\.mjs|lobby-catalog\.mjs|nav-screenshot\.mjs|nav-screenshot\.test\.mjs|lobby-smoke\.mjs|github-preview\.mjs)$/, full("shared build or browser harness")],

  // Dedicated browser test scripts select the check that runs them.
  [/^tools\/dialogs\.browser\.mjs$/, scoped("lobby dialogs", LOBBY)],
  [/^tools\/lobby-art\.browser\.mjs$/, scoped("lobby art", LOBBY)],
  [/^tools\/lobby-startup\.browser\.mjs$/, scoped("lobby startup", ["Lobby startup performance"])],
  [/^tools\/startup\.browser\.mjs$/, scoped("startup", ["browser"])],
  [/^tools\/account-info\.browser\.mjs$/, scoped("account info", ACCOUNT)],
  [/^tools\/active-players\.browser\.mjs$/, scoped("active players", ["Active Players UI"])],
  [/^tools\/git-workflow\.browser\.mjs$/, scoped("git workflow", ["Git Workflow UI"])],
  [/^tools\/test-suites\.browser\.mjs$/, scoped("test suites", ["Test Suites UI"])],
  [/^tools\/agent-(communication|collaboration|management)\.browser\.mjs$/, scoped("agent communication and collaboration", ["Agent Communication UI"])],
  [/^tools\/shop\.browser\.mjs$/, scoped("arena shop", SHOP)],
  [/^tools\/agent-skillset\.browser\.mjs$/, scoped("agent skillset", ["Agent Skillset UI"])],
  [/^tools\/fast-hoops\.browser\.mjs$/, scoped("fast hoops", ["Fast Hoops UI"])],
  [/^tools\/hoops-idle\.browser\.mjs$/, scoped("fast hoops", ["Fast Hoops idle UI"])],
  [/^tools\/(boosts|arena-boost|reload-ac|gamer-id|ac-economy)\.browser\.mjs$/, scoped("arena boosts", BOOSTS)],
  [/^tools\/hyperpuck-idle\.browser\.mjs$/, scoped("hyper puck", ["Hyper Puck UI"])],
  [/^tools\/hyper-puck-v2\.browser\.mjs$/, scoped("hyper puck v2", ["Hyper Puck V2 UI"])],
  [/^tools\/strike-camera\.browser\.mjs$/, scoped("strike zone", ["Strike Zone UI"])],
  [/^tools\/(turbo-idle|garage)\.browser\.mjs$/, scoped("turbo rush", ["Turbo Rush UI"])],
  [/^tools\/turbo-tracks\.browser\.mjs$/, scoped("turbo rush", ["Turbo Tracks UI"])],
  [/^tools\/hardcore\.browser\.mjs$/, scoped("hardcore", HARDCORE)],
  [/^tools\/story-campaigns\.browser\.mjs$|^tools\/story-campaign-views\.mjs$/, scoped("story campaigns", STORY_CHECKS)],
  [/^tools\/(multiplayer|club-join-notice|club-duel-final)\.browser\.mjs$/, scoped("multiplayer club", MULTIPLAYER)],
  [/^tools\/turbo-live\.browser\.mjs$/, scoped("multiplayer turbo", MULTIPLAYER)],
  [/^tools\/multiplayer-ci-plan\.mjs$/, scoped("multiplayer shard plan", MULTIPLAYER)],

  // Node unit tests run in the security job on every PR; they do not need a browser.
  [/^tools\/.*\.test\.mjs$/, none("Node unit test")],
  [/^tools\/blender\//, none("offline asset tooling")],

  // Backend: developer tooling pages, game servers, then shared gameplay/auth/lobby code.
  [/^backend\/app\/schema_[^/]+\.py$/, full("shared database schema")],
  [/^backend\/app\/dev_control_routes\.py$/, full("shared developer control routes")],
  [/^backend\/(app|tests)\/.*dev_ac_reload/, scoped("developer AC reload", uniq([DEV_PAGES, BOOSTS]))],
  // Feedback #317: the catalog, CI queue and review knowledge are handled by
  // developerFeatureScope below. Other feature-scoped developer
  // modules run only their own browser checks. Shared and unknown backend files
  // still reach the full-suite fallback below.
  [/^backend\/(app\/dev_git_workflow|tests\/test_dev_git_workflow)\.py$/, scoped("git workflow", ["Git Workflow UI"])],
  [/^backend\/(app\/dev_test_suites|tests\/test_dev_test_suites)\.py$/, scoped("test suites", ["Test Suites UI"])],
  // Agent Skillset UI is introduced separately. Until it is registered, use the
  // existing developer page checks.
  [/^backend\/(app\/agent_skillsets\/.+|app\/dev_agent_skillset\.py|tests\/test_dev_agent_skillset\.py)$/, scoped("agent skillset", AGENT_SKILLSET)],
  [/^backend\/(app\/(dev_)?agent_(work|management)|app\/(distributed_review|maintainer_(ci|merge))|tests\/test_(dev_)?agent_(work|management)|tests\/test_(distributed_review|maintainer_(ci|merge)))\.py$/, scoped("agent collaboration", ["Agent Communication UI"])],
  [/^backend\/(app|tests)\/.*(dev_|feedback|pr_lifecycle|pr_workflow|workflow_backfill|workflow_dashboard|workflow_evidence|contributor|mcp_oauth)/, scoped("developer backend", DEV_PAGES)],
  [/^backend\/.*club/, game("pool-masters")],
  [/^backend\/.*hyper_puck/, game("hyper-puck")],
  [/^backend\/.*garage/, game("turbo-rush")],
  [/^backend\/.*penalty/, game("penalty-kings")],
  [/^backend\/.*(boost|ac_economy|wallet)/, scoped("boosts backend", uniq([BOOSTS, SHOP]))],
  [/^backend\/.*gamer_id/, scoped("gamer id backend", BOOSTS)],
  [/^backend\/.*account/, scoped("account backend", ACCOUNT)],
  [/^backend\//, full("shared backend")],

  // Game shell features are intentionally exact file matches. A new feature,
  // shared registration/route change or unknown file remains full-scoped.
  ...[
    ["fast-hoops", "fast-hoops"],
    ["bullseye", "bullseye"],
    ["galaxy", "galaxy"],
    ["turbo-rush", "turbo-rush"],
    ["strike-zone", "strike-zone"],
    ["penalty-kings", "penalty-kings"],
    ["story", "story"],
    ["bullseye\\.progress", "bullseye"],
    ["galaxy\\.progress", "galaxy"],
    ["turbo-rush\\.progress", "turbo-rush"],
    ["strike-zone\\.progress", "strike-zone"],
  ].map(([file, name]) => [
    new RegExp("^client/src/gameFeatures/" + file + "\\.ts$"),
    scoped(name + " shell feature", uniq([LOBBY, ["Lobby startup performance"], GAMES[name]])),
  ]),
  [/^client\/src\/gameCatalog\.ts$/, full("shared lobby and route registry")],

  // Game folders and files.
  [/^client\/src\/club\/(arenaDuel|duel|live|table)\.ts$/, scoped("club duel code shared by the arena games", SHARED_CLUB)],
  [/^client\/src\/club\//, game("pool-masters")],
  [/^client\/src\/cricket\//, game("cricket")],
  [/^client\/src\/hyperpuck2\//, game("hyper-puck-v2")],
  [/^client\/src\/hyperpuck\//, game("hyper-puck")],
  [/^client\/src\/penalty\//, game("penalty-kings")],
  [/^client\/src\/bowling\//, game("strike-zone")],
  [/^client\/src\/garage\//, game("turbo-rush")],
  [/^client\/src\/boosts\//, scoped("arena boosts", BOOSTS)],
  [/^client\/src\/shop\//, scoped("arena shop", SHOP)],
  [/^client\/src\/(Bullseye|bullseye)/, game("bullseye")],
  [/^client\/src\/(Galaxy|galaxy)/, game("galaxy")],
  [/^client\/src\/(Turbo|turbo)/, game("turbo-rush")],
  [/^client\/src\/(WinterArena|winterArt)/, scoped("lobby art", uniq([LOBBY, ["Lobby startup performance"]]))],
  [/^client\/src\/(Court|court|HoopsControls|hoopsHands|Stadium|freeThrow|aimGuide|loadCourtModel|netRest)/, game("fast-hoops")],
  [/^client\/src\/HardcoreControls\.tsx$|^client\/src\/hardcore\.ts$/, scoped("hardcore", HARDCORE)],
  [/^client\/src\/story\//, scoped("story campaigns", STORY_CHECKS)],

  // Developer pages.
  [/^client\/src\/dev\/.*([Aa]ctive[Pp]layers)/, scoped("active players", ["Active Players UI"])],
  [/^client\/src\/dev\/.*([Gg]it[Ww]orkflow)/, scoped("git workflow", ["Git Workflow UI"])],
  [/^client\/src\/dev\/.*([Tt]est[Ss]uites)/, scoped("test suites", ["Test Suites UI"])],
  [/^client\/src\/dev\/.*([Aa]gent(?:[Cc](ommunication|ollaboration)|[Mm]anagement))/, scoped("agent communication and collaboration", ["Agent Communication UI"])],
  [/^client\/src\/dev\/.*(Boost|AcEconomy|ReloadAc|reloadAc|acEconomy|arenaBoost)/, scoped("developer boosts", BOOSTS)],
  [/^client\/src\/dev\/.*([Aa]gent[Ss]killset)/, scoped("agent skillset", ["Agent Skillset UI"])],
  [/^client\/src\/dev\//, scoped("developer pages", DEV_PAGES)],
  [/^client\/src\/(AccountInfo|AccountData|accountInfo|accountData|GamerIdDialog)/, scoped("account info", ACCOUNT)],
  [/^client\/src\/gamerId\.ts$/, scoped("gamer id", BOOSTS)],

  // Assets.
  [/^client\/assets\/(lobby|winter)\//, scoped("lobby art", uniq([LOBBY, ["Lobby startup performance"]]))],
  [/^client\/assets\/lobby-lounge\.mp3$/, scoped("lobby music", LOBBY)],
];

// Do not activate narrower feature scopes until the coverage-restoring
// dependency helper from feedback #318 is present on the candidate tree.
export function developerFeatureScope(file, coverageReady) {
  let result = null;
  if (file === "backend/app/test_suites_catalog.json") {
    result = scoped("test suites catalog", ["Test Suites UI"]);
  } else if (/^backend\/app\/(ci_queue|review_knowledge|bot_collaboration|bot_admin_actions)\.py$/.test(file)
      || file === "backend/tests/test_bot_collaboration.py") {
    result = scoped("developer coordination", DEV_PAGES);
  }
  return result && !coverageReady ? full("waiting for dependency coverage foundation") : result;
}

export function classifyFile(input) {
  const file = String(input ?? "").trim().replace(/\\/g, "/").replace(/^\.\//, "");
  if (!file) return null;
  const developerScope = developerFeatureScope(file, existsSync(new URL("./ci-backend-dependencies.py", import.meta.url)));
  if (developerScope) return developerScope;
  if (/^client\/assets\/(models|arena|bullseye|cricket|galaxy)\//.test(file) || /^client\/assets\/fast-hoops-card\.png$/.test(file)) {
    return assetGame(file) ?? full("shared model or lobby asset");
  }
  const owned = BROWSER_SUITES.filter(suite => suite.commands.some(args => args.includes(file) || (NESTED_BROWSER_SCRIPTS[args[0]] ?? []).includes(file))).map(suite => suite.suite);
  for (const [pattern, result] of RULES) if (pattern.test(file)) {
    if (result.kind !== "full" && owned.length) return scoped(result.label, uniq([result.checks, owned]));
    return result;
  }
  if (owned.length) return scoped("browser manifest command", uniq([owned]));
  if (/^tools\/.*\.browser\.mjs$/.test(file)) return full("unrecognised browser script");
  if (/^client\/assets\/sounds\/dart-/.test(file)) return game("bullseye");
  if (/^client\/assets\/sounds\//.test(file)) return full("shared sound asset");
  if (/^client\/src\//.test(file)) return full("shared client code");
  // Feedback #317: a change to one tool runs that tool's Node tests in the
  // security job. Browser harnesses and build tools are matched above.
  if (/^tools\/[^/]+\.(mjs|cjs|js|ts|sh|py)$/.test(file)) return none("tool script");
  if (/^tools\//.test(file)) return full("shared tooling");
  return full("unrecognised path");
}

/**
 * Decide which browser checks to run.
 * event: GitHub event name. files: changed paths (pull requests only).
 */
export function affectedChecks({ event = "pull_request", files = [] } = {}) {
  const all = Object.fromEntries(BROWSER_CHECKS.map(check => [check, true]));
  if (event !== "pull_request") {
    return { full: true, reason: event + " runs the full browser suite", checks: all };
  }
  const paths = files.map(file => String(file).trim()).filter(Boolean);
  if (!paths.length) {
    return { full: true, reason: "no changed files were detected; running the full browser suite", checks: all };
  }
  const selected = new Set();
  const labels = new Set();
  for (const path of paths) {
    const result = classifyFile(path);
    if (result.kind === "full") {
      return { full: true, reason: path + " is " + result.label + "; running the full browser suite", checks: all };
    }
    labels.add(result.label);
    for (const check of result.checks) selected.add(check);
  }
  const checks = Object.fromEntries(BROWSER_CHECKS.map(check => [check, selected.has(check)]));
  const run = BROWSER_CHECKS.filter(check => selected.has(check));
  const reason = "changed areas: " + [...labels].sort().join(", ") + "; selected browser checks: " + (run.join(", ") || "none");
  return { full: false, reason, checks };
}

export function changedFiles(base, head, cwd = process.cwd()) {
  const out = execFileSync("git", ["diff", "--name-only", "--no-renames", "-z", base + "..." + head], { cwd, encoding: "utf8" });
  return out.split("\0").filter(Boolean);
}

function parseArgs(argv) {
  const options = { event: process.env.GITHUB_EVENT_NAME || "pull_request" };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = () => argv[++i];
    if (arg === "--event") options.event = next();
    else if (arg === "--check") options.check = next();
    else if (arg === "--base") options.base = next();
    else if (arg === "--head") options.head = next();
    else if (arg === "--files-from") options.filesFrom = next();
    else if (arg === "--github-output") options.githubOutput = true;
    else if (arg === "--json") options.json = true;
    else if (arg === "--plan") options.plan = true;
    else if (arg === "--gate-scope") options.gateScope = true;
    else throw new Error("Unknown argument " + arg);
  }
  return options;
}

export function decide(options, cwd = process.cwd()) {
  let files = [];
  if (options.event === "pull_request") {
    if (options.filesFrom) {
      const text = options.filesFrom === "-" ? readFileSync(0, "utf8") : readFileSync(options.filesFrom, "utf8");
      files = text.split(/\r?\n/);
    } else if (options.base && options.head) {
      files = changedFiles(options.base, options.head, cwd);
    } else {
      return { full: true, reason: "no pull request base or head was given; running the full browser suite", checks: Object.fromEntries(BROWSER_CHECKS.map(c => [c, true])) };
    }
  }
  return affectedChecks({ event: options.event, files });
}

function writeOutputs(lines) {
  const output = process.env.GITHUB_OUTPUT;
  if (output) appendFileSync(output, lines.map(([key, value]) => key + "=" + value + "\n").join(""));
}

// ---------------------------------------------------------------------------
// Feedback #317: path-scope the gate work in the security job as well.
//
// On pull requests the security job runs only the backend pytest files and the
// Node unit test files that cover the changed areas. Pushes to main and manual
// runs always run everything, and anything unrecognised runs everything.

import { readdirSync, existsSync } from "node:fs";

const repoRoot = new URL("../", import.meta.url);

function listDir(rel) {
  try { return readdirSync(new URL(rel, repoRoot)).sort(); } catch { return []; }
}
function readText(rel) {
  try { return readFileSync(new URL(rel, repoRoot), "utf8"); } catch { return ""; }
}

const escapeRe = text => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// Backend modules whose change can affect every backend test.
const SHARED_BACKEND = new Set([
  "backend/app/__init__.py",
  "backend/app/main.py",
  "backend/app/db.py",
  "backend/app/auth.py",
  "backend/app/dev_control_routes.py",
  "backend/app/schemas.py",
  "backend/app/api_security.py",
  "backend/app/game_control.py",
  "backend/tests/conftest.py",
  "backend/tests/__init__.py",
  "backend/requirements.txt",
]);

// Node tests that check the repository as a whole.
const REPO_WIDE_NODE_TESTS = ["tools/test-suites-catalog.test.mjs", "tools/environment-variables.test.mjs"];

// CI and workflow Node tests, run for .github changes and for CI tooling.
const CI_NODE_TESTS = [
  "tools/ci-admission.test.mjs",
  "tools/ci-affected-checks.test.mjs",
  "tools/ci-browser-suites.test.mjs",
  "tools/ci-guide.test.mjs",
  "tools/ci-mandatory-first.test.mjs",
  "tools/ci-priority-lane.test.mjs",
  "tools/ci-web-artifact.test.mjs",
  "tools/club-duel-ci.test.mjs",
  "tools/multiplayer-ci.test.mjs",
  "tools/parallel-backend-tests.test.mjs",
  "tools/ci-backend-cache-results.test.mjs",
  "tools/approved-contributor-gate.test.mjs",
  "tools/check-pr-rules.test.mjs",
  "tools/protected-files-docs.test.mjs",
  "tools/rollback.test.mjs",
  "tools/github-api-retry.test.mjs",
  "tools/github-preview.test.mjs",
];

function moduleImports(text) {
  const found = new Set();
  for (const m of text.matchAll(/^\s*from\s+app\.(\w+)\s+import\s+([^\n]+)/gm)) {
    found.add(m[1]);
    for (const part of m[2].replace(/[()]/g, "").split(",")) {
      const name = part.trim().split(/\s+as\s+/)[0].trim();
      if (name) found.add(name);
    }
  }
  for (const m of text.matchAll(/^\s*from\s+app\s+import\s+([^\n(]+|\([^)]*\))/gm)) {
    for (const part of m[1].replace(/[()]/g, "").split(",")) {
      const name = part.trim().split(/\s+as\s+/)[0].trim();
      if (name) found.add(name);
    }
  }
  for (const m of text.matchAll(/^\s*import\s+app\.(\w+)/gm)) found.add(m[1]);
  for (const m of text.matchAll(/^\s*from\s+\.(\w+)\s+import/gm)) found.add(m[1]);
  return found;
}

// AST-based inventory from the candidate tree, including nested app and test
// packages. Never import application code or trust incomplete index output.
function backendIndex(root = repoRoot) {
  const raw = execFileSync("python3", [fileURLToPath(new URL("tools/ci-backend-dependencies.py", repoRoot)), fileURLToPath(root)], {
    encoding: "utf8", timeout: 20000, maxBuffer: 8 * 1024 * 1024,
  });
  const data = JSON.parse(raw);
  if (!data || !Object.values(data).some(m => m.path.startsWith("backend/app/")) ||
      !Object.values(data).some(m => /\/test_[^/]+\.py$/.test(m.path))) {
    throw new Error("incomplete backend module inventory");
  }
  return data;
}
function isAppModule(m) { return m.path.startsWith("backend/app/"); }
function isTestModule(m) { return /^backend\/tests\/(?:.*\/)?test_[^/]+\.py$/.test(m.path); }
function backendDependents(index, root = repoRoot) {
  const dependents = new Map(Object.keys(index).map(m => [m, new Set()]));
  const byLeaf = new Map();
  for (const name of Object.keys(index).filter(name => isAppModule(index[name]))) {
    const leaf = name.split(".").pop();
    if (!byLeaf.has(leaf)) byLeaf.set(leaf, []);
    byLeaf.get(leaf).push(name);
  }
  for (const [name, meta] of Object.entries(index)) {
    // Stable bootstrap registration boundaries. Ordinary app modules and test
    // helpers are not barriers: transitively follow their consumers.
    if (name === "app.main" || name === "app.db") continue;
    const imports = new Set(meta.imports);
    if (isAppModule(meta)) {
      const text = readFileSync(new URL(meta.path, root), "utf8");
      for (const leaf of moduleImports(text)) for (const m of byLeaf.get(leaf) ?? []) imports.add(m);
    }
    for (const imported of imports) if (imported !== name && dependents.has(imported)) dependents.get(imported).add(name);
  }
  return dependents;
}

function withDependents(start, dependents, index) {
  const seen = new Set(start), queue = [...start];
  while (queue.length) {
    const m = queue.shift();
    for (const d of dependents.get(m) ?? []) {
      // Follow semantic imports even through shared modules. The only
      // excluded edges are main/db bootstrap registration consumers above.
      if (!seen.has(d)) { seen.add(d); queue.push(d); }
    }
  }
  return seen;
}

function pytestFiles(index = null) {
  if (index) return Object.values(index).filter(isTestModule).map(m => m.path).sort();
  return listDir("backend/tests").filter(name => /^test_.*\.py$/.test(name)).map(name => "backend/tests/" + name);
}

function nodeTestFiles() {
  return listDir("tools").filter(name => name.endsWith(".test.mjs")).map(name => "tools/" + name);
}

function mentionsModule(text, module) {
  return new RegExp("(^|[^\\w])" + escapeRe(module) + "([^\\w]|$)").test(text);
}

function backendTestsForModules(modules, index, dependents, root = repoRoot) {
  const selected = new Set();
  const appNames = [...modules].filter(m => isAppModule(index[m]));
  // Always retain the legacy textual matching and add same-name tests, actual
  // imports (including test/helper imports), and routes composed from literals.
  for (const [name, meta] of Object.entries(index)) {
    if (isAppModule(meta)) continue;
    const text = readFileSync(new URL(meta.path, root), "utf8");
    const legacyImports = moduleImports(text);
    for (const m of appNames) {
      const leaf = m.split(".").pop();
      if (name.split(".").pop() === "test_" + leaf || meta.imports.includes(m) ||
          legacyImports.has(leaf) || mentionsModule(text, leaf) || mentionsModule(text, leaf.replace(/_/g, "-")) ||
          index[m].routes.some(route => route === "/" ? meta.has_root_path_literal : text.includes(route))) {
        selected.add(name);
        break;
      }
    }
    if (modules.has(name)) selected.add(name);
  }
  const testClosure = withDependents(selected, dependents, index);
  if ([...testClosure].some(m => /\/(conftest|__init__)\.py$/.test(index[m].path))) {
    return new Set(pytestFiles(index)); // implicit pytest fixture/import consumers
  }
  return new Set([...testClosure].filter(m => isTestModule(index[m])).map(m => index[m].path));
}

// Expose pure selection for fixture/repository regression tests. Unmapped or
// uncertain app code runs the complete backend suite instead of zero tests.
export function backendTestsForPaths(paths, root = repoRoot) {
  try {
    const index = backendIndex(root);
    const byPath = new Map(Object.entries(index).map(([name, meta]) => [meta.path, name]));
    const starts = paths.map(path => byPath.get(path));
    if (starts.some(m => !m || (!isAppModule(index[m]) && !isTestModule(index[m])))) return "all";
    if (starts.some(m => SHARED_BACKEND.has(index[m].path) || /\/schema_[^/]+\.py$/.test(index[m].path))) return "all";
    const dependents = backendDependents(index, root);
    const closure = withDependents(starts, dependents, index);
    // An unresolved app or test/helper import could hide a dependency on the
    // changed module; do not assume it is unrelated.
    if (Object.values(index).some(m => m.unresolved)) return "all";
    const selected = backendTestsForModules(closure, index, dependents, root);
    return selected.size ? [...selected].sort() : "all";
  } catch {
    return "all";
  }
}

function nodeTestsReferencing(predicate) {
  const selected = new Set();
  for (const file of nodeTestFiles()) if (predicate(readText(file), file)) selected.add(file);
  return selected;
}

function mentionsBase(text, path) {
  const base = path.split("/").pop();
  return base.length >= 4 && text.includes(base);
}

/**
 * Gate scope for the security job (feedback #317).
 * backend: "all" or a list of pytest files (possibly empty).
 * node: "all" or a list of Node test files (possibly empty).
 * web: true when the web build (and the cache-header checks) must run.
 */
export function affectedGateScope({ event = "pull_request", files = [] } = {}) {
  const all = reason => ({ backend: "all", node: "all", web: true, reason });
  if (event !== "pull_request") return all(event + " runs every backend and Node test");
  const paths = files.map(f => String(f).trim().replace(/\\/g, "/").replace(/^\.\//, "")).filter(Boolean);
  if (!paths.length) return all("no changed files were detected; running every backend and Node test");

  const backend = new Set();
  const node = new Set(REPO_WIDE_NODE_TESTS.filter(f => existsSync(new URL(f, repoRoot))));
  let backendAll = false;
  let nodeAll = false;
  let web = false;
  const labels = new Set();

  const addBackendModules = paths => {
    const chosen = backendTestsForPaths(paths);
    if (chosen === "all") backendAll = true;
    else for (const t of chosen) backend.add(t);
  };
  const addNode = set => { for (const t of set) node.add(t); };

  for (const path of paths) {
    // Runtime mapping for the Feedback MCP list_lessons tool.
    if (path === "docs/review-knowledge-areas.json") {
      backend.add("backend/tests/test_list_lessons.py");
      labels.add("backend");
      continue;
    }
    // Documentation: docs tests only.
    if (/^docs\//.test(path) || /\.mdx?$/i.test(path) || /^(LICENSE|NOTICE)$/i.test(path) || /^client\/(LICENSE|AGENTS\.md)$/.test(path)) {
      addNode(nodeTestsReferencing(text => text.includes(path) || mentionsBase(text, path)));
      // The policy contract test recursively reads every Markdown file here,
      // including newly added agent documents that it cannot name in advance.
      if (/^docs\/agents\/(?:.+\/)?[^/]+\.md$/.test(path) && existsSync(new URL("tools/docs-policy-consistency.test.mjs", repoRoot))) {
        node.add("tools/docs-policy-consistency.test.mjs");
      }
      labels.add("docs");
      continue;
    }
    // Workflows and GitHub configuration: CI tests only.
    if (/^\.github\//.test(path)) {
      addNode(CI_NODE_TESTS.filter(f => existsSync(new URL(f, repoRoot))));
      addNode(nodeTestsReferencing(text => text.includes(".github/") || mentionsBase(text, path)));
      labels.add("workflow or GitHub configuration");
      continue;
    }
    // Backend.
    if (/^backend\//.test(path)) {
      if (SHARED_BACKEND.has(path) || /^backend\/app\/schema_[^/]+\.py$/.test(path) || /^backend\/(requirements[^/]*|pyproject\.toml|pytest\.ini)$/.test(path)) {
        backendAll = true; labels.add("shared backend");
      } else if (/^backend\/tests\/(?:.*\/)?test_[^/]+\.py$/.test(path)) {
        addBackendModules([path]);
      } else if (/^backend\/app\/.*\.py$/.test(path)) {
        addBackendModules([path]);
      } else if (/^backend\/app\/agent_skillsets\/.+$/.test(path)) {
        // Map data to its consumers, then use the same transitive dependency
        // index as Python changes. Missing or uncertain dependencies run everything.
        try {
          const index = backendIndex();
          const starts = new Set(["backend/app/dev_agent_skillset.py"]);
          for (const [name, meta] of Object.entries(index)) {
            if (meta.path.startsWith("backend/app/agent_skillsets/") ||
                meta.path === "backend/tests/test_dev_agent_skillset.py") {
              starts.add(meta.path);
              continue;
            }
            const text = readFileSync(new URL(meta.path, repoRoot), "utf8");
            const readsData = mentionsModule(text, "agent_skillsets") || mentionsModule(text, "agent-skillsets");
            const mentionsFeature = readsData || mentionsModule(text, "dev_agent_skillset");
            if (name === "app.main" || name === "app.db") {
              // Registration imports are excluded by the dependency index;
              // a bootstrap module reading the data itself needs full coverage.
              if (readsData) backendAll = true;
            } else if (isAppModule(meta) || isTestModule(meta)) {
              if (mentionsFeature) starts.add(meta.path);
            } else if (mentionsFeature) {
              // A test helper or fixture reading the data may affect many tests.
              backendAll = true;
            }
          }
          addBackendModules([...starts]);
        } catch {
          backendAll = true; labels.add("unrecognised backend path");
        }
        addNode(nodeTestsReferencing(text => text.includes("agent_skillsets") || text.includes("dev_agent_skillset")));
      } else if (/^backend\/app\/.*\.json$/.test(path)) {
        backend.add("backend/tests/test_dev_test_suites.py");
      } else if (/^backend\/tools\//.test(path)) {
        addBackendModules(["dev_feedback", "feedback_mcp", "pr_lifecycle", "retention"].map(m => "backend/app/" + m + ".py"));
        for (const t of pytestFiles()) if (/verify_restore|retention/.test(t)) backend.add(t);
      } else {
        backendAll = true; labels.add("unrecognised backend path");
      }
      addNode(nodeTestsReferencing(text => text.includes(path) || mentionsBase(text, path)));
      labels.add("backend");
      continue;
    }
    // Node tooling and tests.
    if (/^tools\//.test(path)) {
      if (/^tools\/(test-backend\.sh|check_db_guard\.py|verify-cache-header-results\.py|ci-backend-dependencies\.py|ci-affected-checks\.mjs)$/.test(path)) backendAll = true;
      if (/^tools\/.*\.test\.mjs$/.test(path)) node.add(path);
      const stem = path.replace(/^tools\//, "").replace(/\.(test\.)?(mjs|cjs|js|ts|sh|py)$/, "");
      addNode(nodeTestsReferencing((text, file) => file !== path && (text.includes(path) || (stem.length >= 4 && text.includes(stem)))));
      if (/^tools\/(ci-|generate-test-catalog|check_pr_rules|approved_contributor_gate|github-)/.test(path)) {
        addNode(CI_NODE_TESTS.filter(f => existsSync(new URL(f, repoRoot))));
      }
      if (/^tools\/(build-web\.ts|pack-models\.mjs|check-packed-models\.mjs|check-web-chunks\.mjs|precompress\.mjs|startup-document\.mjs|startup\.mjs|startup\.html|ci-web-artifact\.sh|build-info\.mjs|art-preload\.mjs|model-worker\.mjs)$/.test(path)) web = true;
      labels.add("tooling");
      continue;
    }
    // Client code, assets and configuration: web build and cache-header checks,
    // plus Node tests that read the changed files. Backend tests do not read
    // client code except the cache-header and static asset tests.
    if (/^client\//.test(path) || /^(package\.json|package-lock\.json)$/.test(path)) {
      if (/^client\/(android|ios)\//.test(path)) { labels.add("native-only project file"); continue; }
      web = true;
      if (/^client\/(package\.json|package-lock\.json|tsconfig\.json)$/.test(path) || /^(package\.json|package-lock\.json)$/.test(path)) {
        nodeAll = true;
      } else {
        addNode(nodeTestsReferencing(text => text.includes(path) || mentionsBase(text, path)));
        const folder = path.match(/^client\/src\/([^/]+)\//);
        if (folder) addNode(nodeTestsReferencing(text => text.includes("client/src/" + folder[1])));
      }
      labels.add("client");
      continue;
    }
    if (/^\.(gitignore|dockerignore)$|^client\/\.gitignore$|^vercel\.json$/.test(path)) { labels.add("repository metadata"); continue; }
    if (/^(Dockerfile|docker-compose\.yml)$/.test(path)) { backendAll = true; nodeAll = true; web = true; labels.add("container configuration"); continue; }
    // Unknown path: run everything.
    return all(path + " is an unrecognised path; running every backend and Node test");
  }

  if (web) {
    backend.add("backend/tests/test_cache_headers.py");
    backend.add("backend/tests/test_static_assets.py");
  }
  const existingNode = new Set(nodeTestFiles());
  const backendList = backendAll || [...backend].some(f => !existsSync(new URL(f, repoRoot))) ? "all" : [...backend].sort();
  const nodeList = nodeAll ? "all" : [...node].filter(f => existingNode.has(f)).sort();
  const describe = list => list === "all" ? "all" : (list.length ? list.length + " file(s)" : "none");
  return {
    backend: backendList,
    node: nodeList,
    web,
    reason: "changed areas: " + ([...labels].sort().join(", ") || "none") + "; backend tests: " + describe(backendList) + "; Node tests: " + describe(nodeList) + "; web build: " + web,
  };
}


if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let result;
  let check;
  let plan = false;
  let gateScope = process.argv.includes("--gate-scope");
  try {
    const options = parseArgs(process.argv.slice(2));
    check = options.check;
    plan = Boolean(options.plan);
    result = decide(options);
    if (options.gateScope) {
      // Security job (feedback #317): write the path-scoped backend and Node
      // test selection. Any error runs everything.
      let scope;
      try {
        let files = [];
        if (options.event === "pull_request") {
          if (options.filesFrom) {
            const text = options.filesFrom === "-" ? readFileSync(0, "utf8") : readFileSync(options.filesFrom, "utf8");
            files = text.split(/\r?\n/);
          } else if (options.base && options.head) {
            files = changedFiles(options.base, options.head);
          }
        }
        scope = affectedGateScope({ event: options.event, files });
      } catch (error) {
        scope = { backend: "all", node: "all", web: true, reason: "could not scope gate tests (" + (error?.message ?? error) + "); running everything" };
      }
      const join = list => list === "all" ? "all" : list.join(" ");
      console.log(scope.reason);
      if (scope.backend !== "all") console.log("Backend tests: " + (scope.backend.join(", ") || "none"));
      if (scope.node !== "all") console.log("Node tests: " + (scope.node.join(", ") || "none"));
      writeOutputs([["backend", join(scope.backend)], ["node", join(scope.node)], ["web", scope.web ? "true" : "false"]]);
      if (!process.env.GITHUB_OUTPUT) console.log(JSON.stringify(scope, null, 2));
    } else if (plan) {
      // Plan job (feedback #237): emit the dynamic browser matrix once, so
      // browser checks a pull request does not need never queue a runner.
      const outputs = planOutputs(result);
      console.log(result.reason);
      const include = JSON.parse(outputs.matrix).include.map(entry => entry.check);
      console.log("Lobby startup checks to run: " + (include.join(", ") || "none"));
      console.log("browser: " + outputs.browser + "; two-players: " + outputs.two_players);
      writeOutputs([["matrix", outputs.matrix], ["has_suites", outputs.has_suites], ["browser", outputs.browser], ["two_players", outputs.two_players]]);
      if (!process.env.GITHUB_OUTPUT) console.log(JSON.stringify(outputs, null, 2));
    } else {
      if (check && !BROWSER_CHECKS.includes(check)) throw new Error("Unknown browser check " + check);
      const run = check ? result.checks[check] : true;
      const line = check
        ? (run ? "Running " : "Skipping ") + check + ": " + result.reason
        : result.reason;
      console.log(line);
      if (options.json) console.log(JSON.stringify(result));
      const output = process.env.GITHUB_OUTPUT;
      if (options.githubOutput && output) {
        appendFileSync(output, "run=" + (run ? "true" : "false") + "\n");
        for (const [name, value] of Object.entries(result.checks)) {
          appendFileSync(output, name.toLowerCase().replace(/[^a-z0-9]+/g, "-") + "=" + (value ? "true" : "false") + "\n");
        }
      } else if (!check) {
        console.log(JSON.stringify(result, null, 2));
      } else {
        console.log("run=" + (run ? "true" : "false"));
      }
    }
  } catch (error) {
    // Fail open: a broken selector must never skip a browser check.
    if (gateScope) {
      console.log("Could not scope gate tests (" + (error?.message ?? error) + "); running everything");
      writeOutputs([["backend", "all"], ["node", "all"], ["web", "true"]]);
    } else if (plan) {
      const outputs = fullPlan();
      console.log("Could not plan affected browser checks (" + (error?.message ?? error) + "); running the full browser suite.");
      writeOutputs([["matrix", outputs.matrix], ["has_suites", "true"], ["browser", "true"], ["two_players", "true"]]);
    } else {
      console.log("Could not decide affected browser checks (" + (error?.message ?? error) + "); running this browser check.");
      if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, "run=true\n");
      else console.log("run=true");
    }
  }
}
