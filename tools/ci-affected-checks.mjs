// Feedback #222: decide which browser checks a pull request needs.
//
// Pull requests run only the browser checks that cover the files they change.
// Pushes to main and manual runs always run every browser check.
// Anything this file does not recognise runs every browser check, so a new
// file or folder can never silently skip coverage.
import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

/** Every browser check CI runs, by its GitHub Actions check name. */
export const BROWSER_CHECKS = [
  "Lobby smoke",
  "Lobby startup performance",
  "Dialog regressions",
  "Account Info UI",
  "Active Players UI",
  "Git Workflow UI",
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
  "Story campaigns UI",
  "browser",
  "two-players",
];

/**
 * The Lobby startup browser matrix (feedback #237). The plan job builds the
 * dynamic matrix from this list, so a browser check that a pull request does
 * not need is never queued and never boots a runner. Keep it in the same order
 * as the checks in .github/workflows/lobby-smoke.yml; the args pick the
 * commands that check runs, and minutes overrides its 10 minute timeout.
 */
export const LOBBY_MATRIX = [
  { check: "Lobby smoke", args: "--smoke" },
  { check: "Lobby startup performance", args: "--startup-performance" },
  { check: "Dialog regressions", args: "" },
  { check: "Account Info UI", args: "--account-info" },
  { check: "Active Players UI", args: "--active-players" },
  { check: "Git Workflow UI", args: "--git-workflow" },
  { check: "Arena Shop UI", args: "--arena-shop", minutes: 15 },
  { check: "Fast Hoops UI", args: "--fast-hoops" },
  { check: "Fast Hoops idle UI", args: "--hoops-idle", minutes: 15 },
  { check: "Arena Boosts UI", args: "--boosts", minutes: 20 },
  { check: "Hyper Puck UI", args: "--hyper-puck-idle", minutes: 15 },
  { check: "Hyper Puck V2 UI", args: "--hyper-puck-v2", minutes: 15 },
  { check: "Strike Zone UI", args: "--strike-camera", minutes: 15 },
  { check: "Turbo Rush UI", args: "--turbo-idle", minutes: 15 },
  { check: "Turbo Tracks UI", args: "--turbo-tracks", minutes: 15 },
  { check: "Hardcore UI", args: "--hardcore", minutes: 25 },
  { check: "Story campaigns UI", args: "--story-campaigns", minutes: 15 },
];

/**
 * Plan outputs for the CI workflow (feedback #237).
 * matrix: JSON { include: [...] } with only the Lobby startup checks to run.
 * has_suites: "true" when the matrix is not empty, so an empty matrix never
 * reaches GitHub Actions (an empty matrix is an error).
 * browser / two_players: "true" when that separate browser check is needed.
 */
export function planOutputs(result) {
  const include = LOBBY_MATRIX.filter(entry => result.checks[entry.check]);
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
const DEV_PAGES = ["Active Players UI", "Git Workflow UI"];
const MULTIPLAYER = ["two-players"];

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
  "story": ["Story campaigns UI"],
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
  [/^\.github\//, full("workflow or GitHub configuration")],
  [/^(package\.json|package-lock\.json|Dockerfile|docker-compose\.yml|vercel\.json|\.dockerignore)$/, full("shared build configuration")],
  [/^client\/(package\.json|package-lock\.json|tsconfig\.json|app\.json|metro\.config\.js|index\.ts|App\.tsx)$/, full("shared client entry or configuration")],
  [/^client\/(android|ios)\//, none("native-only project file")],

  // The selector itself and shared browser harnesses.
  [/^tools\/ci-affected-checks(\.test)?\.mjs$/, full("path-scoping helper")],
  [/^tools\/(build-web\.ts|pack-models\.mjs|check-packed-models\.mjs|check-web-chunks\.mjs|precompress\.mjs|startup-document\.mjs|startup\.mjs|startup\.html|game-catalog-fixture\.mjs|lobby-catalog\.mjs|nav-screenshot\.mjs|nav-screenshot\.test\.mjs|lobby-smoke\.mjs|github-preview\.mjs)$/, full("shared build or browser harness")],

  // Dedicated browser test scripts select the check that runs them.
  [/^tools\/dialogs\.browser\.mjs$/, scoped("lobby dialogs", LOBBY)],
  [/^tools\/lobby-art\.browser\.mjs$/, scoped("lobby art", LOBBY)],
  [/^tools\/lobby-startup\.browser\.mjs$/, scoped("lobby startup", ["Lobby startup performance"])],
  [/^tools\/startup\.browser\.mjs$/, scoped("startup", ["browser"])],
  [/^tools\/account-info\.browser\.mjs$/, scoped("account info", ACCOUNT)],
  [/^tools\/active-players\.browser\.mjs$/, scoped("active players", ["Active Players UI"])],
  [/^tools\/git-workflow\.browser\.mjs$/, scoped("git workflow", ["Git Workflow UI"])],
  [/^tools\/shop\.browser\.mjs$/, scoped("arena shop", SHOP)],
  [/^tools\/fast-hoops\.browser\.mjs$/, scoped("fast hoops", ["Fast Hoops UI"])],
  [/^tools\/hoops-idle\.browser\.mjs$/, scoped("fast hoops", ["Fast Hoops idle UI"])],
  [/^tools\/(boosts|arena-boost|reload-ac|gamer-id|ac-economy)\.browser\.mjs$/, scoped("arena boosts", BOOSTS)],
  [/^tools\/hyperpuck-idle\.browser\.mjs$/, scoped("hyper puck", ["Hyper Puck UI"])],
  [/^tools\/hyper-puck-v2\.browser\.mjs$/, scoped("hyper puck v2", ["Hyper Puck V2 UI"])],
  [/^tools\/strike-camera\.browser\.mjs$/, scoped("strike zone", ["Strike Zone UI"])],
  [/^tools\/(turbo-idle|garage)\.browser\.mjs$/, scoped("turbo rush", ["Turbo Rush UI"])],
  [/^tools\/turbo-tracks\.browser\.mjs$/, scoped("turbo rush", ["Turbo Tracks UI"])],
  [/^tools\/hardcore\.browser\.mjs$/, scoped("hardcore", HARDCORE)],
  [/^tools\/story-campaigns\.browser\.mjs$/, scoped("story campaigns", ["Story campaigns UI"])],
  [/^tools\/(multiplayer|club-join-notice|club-duel-final)\.browser\.mjs$/, scoped("multiplayer club", MULTIPLAYER)],
  [/^tools\/turbo-live\.browser\.mjs$/, scoped("multiplayer turbo", MULTIPLAYER)],

  // Node unit tests run in the security job on every PR; they do not need a browser.
  [/^tools\/.*\.test\.mjs$/, none("Node unit test")],
  [/^tools\/blender\//, none("offline asset tooling")],

  // Backend: developer tooling pages, game servers, then shared gameplay/auth/lobby code.
  [/^backend\/(app|tests)\/.*(dev_|feedback|pr_lifecycle|contributor|mcp_oauth)/, scoped("developer backend", DEV_PAGES)],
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
  [/^client\/src\/story\//, scoped("story campaigns", ["Story campaigns UI"])],

  // Developer pages.
  [/^client\/src\/dev\/.*([Aa]ctive[Pp]layers)/, scoped("active players", ["Active Players UI"])],
  [/^client\/src\/dev\/.*([Gg]it[Ww]orkflow)/, scoped("git workflow", ["Git Workflow UI"])],
  [/^client\/src\/dev\/.*(Boost|AcEconomy|ReloadAc|reloadAc|acEconomy|arenaBoost)/, scoped("developer boosts", BOOSTS)],
  [/^client\/src\/dev\//, scoped("developer pages", DEV_PAGES)],
  [/^client\/src\/(AccountInfo|AccountData|accountInfo|accountData|GamerIdDialog)/, scoped("account info", ACCOUNT)],
  [/^client\/src\/gamerId\.ts$/, scoped("gamer id", BOOSTS)],

  // Assets.
  [/^client\/assets\/(lobby|winter)\//, scoped("lobby art", uniq([LOBBY, ["Lobby startup performance"]]))],
  [/^client\/assets\/lobby-lounge\.mp3$/, scoped("lobby music", LOBBY)],
];

export function classifyFile(input) {
  const file = String(input ?? "").trim().replace(/\\/g, "/").replace(/^\.\//, "");
  if (!file) return null;
  if (/^client\/assets\/(models|arena|bullseye|cricket|galaxy)\//.test(file) || /^client\/assets\/fast-hoops-card\.png$/.test(file)) {
    return assetGame(file) ?? full("shared model or lobby asset");
  }
  for (const [pattern, result] of RULES) if (pattern.test(file)) return result;
  if (/^client\/assets\/sounds\/dart-/.test(file)) return game("bullseye");
  if (/^client\/assets\/sounds\//.test(file)) return full("shared sound asset");
  if (/^client\/src\//.test(file)) return full("shared client code");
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

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let result;
  let check;
  let plan = false;
  try {
    const options = parseArgs(process.argv.slice(2));
    check = options.check;
    plan = Boolean(options.plan);
    result = decide(options);
    if (plan) {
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
    if (plan) {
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
