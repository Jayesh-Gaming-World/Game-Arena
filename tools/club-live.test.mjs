import assert from "node:assert/strict";
import test from "node:test";
import { Match } from "../client/src/club/match.ts";
import { SharedTable } from "../client/src/club/table.ts";

function frame(table, overrides = {}) {
  return {
    seat: 0,
    phase: "live",
    paused: false,
    epoch: 4,
    ack: 7,
    countdown: 0,
    reason: "",
    table: {
      phase: "ready",
      turn: 0,
      score: [3, 1],
      seconds: 6,
      winner: null,
      message: "",
      ...table,
    },
    ...overrides,
  };
}

const spin = {
  paddles: [90, 250],
  x: 90,
  depth: 0,
  dir: 1,
  pace: 0,
  from: 90,
  targetX: 90,
  shotSpin: 0,
  rally: 0,
  best: 2,
};
const pool = {
  balls: new Match("pool").balls,
  angle: -1,
  power: 60,
  spin: 1,
  shots: 3,
};

test("Both ends of a Spin Clash rally mirror position, curve, scores and smash eligibility", () => {
  const flight = {
    ...spin,
    phase: "flight",
    pace: 1,
    depth: 0.75,
    x: 241,
    from: 120,
    targetX: 253,
    shotSpin: 1,
    rally: 2,
  };
  const near = new SharedTable(new Match("spin"));
  const far = new SharedTable(new Match("spin"));
  near.receive(frame(flight), 100, 0);
  far.receive(frame(flight, { seat: 1 }), 100, 0);
  const a = near.match,
    b = far.match;
  assert.deepEqual(
    [b.paddle, b.enemy, b.depth, b.dir, b.cue.x],
    [110, 270, 0.25, -1, 119],
  );
  assert.deepEqual(
    [b.from, b.targetX, b.shotSpin, b.you, b.them],
    [240, 107, -1, 1, 3],
  );
  assert.equal(near.canPlay, false);
  assert.equal(far.canPlay, true);
  far.input(true);
  assert.equal(far.pending.action, "smash");
  for (const now of [110, 195, 900]) {
    near.paint(now);
    far.paint(now);
    assert.ok(Math.abs(a.cue.x + b.cue.x - 360) < 1e-8);
    assert.equal(a.depth + b.depth, 1);
  }
  assert.equal(a.depth, 0.87); // prediction stops after 120 ms
  assert.equal(b.rally, 2);
});

test("Pending serves survive an older acknowledgement but expire on rally change", () => {
  const t = new SharedTable(new Match("spin"));
  t.receive(frame(spin), 0, 10);
  t.input(true);
  const serve = t.pending;
  assert.deepEqual([serve.action, serve.seq, serve.epoch], ["serve", 8, 4]);
  t.match.aim(135, 0);
  t.input();
  t.receive(frame(spin), 20, 10);
  assert.equal(t.pending, serve);
  assert.equal(t.canPlay, false);
  t.receive(frame({ ...spin, phase: "flight", pace: 1 }, { epoch: 5 }), 40, 10);
  assert.equal(t.pending.action, "move");
  assert.equal(t.pending.epoch, 5);
  assert.equal(t.pending.paddle, 135);
  assert.equal(t.match.paddle, 135);
  t.receive(frame({ ...spin, phase: "flight" }, { epoch: 5, ack: 9 }), 65, 10);
  assert.equal(t.pending, undefined);
});

test("Receiving player can move before serve and keep the latest unacknowledged movement", () => {
  const t = new SharedTable(new Match("spin"));
  t.receive(frame(spin, { seat: 1 }), 0, 10);
  t.input(true);
  assert.equal(t.pending, undefined);
  t.match.aim(127, 0);
  t.input();
  t.match.aim(149, 0);
  t.input();
  const flight = { ...spin, phase: "flight", pace: 1 };
  t.receive(frame(flight, { seat: 1, epoch: 5, ack: 8 }), 20, 10);
  assert.equal(t.pending.action, "move");
  assert.equal(t.pending.paddle, 149);
  assert.equal(t.pending.seq, 9);
  t.receive(frame(flight, { seat: 1, epoch: 5, ack: 9 }), 40, 10);
  assert.equal(t.pending, undefined);
});

test("Pool locks the cue during countdown, opponent turns, pauses and unconfirmed shots", () => {
  const t = new SharedTable(new Match("pool"));
  for (const f of [
    frame(pool, { phase: "countdown" }),
    frame({ ...pool, turn: 1 }),
    frame(pool, { paused: true }),
  ]) {
    t.receive(f, 0, 0);
    t.input();
    t.input(true);
    assert.equal(t.canAim, false);
    assert.equal(t.pending, undefined);
  }
  t.receive(frame(pool, { epoch: 5 }), 10, 0);
  t.match.angle = 0.5;
  t.input();
  assert.equal(t.pending.action, "aim");
  t.receive(frame(pool, { epoch: 5, ack: 8 }), 20, 0);
  assert.equal(t.match.angle, 0.5);
  t.input(true);
  assert.equal(t.pending.action, "shoot");
  assert.equal(t.canPlay, false);
  t.receive(frame({ ...pool, phase: "flight" }, { epoch: 6, ack: 9 }), 30, 0);
  assert.equal(t.pending, undefined);
  assert.equal(t.canAim, false);
});

test("Pool predictions respect cushions without changing server positions or awarding a pot", () => {
  const t = new SharedTable(new Match("pool"));
  const balls = [
    { n: 0, x: 60, y: 34, vx: -500, vy: -250, out: false },
    { n: 1, x: 120, y: 100, vx: 200, vy: 0, out: false },
  ];
  const flight = { ...pool, phase: "flight", balls };
  t.receive(frame(flight), 100, 0);
  t.paint(400);
  assert.deepEqual(
    t.match.balls.map((b) => [b.x, b.y, b.out]),
    [
      [58, 32, false],
      [127, 100, false],
    ],
  );
  assert.equal(balls[0].x, 60);
  assert.equal(t.match.you, 3);
  t.receive(frame(flight, { paused: true }), 500, 10);
  t.paint(700);
  assert.deepEqual(t.match.balls, balls);
});

test("A swipe delayed past contact retries only the paddle move and ignores older frames", () => {
  const t = new SharedTable(new Match("spin"));
  const incoming = {
    ...spin,
    phase: "flight",
    paddles: [180, 180],
    x: 200,
    depth: 0.935,
    pace: 1.1,
  };
  const outgoing = { ...incoming, dir: -1, rally: 1, pace: 1.17 };
  const before = frame(incoming, { seat: 1 });
  t.receive(before, 850, 0);
  t.match.aim(120, 0);
  t.input(true);
  assert.equal(t.pending.action, "smash");
  t.receive(frame(outgoing, { seat: 1, epoch: 5 }), 950, 100);
  assert.equal(t.match.paddle, 120);
  assert.equal(t.pending.action, "move");
  assert.equal(t.pending.seq, 9);
  assert.equal(t.pending.paddle, 120);
  t.receive(before, 965, 100);
  assert.equal(t.frame.epoch, 5);
  assert.equal(t.match.dir, 1);
  t.receive(
    frame({ ...outgoing, paddles: [180, 240] }, { seat: 1, epoch: 5, ack: 9 }),
    1010,
    60,
  );
  assert.equal(t.pending, undefined);
  assert.equal(t.match.paddle, 120);
  t.receive(frame(outgoing, { seat: 1, epoch: 5, ack: 7 }), 1040, 60);
  assert.equal(t.match.paddle, 120);
});

test("Pool paints intermediate positions on slow links, snapping on rebounds and pockets", () => {
  const t = new SharedTable(new Match("pool"));
  const sample = (x, vx, out = false) =>
    frame({
      ...pool,
      phase: "flight",
      balls: [{ n: 0, x, y: 90, vx, vy: 0, out }],
    });
  t.receive(sample(70, 500), 0, 80);
  t.paint(65);
  const next = sample(110, 500);
  t.receive(next, 80, 80);
  t.paint(80);
  let previous = t.match.cue.x;
  for (let ms = 96; ms <= 160; ms += 16) {
    t.paint(ms);
    assert.ok(t.match.cue.x > previous && t.match.cue.x - previous < 12);
    previous = t.match.cue.x;
  }
  assert.equal(next.table.balls[0].x, 110);
  assert.equal(t.match.cue.x, 127.5);
  t.receive(sample(290, -200), 240, 80);
  t.paint(241);
  assert.ok(t.match.cue.x >= 283 && t.match.cue.x <= 290);
  t.receive(sample(312, 0, true), 320, 80);
  t.paint(340);
  assert.equal(t.match.cue.out, true);
  assert.equal(t.match.cue.x, 312);
});

test("Pool does not extrapolate into a nearby ball or a missing player's pause", () => {
  const t = new SharedTable(new Match("pool"));
  const balls = [
    { n: 0, x: 80, y: 100, vx: 500, vy: 0, out: false },
    { n: 3, x: 108, y: 100, vx: 0, vy: 0, out: false },
  ];
  const shot = { ...pool, phase: "flight", balls };
  t.receive(frame(shot), 0, 80);
  t.paint(60);
  assert.deepEqual(t.match.balls, balls);
  t.receive(frame(shot, { paused: true }), 80, 80);
  t.paint(350);
  assert.deepEqual(t.match.balls, balls);
});

test("Pool holds a trailing ball when the ball ahead is blocked by a third", () => {
  const t = new SharedTable(new Match("pool"));
  const balls = [90, 114, 145, 200].map((x, n) => ({
    n, x, y: 100, vx: n === 2 ? 0 : 500, vy: 0, out: false,
  }));
  t.receive(frame({ ...pool, phase: "flight", balls }), 0, 80);
  t.paint(45);
  assert.deepEqual(t.match.balls.slice(0, 3), balls.slice(0, 3));
  assert.ok(t.match.balls[3].x > 200);
});

test("Spin moves between 160ms packets and stops at the baseline until contact is confirmed", () => {
  const t = new SharedTable(new Match("spin"));
  const sample = (depth) =>
    frame({ ...spin, phase: "flight", depth, pace: 1, from: 90, targetX: 220 });
  t.receive(sample(0.1), 0, 160);
  t.receive(sample(0.26), 160, 160);
  t.paint(255);
  const mid = t.match.depth;
  t.paint(305);
  assert.ok(t.match.depth > mid && t.match.depth < 0.5);
  t.receive(sample(0.93), 320, 160);
  t.paint(1200);
  assert.equal(t.match.depth, 1);
  assert.equal(t.match.dir, 1);
  assert.equal(t.match.rally, 0);
  assert.equal(t.match.cue.x, 220);
});

test("a shared pause holds the authority frame and ignores an in-flight pre-pause packet", () => {
  const table = new SharedTable(new Match("spin"));
  table.receive(frame(spin), 0, 0);
  table.input(true);
  assert.equal(table.pending.action, "serve");

  const rally = { ...spin, phase: "flight", pace: 1, depth: .3, x: 100 };
  const paused = frame(rally, {
    paused: true,
    epoch: 5,
    pauseRevision: 1,
    pauseState: { by: 1, ready: [false, false] },
  });
  table.receive(paused, 50, 0);
  assert.equal(table.pending, undefined);
  assert.equal(table.canAim, false);
  table.paint(5000);
  assert.equal(table.match.depth, .3);
  assert.equal(table.receive(frame(rally), 5001, 0), false);
  assert.equal(table.frame.phase, "live");
  assert.equal(table.frame.paused, true);

  const live = frame(rally, { epoch: 7, pauseRevision: 3, pauseState: null });
  table.receive(live, 5002, 0);
  table.paint(5052);
  assert.equal(table.match.depth, .35);
  assert.equal(table.receive(paused, 5102, 0), false);
  assert.equal(table.frame.paused, false);
});
