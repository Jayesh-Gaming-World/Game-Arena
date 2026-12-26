import test from "node:test";
import assert from "node:assert/strict";
import {
  duelGoals, duelShot, lockPower, newGame, newInput, replayDuelKick, start, startDuel, step,
} from "../client/src/penalty/game.ts";

function match() {
  const game = newGame();
  startDuel(game, "penalty-room");
  return game;
}

const left = [-2650, 550, 720, 0];

test("Penalty Kings waits for two ordered, revealed choices, then plays exactly once", () => {
  const g = match();
  const keeper = { seat: 1, data: [0] };
  const kick = { seat: 0, data: left };
  for (const events of [[keeper], [kick, keeper], [{ seat: 1, data: [] }, kick]]) {
    assert.equal(replayDuelKick(g, events), false);
    assert.equal(g.phase, "aim");
    assert.equal(g.shot, null);
  }
  assert.ok(replayDuelKick(g, [keeper, kick]));
  assert.equal(replayDuelKick(g, [keeper, kick]), false);
  assert.equal(g.shot.outcome, "saved");
  const other = match();
  assert.ok(replayDuelKick(other, [{ seat: 1, data: [3] }, kick]));
  assert.equal(other.shot.outcome, "goal");
  assert.equal(other.shot.tx, g.shot.tx);
  assert.equal(other.shot.ty, g.shot.ty);
});

test("All six dives cover their zone, including the middle and both heights", () => {
  for (let zone = 0; zone < 6; zone++) {
    const g = match();
    const data = [(zone % 3 - 1) * 2650, zone < 3 ? 550 : 1920, 720, 0];
    assert.ok(replayDuelKick(g, [{ seat: 1, data: [zone] }, { seat: 0, data }]));
    assert.equal(g.shot.outcome, "saved");
  }
});

test("Five alternating kicks each give identical replays and separate scores across frame rates", () => {
  const events = [];
  const players = [match(), match()];
  for (let i = 0; i < 10; i++) {
    const seat = i % 2;
    events.push({ seat: 1 - seat, data: [seat === 0 ? 5 : 0] }, { seat, data: left });
    for (const [index, g] of players.entries()) {
      assert.ok(replayDuelKick(g, events));
      const input = newInput();
      const results = [];
      for (let j = 0; j < 300 && !["aim", "over"].includes(g.phase); j++) {
        results.push(...step(g, input, index === 0 ? 1 / 60 : 1 / 24));
      }
      assert.equal(results.filter(e => e.type === "result").length, 1);
      assert.equal(results.find(e => e.type === "result").final, i === 9);
      assert.equal(g.phase, i === 9 ? "over" : "aim");
      assert.equal(replayDuelKick(g, events), false);
    }
    assert.deepEqual(players[0].last, players[1].last);
    assert.deepEqual(players[0].crown, players[1].crown);
    assert.deepEqual(players[0].results, players[1].results);
  }
  const resumed = match();
  startDuel(resumed, "penalty-room", [...events.slice(0, 18), { seat: 0, data: [] }]);
  assert.deepEqual(resumed.results, players[0].results.slice(0, 9));
  assert.equal(resumed.phase, "aim");
  assert.ok(replayDuelKick(resumed, events));
  assert.deepEqual(resumed.shot, players[0].last);
  assert.equal(duelGoals(players[0].results, 0), 5);
  assert.equal(duelGoals(players[1].results, 1), 0);
});

test("The shot uses integer thousandths and waits for the server, solo still fires immediately", () => {
  const g = match();
  assert.equal(duelShot(g), null);
  const path = { ready: true, target: { x: -4.1, y: 2.75 }, curve: -2.6 };
  g.draw = { mode: "locked", path };
  g.phase = "charging";
  g.power = 0.97993;
  assert.deepEqual(duelShot(g), [-4100, 2750, 980, -2600]);
  assert.equal(g.shot, null);
  start(g);
  assert.equal(g.duelRoom, undefined);
  g.draw = { mode: "locked", path };
  g.phase = "charging";
  assert.ok(lockPower(g));
  assert.equal(g.phase, "runup");
});
