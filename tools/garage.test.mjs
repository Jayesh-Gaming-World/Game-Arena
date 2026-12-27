// Feedback #135: Turbo Rush cars. Client catalog against the server's, and what a car does to a score.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { describeSpend } from "../client/src/boosts/catalog.ts";
import { CARS, STARTER, carAction, carById, newGarage, readGarage } from "../client/src/garage/catalog.ts";
import { launch, newGame, step } from "../client/src/turbo.ts";

const reply = { balance: 300, equipped: "dune_gt", owned: ["coaster", "dune_gt"], cars: CARS.map(({ id, cost, multiplier }) => ({ id, cost, multiplier })) };
const idle = { steer: 0, targetX: null, boost: false, brake: false };

/** Drives an empty road for 40 seconds, past the first kilometre. */
function run({ course, hardcore = false, bonus = 1 }) {
  const game = newGame();
  launch(game, course, hardcore, bonus);
  const events = [];
  for (let i = 0; i < 2400; i++) {
    game.traffic = [];
    game.pickups = [];
    step(game, idle, 1 / 60);
    events.push(...game.events.splice(0));
  }
  return { game, events };
}

test("the client shows the server's cars, prices and bonuses", () => {
  const server = readFileSync(new URL("../backend/app/garage.py", import.meta.url), "utf8");
  assert.match(server, new RegExp(`STARTER = "${STARTER}"`));
  const listed = [...server.matchAll(/(?:STARTER|"(\w+)"): \{"cost": (\d+), "multiplier": ([\d.]+)\}/g)]
    .map(([, id = STARTER, cost, multiplier]) => ({ id, cost: +cost, multiplier: +multiplier }));
  assert.deepEqual(CARS.map(({ id, cost, multiplier }) => ({ id, cost, multiplier })), listed);
});

test("a better car multiplies the whole Solo score and nothing else", () => {
  const plain = run({}), fast = run({ bonus: 1.5 });
  assert.equal(fast.game.distance, plain.game.distance);
  assert.equal(fast.game.speed, plain.game.speed);
  assert.equal(fast.game.score, Math.floor((plain.game.distance + plain.game.bonus) * 1.5));
  const checkpoint = ({ events }) => events.find(event => event.type === "checkpoint")?.points;
  assert.equal(checkpoint(plain), 500);
  assert.equal(checkpoint(fast), 750);
});

test("the car bonus stacks with Hardcore", () => {
  const plain = run({ bonus: 1.25 }), hard = run({ bonus: 1.25, hardcore: true });
  assert.equal(hard.game.score, plain.game.score * 2);
});

test("an online race scores every car the same", () => {
  const course = () => ({ traffic: () => 0.5, pickups: () => 0.5 });
  const plain = run({ course: course() }), fast = run({ course: course(), bonus: 1.5 });
  assert.equal(fast.game.carBonus, 1);
  assert.equal(fast.game.score, plain.game.score);
});

test("the bonus does not carry into the next run", () => {
  const { game } = run({ bonus: 1.5 });
  launch(game);
  assert.equal(game.carBonus, 1);
});

test("server replies are read safely", () => {
  assert.equal(readGarage(reply).equipped, "dune_gt");
  assert.deepEqual(readGarage(reply).owned, ["coaster", "dune_gt"]);
  // A car the player does not own is never driven.
  assert.equal(readGarage({ ...reply, equipped: "solar_one" }).equipped, STARTER);
  // Unknown cars are left out and a new price is shown.
  const changed = readGarage({ ...reply, owned: ["hovercraft"], cars: [...reply.cars.slice(0, 1), { ...reply.cars[1], cost: 90 }, { id: "hovercraft", cost: 1, multiplier: 9 }] });
  assert.deepEqual(changed.cars.map(car => [car.id, car.cost]), [["coaster", 0], ["dune_gt", 90]]);
  assert.deepEqual(changed.owned, [STARTER]);
  for (const bad of [null, {}, { balance: "5" }, { ...reply, cars: null }]) assert.equal(readGarage(bad), null);
});

test("buttons say what a tap does", () => {
  const garage = readGarage(reply);
  const label = (id, { balance = 300, asked = false, busy = null } = {}) => carAction(garage, balance, carById(garage, id), asked, busy);
  assert.deepEqual(label("dune_gt"), { label: "Driving", disabled: true });
  assert.deepEqual(label("coaster"), { label: "Drive", disabled: false });
  assert.deepEqual(label("midnight_rs"), { label: "Buy · 200 AC", disabled: false });
  assert.deepEqual(label("midnight_rs", { asked: true }), { label: "Confirm 200 AC", disabled: false });
  assert.deepEqual(label("midnight_rs", { balance: 200 }).disabled, false);
  assert.deepEqual(label("midnight_rs", { balance: 199, asked: true }), { label: "Need 1 more AC", disabled: true });
  assert.equal(label("midnight_rs", { busy: "midnight_rs" }).disabled, true);
  assert.equal(label("coaster", { busy: "midnight_rs" }).disabled, true);
  assert.equal(newGarage().equipped, STARTER);
});

test("AC history names the car", () => {
  assert.equal(describeSpend({ game: "turbo_rush", boost: "car_dune_gt", cost_ac: 75, created_at: "" }), "Dune GT · Turbo Rush garage · −75 AC");
});
