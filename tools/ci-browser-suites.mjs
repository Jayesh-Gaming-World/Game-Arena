import { STORY_VIEWS } from "./story-campaign-views.mjs";
// Browser suite execution and scheduling. Keep the original logical check names
// in the path selector; each selected logical check expands to every one of its
// jobs. The estimates (seconds) are scheduling hints from completed CI runs,
// not limits, and do not affect coverage or required check conclusions.
import { spawnSync } from "node:child_process";
import { pathToFileURL, fileURLToPath } from "node:url";

const command = (script, ...args) => ["tools/" + script + ".browser.mjs", ...args];
const suite = (check, seconds, commands, minutes = 10, logical = check) => ({
  check, suite: logical, seconds, minutes, commands,
});

// Keep at most one Chromium renderer active per runner. Hardcore's independent
// scenarios run in separate jobs; the other suites keep all existing commands.
export const BROWSER_SUITES = [
  suite("Lobby smoke", 76, [command("dialogs", "--smoke")]),
  suite("Lobby startup performance", 89, [command("lobby-startup")]),
  suite("Dialog regressions", 198, [command("dialogs")]),
  suite("Account Info UI", 98, [command("account-info")]),
  suite("Active Players UI", 120, [command("active-players")]),
  suite("Git Workflow UI", 165, [command("git-workflow")]),
  // test-suites also runs the Bot Actions browser checks (Feedback #299), keeping the documented command unchanged.
  suite("Test Suites UI", 150, [command("test-suites")]),
  suite("Agent Communication UI", 360, [command("agent-communication"), command("agent-collaboration"), command("agent-management")], 15),
  suite("Arena Shop UI", 122, [command("shop")], 15),
  suite("Fast Hoops UI", 134, [command("fast-hoops")]),
  suite("Fast Hoops idle UI", 233, [command("hoops-idle")], 15),
  suite("Arena Boosts UI", 426, [
    command("boosts"), command("arena-boost"), command("reload-ac"), command("gamer-id"), command("ac-economy"),
  ], 20),
  suite("Hyper Puck UI", 210, [command("hyperpuck-idle"), command("hyperpuck-comfort")], 15),
  suite("Hyper Puck V2 UI", 149, [command("hyper-puck-v2")], 15),
  suite("Strike Zone UI", 154, [command("strike-camera")], 15),
  suite("Turbo Rush UI", 405, [command("turbo-idle"), command("garage")], 15),
  ...STORY_VIEWS.map(({ name }) => ({
    ...suite("Story campaigns UI (" + name + ")", name === "landscape" ? 60 : 130, [command("story-campaigns")], 15),
    storyView: name,
  })),
  suite("Turbo Tracks UI", 290, [command("turbo-tracks")], 15),
  suite("Hardcore UI", 270, [command("hardcore", "--shard=layout")], 25),
  suite("Hardcore UI - desktop", 200, [command("hardcore", "--shard=desktop")], 25, "Hardcore UI"),
  suite("Hardcore UI - phone", 180, [command("hardcore", "--shard=phone")], 25, "Hardcore UI"),
  suite("Hardcore UI - landscape", 180, [command("hardcore", "--shard=landscape")], 25, "Hardcore UI"),
  suite("Agent Skillset UI", 120, [command("agent-skillset")]),
];

// Conservative longest-first ordering keeps the runner cap unchanged and
// avoids scheduling the long tests at the end of a full-matrix run.
export const LOBBY_MATRIX = BROWSER_SUITES.map(({ commands, ...entry }) => entry)
  .sort((a, b) => b.seconds - a.seconds || a.check.localeCompare(b.check));

// Browser scripts launched by another browser script. The documented parent
// command runs them sequentially.
export const NESTED_BROWSER_SCRIPTS = {
  "tools/test-suites.browser.mjs": ["tools/bot-actions.browser.mjs"],
};

export function browserCommands(check) {
  const entry = BROWSER_SUITES.find(candidate => candidate.check === check);
  if (!entry) throw new Error("Unknown browser job: " + check);
  return entry.commands.map(args => [...args]);
}

export const HARDCORE_SHARDS = ["layout", "desktop", "phone", "landscape"];

/** Preserve every unsharded scenario, from the original test's execution order. */
export function hardcoreCasePlan(views, arcade, { shard, layoutOnly = false } = {}) {
  if (shard !== undefined && !HARDCORE_SHARDS.includes(shard)) {
    throw new Error("Unknown Hardcore shard: " + shard);
  }
  if (shard !== undefined && layoutOnly) throw new Error("Select either --shard or --cricket-layout, not both");
  if (views.map(view => view.name).join(",") !== HARDCORE_SHARDS.slice(1).join(",")) {
    throw new Error("Hardcore shard definitions must include every test viewport");
  }
  const cases = [];
  const layout = (view, bowling = false, slowPlayback = false) => cases.push({
    type: "layout", shard: "layout", view, bowling, slowPlayback,
  });
  for (const view of [...views, { name: "short-phone", viewport: { width: 320, height: 568 }, touch: true }]) {
    layout(view);
  }
  layout(views[0], true);
  layout(views[0], true, true);
  if (!layoutOnly) {
    for (const view of views) {
      cases.push({ type: "slow-countdown", shard: view.name, view });
      for (const game of arcade) cases.push({ type: "arcade", shard: view.name, view, game });
      cases.push({ type: "cricket", shard: view.name, view });
    }
    cases.push({ type: "solo-only", shard: views[0].name, view: views[0] });
  }
  return cases.filter(entry => shard === undefined || entry.shard === shard);
}

function main(argv) {
  if (argv.length !== 2 || argv[0] !== "--check") {
    throw new Error("Usage: node tools/ci-browser-suites.mjs --check <matrix.check>");
  }
  const cwd = fileURLToPath(new URL("../", import.meta.url));
  for (const args of browserCommands(argv[1])) {
    console.log("Running browser suite:", process.execPath, ...args);
    const child = spawnSync(process.execPath, args, { cwd, stdio: "inherit", env: process.env });
    if (child.error) throw child.error;
    if (child.status !== 0) throw new Error(args.join(" ") + " failed (" + (child.signal ?? child.status) + ")");
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main(process.argv.slice(2));
