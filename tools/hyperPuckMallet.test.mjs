import { test } from "node:test";
import assert from "node:assert/strict";
import { activeKeys, newSteer, goalEndZ, reconcileLocalMallet, steerKeyDown, steerPointer } from "../client/src/hyperpuck/controls.ts";
import { predictMallet, Interpolator } from "../client/src/hyperpuck/online.ts";

test("keyboard takes over and drops the stale pointer target; trackpad jitter does not take it back", () => {
  const steer = newSteer();
  const input = { target: { x: 1, z: 2 } };
  assert.equal(steerPointer(steer, 100, 100), true);
  steerKeyDown(steer, input);
  assert.equal(steer.mode, "keys");
  assert.equal(input.target, null);
  // First pointer sample after the key press is only an anchor.
  assert.equal(steerPointer(steer, 300, 300), false);
  // Tiny jitter stays on the keyboard.
  assert.equal(steerPointer(steer, 302, 301), false);
  assert.equal(steerPointer(steer, 299, 302), false);
  assert.deepEqual(activeKeys(steer, { x: 1, z: 0 }), { x: 1, z: 0 });
  // A real pointer move takes over, and held keys stop steering.
  assert.equal(steerPointer(steer, 310, 300), true);
  assert.equal(steer.mode, "pointer");
  assert.deepEqual(activeKeys(steer, { x: 1, z: 0 }), { x: 0, z: 0 });
});

function reversals(points) {
  let n = 0;
  for (let k = 2; k < points.length; k++) {
    const a = points[k - 2], b = points[k - 1], c = points[k];
    const d1 = { x: b.x - a.x, z: b.z - a.z }, d2 = { x: c.x - b.x, z: c.z - b.z };
    if (d1.x * d2.x + d1.z * d2.z < 0 && Math.hypot(d1.x, d1.z) > 0.01 && Math.hypot(d2.x, d2.z) > 0.01) n++;
  }
  return n;
}

/** Old behaviour, for comparison: snap back whenever the delayed server mallet is > 0.7 away. */
function oldReconcile(mine, server) {
  const gap = Math.hypot(server.x - mine.x, server.z - mine.z);
  if (gap > 0.7) return { x: server.x, z: server.z };
  return { x: mine.x + (server.x - mine.x) * 0.08, z: mine.z + (server.z - mine.z) * 0.08 };
}

function simulate(delayFrames, reconcile, motion) {
  const dt = 1 / 60;
  let server = { x: 0, z: 2.8 };
  const hist = [];
  let predicted = { x: 0, z: 2.8 };
  const rendered = [];
  for (let f = 0; f < 300; f++) {
    const t = f * dt;
    const { target, keys } = motion(t);
    server = predictMallet(server, target, keys, 1, dt);
    hist.push({ ...server });
    const delayed = hist[Math.max(0, hist.length - 1 - delayFrames)];
    const before = predicted;
    const mine = predictMallet(before, target, keys, 1, dt);
    predicted = reconcile(mine, before, delayed);
    rendered.push({ ...predicted });
  }
  return rendered;
}

const sweep = (t) => ({ target: { x: 1.5 * Math.sin(t * 6), z: 2.2 + 0.6 * Math.sin(t * 1.7) }, keys: { x: 0, z: 0 } });
const keyboardSweep = (t) => ({ target: null, keys: { x: Math.sin(t * 3) > 0 ? 1 : -1, z: 0 } });
const still = () => ({ target: { x: 0.4, z: 2.4 }, keys: { x: 0, z: 0 } });

test("local online mallet does not vibrate under delayed HTTP snapshots while dragging or using keys", () => {
  for (const delay of [6, 9, 12, 18]) {
    for (const motion of [sweep, keyboardSweep]) {
      const truth = reversals(simulate(delay, (mine) => mine, motion));
      const old = reversals(simulate(delay, (mine, _b, s) => oldReconcile(mine, s), motion)) - truth;
      const fixed = reversals(simulate(delay, (mine, _before, s) => reconcileLocalMallet(mine, s, "play"), motion)) - truth;
      if (delay >= 9 && motion === sweep) assert.ok(old > 20, "old reconciliation should reproduce vibration, got " + old);
      assert.equal(fixed, 0, "fixed reconciliation reversed " + fixed + " times at delay " + delay);
    }
  }
});

test("local online mallet is stable when the pointer is held still", () => {
  const pts = simulate(12, (mine, _before, s) => reconcileLocalMallet(mine, s, "play"), still);
  const tail = pts.slice(120);
  for (const p of tail) assert.ok(Math.hypot(p.x - 0.4, p.z - 2.4) < 0.01);
  assert.equal(reversals(pts), 0);
});

test("interpolator ignores snapshots older than the latest tick", () => {
  const interp = new Interpolator();
  const snap = (tick, x) => ({
    type: "state", match_id: "m", seat: 1, tick, phase: "play", timer: 0,
    puck: { x, z: 0, vx: 0, vz: 0 },
    mallets: [{ x, z: 2, vx: 0, vz: 0 }, { x: 0, z: -2, vx: 0, vz: 0 }],
    goals: [0, 0], you: "A", opponent: "B", opponent_connected: true, winner: null, reason: null, events: [], event_seq: 0,
  });
  interp.push(snap(5, 0), 1000);
  interp.push(snap(7, 1), 1033);
  interp.push(snap(6, -1), 1040);
  assert.equal(interp.latest().tick, 7);
});

test("seat 2 sees its own goals light the far end, and the rink itself never turns", async () => {
  // Game space: seat 1 / vs AI attacks -z, mirrored seat 2 attacks +z.
  assert.equal(goalEndZ(true, false, 3.6), -3.6);
  assert.equal(goalEndZ(false, false, 3.6), 3.6);
  assert.equal(goalEndZ(true, true, 3.6), 3.6);
  assert.equal(goalEndZ(false, true, 3.6), -3.6);
  const { readFileSync } = await import("node:fs");
  const world = readFileSync(new URL("../client/src/hyperpuck/World.tsx", import.meta.url), "utf8");
  const turned = world.match(/<group rotation=\{\[0, props\.mirror[^\n]*\n([\s\S]*?)<\/group>/)[1];
  assert.match(turned, /<Play /);
  assert.doesNotMatch(turned, /<Table |<Ice |<RinkTrim /);
});
