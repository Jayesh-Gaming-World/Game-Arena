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
      isApiError: (error) => !!error.status,
      apiRequest: (_, path, { body }) =>
        new Promise((resolve, reject) => {
          requests.push({ path, ...JSON.parse(body), resolve, reject });
        }),
    },
    "../hyperpuck/onlineStore": {
      startQueue() {},
      getOnlineSession: () => ({ phase: "idle" }),
      leaveMatch() {},
    },
  };
  runInNewContext(outputText, {
    exports, window, AbortController, require: (name) => dependencies[name],
    setTimeout(fn) { timers.add(fn); return fn; },
    clearTimeout(fn) { timers.delete(fn); },
  });
  return {
    requests, timers, exports,
    join(game = "pool_masters") {
      exports.join("", game, {}, undefined, "Guest");
      return exports.useQueues().find((q) => q.game === game);
    },
    tick() {
      assert.equal(timers.size, 1);
      const [poll] = timers;
      timers.delete(poll);
      poll();
    },
  };
}

test("accepting an invitation the opponent already accepted shows the start at once", async () => {
  const t = tab();
  const q = t.join();
  t.requests[0].resolve({ phase: "ready", ticket: "b", rivalAccepted: true });
  await flush();
  assert.equal(t.exports.starting(q), false);
  q.accept();
  assert.equal(q.joining, true);
  assert.equal(t.exports.starting(q), true, "notice shows before the reply");
  await flush();
  assert.equal(t.requests[1].action, "accept");
  t.requests[1].resolve({ phase: "countdown", ticket: "b", room: "room", seconds: 3 });
  await flush();
  assert.equal(t.exports.starting(q), true);
  q.phase = "live";
  assert.equal(t.exports.starting(q), false, "notice clears once live");
});

test("accepting first only asks the opponent and shows no start notice", async () => {
  const t = tab();
  const q = t.join();
  t.requests[0].resolve({ phase: "ready", ticket: "a", rivalAccepted: false });
  await flush();
  q.accept();
  assert.ok(!q.joining);
  await flush();
  t.requests[1].resolve({ phase: "accepted", ticket: "a", rivalAccepted: false });
  await flush();
  assert.equal(t.exports.starting(q), false);
  // The opponent accepts: the next poll brings the room.
  t.tick();
  t.requests[2].resolve({ phase: "countdown", ticket: "a", room: "room", seconds: 3 });
  await flush();
  assert.equal(t.exports.starting(q), true, "waiting player sees the opponent joined");
});

test("a lapsed invitation clears the optimistic start notice", async () => {
  const t = tab();
  const q = t.join();
  t.requests[0].resolve({ phase: "ready", ticket: "b", rivalAccepted: true });
  await flush();
  q.accept();
  assert.equal(q.joining, true);
  await flush();
  t.requests[1].resolve({ phase: "waiting", ticket: "b", rivalAccepted: false });
  await flush();
  assert.equal(q.joining, false);
  assert.equal(t.exports.starting(q), false);
});

test("cancelling while the match starts removes the notice with the queue", async () => {
  const t = tab();
  const q = t.join();
  t.requests[0].resolve({ phase: "ready", ticket: "b", rivalAccepted: true });
  await flush();
  q.accept();
  await flush();
  t.requests[1].resolve({ phase: "countdown", ticket: "b", room: "room", seconds: 3 });
  await flush();
  assert.equal(t.exports.starting(q), true);
  q.cancel();
  assert.equal(t.exports.useQueues().some(t.exports.starting), false);
});
