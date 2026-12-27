import test from "node:test";
import assert from "node:assert/strict";
import { Match } from "../client/src/club/match.ts";
import {
  objectBallTrajectory,
  poolCueGuide,
} from "../client/src/club/aimTrajectory.ts";

const ball = (x, y, n, out = false) => ({ x, y, n, out });

test("cue guide stops on the first object ball and ignores sunk balls", () => {
  const cue = { x: 180, y: 374 };
  const balls = [
    ball(180, 374, 0),
    ball(180, 220, 1),
    ball(180, 300, 2, true),
  ];
  const guide = poolCueGuide(cue, -Math.PI / 2, balls);
  assert.equal(guide.hit?.n, 1);
  assert.ok(Math.hypot(guide.ghost.x - 180, guide.ghost.y - 220) < 22);
  assert.ok(guide.ghost.y > 220);
});

test("head-on aim sends the object ball straight along the cue line", () => {
  const cue = { x: 180, y: 374 };
  const balls = [ball(180, 374, 0), ball(180, 220, 1)];
  const path = objectBallTrajectory(cue, -Math.PI / 2, balls);
  assert.ok(path);
  assert.ok(Math.abs(path.dir.x) < 0.02);
  assert.ok(path.dir.y < -0.98);
  // Starts on the contact edge of the white ghost circle, toward the object ball.
  const guide = poolCueGuide(cue, -Math.PI / 2, balls);
  assert.ok(Math.abs(Math.hypot(path.start.x - guide.ghost.x, path.start.y - guide.ghost.y) - 10) < 0.01);
  assert.ok(path.start.y < guide.ghost.y);
  assert.ok(path.end.y < path.start.y);
  assert.ok(path.end.y >= 32 - 0.01);
});

test("cut shot follows the line of centers, not the cue direction", () => {
  const cue = { x: 180, y: 400 };
  const object = ball(188, 250, 3);
  const balls = [ball(180, 400, 0), object];
  const angle = -Math.PI / 2;
  const guide = poolCueGuide(cue, angle, balls);
  assert.equal(guide.hit?.n, 3);
  const path = objectBallTrajectory(cue, angle, balls);
  assert.ok(path);
  const nx = object.x - guide.ghost.x;
  const ny = object.y - guide.ghost.y;
  const nlen = Math.hypot(nx, ny);
  assert.ok(Math.abs(path.dir.x - nx / nlen) < 1e-6);
  assert.ok(Math.abs(path.dir.y - ny / nlen) < 1e-6);
  // A cut is not straight up the table.
  assert.ok(Math.abs(path.dir.x) > 0.05);
});

test("no trajectory when the cue points at a cushion instead of a ball", () => {
  const cue = { x: 180, y: 374 };
  const balls = [ball(180, 374, 0), ball(250, 180, 4)];
  const path = objectBallTrajectory(cue, -Math.PI / 2, balls);
  assert.equal(path, null);
  const guide = poolCueGuide(cue, Math.PI, balls);
  assert.equal(guide.hit, null);
});

test("trajectory stops at the next ball in the object ball's path", () => {
  const cue = { x: 180, y: 420 };
  const balls = [
    ball(180, 420, 0),
    ball(180, 300, 1),
    ball(180, 180, 2),
  ];
  const path = objectBallTrajectory(cue, -Math.PI / 2, balls);
  assert.ok(path);
  // Stops one contact-diameter before the blocker center.
  assert.ok(Math.abs(path.end.y - 200) < 3, String(path.end.y));
  assert.ok(path.end.y > 180);
});

test("trajectory stops at a cushion and stays inside the felt", () => {
  const cue = { x: 90, y: 250 };
  const balls = [ball(90, 250, 0), ball(90, 160, 5)];
  const path = objectBallTrajectory(cue, -Math.PI / 2, balls);
  assert.ok(path);
  assert.ok(path.end.y >= 31.9 && path.end.y <= 36, String(path.end.y));
  assert.ok(path.end.x >= 58 && path.end.x <= 302);
});

test("predicted object-ball direction matches the simulated collision", () => {
  const m = new Match("pool");
  // Clear the rack and place a clean cut so the first contact is unambiguous.
  m.balls = [
    { x: 180, y: 400, n: 0, vx: 0, vy: 0, out: false },
    { x: 196, y: 250, n: 1, vx: 0, vy: 0, out: false },
  ];
  m.angle = -Math.PI / 2;
  m.power = 80;
  const path = objectBallTrajectory(m.cue, m.angle, m.balls);
  assert.ok(path);
  m.fire();
  let seen = null;
  for (let i = 0; i < 800 && m.phase === "flight"; i++) {
    m.tick();
    const obj = m.balls[1];
    const speed = Math.hypot(obj.vx, obj.vy);
    if (speed > 20) {
      seen = { x: obj.vx / speed, y: obj.vy / speed };
      break;
    }
  }
  assert.ok(seen, "object ball never moved");
  const dot = seen.x * path.dir.x + seen.y * path.dir.y;
  assert.ok(dot > 0.98, "direction mismatch " + dot + " " + JSON.stringify({ seen, dir: path.dir }));
});
