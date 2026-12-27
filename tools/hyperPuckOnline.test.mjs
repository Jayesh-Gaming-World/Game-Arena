import { test } from "node:test";
import assert from "node:assert/strict";
import { Interpolator, clampToHalf, mirrorKeys, mirrorPoint, predictMallet, wsUrl } from "../client/src/hyperpuck/online.ts";

test("seat 2 view and controls are mirrored so both players attack upward", () => {
  assert.deepEqual(mirrorPoint(1, 0.5, 2), { x: 0.5, z: 2 });
  assert.deepEqual(mirrorPoint(2, 0.5, -2), { x: -0.5, z: 2 });
  assert.deepEqual(mirrorKeys(2, { x: 1, z: -1 }), { x: -1, z: 1 });
  assert.deepEqual(mirrorKeys(1, { x: 1, z: -1 }), { x: 1, z: -1 });
});

test("predicted mallet stays on its own half and moves at the server speed", () => {
  const next = predictMallet({ x: 0, z: 2.8 }, { x: 0, z: -3 }, { x: 0, z: 0 }, 1, 1 / 60);
  assert.ok(next.z >= 0.34 - 1e-9);
  const far = predictMallet({ x: 0, z: -2.8 }, { x: 5, z: 0 }, { x: 0, z: 0 }, 2, 1);
  assert.deepEqual(clampToHalf(5, 0, 2), { x: 2 - 0.34, z: -0.34 });
  assert.ok(far.x <= 2 - 0.34 + 1e-9);
});

test("interpolator blends snapshots and ignores stale ticks", () => {
  const interp = new Interpolator();
  const snap = (tick, x) => ({
    type: "state", match_id: "m", seat: 1, tick, phase: "play", timer: 0,
    puck: { x, z: 0, vx: 0, vz: 0 },
    mallets: [{ x: 0, z: 2, vx: 0, vz: 0 }, { x: 0, z: -2, vx: 0, vz: 0 }],
    goals: [0, 0], you: "A", opponent: "B", opponent_connected: true, winner: null, reason: null, events: [], event_seq: 0,
  });
  // Snapshots are timed by server tick: 6 ticks = 100 ms of server time.
  interp.push(snap(0, 0), 1000);
  interp.push(snap(6, 1), 1100);
  interp.push(snap(1, 9), 1110);
  assert.equal(interp.latest().tick, 6);
  const view = interp.view(1100 + 90);
  assert.ok(Math.abs(view.puck.x - 1) < 1e-6);
  const mid = interp.view(1050 + 90);
  assert.ok(mid.puck.x > 0.4 && mid.puck.x < 0.6);
});

test("online interpolation freezes the authoritative paused pose and rejects an older resume frame", () => {
  const interp = new Interpolator();
  const body = x => ({ x, z: 0, vx: 5, vz: 0 });
  const frame = (tick, x, version, pause) => ({
    type: "state", match_id: "pause", phase: "play", tick,
    puck: body(x), mallets: [body(-1), body(1)],
    pause_version: version, pause_state: pause,
  });
  const pause = { id: 1, by: 1, ready: [false, false] };
  interp.push(frame(10, 0, 0, null), 1000);
  interp.push(frame(11, 1, 1, pause), 1050);
  assert.deepEqual(interp.view(3000).puck, body(1));
  interp.push(frame(11, 8, 0, null), 3100);
  assert.equal(interp.latest().pause_state, pause);
  assert.deepEqual(interp.view(4000).puck, body(1));
  interp.push(frame(12, 1.2, 2, null), 4100);
  assert.equal(interp.view(4100).state.pause_state, null);
  assert.deepEqual(interp.view(4100).puck, body(1.2));
});

test("websocket url follows the api base", () => {
  assert.equal(wsUrl("https://game-arena-live.vercel.app"), "wss://game-arena-live.vercel.app/ws/hyper-puck");
  assert.equal(wsUrl("http://localhost:8001"), "ws://localhost:8001/ws/hyper-puck");
});


test("the reconnecting notice has its own pill so phones do not clip it", async () => {
  const { readFileSync } = await import("node:fs");
  const screen = readFileSync(new URL("../client/src/hyperpuck/HyperPuck.tsx", import.meta.url), "utf8");
  assert.match(screen, /styles\.goneDock[\s\S]{0,200}Opponent reconnecting…/);
});

test("online HUD has no points box, since online play never scores points", async () => {
  const { readFileSync } = await import("node:fs");
  const screen = readFileSync(new URL("../client/src/hyperpuck/HyperPuck.tsx", import.meta.url), "utf8");
  assert.match(screen, /mode === "online" \? \([\s\S]{0,200}styles\.sideGap[\s\S]{0,300}>SCORE</);
});
