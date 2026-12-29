import assert from "node:assert/strict";
import test from "node:test";
import { startChallengeProgressSession } from "../client/src/gameFeatures/challengeProgressSession.ts";

function fixture(request, isCurrentOwner) {
  let send;
  let flushes = 0;
  let stopped = 0;
  const applied = [];
  const events = [];
  const notices = [];
  const queue = { enqueue: report => send(report), flush: async () => { flushes += 1; }, stop: () => { stopped += 1; } };
  const session = startChallengeProgressSession({
    owner: "account:old",
    headers: { Authorization: "Bearer test" },
    apply: { bowling: wallet => applied.push(wallet) },
    request,
    isCurrentOwner,
    createQueue: (sender, notify) => { send = sender; notify("pending"); return queue; },
    notify: note => notices.push(note),
    online: {
      addEventListener: (type, callback) => events.push(["add", type, callback]),
      removeEventListener: (type, callback) => events.push(["remove", type, callback]),
    },
  });
  return { session, queue, applied, events, notices, stats: () => ({ flushes, stopped }) };
}

test("challenge session preserves owner scope, payload and wallet application", async () => {
  const wallet = { balance: 99 };
  const calls = [];
  const f = fixture(async (path, init) => { calls.push([path, init]); return wallet; });
  try {
    assert.equal(f.session.queue, f.queue);
    assert.deepEqual(f.stats(), { flushes: 1, stopped: 0 });
    assert.deepEqual(f.notices, ["pending"]);
    await f.queue.enqueue({ game: "bowling", data: { event_id: "a", pins: 8, expected_scope: "untrusted" } });
    assert.equal(calls[0][0], "/api/wallet/bowling");
    assert.deepEqual(JSON.parse(calls[0][1].body), { event_id: "a", pins: 8, expected_scope: "account:old" });
    assert.deepEqual(calls[0][1].headers, { "Content-Type": "application/json", Authorization: "Bearer test" });
    assert.equal(calls[0][1].method, "POST");
    assert.equal(calls[0][1].signal.aborted, false);
    assert.deepEqual(f.applied, [wallet]);
    assert.deepEqual(f.events[0], ["add", "online", f.queue.flush]);
  } finally { f.session.stop(); }
  assert.deepEqual(f.events[1], ["remove", "online", f.queue.flush]);
  assert.deepEqual(f.stats(), { flushes: 1, stopped: 1 });
});

test("challenge session ignores an old identity response after cleanup", async () => {
  let resolve;
  const f = fixture(() => new Promise(r => { resolve = r; }));
  const pending = f.queue.enqueue({ game: "bowling", data: { event_id: "b" } });
  f.session.stop();
  f.session.stop();
  resolve({ balance: 999 });
  await pending;
  assert.deepEqual(f.applied, []);
  assert.equal(f.stats().stopped, 1);
  assert.equal(f.events.length, 2);
});

test("challenge session propagates a failed delivery so retained events retry", async () => {
  const f = fixture(async () => { throw Error("offline"); });
  try {
    await assert.rejects(f.queue.enqueue({ game: "bowling", data: { event_id: "c" } }), /offline/);
    assert.deepEqual(f.applied, []);
  } finally { f.session.stop(); }
});

test("challenge session protects the old owner before React runs cleanup", async () => {
  let current = true;
  let resolve;
  let sends = 0;
  const f = fixture(() => {
    sends += 1;
    return new Promise(done => { resolve = done; });
  }, () => current);
  try {
    const report = { game: "bowling", data: { event_id: "owner-change" } };
    const pending = f.queue.enqueue(report);
    current = false;
    await assert.rejects(f.queue.enqueue(report), /owner changed/);
    assert.equal(sends, 1);
    resolve({ balance: 99 });
    await pending;
    assert.deepEqual(f.applied, []);
  } finally { f.session.stop(); }
});
