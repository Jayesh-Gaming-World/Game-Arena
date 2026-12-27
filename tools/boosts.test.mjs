// Arena Boosts: catalog parity with the server, chip states and each game's boost rules.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { BOOST_PRICES_AC, BOOST_RUN_CAPS, GAME_BOOSTS, boostStatus, newBoostId } from "../client/src/boosts/catalog.ts";
import { HOT_HAND_SHOTS, IDEAL_POWER, createPractice, releaseShot, retryMiss, startPractice, updatePractice, readPower } from "../client/src/freeThrow.ts";
import { extraLife, launch, newGame as newRace, step, MAX_HULL } from "../client/src/turbo.ts";
import { Match } from "../client/src/club/match.ts";
import { SWEET_HIGH, SWEET_LOW, canRetryKick, retryKick, newGame as newShootout, start, lockPower, step as kickStep } from "../client/src/penalty/game.ts";
import { bowl, contact, resolve, sweetSpot } from "../client/src/cricket/match.ts";
import { newMatch, simulate } from "../client/src/bowling/game.ts";

const read = path => readFileSync(new URL("../" + path, import.meta.url), "utf8");

test("the client catalog matches the server's prices, limits and games", () => {
  const server = read("backend/app/boosts.py");
  const table = name => Object.fromEntries([...server.match(new RegExp(name + " = \\{(.*)\\}"))[1]
    .matchAll(/"(\w+)": (\d+)/g)].map(([, key, value]) => [key, Number(value)]));
  assert.deepEqual(table("PRICES_AC"), BOOST_PRICES_AC);
  assert.deepEqual(table("RUN_CAPS"), BOOST_RUN_CAPS);
  const games = Object.fromEntries([...server.matchAll(/^    "(\w+)": \(([^)]*)\),$/gm)]
    .map(([, game, ids]) => [game, [...ids.matchAll(/"(\w+)"/g)].map(m => m[1]).sort()]));
  assert.deepEqual(games, Object.fromEntries(Object.entries(GAME_BOOSTS).map(([game, ids]) => [game, Object.keys(ids).sort()])));
});

test("a chip explains why it cannot be bought", () => {
  const base = { boost: "retry_shot", balance: 100, used: 0, ready: true };
  assert.deepEqual(boostStatus(base), { disabled: false, note: "2 left" });
  assert.deepEqual(boostStatus({ ...base, balance: 20 }), { disabled: true, note: "Need 15 more AC" });
  assert.deepEqual(boostStatus({ ...base, used: 2 }), { disabled: true, note: "Used up" });
  assert.deepEqual(boostStatus({ ...base, active: 2 }), { disabled: true, note: "Active · 2" });
  assert.deepEqual(boostStatus({ ...base, pending: true }), { disabled: true, note: "Buying…" });
  assert.equal(boostStatus({ ...base, ready: false }).disabled, true);
  assert.equal(boostStatus({ ...base, blocked: true }).disabled, true);
  assert.match(newBoostId(() => 0), /^[A-Za-z0-9_-]{8,64}$/);
  assert.match(newBoostId(), /^[A-Za-z0-9_-]{8,64}$/);
});

function miss(state) {
  state.lockedPower = 0.05;
  releaseShot(state);
  assert.equal(state.phase, "flying");
  for (let i = 0; i < 200 && state.phase === "flying"; i += 1) updatePractice(state, 0.05);
  assert.equal(state.phase, "result");
}

test("Fast Hoops Retry puts the missed shot back, but never the final one", () => {
  const state = createPractice();
  startPractice(state);
  releaseShot(state);
  state.powerTime = 0;
  miss(state);
  const { hoopX, hoopZ } = state;
  for (let i = 0; i < 40; i += 1) updatePractice(state, 0.05);
  assert.equal(state.shotIndex, 1);
  assert.equal(retryMiss(state), true);
  assert.deepEqual([state.shotIndex, state.phase, state.hoopX, state.hoopZ, state.makes], [0, "power", hoopX, hoopZ, 0]);
  assert.equal(retryMiss(state), false);
  state.shotIndex = 9;
  releaseShot(state);
  miss(state);
  assert.equal(retryMiss(state), false);
});

test("Hot Hand pulls power toward ideal for three shots and resets with the session", () => {
  const state = createPractice();
  startPractice(state);
  state.hotShots = HOT_HAND_SHOTS;
  releaseShot(state);
  const raw = readPower(0);
  assert.ok(Math.abs(state.lockedPower - IDEAL_POWER) < Math.abs(raw - IDEAL_POWER));
  assert.equal(state.hotShots, HOT_HAND_SHOTS - 1);
  startPractice(state);
  assert.equal(state.hotShots, 0);
});

test("Turbo Extra Life repairs or revives, and Nitro stays full while it lasts", () => {
  const game = newRace();
  launch(game);
  game.phase = "playing";
  assert.equal(extraLife(game), false);
  game.hull = 1;
  assert.equal(extraLife(game), true);
  assert.equal(game.hull, 2);
  Object.assign(game, { phase: "wrecking", hull: 0, timer: 1.8 });
  assert.equal(extraLife(game), true);
  assert.deepEqual([game.phase, game.hull], ["playing", 1]);
  assert.ok(game.hull <= MAX_HULL);
  Object.assign(game, { overdrive: 8, nitro: 1, traffic: [] });
  step(game, { steer: 0, targetX: null, boost: true, brake: false }, 0.1);
  assert.ok(game.nitro > 0.9 && game.overdrive < 8);
});

test("club Retry rewinds the player's turn and the CPU reply; Point Save removes one CPU point", () => {
  const pool = new Match("pool");
  assert.equal(pool.canRetry, false);
  const before = JSON.stringify(pool.balls);
  pool.fire();
  for (let i = 0; i < 6000 && !(pool.shots >= 2 && pool.phase === "ready" && !pool.cpu); i += 1) pool.tick();
  assert.equal(pool.retry(), true);
  assert.equal(JSON.stringify(pool.balls), before);
  assert.deepEqual([pool.shots, pool.score, pool.cpu, pool.canRetry], [0, 0, false, false]);
  const arrow = new Match("arrow");
  arrow.aim(20, 20);
  arrow.fire();
  for (let i = 0; i < 200 && arrow.phase === "flight"; i += 1) arrow.tick();
  assert.equal(arrow.retry(), true);
  assert.deepEqual(arrow.card, []);
  const spin = new Match("spin");
  assert.equal(spin.savePoint(), false);
  spin.them = 2;
  assert.equal(spin.savePoint(), true);
  assert.equal(spin.them, 1);
});

test("Penalty Retry replaces a missed kick and Sweet Strike keeps power in the green", () => {
  const game = newShootout();
  start(game);
  const shoot = () => {
    Object.assign(game, { phase: "charging", power: 0.98 });
    game.draw.mode = "locked";
    game.draw.path = { ready: true, target: { x: 30, y: 1 }, curve: 0, label: "", points: [] };
    assert.equal(lockPower(game), true);
  };
  shoot();
  const input = { target: null, pointer: null, stroke: null, drawnStroke: null, left: false, right: false, up: false, down: false };
  for (let i = 0; i < 400 && game.phase !== "result"; i += 1) kickStep(game, input, 0.05);
  assert.notEqual(game.results[0], "goal");
  assert.equal(canRetryKick(game), true);
  assert.equal(retryKick(game), true);
  assert.deepEqual([game.results.length, game.phase, game.score], [0, "aim", 0]);
  game.sweetKicks = 2;
  shoot();
  assert.ok(game.power >= SWEET_LOW && game.power <= SWEET_HIGH);
  assert.equal(game.sweetKicks, 1);
});

test("Power Bat hits a timed ball harder and leaves a missed swing alone", () => {
  const delivery = bowl("Pace", 0, 0.68);
  const swing = { stroke: "Drive", at: sweetSpot(delivery) };
  assert.ok(resolve(delivery, { ...swing, power: true }).pace > resolve(delivery, swing).pace);
  const late = { stroke: "Drive", at: contact(delivery) + 2 };
  assert.deepEqual(resolve(delivery, { ...late, power: true }), resolve(delivery, late));
});

test("Power Ball knocks down at least as many pins across a spread of shots", () => {
  const rack = newMatch(1).rack;
  let normal = 0;
  let power = 0;
  for (const start of [-0.8, -0.4, 0, 0.4, 0.8]) {
    for (const aim of [-0.6, -0.2, 0.2, 0.6]) {
      const shot = { start, aim, hook: 0, speed: 30 };
      normal += rack.length - simulate(shot, rack).left.length;
      power += rack.length - simulate(shot, rack, true).left.length;
    }
  }
  assert.ok(power > normal, `${power} vs ${normal}`);
});

test("every game offers boosts only outside online and shared-screen play", () => {
  const guards = {
    "client/App.tsx": /!hoops && !resultOpen/,
    "client/src/Bullseye.tsx": /!duel && !done && !waitingToStart \? \(\s*<BoostBar/,
    "client/src/GalaxyBlitz.tsx": /!duel && playing \? \(\s*<BoostBar/,
    "client/src/TurboRush.tsx": /!duel && \(hud\.phase === "playing" \|\| hud\.phase === "wrecking"\) \? \(\s*<BoostBar/,
    "client/src/penalty/PenaltyKings.tsx": /!duel && playing[^\n]*\(\s*<BoostBar/,
    "client/src/bowling/StrikeZone.tsx": /!duel&&!choosingMatch&&match\.cards\.length===1[^\n]*<BoostBar/,
    "client/src/cricket/CricketSmash.tsx": /!duel&&!setup&&!game\.done&&<BoostBar/,
    "client/src/hyperpuck/HyperPuck.tsx": /mode === "ai" && playing \? \(\s*<BoostBar/,
    "client/src/club/Club.tsx": /!duel && !replay && m\.phase !== "end" && \(\s*<BoostBar/,
  };
  for (const [path, guard] of Object.entries(guards)) {
    const source = read(path);
    assert.match(source, guard, path);
    assert.equal(source.match(/<BoostBar/g).length, 1, path);
  }
});
