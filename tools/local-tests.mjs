// Executed inside the offline Docker test runner. Each browser gets its own output directory.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { closeSync, mkdirSync, openSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { corePlan } from "./local-test-core.mjs";
import { browserPlan, runPool } from "./local-test-plan.mjs";

export function browserTasks(mode) {
  const tasks = browserPlan(mode).map(t => ({ ...t, args: ["node", resolve(t.args[0]), ...t.args.slice(1)] }));
  const live = (id, label, seconds, script, ...flags) => {
    const port = String(8100 + tasks.length);
    tasks.push({ id, label, seconds, timeout: 1500,
      args: ["python3", resolve("tools/local-test-live.py"), port, resolve("tools", script), "{site}", ...flags],
      env: script.endsWith(".cjs") ? { ARENA_BROWSER_CHANNEL: "chromium" } : {} });
  };
  live("lobby", "Local deployment smoke", 5, "lobby-smoke.mjs", "{sha}", "--wait-for-production-html");
  if (mode === "full") {
    // Measured in Docker with bundled Chromium. Both walkthroughs used to run in host Chrome.
    live("mobile", "Mobile walkthrough", 907, "shadow-mobile.cjs", "{sha}");
    live("resize", "Desktop resize", 356, "desktop-resize.cjs");
    live("race", "Turbo live", 200, "turbo-live.browser.mjs");
    live("layouts", "Multiplayer layouts", 171, "multiplayer.browser.mjs", "--ci-group=layouts");
    live("interactions", "Multiplayer interactions", 110, "multiplayer.browser.mjs", "--ci-group=interactions");
    live("duel", "Final score duels", 101, "club-duel-final.browser.mjs");
    live("join", "Join notice", 29, "club-join-notice.browser.mjs");
  }
  tasks.push({ id: "startup", label: "Startup recovery", seconds: 2, timeout: 90,
    args: ["node", resolve("tools/startup.browser.mjs")] });
  return tasks.sort((a, b) => b.seconds - a.seconds);
}

export async function schedule(mode, jobs, run) {
  const core = corePlan(mode);
  const db = core.filter(t => ["guard", "backend", "cache-headers"].includes(t.id));
  const rest = core.filter(t => !db.includes(t));
  const web = browserTasks(mode);
  const preflight = { id: "webgl", label: "Playwright and WebGL", timeout: 60,
    args: ["node", "tools/ci-playwright-runtime.mjs"] };
  const results = [];
  async function check(task, blocked = false, browser = false) {
    const start = performance.now();
    let status = "blocked";
    if (!blocked) {
      try {
        status = await run(task, browser);
      } catch (error) {
        console.error(task.id, error.message);
        status = "error";
      }
    }
    const seconds = Math.round(performance.now() - start) / 1000;
    results.push({ id: task.id, label: task.label, status, seconds });
    console.log(status.padEnd(8), seconds.toFixed(2) + "s", task.label);
    return status === "passed";
  }
  await Promise.all([
    (async () => {
      const safe = await check(db[0]);
      for (const task of db.slice(1)) await check(task, !safe);
    })(),
    (async () => { for (const task of rest) await check(task); })(),
    (async () => {
      const ready = await check(preflight);
      await runPool(web, jobs, t => check(t, !ready, true));
    })(),
  ]);
  if (results.length !== core.length + web.length + 1) throw new Error("Incomplete local test results");
  return results;
}

async function main(mode, jobs) {
  if (!["quick", "full"].includes(mode) || !Number.isInteger(jobs) || jobs < 1 || jobs > 4) {
    throw new Error("Expected quick or full and 1–4 browser workers");
  }
  const build = JSON.parse(readFileSync("web/build-info.json", "utf8"));
  const start = performance.now();
  const results = await schedule(mode, jobs, async (task, browser) => {
    const cwd = browser ? "/results/" + task.id : process.cwd();
    if (browser) mkdirSync(cwd);
    const fd = openSync("/results/" + task.id + ".log", "w");
    try {
      const proc = spawn("timeout", ["--kill-after=10", String(task.timeout), ...task.args], {
        cwd, stdio: ["ignore", fd, fd],
        env: { ...process.env, PYTEST_XDIST_WORKERS: mode === "quick" ? "0" : "4",
          BROWSER_SUITE_CONCURRENCY: jobs > 2 ? "1" : "2", ...task.env },
      });
      const [code] = await once(proc, "exit");
      return code === 0 ? "passed" : code === 124 ? "timeout" : "failed";
    } finally {
      closeSync(fd);
    }
  });
  const seconds = Math.round(performance.now() - start) / 1000;
  const failed = results.filter(t => t.status !== "passed");
  writeFileSync("/results/summary.json", JSON.stringify({ build, mode, jobs, seconds, results }, null, 2) + "\n");
  console.log(mode, results.length - failed.length + "/" + results.length, "commands passed in", seconds + "s");
  if (failed.length) {
    console.error("Check logs for", failed.map(t => t.id).join(", "));
    process.exitCode = 1;
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  await main(process.argv[2], Number(process.argv[3]));
}
