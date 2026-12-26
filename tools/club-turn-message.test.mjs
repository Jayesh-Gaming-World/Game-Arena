import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { poolMessage } from "../client/src/club/turnMessage.ts";

// Seat `mine` is the player whose turn it is after the server settles the shot.
const turnovers = [
  ["Turn over", "Rival missed — your shot", "You missed — Rival’s shot"],
  ["Scratch", "Rival scratched — your shot", "You scratched — Rival’s shot"],
  ["No contact", "Rival hit nothing — your shot", "You hit nothing — Rival’s shot"],
  [
    "Wrong ball first",
    "Rival hit the wrong ball — your shot",
    "You hit the wrong ball — Rival’s shot",
  ],
  [
    "Time expired",
    "Rival ran out of time — your shot",
    "You ran out of time — Rival’s shot",
  ],
  ["Solids break", "You break", "Rival breaks"],
  ["Solids continue", "You potted — shoot again", "Rival potted — shoots again"],
  ["Stripes continue", "You potted — shoot again", "Rival potted — shoots again"],
];

test("Pool turn messages read from each player's side", () => {
  for (const [message, mine, theirs] of turnovers) {
    assert.equal(poolMessage(message, true, false), mine, message);
    assert.equal(poolMessage(message, false, false), theirs, message);
  }
});

test("Eight-ball results follow the winner, not whose turn it was", () => {
  for (const mine of [true, false]) {
    assert.equal(poolMessage("Clean 8 ball", mine, true), "You sank the 8 cleanly");
    assert.equal(poolMessage("Clean 8 ball", mine, false), "Rival sank the 8 cleanly");
    assert.equal(poolMessage("Foul on the 8 ball", mine, true), "Rival fouled on the 8");
    assert.equal(poolMessage("Foul on the 8 ball", mine, false), "You fouled on the 8");
  }
});

test("Empty and unknown messages pass through", () => {
  for (const message of ["", "Forfeit", "toString"])
    assert.equal(poolMessage(message, true, false), message);
});

test("Every server pool message has reader-specific wording", () => {
  const server = readFileSync(
    new URL("../backend/app/club_pool.py", import.meta.url),
    "utf8",
  );
  const messages = [
    "Solids break",
    "Scratch",
    "No contact",
    "Wrong ball first",
    "Solids continue",
    "Stripes continue",
    "Turn over",
    "Time expired",
    "Clean 8 ball",
    "Foul on the 8 ball",
  ];
  for (const message of messages) {
    assert.ok(server.includes(`"${message}"`), message + " left the server");
    assert.notEqual(poolMessage(message, true, false), message);
  }
});
