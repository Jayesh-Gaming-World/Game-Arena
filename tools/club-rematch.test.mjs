// Shared-table rematch: after the table ends the queue is polled again, votes
// are sent once, and a mutual rematch opens a fresh table for the same ticket.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import test from "node:test";
import { setImmediate as flush } from "node:timers/promises";
import { runInNewContext } from "node:vm";

const ts = createRequire(new URL("../client/package.json", import.meta.url))("typescript");
const source = readFileSync(new URL("../client/src/club/duel.ts", import.meta.url), "utf8");
const compiled = ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText;
// Route the lazy table imports through the sandbox's require.
const outputText = compiled.replace(/\bimport\(/g, "__import(");

function tab() {
  const timers = new Set(), requests = [], tables = [], exports = {};
  const window = new EventTarget();
  let created = 0;
  class Match {
    constructor(kind) { this.kind = kind; this.you = 0; this.them = 0; this.id = ++created; }
  }
  class SharedTable {
    constructor(match) { this.match = match; }
  }
  const modules = {
    "./match": { Match },
    "./table": { SharedTable },
    "./live": {
      connectTable: (base, headers, room, ticket, table, onFrame, onError) => {
        const link = { room, ticket, table, onFrame, onError, stopped: false, stop() { this.stopped = true; } };
        tables.push(link);
        return link;
      },
    },
  };
  const dependencies = {
    react: { useSyncExternalStore: (_, snapshot) => snapshot() },
    "../api": {
      isApiError: error => !!error.status,
      apiRequest: (_, path, { body, keepalive }) => new Promise((resolve, reject) => {
        requests.push({ path, keepalive, ...JSON.parse(body), resolve, reject });
      }),
    },
    "../hyperpuck/onlineStore": { startQueue() {}, getOnlineSession: () => ({ phase: "idle" }), leaveMatch() {} },
  };
  runInNewContext(outputText, {
    exports, window, AbortController, sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    require: name => dependencies[name] ?? modules[name],
    __import: async name => modules[name],
    setTimeout(fn) { timers.add(fn); return fn; },
    clearTimeout(fn) { timers.delete(fn); },
  });
  return {
    requests, timers, tables,
    queue(game) { return exports.useQueues().find(q => q.game === game); },
    join(game) {
      exports.join("", game, {}, new Match(game === "pool_masters" ? "pool" : "spin"));
      return exports.useQueues().find(q => q.game === game);
    },
    tick() {
      const [poll] = timers;
      assert.ok(poll, "a poll is scheduled");
      timers.delete(poll);
      poll();
    },
    async reply(body) {
      const request = requests.shift();
      assert.ok(request, "a request is pending");
      request.resolve(body);
      await flush(); await flush(); await flush();
      return request;
    },
  };
}

async function finishedTable(game = "pool_masters", reason = "") {
  const t = tab();
  const q = t.join(game);
  await t.reply({ phase: "countdown", ticket: "seat", room: "a".repeat(24), seconds: 3 });
  assert.equal(t.tables.length, 1);
  t.tables[0].onFrame({ phase: "live", countdown: 0, reason: "" });
  t.tables[0].onFrame({ phase: "end", countdown: 0, reason });
  assert.equal(t.tables[0].room, "a".repeat(24));
  return { t, q: t.queue(game) };
}

test("a finished shared table keeps polling the queue for rematch votes", async () => {
  const { t, q } = await finishedTable();
  assert.equal(q.phase, "end");
  assert.equal(q.rematch, "idle");
  t.tick();
  const poll = await t.reply({ phase: "end", ticket: "seat", room: "a".repeat(24), rematch: "offered", gone: false });
  assert.equal(poll.action, "poll");
  assert.equal(q.rematch, "offered");
  assert.equal(t.timers.size, 1, "polling continues while the rematch is open");
});

test("requesting a rematch sends one vote and shows the waiting state", async () => {
  const { t, q } = await finishedTable("spin_clash");
  q.requestRematch();
  assert.equal(q.rematch, "waiting");
  t.tick();
  const vote = await t.reply({ phase: "end", ticket: "seat", room: "a".repeat(24), rematch: "waiting", gone: false });
  assert.equal(vote.action, "rematch");
  assert.equal(vote.ticket, "seat");
  t.tick();
  const next = await t.reply({ phase: "end", ticket: "seat", room: "a".repeat(24), rematch: "waiting", gone: false });
  assert.equal(next.action, "poll");
});

test("both players asking opens a fresh table with the same ticket", async () => {
  const { t, q } = await finishedTable();
  const before = q.round.id;
  q.requestRematch();
  t.tick();
  await t.reply({ phase: "countdown", ticket: "seat", room: "b".repeat(24), seconds: 3, rematch: "" });
  assert.equal(t.tables.length, 2);
  assert.equal(t.tables[1].room, "b".repeat(24));
  assert.equal(t.tables[1].ticket, "seat");
  assert.notEqual(q.round.id, before, "a new round replaces the finished one");
  assert.equal(q.table, t.tables[1].table);
  assert.equal(q.rematch, "");
  t.tables[1].onFrame({ phase: "countdown", countdown: 2, reason: "" });
  assert.equal(q.phase, "countdown");
});

test("a rival leaving or declining ends the wait without retry loops", async () => {
  for (const status of ["unavailable", "declined"]) {
    const { t, q } = await finishedTable();
    q.requestRematch();
    t.tick();
    await t.reply({ phase: "end", ticket: "seat", room: "a".repeat(24), rematch: status, gone: status === "unavailable" });
    assert.equal(q.rematch, status);
    assert.equal(t.timers.size, 0);
    assert.equal(q.phase, "end");
  }
});

test("declining an offer sends decline once", async () => {
  const { t, q } = await finishedTable();
  t.tick();
  await t.reply({ phase: "end", ticket: "seat", room: "a".repeat(24), rematch: "offered", gone: false });
  q.declineRematch();
  t.tick();
  const vote = await t.reply({ phase: "end", ticket: "seat", room: "a".repeat(24), rematch: "declined", gone: false });
  assert.equal(vote.action, "decline");
  assert.equal(q.rematch, "declined");
});

test("leaving the end screen releases the seat so the rival is told", async () => {
  const { t, q } = await finishedTable();
  t.tick();
  await t.reply({ phase: "end", ticket: "seat", room: "a".repeat(24), rematch: "idle", gone: false });
  q.cancel();
  assert.equal(t.requests.length, 1);
  assert.equal(t.requests[0].action, "leave");
  assert.equal(t.requests[0].ticket, "seat");
  assert.equal(t.queue("pool_masters"), undefined);
});

test("a forfeited table does not start rematch polling", async () => {
  const { t, q } = await finishedTable("pool_masters", "forfeit");
  assert.equal(q.rematch, "unavailable");
  assert.equal(t.timers.size, 0);
});
