// Feedback #134: Solo Hardcore Mode is one life, double points, and never a life back.
import test from "node:test";
import assert from "node:assert/strict";
import * as hardcore from "../client/src/hardcore.ts";
import * as galaxy from "../client/src/galaxy.ts";
import * as turbo from "../client/src/turbo.ts";
import { canUseSpacebarShortcut } from "../client/src/spacebarStartReplay.ts";
import { score } from "../client/src/cricket/match.ts";

const { gainLife, hardcoreRun, maxLives, points } = hardcore;

test("Hardcore caps lives at one, doubles points and never gives a life back", () => {
  assert.equal(maxLives(3, true), 1);
  assert.equal(maxLives(3, false), 3);
  assert.equal(points(125, true), 250);
  assert.equal(points(125, false), 125);
  assert.equal(gainLife(1, 3, true), 1);
  assert.equal(gainLife(1, 3, true, 5), 1);
  assert.equal(gainLife(2, 3, false), 3);
  assert.equal(gainLife(3, 3, false), 3);
});

test("Hardcore is Solo only", () => {
  assert.equal(hardcoreRun(true, false), true);
  assert.equal(hardcoreRun(true, true), false);
  assert.equal(hardcoreRun(false, false), false);
});

test("Extra Life is refused for the whole of a Hardcore race, wrecked or not", () => {
  const race = turbo.newGame();
  turbo.launch(race, undefined, true);
  Object.assign(race, { phase: "playing", hull: 1 });
  assert.equal(turbo.extraLife(race), false);
  Object.assign(race, { phase: "wrecking", hull: 0 });
  assert.equal(turbo.extraLife(race), false);
  assert.deepEqual([race.phase, race.hull], ["wrecking", 0]);
});

const idle = { target: null, moveX: 0, moveZ: 0, firing: false };
const rockOnShip = game => ({ id: game.nextId++, x: game.ship.x, z: game.ship.z, vx: 0, vz: 0, size: 0, hp: 1, variant: 0, spin: 0, flash: 0 });

test("Galaxy Blitz Hardcore: one hit ends the run", () => {
  const game = galaxy.newGame();
  galaxy.launch(game, undefined, true);
  assert.equal(game.hull, 1);
  game.rocks.push(rockOnShip(game));
  galaxy.stepGame(game, 1 / 60, idle);
  assert.equal(game.hull, 0);
  assert.equal(game.phase, "over");
  galaxy.launch(game);
  assert.equal(game.hardcore, false);
  assert.equal(game.hull, galaxy.MAX_HULL);
});

test("Galaxy Blitz Hardcore: repairs add nothing, and kills and wave bonuses count twice", () => {
  for (const [armed, rockPoints, waveBonus] of [[false, 20, 100], [true, 40, 200]]) {
    const game = galaxy.newGame();
    galaxy.launch(game, undefined, armed);
    game.queue = [];
    game.powers.push({ id: 900, x: game.ship.x, z: game.ship.z, kind: "repair", age: 0 });
    galaxy.stepGame(game, 1 / 60, idle);
    assert.equal(game.hull, armed ? 1 : 3);
    assert.equal(game.score, waveBonus);
    game.nextWaveIn = 5;
    game.rocks.push({ ...rockOnShip(game), x: 0, z: -6 });
    game.shots.push({ id: 901, x: 0, z: -6, vx: 0, vz: 0 });
    galaxy.stepGame(game, 1 / 60, idle);
    assert.equal(game.score, waveBonus + rockPoints);
  }
});

test("Galaxy Blitz Hardcore never drops a repair or a shield", () => {
  const game = galaxy.newGame();
  galaxy.launch(game, { wave: () => 0.9, drops: () => 0, fragments: () => 0.5, fire: () => 0.5 }, true);
  for (let pick = 0; pick < 20; pick += 1) {
    game.random.drops = (() => { let call = 0; return () => (call++ ? pick / 20 : 0); })();
    game.queue = ["rock"];
    game.rocks = [{ ...rockOnShip(game), x: 0, z: -6 }];
    game.shots = [{ id: 1000 + pick, x: 0, z: -6, vx: 0, vz: 0 }];
    galaxy.stepGame(game, 1 / 60, idle);
  }
  assert.ok(game.powers.length > 0);
  assert.deepEqual(game.powers.filter(p => p.kind === "shield" || p.kind === "repair"), []);
});

const drive = { steer: 0, targetX: null, boost: false, brake: false };
function racing(armed) {
  const game = turbo.newGame();
  turbo.launch(game, undefined, armed);
  turbo.step(game, drive, 1 / 30, 3); // Past the solo countdown.
  assert.equal(game.phase, "playing");
  game.traffic = [];
  game.pickups = [];
  return game;
}

test("Turbo Rush Hardcore: the first crash wrecks the car", () => {
  const game = racing(true);
  assert.equal(game.hull, 1);
  game.traffic = [{ id: 1, kind: "sedan", paint: 0, x: game.x, s: game.distance, lane: 2, open: 0, target: 2, signal: 0, changer: false, passed: false }];
  turbo.step(game, drive, 1 / 30);
  assert.equal(game.hull, 0);
  assert.equal(game.phase, "wrecking");
});

test("Turbo Rush Hardcore doubles the whole score but not the distance", () => {
  const normal = racing(false);
  const hard = racing(true);
  for (let frame = 0; frame < 60; frame += 1) {
    for (const game of [normal, hard]) {
      game.traffic = [];
      turbo.step(game, drive, 1 / 30);
    }
  }
  assert.equal(hard.distance, normal.distance);
  assert.equal(hard.score, normal.score * 2);
  hard.distance = turbo.CHECKPOINT - 0.01;
  hard.traffic = [];
  hard.events = [];
  turbo.step(hard, drive, 1 / 30);
  assert.equal(hard.events.find(e => e.type === "checkpoint").points, 1000);
  assert.equal(hard.score, Math.floor(hard.distance + hard.bonus) * 2);
});

test("Cricket Smash Hardcore gives your side one wicket and the computer all ten", () => {
  const out = { runs: 0, out: true };
  assert.equal(score([out], 6, "Batting", null, true).done, true);
  assert.equal(score([out], 6, "Batting", null, true).wickets, 1);
  assert.equal(score([out], 6, "Bowling", null, true).done, false);
  assert.equal(score([out], 6, "Batting", null, false).done, false);
  const chase = score([out], 6, "Batting", { runs: 12, lost: 2, deliveries: 36 }, true);
  assert.equal(chase.complete, true);
  assert.equal(chase.won, false);
});

test("a doubled best-case Cricket score stays inside the server limit of 1000", () => {
  // cricketScore is runs + 2 per six + 10 for a win: six overs of sixes at most.
  const best = 36 * 6 + 2 * 36 + 10;
  assert.equal(points(best, true), 596);
});

test("Space on the focused lever flips it instead of starting the run", () => {
  const lever = { tagName: "DIV", getAttribute: name => (name === "role" ? "switch" : null) };
  assert.equal(canUseSpacebarShortcut({ code: "Space", target: lever }, { doc: null }), false);
});
