import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import test from "node:test";
import { setImmediate as flush } from "node:timers/promises";
import { runInNewContext } from "node:vm";

const ts = createRequire(new URL("../client/package.json", import.meta.url))("typescript");
const source = readFileSync(new URL("../client/src/club/duel.ts", import.meta.url), "utf8");
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
});

function tab() {
  const timers = new Set(), requests = [], exports = {};
  const window = new EventTarget();
  const dependencies = {
    react: { useSyncExternalStore: (_, snapshot) => snapshot() },
    "../api": {
      isApiError: error => !!error.status,
      apiRequest: (_, path, { body, keepalive }) => new Promise((resolve, reject) => {
        requests.push({ path, keepalive, ...JSON.parse(body), resolve, reject });
      }),
    },
  };
  runInNewContext(outputText, {
    exports, window, AbortController, require: name => dependencies[name],
    setTimeout(fn) { timers.add(fn); return fn; },
    clearTimeout(fn) { timers.delete(fn); },
  });
  return {
    requests, timers,
    page(type) { window.dispatchEvent(new Event(type)); },
    join(game = "bullseye", resumeTicket) {
      exports.join("", game, {}, undefined, "Guest", resumeTicket);
      return exports.useQueues().find(q => q.game === game);
    },
    tick() {
      assert.equal(timers.size, 1);
      const [poll] = timers;
      timers.delete(poll);
      poll();
    },
  };
}

for (const early of [true, false]) {
  test("cancel and rejoin waits for leave " + (early ? "during" : "after") + " the first join", async () => {
    const t = tab();
    const first = t.join();
    const acknowledge = async () => {
      t.requests[0].resolve({ phase: "waiting", ticket: "old" });
      await flush();
    };
    if (!early) await acknowledge();
    first.cancel();
    const next = t.join();
    if (early) await acknowledge();
    assert.deepEqual(t.requests.map(r => r.action), ["join", "leave"]);
    assert.equal(t.requests[1].ticket, "old");
    // A slow cancellation only holds up its own game.
    t.join("penalty");
    assert.equal(t.requests[2].path, "/api/club/penalty/queue");
    t.requests[1].resolve({ phase: "left" });
    await flush();
    assert.equal(t.requests[3].action, "join");
    t.requests[3].resolve({ phase: "waiting", ticket: "new" });
    await flush();
    assert.equal(next.ticket, "new");
    assert.equal(next.error, "");
  });
}

for (const detail of ["Already queued", "Already playing"]) {
  test("an expired tab backs off without evicting the tab that owns the seat (" + detail + ")", async () => {
    const t = tab();
    const q = t.join();
    t.requests[0].resolve({ phase: "waiting", ticket: "expired" });
    await flush();
    t.tick();
    t.requests[1].reject({ status: 404 });
    await flush();
    t.tick();
    assert.equal(t.requests[2].action, "join");
    t.requests[2].reject({ status: 409, detail });
    await flush();
    assert.match(q.error, /another tab/i);
    assert.match(q.error, /15s/);
    assert.match(q.error, detail === "Already queued" ? /queued/i : /match/i);
    // Another refusal keeps waiting; only joins are sent, so the owner keeps its seat.
    t.tick();
    t.requests[3].reject({ status: 409, detail });
    await flush();
    t.tick();
    assert.deepEqual(t.requests.slice(2).map(r => r.action), ["join", "join", "join"]);
    t.requests[4].resolve({ phase: "waiting", ticket: "new" });
    await flush();
    assert.equal(q.ticket, "new");
    assert.equal(q.error, "");
  });
}

test("cancelling during the 409 backoff stops the retry and leaves nothing", async () => {
  const t = tab();
  const q = t.join();
  t.requests[0].reject({ status: 409, detail: "Already queued" });
  await flush();
  assert.equal(t.timers.size, 1);
  q.cancel();
  assert.equal(t.timers.size, 0);
  assert.equal(t.requests.length, 1);
});

for (const phase of ["waiting", "ready", "accepted"]) {
  test("closing or reloading the page releases a " + phase + " seat with a keepalive leave", async () => {
    const t = tab();
    const q = t.join("pool_masters");
    t.requests[0].resolve({ phase, ticket: "seat" });
    await flush();
    t.page("pagehide");
    const leave = t.requests[1];
    assert.equal(leave.action, "leave");
    assert.equal(leave.ticket, "seat");
    assert.equal(leave.keepalive, true);
    leave.resolve({ phase: "left" });
    await flush();
    assert.equal(t.timers.size, 0);
    // Restored from the back-forward cache: search again with a fresh ticket.
    t.page("pageshow");
    assert.equal(t.requests[2].action, "join");
    t.requests[2].resolve({ phase: "waiting", ticket: "new" });
    await flush();
    assert.equal(q.ticket, "new");
  });
}

test("a poll answered after the page is hidden cannot revive the released seat", async () => {
  const t = tab();
  const q = t.join();
  t.requests[0].resolve({ phase: "waiting", ticket: "seat" });
  await flush();
  t.tick();
  t.page("pagehide");
  t.requests[1].resolve({ phase: "ready", ticket: "seat" });
  t.requests[2].resolve({ phase: "left" });
  await flush();
  assert.equal(q.ticket, "");
  assert.equal(t.timers.size, 0);
});

for (const phase of ["countdown", "live", "end"]) {
  test("reloading during a match never leaves it (" + phase + ")", async () => {
    const t = tab();
    t.join();
    t.requests[0].resolve({ phase, ticket: "seat", room: "room", seat: 0, seconds: 1 });
    await flush();
    t.page("pagehide");
    assert.deepEqual(t.requests.map(r => r.action), ["join"]);
  });
}

test("reloading again before a resumed match answers never leaves it", async () => {
  const t = tab();
  t.join("pool_masters", "live-seat");
  t.page("pagehide");
  assert.deepEqual(t.requests.map(r => r.action), ["poll"]);
});

test("a cancelled queue stops listening for page hide", async () => {
  const t = tab();
  const q = t.join();
  t.requests[0].resolve({ phase: "waiting", ticket: "seat" });
  await flush();
  q.cancel();
  t.page("pagehide");
  assert.deepEqual(t.requests.map(r => r.action), ["join", "leave"]);
  assert.equal(t.requests[1].keepalive, true);
});

test("a failed leave retries once with its old ticket before the next join", async () => {
  const t = tab();
  const first = t.join();
  t.requests[0].resolve({ phase: "waiting", ticket: "old" });
  await flush();
  first.cancel();
  const next = t.join();
  t.requests[1].reject(new Error("network interrupted"));
  await flush();
  assert.deepEqual(t.requests.map(r => r.action), ["join", "leave", "leave"]);
  assert.equal(t.requests[2].ticket, "old");
  // If the first leave succeeded but the reply was lost, the retry can return 404.
  t.requests[2].reject({ status: 404 });
  await flush();
  assert.deepEqual(t.requests.map(r => r.action), ["join", "leave", "leave", "join"]);
  t.requests[3].resolve({ phase: "waiting", ticket: "new" });
  await flush();
  assert.equal(next.ticket, "new");
});

test("cancelling a queued retry never joins after the old leave fails twice", async () => {
  const t = tab();
  t.join().cancel();
  const next = t.join();
  t.requests[0].resolve({ phase: "waiting", ticket: "old" });
  await flush();
  t.requests[1].reject({ status: 503 });
  await flush();
  next.cancel();
  t.requests[2].reject({ status: 503 });
  await flush();
  assert.deepEqual(t.requests.map(r => r.action), ["join", "leave", "leave"]);
  assert.equal(t.timers.size, 0);
});
