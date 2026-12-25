import test from "node:test";
import assert from "node:assert/strict";
import { INTRO_ROAD_SPEED, WHEEL_RADIUS, newGame, wheelGroundSpeed } from "../client/src/turbo.ts";

test("start screen wheels roll with the scrolling intro road", () => {
  const game = newGame();
  assert.equal(game.phase, "ready");
  assert.equal(game.speed, 0);
  assert.equal(wheelGroundSpeed(game.phase, game.speed), INTRO_ROAD_SPEED);
  assert.ok(INTRO_ROAD_SPEED > 0);
});

test("intro wheel spin matches road speed over the wheel radius, rolling forward", () => {
  const dt = 1 / 60;
  // Same sign convention as TurboWorld: rotation.x decreases so the top of the wheel moves toward the nose (-Z).
  const spin = -(wheelGroundSpeed("ready", 0) * dt) / WHEEL_RADIUS;
  assert.ok(spin < 0);
  assert.ok(Math.abs(Math.abs(spin) * WHEEL_RADIUS - INTRO_ROAD_SPEED * dt) < 1e-12);
});

test("other phases keep the race speed", () => {
  for (const phase of ["countdown", "playing", "wrecking", "over"]) {
    assert.equal(wheelGroundSpeed(phase, 37), 37);
    assert.equal(wheelGroundSpeed(phase, 0), 0);
  }
});

test("wheel radius sits between the front and rear tyre radii", () => {
  assert.ok(WHEEL_RADIUS >= 0.425 && WHEEL_RADIUS <= 0.44);
});
