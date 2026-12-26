import assert from "node:assert/strict";
import test from "node:test";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

const ts = createRequire(new URL("../client/package.json", import.meta.url))("typescript");
const source = readFileSync(new URL("../client/src/club/live.ts", import.meta.url), "utf8");
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
});

function connect(...replies) {
  const sockets = [], posts = [], errors = [], frames = [], timers = new Set();
  let now = 100;
  class WebSocket {
    readyState = 1;
    constructor() { sockets.push(this); }
    send(body) { this.last = JSON.parse(body); }
    close() { this.readyState = 3; }
  }
  const api = {
    isApiError: error => !!error.status,
    async apiRequest(base, path, { body }) {
      posts.push({ path, body: JSON.parse(body) });
      const reply = replies.shift();
      if (reply instanceof Error) throw reply;
      return reply;
    },
  };
  const exports = {};
  runInNewContext(outputText, {
    exports, WebSocket, AbortController, require: () => api,
    Date: { now: () => now }, performance: { now: () => now },
    setTimeout(fn) { timers.add(fn); return fn; },
    clearTimeout(fn) { timers.delete(fn); },
  });
  const table = {
    match: { kind: "pool" },
    pending: { action: "shoot", seq: 12, epoch: 3 },
    receive({ ack }) { if (ack >= this.pending?.seq) this.pending = undefined; },
  };
  const link = exports.connectTable("https://example.test", {}, "room", "ticket", table,
    f => frames.push(f.phase), fatal => errors.push(fatal));
  const socket = sockets[0];
  socket.onopen();
  async function tick(ms) {
    now += ms;
    assert.equal(timers.size, 1);
    const [send] = timers;
    timers.delete(send);
    send();
    await new Promise(resolve => setImmediate(resolve));
  }
  return { socket, sockets, posts, errors, timers, frames, link, tick };
}

test("a lost shot is retried with the same sequence and HTTP stays active after 15 seconds", async () => {
  const t = connect(new Error("timeout"), { phase: "live", ack: 12, table: { phase: "flight" } }, { phase: "end" });
  assert.equal(t.socket.last.seq, 12);
  t.socket.onerror();
  assert.equal(t.socket.readyState, 3);
  await t.tick(0);
  await t.tick(450);
  assert.deepEqual(t.errors, [false]);
  for (const post of t.posts) {
    assert.equal(post.path, "/api/club/live");
    assert.deepEqual(post.body, t.socket.last);
  }
  await t.tick(16000);
  assert.equal(t.sockets.length, 1);
  assert.deepEqual(t.posts[2].body, { room: "room", ticket: "ticket" });
  assert.deepEqual(t.frames, ["live", "end"]);
  assert.equal(t.timers.size, 0);
});

test("end, rejected socket and forbidden HTTP all stop the transport", async () => {
  for (const mode of ["end", "rejected", "forbidden"]) {
    const t = connect(Object.assign(new Error("forbidden"), { status: 403 }));
    if (mode === "end") t.socket.onmessage({ data: '{"phase":"end"}' });
    if (mode === "rejected") t.socket.onclose({ code: 4404 });
    if (mode === "forbidden") {
      t.socket.onerror();
      await t.tick(0);
    }
    t.link.send();
    t.socket.onerror();
    assert.deepEqual(t.errors, mode === "end" ? [] : [true]);
    assert.deepEqual(t.frames, mode === "end" ? ["end"] : []);
    assert.equal(t.socket.readyState, 3);
    assert.equal(t.timers.size, 0);
    assert.equal(t.posts.length, Number(mode === "forbidden"));
  }
});
