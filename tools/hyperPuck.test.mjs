import { test } from "node:test";
import assert from "node:assert/strict";
import {
  CORNER_CHAMFER, DIFFICULTIES, GOAL_HALF_X, MALLET_RADIUS, MAX_PUCK_SPEED, PUCK_RADIUS, TABLE_HALF_X, TABLE_HALF_Z, WIN_GOALS,
  clampToHalf, collideMallet, collideWalls, goalPoints, newGame, newInput, predictX, start, step, victoryBonus,
} from "../client/src/hyperpuck/game.ts";

const seeded = (seed = 1) => () => (seed = (seed * 16807) % 2147483647) / 2147483647;

function playing(difficulty = "pro") {
  const game = newGame(difficulty);
  start(game, difficulty);
  game.phase = "play";
  game.timer = 0;
  return game;
}

function run(game, input, seconds, random = seeded()) {
  const events = [];
  for (let i = 0; i < seconds * 60; i += 1) events.push(...step(game, input, 1 / 60, random));
  return events;
}

test("table dimensions match the 3D models", () => {
  assert.deepEqual([TABLE_HALF_X, TABLE_HALF_Z, GOAL_HALF_X, MALLET_RADIUS, PUCK_RADIUS], [2, 3.6, 0.74, 0.34, 0.21]);
});

test("mallets stay on their own half", () => {
  assert.deepEqual(clampToHalf(9, -9, "player"), { x: TABLE_HALF_X - MALLET_RADIUS, z: MALLET_RADIUS });
  assert.deepEqual(clampToHalf(-9, 9, "ai"), { x: -TABLE_HALF_X + MALLET_RADIUS, z: -MALLET_RADIUS });
});

test("a fast swing is a power smash and speed is capped", () => {
  const game = playing();
  game.puck = { x: 0, z: 1, vx: 0, vz: 4 };
  const events = [];
  collideMallet(game, { x: 0, z: 1.5, vx: 0, vz: -20 }, "player", events);
  assert.equal(events[0].type, "hit");
  assert.equal(events[0].smash, true);
  assert.ok(game.puck.vz < 0);
  assert.ok(Math.hypot(game.puck.vx, game.puck.vz) <= MAX_PUCK_SPEED + 1e-9);
  assert.ok(Math.hypot(game.puck.x, game.puck.z - 1.5) >= MALLET_RADIUS + PUCK_RADIUS - 1e-9);
});

test("rails, cut corners and goal slots", () => {
  const game = playing();
  game.puck = { x: 1.95, z: 1, vx: 5, vz: 0 };
  collideWalls(game, []);
  assert.ok(game.puck.x <= TABLE_HALF_X - PUCK_RADIUS + 1e-9 && game.puck.vx < 0);
  assert.equal(game.banked, true);

  game.puck = { x: 1.75, z: 3.35, vx: 3, vz: 3 };
  collideWalls(game, []);
  assert.ok(Math.abs(game.puck.x) + Math.abs(game.puck.z) <= TABLE_HALF_X + TABLE_HALF_Z - CORNER_CHAMFER);
  assert.ok(game.puck.vx < 0 && game.puck.vz < 0);

  game.puck = { x: 1.2, z: 3.5, vx: 0, vz: 4 };
  collideWalls(game, []);
  assert.ok(game.puck.vz < 0, "the end rail beside the goal bounces");
  game.puck = { x: 0, z: 3.55, vx: 0, vz: 4 };
  collideWalls(game, []);
  assert.equal(game.puck.vz, 4, "the goal mouth is open");
});

test("the fastest puck never leaves the table or passes through a mallet", () => {
  const random = seeded(99);
  for (let n = 0; n < 200; n += 1) {
    const game = playing();
    const a = random() * Math.PI * 2;
    game.puck = { x: (random() - 0.5) * 3, z: (random() - 0.5) * 2, vx: Math.cos(a) * 14, vz: Math.sin(a) * 14 };
    const input = newInput();
    for (let i = 0; i < 90 && game.phase === "play"; i += 1) {
      input.target = { x: (random() - 0.5) * 4, z: random() * 3.6 };
      step(game, input, 1 / 30, random);
      assert.ok(Math.abs(game.puck.x) <= TABLE_HALF_X - PUCK_RADIUS + 0.02, "x " + game.puck.x);
      assert.ok(Math.abs(game.puck.z) <= TABLE_HALF_Z + PUCK_RADIUS, "z " + game.puck.z);
    }
  }
  const game = playing();
  game.puck = { x: 0, z: 0.6, vx: 0, vz: 14 };
  game.player = { x: 0, z: 2, vx: 0, vz: 0 };
  const input = newInput();
  step(game, input, 1 / 10);
  step(game, input, 1 / 10);
  step(game, input, 1 / 10);
  assert.ok(game.puck.z < 2, "the puck bounced off the resting mallet");
});

test("goal scoring, bank and smash bonuses, streaks and own goals", () => {
  assert.equal(goalPoints(false, false, 1), 250);
  assert.equal(goalPoints(true, false, 1), 350);
  assert.equal(goalPoints(true, true, 1), 470);
  assert.equal(goalPoints(false, false, 3), 375);
  assert.equal(goalPoints(false, false, 9), 500);
  assert.equal(victoryBonus(3, 7, "pro"), 0);
  assert.equal(victoryBonus(7, 5, "rookie"), 700);
  assert.equal(victoryBonus(7, 0, "legend"), Math.round(1200 * DIFFICULTIES.legend.bonus));

  const game = playing();
  game.puck = { x: 0, z: -3.4, vx: 0, vz: -8 };
  game.ai = { x: 1.5, z: -1, vx: 0, vz: 0 };
  Object.assign(game, { lastHitter: "player", banked: true, smashed: true });
  const goal = run(game, newInput(), 0.2).find((e) => e.type === "goal");
  assert.deepEqual([goal.by, goal.points, goal.bank, goal.smash], ["player", 470, true, true]);
  assert.deepEqual([game.goals, game.bankShots, game.smashes, game.score], [1, 1, 1, 470]);

  game.phase = "play";
  game.puck = { x: 0, z: 3.4, vx: 0, vz: 8 };
  game.player = { x: -1.6, z: 1, vx: 0, vz: 0 };
  const conceded = run(game, newInput(), 0.2).find((e) => e.type === "goal");
  assert.equal(conceded.by, "ai");
  assert.deepEqual([game.aiGoals, game.streak, game.score], [1, 0, 470]);
});

test("first to seven ends the match with a victory bonus", () => {
  const game = playing("pro");
  game.goals = WIN_GOALS - 1;
  game.streak = 0;
  game.puck = { x: 0, z: -3.5, vx: 0, vz: -8 };
  game.ai = { x: 1.6, z: -1, vx: 0, vz: 0 };
  const events = run(game, newInput(), 2.5);
  const over = events.find((e) => e.type === "over");
  assert.equal(over.won, true);
  assert.equal(over.bonus, victoryBonus(7, 0, "pro"));
  assert.equal(game.phase, "over");
  assert.equal(game.score, 250 + over.bonus);
});

test("the puck goes to the side that was scored on", () => {
  const game = playing();
  game.puck = { x: 0, z: -3.5, vx: 0, vz: -8 };
  game.ai = { x: 1.6, z: -1, vx: 0, vz: 0 };
  run(game, newInput(), 1.9);
  assert.equal(game.phase, "faceoff");
  assert.ok(game.puck.z < 0);
});

test("prediction folds off the side rails", () => {
  const x = predictX({ x: 0, z: 0, vx: 6, vz: -2 }, -2);
  assert.ok(Math.abs(x) <= TABLE_HALF_X - PUCK_RADIUS);
  // Six metres towards +x: up to the rail at 1.79, back to -1.79, then 0.63 more, landing on -1.16.
  assert.ok(Math.abs(x + 1.16) < 1e-9, String(x));
});

test("a dead puck in a corner is pushed back into play", () => {
  const game = playing();
  game.puck = { x: 1.7, z: -3.1, vx: 0, vz: 0 };
  game.brain.wait = 99;
  game.brain.see = { x: 0, z: 2, vx: 0, vz: 0 };
  run(game, newInput(), 1.2);
  assert.ok(Math.hypot(game.puck.x - 1.7, game.puck.z + 3.1) > 0.3);
});

test("the computer attacks, and harder levels score faster on an idle player", () => {
  const conceded = {};
  for (const level of ["rookie", "pro", "legend"]) {
    let total = 0;
    let own = 0;
    for (let seed = 1; seed <= 6; seed += 1) {
      const game = newGame(level);
      start(game, level);
      const input = newInput();
      input.target = { x: 1.6, z: 3.2 };
      const random = seeded(seed * 7919);
      const events = [];
      for (let i = 0; i < 40 * 60; i += 1) {
        // Hand every faceoff to the computer, since an idle player never serves.
        if (game.phase === "faceoff") game.puck.z = -0.7;
        events.push(...step(game, input, 1 / 60, random));
      }
      total += events.filter((e) => e.type === "goal" && e.by === "ai").length;
      own += events.filter((e) => e.type === "goal" && e.by === "player").length;
    }
    conceded[level] = total;
    assert.ok(total > own * 3, level + " scores far more than it concedes: " + total + " v " + own);
  }
  assert.ok(conceded.rookie >= 6, "even rookie finds the net");
  assert.ok(conceded.legend >= 30, "legend finishes off an idle player: " + conceded.legend);
});

/** A stand-in for a person: limited mallet speed, lines up behind the puck and shoots at the goal. */
function humanish(game, hand) {
  const p = game.puck;
  let want = { x: p.x * 0.5, z: 2.85 };
  if (p.z > -0.1 && !(p.vz > 4)) {
    const dx = -p.x;
    const dz = -3.6 - p.z;
    const d = Math.hypot(dx, dz);
    const lined = game.player.z > p.z + 0.4 && Math.abs((p.x - game.player.x) * dz - (p.z - game.player.z) * dx) / d < 0.2;
    want = lined ? { x: p.x + (dx / d) * 0.5, z: p.z + (dz / d) * 0.5 } : game.player.z > p.z ? { x: p.x - (dx / d) * 0.65, z: p.z - (dz / d) * 0.65 } : { x: p.x + 0.7, z: p.z + 0.6 };
  }
  const mx = want.x - hand.x;
  const mz = want.z - hand.z;
  const step = Math.min(1, 6 / 60 / (Math.hypot(mx, mz) || 1));
  hand.x += mx * step;
  hand.z += mz * step;
  return hand;
}

test("every level gives a real exchange against a moving opponent", () => {
  let goals = 0;
  for (const level of ["rookie", "pro", "legend"]) {
    const hits = { player: 0, ai: 0 };
    for (let seed = 1; seed <= 4; seed += 1) {
      const game = newGame(level);
      start(game, level);
      const input = newInput();
      const random = seeded(seed * 977);
      const hand = { x: 0, z: 2.8 };
      for (let i = 0; i < 90 * 60 && game.phase !== "over"; i += 1) {
        input.target = humanish(game, hand);
        for (const event of step(game, input, 1 / 60, random)) if (event.type === "hit") hits[event.by] += 1;
      }
      goals += game.goals + game.aiGoals;
    }
    assert.ok(hits.player >= 40 && hits.ai >= 40, level + " " + hits.player + " v " + hits.ai);
  }
  assert.ok(goals >= 6, "goals " + goals);
});
