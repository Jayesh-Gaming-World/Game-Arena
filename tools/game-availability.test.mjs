import assert from "node:assert/strict";
import { test } from "node:test";
import { gameLinkFromUrl, isPlayableGame, parseGameAvailability } from "../client/src/gameAvailabilityModel.ts";

const slugs = ["basketball", "pool-masters", "strike-zone"];
const games = [
  { slug: "basketball", status: "active" },
  { slug: "pool-masters", status: "archived" },
  { slug: "strike-zone", status: "suspended" },
];

test("only active games are discoverable, and archived games remain playable by link", () => {
  const states = parseGameAvailability({ games }, slugs);
  assert.deepEqual(slugs.filter(slug => states[slug] === "active"), ["basketball"]);
  assert.deepEqual(slugs.filter(slug => isPlayableGame(states[slug])), ["basketball", "pool-masters"]);
  assert.equal(isPlayableGame(states.unknown), false);
  assert.equal(gameLinkFromUrl("https://arena.test/?game=pool-masters"), "pool-masters");
  assert.equal(gameLinkFromUrl("https://arena.test/"), null);
});

test("an incomplete, duplicate or unknown status cannot unlock a game", () => {
  assert.throws(() => parseGameAvailability({ games: games.slice(1) }, slugs));
  assert.throws(() => parseGameAvailability({ games: [...games, games[0]] }, slugs));
  assert.throws(() => parseGameAvailability({ games: [...games.slice(0, 2), { slug: "strike-zone", status: "paused" }] }, slugs));
  assert.doesNotThrow(() => parseGameAvailability({ games: [...games, { slug: "future-release", status: "active" }] }, slugs));
});
