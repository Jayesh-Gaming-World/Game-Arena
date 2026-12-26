import test from "node:test";
import assert from "node:assert/strict";
import { Match, course } from "../client/src/club/match.ts";

function run(m) {
  for (
    let i = 0;
    i < 2000 && (m.phase === "flight" || (m.cpu && m.phase === "ready"));
    i++
  )
    m.tick();
  assert.notEqual(m.phase, "flight");
}
test("Archery compensates for drop, closes after six and freezes results", () => {
  const m = new Match("arrow");
  m.aim(180, 195);
  m.fire();
  run(m);
  assert.equal(m.score, 10);
  for (let i = 1; i < 6; i++) {
    m.fire();
    run(m);
  }
  assert.equal(m.phase, "end");
  m.fire();
  m.tick();
  assert.equal(m.shots, 6);
});
test("Pool breaks, transfers momentum and lets CPU take a turn", () => {
  const m = new Match("pool");
  m.fire();
  run(m);
  assert.equal(m.shots, 2);
  assert.equal(m.cpu, false);
  assert.ok(m.balls.every((b) => Number.isFinite(b.x + b.y)));
  assert.ok(m.balls.some((b) => b.n > 0 && b.y > 175));
});
test("Sinking the eight before clearing your group loses the solo rack", () => {
  const m = new Match("pool");
  const eight = m.balls.find((b) => b.n === 8);
  eight.x = 48;
  eight.y = 22;
  m.fire();
  m.tick();
  assert.equal(m.phase, "end");
  assert.equal(m.message, "Rack lost");
});
test("Golf offers 18 playable tees, par scoring and stroke cap", () => {
  const m = new Match("golf", true);
  m.fire();
  run(m);
  assert.equal(m.hole, 1);
  assert.equal(m.score, 150);
  for (let i = 1; i < 18; i++) {
    assert.ok(course(i, 0).blocks.length);
    m.strokes = 6;
    m.power = 5;
    m.fire();
    run(m);
  }
  assert.equal(m.phase, "end");
  assert.equal(m.card.length, 18);
});
test("Spin Clash missed returns end at five and accurate returns score", () => {
  const m = new Match("spin");
  for (let i = 0; i < 5; i++) {
    m.paddle = 180;
    m.fire();
    for (let j = 0; j < 500 && m.phase === "flight"; j++) {
      if (m.dir < 0) m.aim(m.targetX > 180 ? 30 : 330, 0);
      m.tick();
    }
  }
  assert.equal(m.phase, "end");
  const n = new Match("spin");
  n.fire();
  for (let j = 0; j < 250; j++) {
    n.aim(n.cue.x, 0);
    n.tick();
  }
  assert.ok(n.score > 0);
});
