import test from "node:test";
import assert from "node:assert/strict";
import {
  createPractice,
  flightPoint,
  resolveShot,
  updatePractice,
  shotTimeScale,
  FLIGHT_SECONDS,
  HOOP_Y,
  SLOWMO_MIN_SCALE,
  SLOWMO_ENTER_START,
  SLOWMO_ENTER_END,
  SLOWMO_EXIT_START,
  SLOWMO_EXIT_END,
} from "../client/src/freeThrow.ts";

function shotState(reading, hoopX = 0, hoopZ = 12.2) {
  const outcome = resolveShot(reading, hoopX, hoopZ);
  const state = createPractice();
  state.phase = "flying";
  state.hoopX = hoopX;
  state.hoopZ = hoopZ;
  state.lastShot = { ...outcome, ...reading };
  return state;
}

function findReading(predicate) {
  for (let power = 0.05; power <= 0.98; power += 0.005) {
    for (let accuracy = -1; accuracy <= 1; accuracy += 0.05) {
      for (const direction of [0, 0.1, -0.1, 0.3, -0.3]) {
        const reading = { power, direction, accuracy };
        const outcome = resolveShot(reading, 0, 12.2);
        if (predicate(outcome)) return reading;
      }
    }
  }
  throw new Error("no reading found");
}

const make = findReading((o) => o.made);
const short = findReading((o) => o.kind === "short");
const strong = findReading((o) => o.kind === "strong");
const rim = findReading((o) => o.kind === "rim");
const miss = findReading((o) => o.kind === "miss");

test("slow motion eases down to about 0.32x for a made shot at the rim and through the net", () => {
  const state = shotState(make);
  assert.equal(state.lastShot.made, true);
  for (let t = SLOWMO_ENTER_END; t <= SLOWMO_EXIT_START; t += 0.005) {
    state.flightTime = t;
    assert.ok(Math.abs(shotTimeScale(state) - SLOWMO_MIN_SCALE) < 1e-9, `t=${t}`);
  }
  assert.ok(SLOWMO_MIN_SCALE >= 0.28 && SLOWMO_MIN_SCALE <= 0.35);
  // Full slow motion covers the rim entry and the passage through the net.
  state.flightTime = FLIGHT_SECONDS;
  assert.ok(Math.abs(flightPoint(state.lastShot, FLIGHT_SECONDS).y - HOOP_Y) < 1e-6);
  state.flightTime = SLOWMO_EXIT_START;
  assert.ok(flightPoint(state.lastShot, SLOWMO_EXIT_START).y < HOOP_Y - 0.45, "ball cleared the net bottom");
});

test("slow motion eases in and out smoothly", () => {
  const state = shotState(make);
  let previous = 1;
  for (let t = SLOWMO_ENTER_START; t <= SLOWMO_ENTER_END; t += 0.005) {
    state.flightTime = t;
    const scale = shotTimeScale(state);
    assert.ok(scale <= previous + 1e-12 && scale >= SLOWMO_MIN_SCALE - 1e-12);
    assert.ok(previous - scale < 0.05, "no sudden jump while easing in");
    previous = scale;
  }
  previous = SLOWMO_MIN_SCALE;
  for (let t = SLOWMO_EXIT_START; t <= SLOWMO_EXIT_END; t += 0.005) {
    state.flightTime = t;
    const scale = shotTimeScale(state);
    assert.ok(scale >= previous - 1e-12 && scale <= 1 + 1e-12);
    assert.ok(scale - previous < 0.05, "no sudden jump while easing out");
    previous = scale;
  }
});

test("made shots run at normal speed outside the net window", () => {
  const state = shotState(make);
  for (const t of [0, 0.3, 0.65, 1.0, SLOWMO_ENTER_START, SLOWMO_EXIT_END, 1.8, 2.3, state.lastShot.flightSeconds]) {
    state.flightTime = t;
    assert.equal(shotTimeScale(state), 1, `t=${t}`);
  }
  for (const phase of ["ready", "power", "accuracy", "result", "done"]) {
    state.phase = phase;
    state.flightTime = FLIGHT_SECONDS;
    assert.equal(shotTimeScale(state), 1, phase);
  }
});

test("misses, TOO SHORT, TOO STRONG and rim shots never slow down", () => {
  for (const reading of [short, strong, rim, miss]) {
    const state = shotState(reading);
    assert.equal(state.lastShot.made, false);
    for (let t = 0; t <= state.lastShot.flightSeconds + 0.1; t += 0.01) {
      state.flightTime = t;
      assert.equal(shotTimeScale(state), 1, `${state.lastShot.kind} t=${t}`);
    }
  }
  const empty = createPractice();
  empty.phase = "flying";
  assert.equal(shotTimeScale(empty), 1);
});

test("the slowed shot clock still finishes the make and scores it", () => {
  const slow = shotState(make);
  const fast = shotState(miss);
  let slowWall = 0;
  let fastWall = 0;
  const dt = 1 / 60;
  while (slow.phase === "flying" && slowWall < 10) {
    updatePractice(slow, dt);
    slowWall += dt;
  }
  while (fast.phase === "flying" && fastWall < 10) {
    updatePractice(fast, dt);
    fastWall += dt;
  }
  assert.equal(slow.phase, "result");
  assert.equal(slow.makes, 1);
  assert.ok(slowWall > slow.lastShot.flightSeconds + 0.3, "make took longer in wall time");
  assert.ok(Math.abs(fastWall - fast.lastShot.flightSeconds) < dt * 2, "miss keeps real-time length");
});
