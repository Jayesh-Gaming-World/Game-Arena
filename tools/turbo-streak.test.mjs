// Near-miss streaks in Turbo Rush: 10, 25 and 100 in a row multiply the points earned.
import assert from "node:assert/strict";
import test from "node:test";
import { launch, newGame, step, STREAK_SECONDS, streakMultiplier } from "../client/src/turbo.ts";

const idle = { steer: 0, targetX: null, boost: false, brake: false };
const dt = 1 / 60;
function racing(streak = 0) {
  const game = newGame();
  launch(game);
  Object.assign(game, { phase: "playing", speed: 40, streak, streakTime: STREAK_SECONDS, traffic: [], pickups: [], nextRow: 1e9 });
  return game;
}
/** Puts one car just ahead, `gap` metres from the side of the player's car, and passes it. */
function pass(game, gap = 0.5) {
  game.traffic = [{ id: 1, kind: "sedan", paint: 0, x: game.x + 1 + 0.93 + gap, s: game.distance + 0.01, lane: 3, open: 0, target: 3, signal: 0, changer: false, passed: false }];
  step(game, idle, dt);
  return game.events.splice(0);
}

test("the multiplier steps up at exactly 10, 25 and 100", () => {
  for (const [streak, expected] of [[0, 1], [9, 1], [10, 1.1], [24, 1.1], [25, 1.2], [99, 1.2], [100, 1.5], [500, 1.5]])
    assert.equal(streakMultiplier(streak), expected, `streak ${streak}`);
});

test("near misses build the streak and announce each new multiplier once", () => {
  const game = racing();
  const raised = [];
  for (let i = 1; i <= 101; i += 1) {
    const near = pass(game).find(event => event.type === "near");
    assert.equal(near.streak, i);
    if (near.raised) raised.push([near.streak, near.multiplier]);
  }
  assert.deepEqual(raised, [[10, 1.1], [25, 1.2], [100, 1.5]]);
});

test("the streak outlives the combo, and a crash resets it", () => {
  const game = racing(12);
  game.combo = 3;
  game.comboTime = 0.5;
  for (let i = 0; i < 60 * 6; i += 1) step(game, idle, dt);
  assert.equal(game.combo, 0);
  assert.equal(game.streak, 12);
  pass(game, 3); // A car passed at a distance neither adds to the streak nor breaks it.
  assert.equal(game.streak, 12);
  assert.ok(pass(game, -1).some(event => event.type === "crash"));
  assert.equal(game.streak, 0);
});

test("the streak ends after ten seconds without a near miss, and each one restarts the wait", () => {
  const wait = (game, seconds) => { for (let i = 0; i < Math.round(seconds * 60); i += 1) step(game, idle, dt); };
  const game = racing(24);
  wait(game, STREAK_SECONDS - 0.5);
  assert.equal(game.streak, 24);
  pass(game);
  assert.equal(game.streak, 25);
  wait(game, STREAK_SECONDS - 0.5);
  assert.equal(game.streak, 25);
  wait(game, 0.6);
  assert.equal(game.streak, 0);
  assert.equal(pass(game).find(event => event.type === "near").multiplier, 1);
});

test("distance, boost, near misses and checkpoints are all multiplied, from then on only", () => {
  for (const [streak, multiplier] of [[0, 1], [10, 1.1], [25, 1.2], [100, 1.5]]) {
    const cruise = racing(streak);
    cruise.bonus = 1000;
    step(cruise, idle, dt);
    assert.ok(Math.abs(cruise.distance + cruise.bonus - 1000 - cruise.distance * multiplier) < 1e-6, "earlier points stay as they were");

    const boost = racing(streak);
    step(boost, { ...idle, boost: true }, dt);
    assert.ok(Math.abs(boost.distance + boost.bonus - boost.distance * 2 * multiplier) < 1e-6);

    const checkpoint = racing(streak);
    checkpoint.distance = 999.9;
    step(checkpoint, idle, dt);
    assert.equal(checkpoint.events.find(event => event.type === "checkpoint").points, Math.round(500 * multiplier));
  }
  assert.equal(pass(racing(9)).find(event => event.type === "near").points, 110, "the tenth counts at the new rate");
});

test("a new race starts without a streak", () => {
  const game = racing(60);
  launch(game);
  assert.equal(game.streak, 0);
});

test("a Hardcore run doubles the score on top of the streak", () => {
  const near = hardcore => pass(Object.assign(racing(9), { hardcore })).find(event => event.type === "near").points;
  assert.equal(near(true), near(false) * 2);
  const game = Object.assign(racing(25), { hardcore: true });
  step(game, idle, dt);
  assert.equal(game.score, Math.floor(game.distance * 1.2) * 2);
});
