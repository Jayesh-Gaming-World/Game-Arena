// Feedback #254: unit tests for the bounded browser scenario runner.
import assert from "node:assert/strict";
import test from "node:test";
import { browserConcurrency, runScenarios, DEFAULT_BROWSER_CONCURRENCY, MAX_BROWSER_CONCURRENCY } from "./browser-suite-pool.mjs";

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

test("concurrency defaults to 2 and honours BROWSER_SUITE_CONCURRENCY", () => {
  assert.equal(DEFAULT_BROWSER_CONCURRENCY, 2);
  assert.equal(browserConcurrency({}), 2);
  assert.equal(browserConcurrency({ BROWSER_SUITE_CONCURRENCY: "" }), 2);
  assert.equal(browserConcurrency({ BROWSER_SUITE_CONCURRENCY: "1" }), 1);
  assert.equal(browserConcurrency({ BROWSER_SUITE_CONCURRENCY: "3" }), 3);
  assert.equal(browserConcurrency({ BROWSER_SUITE_CONCURRENCY: "16" }), MAX_BROWSER_CONCURRENCY);
  assert.equal(browserConcurrency({ BROWSER_SUITE_CONCURRENCY: "0" }), 2);
  assert.equal(browserConcurrency({ BROWSER_SUITE_CONCURRENCY: "-2" }), 2);
  assert.equal(browserConcurrency({ BROWSER_SUITE_CONCURRENCY: "two" }), 2);
  assert.equal(browserConcurrency({ BROWSER_SUITE_CONCURRENCY: "1.5" }), 2);
});

test("never runs more scenarios at once than the concurrency limit", async () => {
  let active = 0, peak = 0;
  const items = Array.from({ length: 9 }, (_, i) => i);
  const results = await runScenarios(items, async item => {
    active++;
    peak = Math.max(peak, active);
    await sleep(5 + (item % 3) * 5);
    active--;
    return item * 2;
  }, 3);
  assert.equal(peak, 3);
  assert.deepEqual(results, items.map(i => i * 2), "results keep input order");
});

test("concurrency 1 keeps the original sequential order", async () => {
  const order = [];
  await runScenarios(["a", "b", "c"], async item => {
    order.push(item);
    await sleep(item === "a" ? 10 : 1);
    order.push(item + "-done");
  }, 1);
  assert.deepEqual(order, ["a", "a-done", "b", "b-done", "c", "c-done"]);
});

test("runs every scenario even after a failure, then rethrows the first failure", async () => {
  const ran = [];
  await assert.rejects(
    runScenarios([0, 1, 2, 3, 4], async item => {
      await sleep(item === 1 ? 1 : 8);
      ran.push(item);
      if (item === 1) throw new Error("scenario 1 failed");
      if (item === 3) throw new Error("scenario 3 failed");
    }, 2),
    /scenario 1 failed/,
  );
  assert.deepEqual(ran.sort(), [0, 1, 2, 3, 4], "later scenarios still ran");
});

test("runs scenarios concurrently", async () => {
  const start = Date.now();
  await runScenarios([1, 2, 3, 4], () => sleep(60), 2);
  const elapsed = Date.now() - start;
  assert(elapsed < 220, "two workers should finish four 60ms scenarios in about two rounds, took " + elapsed + "ms");
});

test("handles an empty scenario list", async () => {
  assert.deepEqual(await runScenarios([], async () => 1, 2), []);
});
