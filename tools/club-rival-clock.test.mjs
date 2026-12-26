import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { rivalClock } from "../client/src/club/rivalClock.ts";

test("live score duels keep counting down the remaining seconds", () => {
  assert.equal(rivalClock(41, 99.37, false), "Rival 41  ·  100s");
  assert.equal(rivalClock(0, 116.2, false), "Rival 0  ·  117s");
  assert.equal(rivalClock(12, -0.4, false), "Rival 0  ·  0s".replace("Rival 0", "Rival 12"));
});

test("finished score duels show Final instead of the stale countdown", () => {
  assert.equal(rivalClock(41, 99.37, true), "Rival 41  ·  Final");
  assert.equal(rivalClock(450, 87.54, true), "Rival 450  ·  Final");
  assert.equal(rivalClock(20, 105, true), "Rival 20  ·  Final");
});

test("the Club HUD uses the rival clock helper", () => {
  const club = readFileSync(new URL("../client/src/club/Club.tsx", import.meta.url), "utf8");
  assert.match(club, /rivalClock\(duel\.rival, duel\.seconds, ended\)/);
  assert.doesNotMatch(club, /"Rival " \+\s*duel\.rival/);
});
