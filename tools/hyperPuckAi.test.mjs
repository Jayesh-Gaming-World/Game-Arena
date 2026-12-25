import { test } from "node:test";
import assert from "node:assert/strict";
import { DIFFICULTIES, newGame, newInput, start, step } from "../client/src/hyperpuck/game.ts";

const LEVELS = ["rookie", "pro", "legend"];

// The values after the first easing pass (18d53d0, "ease Rookie, Pro and Legend AI a notch").
const PREVIOUS = {
  rookie: { speed: 2.4, strike: 2.8, reaction: 0.38, error: 0.72, bank: 0 },
  pro: { speed: 4.6, strike: 4.4, reaction: 0.21, error: 0.4, bank: 0.12 },
  legend: { speed: 7.2, strike: 6.2, reaction: 0.11, error: 0.2, bank: 0.3 },
};

test("every Hyper Puck AI tier is eased one more notch", () => {
  assert.deepEqual(
    Object.fromEntries(LEVELS.map((l) => [l, {
      speed: DIFFICULTIES[l].speed, strike: DIFFICULTIES[l].strike, reaction: DIFFICULTIES[l].reaction,
      error: DIFFICULTIES[l].error, bank: DIFFICULTIES[l].bank,
    }])),
    {
      rookie: { speed: 1.8, strike: 2.2, reaction: 0.46, error: 0.84, bank: 0 },
      pro: { speed: 3.6, strike: 3.6, reaction: 0.27, error: 0.48, bank: 0.09 },
      legend: { speed: 5.4, strike: 4.9, reaction: 0.16, error: 0.28, bank: 0.2 },
    },
  );
  for (const level of LEVELS) {
    const now = DIFFICULTIES[level];
    const was = PREVIOUS[level];
    assert.ok(now.speed < was.speed, level + " moves slower");
    assert.ok(now.strike < was.strike, level + " strikes softer");
    assert.ok(now.reaction > was.reaction, level + " reacts later");
    assert.ok(now.error > was.error, level + " aims less precisely");
    assert.ok(now.bank <= was.bank, level + " banks no more often");
  }
  // Victory rewards are not difficulty and stay as they were.
  assert.deepEqual(LEVELS.map((l) => DIFFICULTIES[l].bonus), [1, 1.5, 2.2]);
});

test("AI tiers keep a strict Rookie < Pro < Legend progression", () => {
  const [rookie, pro, legend] = LEVELS.map((l) => DIFFICULTIES[l]);
  for (const [easier, harder] of [[rookie, pro], [pro, legend]]) {
    assert.ok(easier.speed < harder.speed, "speed rises with difficulty");
    assert.ok(easier.strike < harder.strike, "strike rises with difficulty");
    assert.ok(easier.reaction > harder.reaction, "reaction delay falls with difficulty");
    assert.ok(easier.error > harder.error, "aim error falls with difficulty");
    assert.ok(easier.bank <= harder.bank, "bank shots do not fall with difficulty");
  }
  // No tier is frozen: every AI still moves and strikes at a real pace.
  for (const level of LEVELS) {
    assert.ok(DIFFICULTIES[level].speed >= 1.5, level + " still moves");
    assert.ok(DIFFICULTIES[level].strike >= 2, level + " still strikes");
  }
});

const seeded = (seed = 1) => () => (seed = (seed * 16807) % 2147483647) / 2147483647;

test("the eased AI still plays: every tier moves its mallet and scores on an idle player", () => {
  for (const level of LEVELS) {
    const game = newGame(level);
    start(game, level);
    const input = newInput();
    input.target = { x: 1.6, z: 3.2 };
    const random = seeded(4242);
    let travel = 0;
    let goals = 0;
    for (let i = 0; i < 40 * 60; i += 1) {
      if (game.phase === "faceoff") game.puck.z = -0.7;
      const before = { x: game.ai.x, z: game.ai.z };
      for (const event of step(game, input, 1 / 60, random)) if (event.type === "goal" && event.by === "ai") goals += 1;
      travel += Math.hypot(game.ai.x - before.x, game.ai.z - before.z);
    }
    assert.ok(travel > 20, level + " mallet travels " + travel.toFixed(1));
    assert.ok(goals >= 1, level + " scores on an idle player: " + goals);
  }
});
