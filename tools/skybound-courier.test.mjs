import assert from "node:assert/strict";
import test from "node:test";
import { canManeuver, crossSector, FLIGHT_ACTIONS, MAX_ALTITUDE, MAX_CHARGE, SKYBOUND_LEVELS, startFlight } from "../client/src/story/skyboundCourier.ts";

// Find an actual in-bounds play-through, including the charge cost of every move.
// This proves every authored chapter is finishable, not merely that a goal exists.
function solve(level) {
  const open = [{ state: startFlight(level), moves: [] }];
  const seen = new Set();
  while (open.length) {
    const { state, moves } = open.shift();
    if (state.status === "landed") return { state, moves };
    if (state.status !== "flying") continue;
    const key = [state.step, state.altitude, state.charge].join(":");
    if (seen.has(key)) continue;
    seen.add(key);
    for (const action of FLIGHT_ACTIONS) {
      const next = crossSector(level, state, action);
      if (next !== state) open.push({ state: next, moves: [...moves, action] });
    }
  }
}

test("the five authored deliveries become progressively longer, and all can be solved legally", () => {
  assert.equal(SKYBOUND_LEVELS.length, 5);
  let previous = 0;
  for (const level of SKYBOUND_LEVELS) {
    assert.ok(level.sectors.length > previous);
    previous = level.sectors.length;
    for (const s of level.sectors) {
      assert.ok(s.floor >= 1 && s.floor <= s.ceiling && s.ceiling <= MAX_ALTITUDE);
      assert.ok([-1, 0, 1].includes(s.wind));
    }
    const result = solve(level);
    assert.ok(result, "chapter must have a valid complete route");
    assert.equal(result.moves.length, level.sectors.length);
    assert.equal(result.state.step, level.sectors.length);
    assert.ok(result.state.charge >= 0);
    assert.equal(result.state.status, "landed");
    assert.equal(crossSector(level, result.state, "glide"), result.state);
  }
});

test("the first mission can be flown using the actual glide, climb, glide and dive controls", () => {
  const level = SKYBOUND_LEVELS[0];
  let state = startFlight(level);
  for (const move of ["glide", "climb", "glide", "dive"]) state = crossSector(level, state, move);
  assert.equal(state.status, "landed");
  assert.equal(state.charge, 5);
});

test("unsafe altitude crashes the craft, cannot advance a crashed attempt, restart is clean", () => {
  const level = SKYBOUND_LEVELS[0];
  const state = startFlight(level);
  const crashed = crossSector(level, state, "boost");
  assert.equal(crashed.status, "crashed");
  assert.equal(crashed.step, 0);
  assert.match(crashed.reason, /Too high/);
  assert.equal(crossSector(level, crashed, "glide"), crashed);
  assert.deepEqual(startFlight(level), state);
});

test("wind affects altitude in the crossing and cannot be bypassed by changing charge", () => {
  const level = SKYBOUND_LEVELS[1];
  const initial = startFlight(level);
  const first = crossSector(level, initial, "glide");
  assert.equal(first.status, "flying");
  assert.equal(first.altitude, 4);
  assert.equal(first.step, 1);
  const second = crossSector(level, first, "glide");
  assert.equal(second.altitude, 5);
  const third = crossSector(level, second, "glide");
  assert.equal(third.altitude, 4);
  assert.equal(third.charge, initial.charge);
});

test("energy costs cannot make charge negative, dive regenerates up to the capacity", () => {
  const level = SKYBOUND_LEVELS[0];
  const depleted = { ...startFlight(level), charge: 0 };
  assert.equal(canManeuver(depleted, "climb"), false);
  assert.equal(canManeuver(depleted, "boost"), false);
  assert.equal(crossSector(level, depleted, "boost"), depleted);
  const recovered = crossSector(level, depleted, "dive");
  assert.equal(recovered.charge, 1);
  assert.equal(recovered.status, "flying");
  const full = { ...startFlight(level), charge: MAX_CHARGE };
  assert.equal(crossSector(level, full, "dive").charge, MAX_CHARGE);
});

test("an apparent safe band is not a clamp; flying outside global altitude bounds still fails", () => {
  const level = { altitude: 7, charge: 4, sectors: [{ name: "Test cloud", floor: 1, ceiling: 7, wind: 1 }] };
  const state = crossSector(level, startFlight(level), "glide");
  assert.equal(state.status, "crashed");
  assert.equal(state.altitude, 8);
});
