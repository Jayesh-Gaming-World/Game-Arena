import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { basename } from "node:path";
import test from "node:test";
import { browserTasks, schedule } from "./local-tests.mjs";
import { browserPlan } from "./local-test-plan.mjs";
import { corePlan } from "./local-test-core.mjs";

test("full includes every extra live test with a separate server and both multiplayer groups", () => {
  const full = browserTasks("full");
  // The two standalone Chromium walkthroughs must start early enough to overlap other suites.
  assert.deepEqual(full.slice(0, 2).map(t => t.id), ["mobile", "resize"]);
  const live = full.filter(t => t.args[0] === "python3");
  assert.deepEqual(live.map(t => basename(t.args[3])).sort(), [
    "club-duel-final.browser.mjs", "club-join-notice.browser.mjs", "desktop-resize.cjs",
    "lobby-smoke.mjs", "multiplayer.browser.mjs", "multiplayer.browser.mjs", "shadow-mobile.cjs", "turbo-live.browser.mjs",
  ]);
  assert.equal(new Set(live.map(t => t.args[2])).size, live.length);
  assert.ok(live.every(t => t.args[4] === "{site}" && Number(t.args[2]) > 8000));
  assert.deepEqual(live.flatMap(t => t.args.filter(v => v.startsWith("--ci-group="))).sort(),
    ["--ci-group=interactions", "--ci-group=layouts"]);
  assert.deepEqual(browserTasks("quick").map(t => t.id).sort(),
    ["lobby", "startup", ...browserPlan("quick").map(t => t.id)].sort());
});

test("failed prerequisites block dependent tasks and all independent checks continue", async () => {
  const ran = new Set();
  const results = await schedule("full", 2, async t => {
    ran.add(t.id);
    return ["guard","webgl"].includes(t.id) ? "failed" : "passed";
  });
  assert.ok(!ran.has("backend") && !ran.has("cache-headers") && !ran.has("lobby"));
  assert.ok(ran.has("node") && ran.has("typescript"));
  assert.equal(results.filter(r => r.status === "blocked").length, browserTasks("full").length + 2);
  assert.equal(results.filter(r => r.status === "failed").length, 2);
});

test("worker failures do not hide other failures or skip remaining commands", async () => {
  const seen = new Set();
  const results = await schedule("full", 3, async t => {
    assert.ok(!seen.has(t.id));
    seen.add(t.id);
    if (t.id === "cache-headers") assert.ok(seen.has("backend"));
    if (t.id === "lobby") throw new Error("launch failure");
    if (t.id === "backend") return "failed";
    return t.id === "join" ? "timeout" : "passed";
  });
  assert.equal(seen.size, corePlan("full").length + browserTasks("full").length + 1);
  assert.deepEqual(results.filter(t => t.status !== "passed").map(t => t.status).sort(), ["error","failed","timeout"]);
});

test("the Docker wrapper rejects invalid options before building or creating resources", async () => {
  const { spawnSync } = await import("node:child_process");
  for (const args of [["unknown"], ["quick", "0"], ["full", "5"], ["quick","1","extra"]]) {
    const result = spawnSync("bash", ["tools/test-local.sh", ...args], {encoding:"utf8"});
    assert.equal(result.status, 2);
    assert.match(result.stderr, /Usage:/);
  }
  const script = readFileSync("tools/test-local.sh","utf8");
  assert.match(script,/--network none/);
  assert.match(script,/--network "container:\$db"/);
  assert.doesNotMatch(script,/--publish|--network host|docker\.sock/);
});
