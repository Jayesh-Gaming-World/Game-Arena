import assert from "node:assert/strict";
import test from "node:test";
import { isCurrentLeaderboardRequest } from "../client/src/leaderboardRequest.ts";

test("the newest response for the game on screen is applied", () => {
  assert.equal(isCurrentLeaderboardRequest({ id: 3, game: "bowling" }, 3, "bowling"), true);
});

test("a delayed success or error from an older request for another game is ignored", () => {
  assert.equal(isCurrentLeaderboardRequest({ id: 1, game: "game" }, 2, "bowling"), false);
});

test("a delayed response from an older request for the same game is ignored", () => {
  assert.equal(isCurrentLeaderboardRequest({ id: 1, game: "bowling" }, 2, "bowling"), false);
});

test("a response whose game no longer matches the board is ignored even if its id is newest", () => {
  assert.equal(isCurrentLeaderboardRequest({ id: 2, game: "game" }, 2, "bowling"), false);
});

test("switching away and back still drops the first visit's late response", async () => {
  let latest = 0;
  let active = "game";
  const applied = [];
  const pending = [];
  const refresh = (game) => {
    active = game;
    const request = { id: ++latest, game };
    pending.push({ request, done: () => { if (isCurrentLeaderboardRequest(request, latest, active)) applied.push(request.game); } });
  };
  refresh("game");     // Fast Hoops board, slow
  refresh("bowling");  // user switches to Strike Zone board
  pending[1].done();   // Strike Zone answers first
  pending[0].done();   // Fast Hoops answers late: must not overwrite
  assert.deepEqual(applied, ["bowling"]);
});
