import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import {
  ballsLeft, bowl, contact, currentRole, onlineBall, releaseEvent, resolve, score,
  strokeEvent, sweetSpot, windup,
} from "../client/src/cricket/match.ts";

test("A bowler's timed delivery and a batter's aim survive the shared event log", () => {
  const sent = releaseEvent("Spin", -1, 0.6513);
  assert.deepEqual(sent, [2, -1, 651]);
  const { delivery } = onlineBall(sent);
  assert.deepEqual(delivery, bowl("Spin", -1, 0.651));
  const played = strokeEvent("Loft", sweetSpot(delivery), -1.4568);
  assert.deepEqual(played, [2, Math.round(sweetSpot(delivery) * 1000), -1457]);
  const replay = onlineBall(...JSON.parse(JSON.stringify([sent, played])));
  assert.deepEqual(replay.delivery, delivery);
  const shot = resolve(replay.delivery, replay.swing);
  assert.equal(shot.direction, -1.457);
  assert.equal(shot.timing, "Perfect");
  assert.equal(shot.runs, 6);
});

test("Late releases clamp to windup and an explicit miss never generates a computer swing", () => {
  const sent = releaseEvent("Yorker", 1, windup + 0.03);
  assert.deepEqual(sent, [1, 1, 850]);
  assert.deepEqual(strokeEvent(), [0, 0, 4000]);
  const miss = onlineBall(sent, strokeEvent());
  assert.equal(miss.swing, undefined);
  assert.equal(resolve(miss.delivery, miss.swing).runs, 0);
  const automatic = onlineBall(sent, strokeEvent("Drive", sweetSpot(miss.delivery)));
  assert.equal(automatic.swing.aim, undefined);
  assert.equal(resolve(automatic.delivery, automatic.swing).runs, 4);
});

test("Both players reconstruct two six-ball innings, alternate roles and agree on the winner", () => {
  const events = [];
  for (let i = 0; i < 12; i++) {
    const ball = releaseEvent("Pace", 0, 0.68);
    const { delivery } = onlineBall(ball);
    const swing = i < 6 ? strokeEvent("Loft", sweetSpot(delivery)) : strokeEvent();
    assert.ok(contact(delivery) < 2.4);
    events.push(ball, swing);
  }
  for (const seat of [0, 1]) {
    const firstRole = seat === 0 ? "Batting" : "Bowling";
    const results = Array.from({ length: 12 }, (_, i) => {
      const { delivery, swing } = onlineBall(events[i * 2], events[i * 2 + 1]);
      return resolve(delivery, swing);
    });
    assert.equal(score(results.slice(0, 5), 1, firstRole).done, false);
    const first = score(results.slice(0, 6), 1, firstRole);
    assert.equal(first.done, true);
    assert.equal(first.complete, false);
    assert.equal(first.runs, 36);
    const chase = score(results.slice(6), 1, currentRole(firstRole, first), first);
    assert.equal(chase.runs, 0);
    assert.equal(chase.complete, true);
    assert.equal(chase.won, seat === 0);
  }
});

test("The scoreboard counts one remaining ball in the singular", () => {
  assert.equal(ballsLeft(1), "1 ball left");
  assert.equal(ballsLeft(0), "0 balls left");
  assert.equal(ballsLeft(2), "2 balls left");
  const view = readFileSync(new URL("../client/src/cricket/CricketSmash.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(view, /" balls left"/);
});
