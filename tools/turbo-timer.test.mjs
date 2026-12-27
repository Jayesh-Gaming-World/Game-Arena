import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  CLOCK_STEP_CAP,
  INTRO_ROAD_SPEED,
  PHYSICS_STEP_CAP,
  isContinuousVisibleSoloTimer,
  frameSteps,
  launch,
  newGame,
  playFrame,
  step,
  wheelGroundSpeed,
} from "../client/src/turbo.ts";

const idle = { steer: 0, targetX: null, boost: false, brake: false };
const near = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} != ${b}`);

/** Runs the render loop the way TurboWorld does and returns simulated wall seconds until the predicate holds. */
function runUntil(game, frameSeconds, done, paused = () => false) {
  let wall = 0;
  for (let i = 0; i < 10000 && !done(game); i++) {
    const { dt, clockDt } = frameSteps(frameSeconds, paused());
    step(game, idle, dt, clockDt);
    wall += frameSeconds;
  }
  return wall;
}

test("physics step stays clamped to 1/30 s while the clock step follows real time", () => {
  near(PHYSICS_STEP_CAP, 1 / 30);
  const low = frameSteps(0.1, false); // 10 FPS
  near(low.dt, 1 / 30);
  near(low.clockDt, 0.1);
  const mid = frameSteps(1 / 60, false);
  near(mid.dt, 1 / 60);
  near(mid.clockDt, 1 / 60);
});

test("clock step is capped for tab-backgrounding jumps and ignores bad deltas", () => {
  const jump = frameSteps(12, false);
  near(jump.dt, 1 / 30);
  near(jump.clockDt, CLOCK_STEP_CAP);
  assert.ok(CLOCK_STEP_CAP <= 0.25);
  for (const bad of [NaN, Infinity, -1, 0]) assert.deepEqual(frameSteps(bad, false), { dt: 0, clockDt: 0 });
});

test("paused frames advance neither physics nor the clock", () => {
  assert.deepEqual(frameSteps(0.1, true), { dt: 0, clockDt: 0 });
  const game = newGame();
  launch(game);
  const { dt, clockDt } = frameSteps(0.1, true);
  step(game, idle, dt, clockDt);
  assert.equal(game.phase, "countdown");
  near(game.timer, 2.4);
});

test("countdown lasts 2.4 s of real time at 10 FPS instead of running 3x slower", () => {
  const game = newGame();
  launch(game);
  const wall = runUntil(game, 0.1, (g) => g.phase === "playing");
  assert.equal(game.phase, "playing");
  assert.ok(wall >= 2.4 - 1e-9 && wall <= 2.4 + 0.1 + 1e-9, `countdown took ${wall}s`);
  assert.ok(game.events.some((e) => e.type === "go"));
});

test("countdown lasts 2.4 s of real time at 15 FPS and at 60 FPS", () => {
  for (const fps of [15, 30, 60, 120]) {
    const game = newGame();
    launch(game);
    const wall = runUntil(game, 1 / fps, (g) => g.phase === "playing");
    assert.ok(wall >= 2.4 - 1e-9 && wall <= 2.4 + 1 / fps + 1e-9, `${fps} FPS countdown took ${wall}s`);
  }
});

test("old clamped behaviour would have stretched the countdown (regression guard)", () => {
  const game = newGame();
  launch(game);
  let wall = 0;
  while (game.phase === "countdown" && wall < 20) {
    step(game, idle, Math.min(0.1, 1 / 30));
    wall += 0.1;
  }
  assert.ok(wall > 7, `clamped countdown should be slow, got ${wall}s`);
});

test("countdown numbers 3, 2, 1 each show for about 0.8 s at 10 FPS", () => {
  const game = newGame();
  launch(game);
  const seen = new Map();
  for (let i = 0; i < 100 && game.phase === "countdown"; i++) {
    const count = Math.ceil(game.timer / 0.8);
    seen.set(count, (seen.get(count) ?? 0) + 0.1);
    const { dt, clockDt } = frameSteps(0.1, false);
    step(game, idle, dt, clockDt);
  }
  for (const n of [3, 2, 1]) assert.ok(Math.abs((seen.get(n) ?? 0) - 0.8) <= 0.1 + 1e-9, `${n} shown ${seen.get(n)}s`);
});

test("pausing mid-countdown freezes it and resuming continues without a jump", () => {
  const game = newGame();
  launch(game);
  for (let i = 0; i < 5; i++) {
    const { dt, clockDt } = frameSteps(0.1, false);
    step(game, idle, dt, clockDt);
  }
  near(game.timer, 1.9);
  for (let i = 0; i < 30; i++) {
    const { dt, clockDt } = frameSteps(0.1, true);
    step(game, idle, dt, clockDt);
  }
  near(game.timer, 1.9);
  assert.equal(game.phase, "countdown");
  const { dt, clockDt } = frameSteps(0.1, false);
  step(game, idle, dt, clockDt);
  near(game.timer, 1.8);
});

test("replay resets the countdown to 2.4 s", () => {
  const game = newGame();
  launch(game);
  runUntil(game, 0.1, (g) => g.phase === "playing");
  launch(game);
  assert.equal(game.phase, "countdown");
  near(game.timer, 2.4);
});

test("wreck-to-results delay follows real time at low FPS while wreck motion stays clamped", () => {
  const slow = newGame();
  launch(slow);
  slow.phase = "wrecking";
  slow.timer = 1.8;
  slow.speed = 30;
  const ref = newGame();
  launch(ref);
  ref.phase = "wrecking";
  ref.timer = 1.8;
  ref.speed = 30;
  const a = frameSteps(0.1, false);
  step(slow, idle, a.dt, a.clockDt);
  step(ref, idle, 1 / 30);
  near(slow.timer, 1.7);
  near(slow.speed, ref.speed);
  near(slow.distance, ref.distance);
  const wall = runUntil(slow, 0.1, (g) => g.phase === "over");
  assert.ok(wall <= 1.7 + 0.1 + 1e-9, `wreck delay took ${wall}s`);
});

test("driving physics is unchanged: movement uses the clamped step", () => {
  const a = newGame();
  launch(a);
  a.phase = "playing";
  a.speed = 30;
  const b = structuredClone(a);
  const { dt, clockDt } = frameSteps(0.1, false);
  step(a, idle, dt, clockDt);
  step(b, idle, 1 / 30);
  near(a.distance, b.distance);
  near(a.speed, b.speed);
  near(a.x, b.x);
});

test("TurboWorld feeds the real-time clock to step and keeps the PR #67 intro wheels", () => {
  const world = readFileSync(new URL("../client/src/TurboWorld.tsx", import.meta.url), "utf8");
  assert.match(world, /const \{ dt \} = frameSteps\(delta, paused\);/);
  // playFrame splits the frame into the physics and real-time steps. turbo-live.test.mjs checks both.
  assert.match(world, /if \(!paused\) playFrame\(game, input, delta, continuousTimer\);/);
  assert.match(world, /const continuousTimer = isContinuousVisibleSoloTimer\(game, previousWebPhase.current, webTimerActive\);/);
  assert.match(world, /webSessionActive === true && !paused &&\s+typeof document !== "undefined" && document.visibilityState === "visible"/);
  assert.match(world, /document.addEventListener\("visibilitychange", reset\)/);
  assert.match(world, /previousWebPhase.current = null;\s+}, \[paused, webSessionActive\]\)/);
  assert.match(world, /previousWebPhase.current = webTimerActive \? game.phase : null;/);
  const stage = readFileSync(new URL("../client/src/TurboStage.web.tsx", import.meta.url), "utf8");
  assert.match(stage, /const webSessionActive = useGameSessionVisible\(\);/);
  assert.match(stage, /<TurboWorld \{\.\.\.props\} webSessionActive=\{webSessionActive\} onReady=\{\(\) => setWorldReady\(true\)\} \/>/);
  assert.match(world, /shared\.uTravel\.value \+= Math\.min\(delta, 1 \/ 30\) \* INTRO_ROAD_SPEED;/);
  assert.match(world, /const wheelDt = game\.phase === "ready" \? Math\.min\(delta, 1 \/ 30\) : dt;/);
  assert.match(world, /wheelGroundSpeed\(game\.phase, game\.speed\)/);
  assert.equal(wheelGroundSpeed("ready", 0), INTRO_ROAD_SPEED);
});

test("continuously visible Solo countdown follows wall time even below 4 FPS", () => {
  for (const fps of [3, 2, 1]) {
    const game = newGame();
    launch(game);
    let wall = 0;
    while (game.phase === "countdown" && wall < 20) {
      playFrame(game, idle, 1 / fps, true);
      wall += 1 / fps;
    }
    assert.equal(game.phase, "playing");
    assert.ok(wall >= 2.4 - 1e-9 && wall <= 2.4 + 1 / fps + 1e-9, `${fps} FPS visible countdown took ${wall}s`);
    assert.equal(game.events.filter((e) => e.type === "go").length, 1);
  }
});

test("continuously visible Solo wreck timer follows wall time while physics stays clamped", () => {
  const game = newGame();
  launch(game);
  game.phase = "wrecking";
  game.timer = 1.8;
  game.speed = 30;
  const capped = structuredClone(game);
  playFrame(game, idle, 1, true);
  playFrame(capped, idle, 1);
  near(game.timer, 0.8);
  near(game.distance, capped.distance);
  near(game.speed, capped.speed);
  playFrame(game, idle, 1, true);
  assert.equal(game.phase, "over");
  assert.equal(game.events.filter((e) => e.type === "over").length, 1);
});

test("an unobserved or interrupted interval uses the existing cap; visible playing physics is unchanged", () => {
  const game = newGame();
  launch(game);
  playFrame(game, idle, 12, false);
  near(game.timer, 2.4 - CLOCK_STEP_CAP);
  const driving = newGame();
  launch(driving);
  driving.phase = "playing";
  driving.speed = 30;
  // Isolate the deterministic motion and avoid random traffic/lane generation.
  driving.traffic = [];
  driving.pickups = [];
  driving.nextRow = Infinity;
  driving.nextPickup = Infinity;
  const ref = structuredClone(driving);
  playFrame(driving, idle, 1, true);
  playFrame(ref, idle, 1);
  assert.deepEqual(driving, ref);
});

test("timer continuity rejects first launch, resumed/hidden frames, and online races", () => {
  const game = newGame();
  launch(game);
  assert.equal(isContinuousVisibleSoloTimer(game, "countdown", true), false, "fresh launch may carry an idle delta");
  assert.equal(isContinuousVisibleSoloTimer(game, "ready", true), false);
  playFrame(game, idle, 0.1);
  assert.equal(isContinuousVisibleSoloTimer(game, "countdown", true), true);
  assert.equal(isContinuousVisibleSoloTimer(game, null, true), false, "first frame after pause/park/visibility reset");
  assert.equal(isContinuousVisibleSoloTimer(game, "countdown", false), false, "hidden/paused/inactive");
  const remaining = game.timer;
  playFrame(game, idle, 12, isContinuousVisibleSoloTimer(game, null, true));
  near(game.timer, remaining - CLOCK_STEP_CAP);
  game.phase = "wrecking";
  game.timer = 1.8;
  assert.equal(isContinuousVisibleSoloTimer(game, "wrecking", true), true);
  assert.equal(isContinuousVisibleSoloTimer(game, "playing", true), false);
  game.course = { traffic: () => 0, pickups: () => 0 };
  assert.equal(isContinuousVisibleSoloTimer(game, "wrecking", true), false);
});

test("invalid continuous frame durations leave timers intact; a huge visible stall finishes only the timer", () => {
  const game = newGame();
  launch(game);
  for (const bad of [NaN, Infinity, -1, 0]) playFrame(game, idle, bad, true);
  near(game.timer, 2.4);
  playFrame(game, idle, 12, true);
  assert.equal(game.phase, "playing");
  near(game.timer, 0);
  near(game.time, 2.4);
  near(game.distance, 0);
  assert.equal(game.events.filter((e) => e.type === "go").length, 1);
});

test("visible Solo timer flag never changes online race rules", () => {
  const run = visible => {
    const game = newGame();
    let now = 0;
    let seed = 42;
    const random = () => ((seed = Math.imul(seed, 1664525) + 1013904223 >>> 0) / 4294967296);
    launch(game, { traffic: random, pickups: random, clock: () => now });
    for (let i = 0; i < 5; i++) {
      now++;
      playFrame(game, idle, 1, visible);
    }
    const { course, ...state } = game;
    return state;
  };
  assert.deepEqual(run(true), run(false));
});
