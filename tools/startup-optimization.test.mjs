import assert from "node:assert/strict";
import test from "node:test";
import { afterPaint, createStartupRequestCache, markStartup } from "../client/src/startupTiming.ts";

function fakeClock() {
  let id = 0;
  const frames = new Map();
  const timers = new Map();
  const drain = work => {
    const pending = [...work.values()];
    work.clear();
    for (const callback of pending) callback();
  };
  return {
    requestAnimationFrame(callback) { frames.set(++id, callback); return id; },
    cancelAnimationFrame(key) { frames.delete(key); },
    setTimeout(callback) { timers.set(++id, callback); return id; },
    clearTimeout(key) { timers.delete(key); },
    frame: () => drain(frames),
    timeout: () => drain(timers),
  };
}

test("startup background work starts only after two paint opportunities", () => {
  const clock = fakeClock();
  let calls = 0;
  afterPaint(() => calls++, 300, clock);
  assert.equal(calls, 0);
  clock.frame();
  assert.equal(calls, 0);
  clock.frame();
  assert.equal(calls, 1);
  clock.timeout();
  assert.equal(calls, 1, "fallback cannot duplicate work");
});

test("background work eventually runs in a throttled tab; paint metric never uses timer", () => {
  const clock = fakeClock();
  let work = 0;
  let paints = 0;
  afterPaint(() => work++, 300, clock);
  afterPaint(() => paints++, null, clock);
  clock.timeout();
  assert.equal(work, 1);
  assert.equal(paints, 0, "a timer is not evidence of a paint");
  clock.frame();
  clock.frame();
  assert.equal(work, 1);
  assert.equal(paints, 1);
});

test("cleanup cancels scheduled work before either phase or fallback", () => {
  for (const firstFrame of [false, true]) {
    const clock = fakeClock();
    const cancel = afterPaint(() => assert.fail("cancelled startup work ran"), 300, clock);
    if (firstFrame) clock.frame();
    cancel();
    clock.frame();
    clock.frame();
    clock.timeout();
  }
});

test("provider metadata is lazy, deduplicated, keyed by API, and retried after rejection", async () => {
  const cache = createStartupRequestCache();
  let requests = 0;
  assert.equal(requests, 0);
  const get = (base, result) => cache.get(base, async () => {
    requests++;
    if (result instanceof Error) throw result;
    return result;
  });
  const warm = get("A", "config-A");
  const click = get("A", "must not replace config");
  assert.equal(click, warm);
  assert.equal(await click, "config-A");
  assert.equal(await get("A", "ignored"), "config-A");
  assert.equal(requests, 1);
  assert.equal(await get("B", "config-B"), "config-B");
  assert.equal(requests, 2);
  await assert.rejects(get("C", Error("offline")), /offline/);
  assert.equal(await get("C", "config-C"), "config-C");
  assert.equal(requests, 4);
});

test("a stale failing request cannot invalidate a newer API base cache", async () => {
  const cache = createStartupRequestCache();
  let fail;
  const earlier = cache.get("A", () => new Promise((_, reject) => { fail = reject; }));
  const later = cache.get("B", async () => "B");
  await later;
  fail(Error("A failed"));
  await assert.rejects(earlier);
  assert.equal(cache.get("B", async () => assert.fail("stale failure cleared B")), later);
});

test("startup timing marks are once per navigation; settled and ready remain distinct", () => {
  const marks = [];
  const timing = {
    getEntriesByName: (name, type) => type === "mark" ? marks.filter(mark => mark === name) : [],
    mark: name => marks.push(name),
  };
  markStartup("catalog-request", timing);
  markStartup("catalog-settled", timing); // First failure.
  markStartup("catalog-request", timing);
  markStartup("catalog-settled", timing);
  markStartup("catalog-ready", timing); // Successful retry.
  markStartup("catalog-ready", timing);
  assert.deepEqual(marks, [
    "arena:startup:catalog-request", "arena:startup:catalog-settled", "arena:startup:catalog-ready",
  ]);
  markStartup("wallet-settled", { getEntriesByName() { throw Error("unsupported"); } });
});

test("late presence stays with the outgoing document across a warm reload", async () => {
  const { tagStartupHeartbeats } = await import("./startup-document.mjs");
  const storage = new Map();
  const document = () => {
    const tab = {
      sessionStorage: { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) },
      location: new URL("https://arena.test/"),
      fetch: (_input, init) => init,
    };
    tagStartupHeartbeats(tab);
    return tab;
  };
  const cold = document(), warm = document();
  const options = { method: "POST", keepalive: true, headers: { "Content-Type": "application/json" } };
  const beat = "/api/presence/heartbeat";
  assert.equal(cold.fetch(beat, options).headers.get("X-Startup-Document"), "1");
  const current = warm.fetch(beat, options);
  assert.equal(current.headers.get("X-Startup-Document"), "2");
  assert.equal(current.headers.get("Content-Type"), "application/json");
  assert.equal(current.keepalive, true);
  assert.equal(warm.fetch("/api/games/status", options), options);
});
