import assert from "node:assert/strict";
import test from "node:test";
import { BROWSER_SUITES } from "./ci-browser-suites.mjs";
import { browserPlan, runPool } from "./local-test-plan.mjs";

test("full local browser plan schedules each catalog command, shard and viewport once", () => {
  const tasks = browserPlan("full");
  const catalog = BROWSER_SUITES.flatMap(job => job.commands.map(args =>
    JSON.stringify([args, job.storyView ? { STORY_VIEWS: job.storyView } : {}, job.minutes * 60])));
  assert.deepEqual(tasks.map(t => JSON.stringify([t.args, t.env, t.timeout])).sort(), catalog.sort());
  assert.equal(new Set(tasks.map(t => t.id)).size, tasks.length);
  assert.ok(tasks.every(t => /^ui-[a-z0-9-]+$/.test(t.id) && t.seconds > 0));
  assert.ok(tasks.every((t, i) => !i || tasks[i - 1].seconds >= t.seconds));
  assert.deepEqual(tasks, browserPlan("full"));
});

test("quick runs lobby smoke and startup only and cannot mutate full coverage", () => {
  const quick = browserPlan("quick");
  assert.deepEqual(quick.map(t => t.args), [
    ["tools/dialogs.browser.mjs", "--smoke"],
    ["tools/lobby-startup.browser.mjs"],
  ]);
  quick[0].args.pop();
  assert.ok(browserPlan("full").some(t => t.args.includes("--smoke")));
  assert.throws(() => browserPlan("quik"), /quick or full/);
});

test("bounded pool keeps input order and reports both sync and async failures", async () => {
  const starts = [];
  const first = Promise.withResolvers();
  const second = Promise.withResolvers();
  const failure = Error("failed");
  const results = runPool([first, second, null, 4], 2, (task, i) => {
    starts.push(i);
    if (!task) throw failure;
    return task.promise ?? task;
  });
  assert.deepEqual(starts, [0, 1]);
  second.reject(failure);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(starts, [0, 1, 2, 3]);
  first.resolve(1);
  assert.deepEqual(await results, [
    { status: "fulfilled", value: 1 },
    { status: "rejected", reason: failure },
    { status: "rejected", reason: failure },
    { status: "fulfilled", value: 4 },
  ]);
  assert.deepEqual(await runPool([], 1, assert.fail), []);
  for (const n of [0, -1, 0.5, NaN]) await assert.rejects(runPool([1], n, assert.fail), RangeError);
});
