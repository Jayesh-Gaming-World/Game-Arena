import { runScenarios } from "./browser-suite-pool.mjs";
import { BROWSER_SUITES } from "./ci-browser-suites.mjs";

// Rounded wall times of successful local Chromium commands at 8f9df9d9.
// Only ordering uses these hints. New or incomplete jobs use the catalog estimate.
const localSeconds = {
  "dialogs-smoke": 21, "lobby-startup": 27, dialogs: 148, "account-info": 31,
  "active-players": 47, "git-workflow": 174, "test-suites": 20, "agent-communication": 6,
  "agent-collaboration": 13, shop: 56, "fast-hoops": 93, "hoops-idle": 147,
  boosts: 234, "arena-boost": 102, "reload-ac": 16, "gamer-id": 27, "ac-economy": 95,
  "hyperpuck-idle": 39, "hyperpuck-comfort": 56, "hyper-puck-v2": 69,
  "strike-camera": 71, "turbo-idle": 81, garage: 180, "turbo-tracks": 144,
  "story-campaigns-desktop": 106, "story-campaigns-phone": 63, "story-campaigns-landscape": 12,
  "hardcore-layout": 73, "hardcore-desktop": 182, "hardcore-phone": 87,
  "hardcore-landscape": 82, "agent-skillset": 8,
};

export function browserPlan(mode) {
  if (mode !== "quick" && mode !== "full") throw new Error("Expected quick or full");
  const tasks = BROWSER_SUITES.flatMap(({ check, commands, minutes, seconds, storyView }) =>
    commands.map(([file, ...flags]) => {
      const script = file.replace(/^tools\/|\.browser\.mjs$/g, "");
      const suffix = flags.map(flag => flag.replace(/^--(shard=)?/, ""));
      const key = [script, ...suffix, storyView].filter(Boolean).join("-");
      return {
        id: "ui-" + key,
        label: commands.length === 1 ? check : check + " · " + script,
        args: [file, ...flags],
        env: storyView ? { STORY_VIEWS: storyView } : {},
        seconds: localSeconds[key] ?? Math.ceil(seconds / commands.length),
        timeout: minutes * 60,
      };
    })
  );
  if (new Set(tasks.map(task => task.id)).size !== tasks.length) throw new Error("Duplicate browser task ID");
  if (mode === "quick") {
    return ["ui-dialogs-smoke", "ui-lobby-startup"].map(id => {
      const task = tasks.find(candidate => candidate.id === id);
      if (!task) throw new Error("Missing quick browser task " + id);
      return task;
    });
  }
  return tasks.sort((a, b) => b.seconds - a.seconds);
}

// Settle each task separately so every failure stays visible and the queue drains.
export async function runPool(tasks, concurrency, run) {
  if (!Number.isSafeInteger(concurrency) || concurrency < 1) throw new RangeError("Expected positive integer concurrency");
  return runScenarios(tasks, async (task, index) => {
    try {
      return { status: "fulfilled", value: await run(task, index) };
    } catch (reason) {
      return { status: "rejected", reason };
    }
  }, concurrency);
}
