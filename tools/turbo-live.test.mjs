// Feedback #127: both players of an online Turbo Rush race share one road and see each other.
import assert from "node:assert/strict";
import test from "node:test";
import { launch, LANES, newGame, playFrame, step, TRAFFIC_SPEED } from "../client/src/turbo.ts";
import { rivalGap, rivalOpacity, RivalTrack } from "../client/src/turboRival.ts";

function stream(seed) {
  return () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
}
const idle = { steer: 0, targetX: null, boost: false, brake: false };
const course = (seed, clock) => ({ traffic: stream(seed), pickups: stream(seed + 1), clock });

/** Drives for `seconds` without ever wrecking, at a frame rate and style of its own. */
function drive(seed, seconds, { fps = 60, input = idle, late = 0, online = true, watch } = {}) {
  const game = newGame();
  let wall = late;
  launch(game, online ? course(seed, () => wall) : undefined);
  while (wall < seconds) {
    wall += 1 / fps;
    game.safe = 9; // Look at the road, not at this driver's skill.
    step(game, typeof input === "function" ? input(game) : input, 1 / fps, 1 / fps);
    game.events.length = 0;
    watch?.(game, wall);
  }
  return game;
}
const road = game => game.traffic
  .map(car => ({ base: car.base, kind: car.kind, paint: car.paint, x: +car.x.toFixed(3), s: car.s }))
  .sort((a, b) => a.base - b.base || a.x - b.x);

test("two players see the same traffic at the same moment, however they drive", () => {
  for (const seed of [1, 77, 4242]) {
    for (const seconds of [5, 30, 60, 89]) {
      const fast = road(drive(seed, seconds, { fps: 60, input: { ...idle, steer: 1, boost: true } }));
      const slow = road(drive(seed, seconds, { fps: 48, late: 0.25, input: { ...idle, brake: seconds > 20 && seconds < 40 } }));
      const shared = fast.filter(a => slow.some(b => b.base === a.base));
      for (const a of shared) {
        const b = slow.find(other => other.base === a.base);
        assert.equal(b.kind, a.kind);
        assert.equal(b.paint, a.paint);
        assert.ok(Math.abs(a.s - b.s) < 0.6, `seed ${seed} at ${seconds}s: ${Math.abs(a.s - b.s)} m apart`);
        assert.ok(Math.abs(a.x - b.x) < 0.2, `seed ${seed} at ${seconds}s: different lane`);
      }
      if (seconds === 5) assert.ok(shared.length > 4, "both players have the same cars in view");
    }
  }
});

test("a slow device drives as far as a fast one and keeps the shared road", () => {
  const run = fps => {
    const game = newGame();
    let wall = 0;
    launch(game, course(8, () => wall));
    while (wall < 30) {
      wall += 1 / fps;
      game.safe = 9;
      playFrame(game, idle, 1 / fps);
    }
    return game;
  };
  const fast = run(60);
  for (const fps of [2, 5, 12, 24]) {
    const slow = run(fps);
    assert.ok(Math.abs(slow.distance / fast.distance - 1) < 0.03, `${fps} fps drove ${slow.distance.toFixed(0)} of ${fast.distance.toFixed(0)} m`);
    assert.ok(Math.abs(slow.raceTime - 30) < 0.6);
    assert.ok(slow.traffic.length > 4);
  }
  const solo = newGame();
  launch(solo);
  playFrame(solo, idle, 0.2);
  assert.ok(Math.abs(solo.timer - 2.2) < 1e-9, "solo timing is unchanged");
});

test("bottles are in the same places for both players", () => {
  const places = input => {
    const found = new Map();
    drive(9, 60, { input, watch: game => game.pickups.forEach(p => found.set(p.s, p.x)) });
    return [...found];
  };
  const a = places({ ...idle, steer: 1 });
  const b = places({ ...idle, steer: -1, boost: true });
  const n = Math.min(a.length, b.length);
  assert.ok(n > 5);
  assert.deepEqual(a.slice(0, n), b.slice(0, n));
});

test("an online road is about as busy as a solo one", () => {
  const meets = online => {
    let passed = 0;
    for (let seed = 1; seed <= 12; seed += 1) {
      const seen = new Set();
      drive(seed * 31, 90, { online, watch: game => {
        for (const car of game.traffic) if (car.s < game.distance && !seen.has(car.id)) seen.add(car.id);
      } });
      passed += seen.size;
    }
    return passed / 12;
  };
  const ratio = meets(true) / meets(false);
  assert.ok(ratio > 0.8 && ratio < 1.25, `online passes ${ratio.toFixed(2)} times as many cars`);
});

test("every online row keeps its open lane clear, through all lane changes", () => {
  let changes = 0;
  for (let seed = 1; seed <= 20; seed += 1) {
    drive(seed, 88, { fps: 30, watch: game => {
      for (const car of game.traffic) {
        if (car.changeAt !== undefined && car.lane === car.target) changes += 1;
        assert.ok(Math.abs(car.x - LANES[car.open]) > 1.7, "a car blocks the open lane");
        assert.notEqual(car.target, car.open);
      }
    } });
  }
  assert.ok(changes > 0, "some cars do change lane");
});

test("a crash removes a car for good and only for that player", () => {
  const game = newGame();
  let wall = 0;
  launch(game, course(5, () => wall));
  let crashed = false;
  while (wall < 40 && !crashed) {
    wall += 1 / 60;
    const next = game.traffic.filter(car => car.s > game.distance).sort((a, b) => a.s - b.s)[0];
    step(game, { ...idle, targetX: next?.x ?? null }, 1 / 60, 1 / 60);
    crashed = game.events.splice(0).some(event => event.type === "crash");
  }
  assert.ok(crashed);
  const count = game.traffic.length;
  assert.ok(game.traffic.every(car => car.s > game.distance - 40));
  step(game, idle, 1 / 60, 1 / 60);
  assert.ok(game.traffic.length <= count + 3);
});

test("the race clock eases small errors and catches up after a hidden tab without a crash", () => {
  const game = newGame();
  let wall = 0.3;
  launch(game, course(3, () => wall));
  step(game, idle, 1 / 60, 1 / 60);
  step(game, idle, 1 / 60, 1 / 60);
  assert.ok(Math.abs(game.raceTime - wall) < 0.02, "starts on the match clock");
  const before = game.raceTime;
  wall += 0.2;
  step(game, idle, 1 / 60, 1 / 60);
  assert.ok(game.raceTime - before < 0.03, "no visible jump in the traffic");
  wall += 8;
  step(game, idle, 1 / 60, 1 / 60);
  assert.ok(Math.abs(game.raceTime - wall) < 0.05);
  assert.ok(game.safe >= 1.4);
});

test("solo runs keep their own traffic", () => {
  const game = drive(1, 20, { online: false });
  assert.equal(game.course, undefined);
  assert.equal(game.raceTime, 0);
  assert.ok(game.traffic.length > 3 && game.traffic.every(car => car.base === undefined));
});

const pose = (s, extra = {}) => ({ s, x: 1.8, v: 50, vx: 0, boost: false, wrecked: false, ...extra });

test("a rival is drawn where it is now, smoothly, with lag and uneven updates", () => {
  for (const lag of [0.05, 0.15, 0.35]) {
    let time = 0;
    const track = new RivalTrack(() => time);
    let next = 0;
    let previous;
    const waiting = [];
    let turn = 0;
    while (time < 12) {
      time += 1 / 60;
      if (time >= next) {
        waiting.push({ due: time + lag, at: time });
        next = time + [0.14, 0.22, 0.3][turn++ % 3];
      }
      while (waiting[0]?.due <= time) {
        const { at } = waiting.shift();
        track.push(pose(50 * at), at, time - at);
      }
      const view = track.advance(1 / 60);
      if (time < 1.5) continue;
      assert.ok(Math.abs(view.s - 50 * time) < 2, `lag ${lag}: ${(view.s - 50 * time).toFixed(2)} m off`);
      if (previous !== undefined) {
        assert.ok(view.s > previous, "never moves backwards");
        assert.ok(view.s - previous < 1.6, "never jumps");
      }
      previous = view.s;
    }
  }
});

test("old or repeated updates are ignored", () => {
  let now = 0;
  const track = new RivalTrack(() => now);
  track.push(pose(500), 10, 0);
  now += 0.1;
  track.advance(0.1);
  track.push(pose(100), 4, 0);
  now += 0.1;
  assert.ok(track.advance(0.1).s > 490);
});

test("a silent rival coasts, fades out and comes back", () => {
  let now = 0;
  const track = new RivalTrack(() => now);
  const frames = count => {
    for (let i = 0; i < count; i += 1) {
      now += 1 / 60;
      track.advance(1 / 60);
    }
  };
  track.push(pose(0), 1, 0);
  frames(60);
  assert.equal(track.view.alpha, 1);
  frames(300);
  assert.equal(track.view.alpha, 0);
  assert.ok(track.view.s <= 50 * 3.1, "does not drive off for ever");
  track.push(pose(300), 6, 0);
  frames(60);
  assert.equal(track.view.alpha, 1);
});

test("a freshly received rival is not aged by an earlier rendering stall", () => {
  let now = 0;
  const track = new RivalTrack(() => now);
  track.push(pose(0), 0, 0);
  for (let i = 0; i < 60; i += 1) {
    now += 1 / 60;
    track.advance(1 / 60);
  }
  now += 4.15;
  track.push(pose(250), 5.05, 0.1);
  now += 0.05;
  const view = track.advance(4.2);
  assert.equal(view.alpha, 1, "the newly received rival remains visible");
  assert.ok(Math.abs(view.s - 257.5) < 0.01, "only age the pose after it was received");

  const before = view.s;
  now += 30; // wall time during a paused game must not age the rival
  now += 1 / 60;
  assert.ok(track.advance(1 / 60).s - before < 2);
  for (let i = 0; i < 300; i += 1) {
    now += 1 / 60;
    track.advance(1 / 60);
  }
  assert.equal(track.view.alpha, 0, "a genuinely silent rival still fades");
});

test("a pause does not age the rival", () => {
  let now = 0;
  const track = new RivalTrack(() => now);
  track.push(pose(100), 2, 0);
  now += 0.5;
  track.advance(0.5);
  const s = track.view.s;
  // No frames are drawn during a pause. The next one carries on from there.
  now += 30 + 1 / 60;
  assert.ok(track.advance(1 / 60).s - s < 2);
  assert.ok(track.view.alpha > 0);
});

test("the rival turns see-through when it overlaps and never blocks the camera from behind", () => {
  assert.equal(rivalOpacity(40, 0), 1);
  assert.equal(rivalOpacity(0, 0), 0.35);
  assert.equal(rivalOpacity(0, 3.6), 1);
  assert.equal(rivalOpacity(-8, 0), 0);
  for (let ahead = -20; ahead < 60; ahead += 0.5) {
    const value = rivalOpacity(ahead, 1);
    assert.ok(value >= 0 && value <= 1);
  }
});

test("the gap reads from this player's side", () => {
  assert.equal(rivalGap(1), "Rival alongside");
  assert.equal(rivalGap(42), "Rival 40 m ahead ▲");
  assert.equal(rivalGap(-233), "Rival 230 m behind ▼");
  assert.equal(rivalGap(-233, true), "Rival ▼ 230 m");
  assert.equal(rivalGap(0, true), "Rival level");
  assert.equal(rivalGap(1847), "Rival 1850 m ahead ▲");
  assert.equal(rivalGap(-1847), "Rival 1850 m behind ▼");
  assert.equal(rivalGap(1847, true), "Rival ▲ 1850 m");
  assert.equal(rivalGap(-1847, true), "Rival ▼ 1850 m");
});
