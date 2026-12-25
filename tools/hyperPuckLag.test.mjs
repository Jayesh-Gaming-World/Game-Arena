import { test } from "node:test";
import assert from "node:assert/strict";
import { Interpolator, OnlineLink, PuckPredictor, inputChanged } from "../client/src/hyperpuck/online.ts";

const snap = (tick, x, extra = {}) => ({
  type: "state", match_id: "m", seat: 1, tick, phase: "play", timer: 0,
  puck: { x, z: 0, vx: 0, vz: 0 },
  mallets: [{ x: 0, z: 2, vx: 0, vz: 0 }, { x: 0, z: -2, vx: 0, vz: 0 }],
  goals: [0, 0], you: "A", opponent: "B", opponent_connected: true, winner: null, reason: null, events: [], event_seq: 0,
  ...extra,
});

test("interpolation follows server ticks, so late packets do not bunch the motion", () => {
  const interp = new Interpolator();
  // Six ticks apart is 100 ms of server time. The second packet arrives 40 ms late.
  interp.push(snap(0, 0), 1000);
  interp.push(snap(6, 1), 1140);
  interp.push(snap(12, 2), 1200);
  // Render at server time 50 ms (halfway between tick 0 and tick 6) despite the late arrival.
  const delay = interp.delayMs();
  const offset = 1000; // first arrival maps server 0 to local 1000
  const mid = interp.view(offset + 50 + interp.delayMs());
  assert.ok(mid.puck.x > 0.35 && mid.puck.x < 0.65, "mid " + mid.puck.x + " delay " + delay);
});

test("render delay adapts below the old fixed 90 ms when arrivals are steady", () => {
  const interp = new Interpolator();
  for (let i = 0; i <= 30; i += 1) interp.push(snap(i * 2, i * 0.01), 1000 + i * (1000 / 30));
  for (let t = 0; t < 240; t += 1) interp.view(2000 + t * 16);
  assert.ok(interp.delayMs() < 70, "delay " + interp.delayMs());
  assert.ok(interp.delayMs() >= 34, "delay " + interp.delayMs());
});

test("local mallet hit predicts puck motion immediately", () => {
  const predictor = new PuckPredictor();
  const state = snap(10, 0);
  const view = { x: 0, z: 1.6, vx: 0, vz: 0 };
  // Mallet approaches from +z toward the puck.
  predictor.update(view, state, { x: 0, z: 2.6 }, 1, 1 / 60, 1000);
  const struck = predictor.update(view, state, { x: 0, z: 2.1 }, 1, 1 / 60, 1016);
  assert.equal(predictor.predicting(), true);
  assert.ok(struck.vz < -1, "puck should move away toward -z, vz=" + struck.vz);
  const later = predictor.update(view, state, { x: 0, z: 2.1 }, 1, 1 / 60, 1033);
  assert.ok(later.z < struck.z, "predicted puck keeps moving before the server answers");
});

test("no prediction when the mallet does not touch the puck", () => {
  const predictor = new PuckPredictor();
  const state = snap(10, 0);
  const view = { x: 0, z: 0, vx: 0, vz: 0 };
  predictor.update(view, state, { x: 0, z: 3 }, 1, 1 / 60, 1000);
  const out = predictor.update(view, state, { x: 0.2, z: 3 }, 1, 1 / 60, 1016);
  assert.equal(predictor.predicting(), false);
  assert.equal(out.z, 0);
});

test("mallet input is only resent when it meaningfully changes", () => {
  const a = { target: { x: 0, z: 2 }, keys: { x: 0, z: 0 } };
  assert.equal(inputChanged(null, a), true);
  assert.equal(inputChanged(a, { target: { x: 0.001, z: 2 }, keys: { x: 0, z: 0 } }), false);
  assert.equal(inputChanged(a, { target: { x: 0.2, z: 2 }, keys: { x: 0, z: 0 } }), true);
  assert.equal(inputChanged(a, { target: { x: 0, z: 2 }, keys: { x: 1, z: 0 } }), true);
});

class FakeSocket {
  static instances = [];
  constructor(url) {
    this.url = url;
    this.readyState = 0;
    this.sent = [];
    FakeSocket.instances.push(this);
    setTimeout(() => {
      if (this.readyState === 3) return;
      this.readyState = 1;
      this.onopen?.();
    }, 1);
  }
  send(data) { this.sent.push(JSON.parse(data)); }
  close() {
    if (this.readyState === 3) return;
    this.readyState = 3;
    setTimeout(() => this.onclose?.(), 0);
  }
  drop() { this.close(); }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test("a dropped websocket reconnects instead of staying on HTTP polling", async () => {
  const realWs = globalThis.WebSocket;
  const realFetch = globalThis.fetch;
  globalThis.WebSocket = FakeSocket;
  let polls = 0;
  globalThis.fetch = async () => { polls += 1; return { ok: true, status: 200, json: async () => ({ status: "queued", position: 1, waiting: 1 }) }; };
  FakeSocket.instances = [];
  const link = new OnlineLink("http://example.test", "player-1", "A", () => {});
  try {
    assert.equal(await link.join(), "websocket");
    assert.equal(FakeSocket.instances.length, 1);
    FakeSocket.instances[0].drop();
    await sleep(700);
    assert.equal(FakeSocket.instances.length, 2, "should open a new websocket");
    assert.equal(link.transport, "websocket");
    assert.ok(FakeSocket.instances[1].sent.some((m) => m.type === "queue" && m.player_id === "player-1"));
  } finally {
    link.close();
    globalThis.WebSocket = realWs;
    globalThis.fetch = realFetch;
  }
});

test("HTTP polling stops for good after a 403", async () => {
  const realWs = globalThis.WebSocket;
  const realFetch = globalThis.fetch;
  globalThis.WebSocket = undefined;
  let calls = 0;
  globalThis.fetch = async (url) => {
    calls += 1;
    if (String(url).endsWith("/queue")) return { ok: true, status: 200, json: async () => ({ status: "matched", match_id: "dead", token: "tok", state: snap(1, 0, { match_id: "dead" }) }) };
    return { ok: false, status: 403, json: async () => ({}) };
  };
  const link = new OnlineLink("http://example.test", "player-1", "A", () => {});
  try {
    assert.equal(await link.join(), "http");
    await sleep(250);
    const after = calls;
    await sleep(300);
    assert.equal(calls, after, "polling continued after 403: " + calls + " vs " + after);
    assert.ok(after <= 3, "too many requests before stopping: " + after);
  } finally {
    link.close();
    globalThis.WebSocket = realWs;
    globalThis.fetch = realFetch;
  }
});

test("HTTP polling stops when the match ends", async () => {
  const realWs = globalThis.WebSocket;
  const realFetch = globalThis.fetch;
  globalThis.WebSocket = undefined;
  let calls = 0;
  globalThis.fetch = async (url) => {
    calls += 1;
    if (String(url).endsWith("/queue")) return { ok: true, status: 200, json: async () => ({ status: "matched", match_id: "m1", token: "tok", state: snap(1, 0) }) };
    return { ok: true, status: 200, json: async () => snap(5, 0, { phase: "over" }) };
  };
  const link = new OnlineLink("http://example.test", "player-1", "A", () => {});
  try {
    await link.join();
    await sleep(250);
    const after = calls;
    await sleep(300);
    assert.equal(calls, after, "polling continued after match end");
  } finally {
    link.close();
    globalThis.WebSocket = realWs;
    globalThis.fetch = realFetch;
  }
});

import { separatePuckFromMallet, predictMallet } from "../client/src/hyperpuck/online.ts";
import { reconcileLocalMallet } from "../client/src/hyperpuck/controls.ts";

const RADIUS_SUM = 0.34 + 0.21;

test("local handle never follows delayed server positions, even during faceoff", () => {
  const server = { x: -1.2, z: 1.0 }; // stale server position from 150-250 ms ago
  for (const phase of ["play", "faceoff", "countdown", "goal", "over"]) {
    const mine = { x: 0.4, z: 2.4 };
    assert.deepEqual(reconcileLocalMallet(mine, server, phase), mine, phase);
  }
});

test("held handle stays rock steady while delayed, jittery server snapshots disagree", () => {
  // Pointer held still at (0.4, 2.4). Server snapshots arrive 150-250 ms late with jitter and
  // sometimes show the mallet pushed off the puck. The drawn handle must not move.
  let mine = { x: 0.4, z: 2.4 };
  const target = { x: 0.4, z: 2.4 };
  const positions = [];
  for (let frame = 0; frame < 300; frame += 1) {
    const dt = 1 / 60;
    mine = predictMallet(mine, target, { x: 0, z: 0 }, 1, dt);
    const jitter = Math.sin(frame * 1.7) * 0.3;
    const server = { x: 0.4 + jitter, z: 2.4 - jitter };
    const phase = frame < 40 ? "faceoff" : "play";
    mine = reconcileLocalMallet(mine, server, phase);
    positions.push(mine);
  }
  for (const p of positions.slice(5)) {
    assert.ok(Math.hypot(p.x - 0.4, p.z - 2.4) < 1e-9, "handle drifted to " + p.x + "," + p.z);
  }
});

test("fast sweep through the puck still strikes it and never draws overlap", () => {
  const predictor = new PuckPredictor();
  const state = snap(10, 0);
  const view = { x: 0, z: 1.5, vx: 0, vz: 0 };
  // One 33 ms frame moves the mallet from well above the puck to well below it.
  predictor.update(view, state, { x: 0, z: 2.6 }, 1, 1 / 30, 1000);
  const out = predictor.update(view, state, { x: 0, z: 0.4 }, 1, 1 / 30, 1033);
  assert.equal(predictor.predicting(), true, "swept hit was missed");
  const mallet = { x: 0, z: 0.4 };
  assert.ok(Math.hypot(out.x - mallet.x, out.z - mallet.z) >= RADIUS_SUM - 1e-6, "puck overlaps mallet");
});

test("drawn puck is pushed out whenever the local handle overlaps it", () => {
  const predictor = new PuckPredictor();
  const state = snap(10, 0);
  // Puck sitting still, mallet resting inside it (for example after a delayed snapshot).
  const view = { x: 0, z: 2.0, vx: 0, vz: 0 };
  const mallet = { x: 0, z: 2.2 };
  predictor.update(view, state, mallet, 1, 1 / 60, 1000);
  for (let i = 0; i < 30; i += 1) {
    const out = predictor.update(view, state, mallet, 1, 1 / 60, 1016 + i * 16);
    const gap = Math.hypot(out.x - mallet.x, out.z - mallet.z);
    assert.ok(gap >= RADIUS_SUM - 1e-6, "overlap " + gap);
  }
  const sep = separatePuckFromMallet({ x: 0.1, z: 2.1 }, { x: 0, z: 2.2 }, 1);
  assert.ok(Math.hypot(sep.x - 0, sep.z - 2.2) >= RADIUS_SUM - 1e-6);
});
