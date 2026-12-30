import { test } from "node:test";
import assert from "node:assert/strict";
import { verdictOfReview, codeReviewVerdict } from "./review_verdict.mjs";

const HEAD = "a".repeat(40);
const OLD = "b".repeat(40);
const APP = { login: "game-arena-grok-bot[bot]", type: "Bot" };
const APP_LOGIN = "game-arena-grok-bot[bot]";
const rv = (over = {}) => ({ id: 1, state: "APPROVED", commit_id: HEAD, submitted_at: "2026-12-29T20:00:00Z", user: APP, body: "", ...over });

test("App APPROVED and CHANGES_REQUESTED on the current head are verdicts", () => {
  assert.equal(verdictOfReview(rv(), HEAD, APP_LOGIN), "approved");
  assert.equal(verdictOfReview(rv({ state: "CHANGES_REQUESTED" }), HEAD), "changes");
});

test("App verdicts on an older head do not count", () => {
  assert.equal(verdictOfReview(rv({ commit_id: OLD }), HEAD), null);
});

test("App COMMENT with a marker for the current head is a verdict", () => {
  assert.equal(verdictOfReview(rv({ state: "COMMENTED", body: "Looks good.\n<!-- review-approved:" + HEAD + " -->" }), HEAD, APP_LOGIN), "approved");
  assert.equal(verdictOfReview(rv({ state: "COMMENTED", body: "<!-- review-changes:" + HEAD + " -->" }), HEAD, APP_LOGIN), "changes");
});

test("App COMMENT marker for an older head, or both markers, is not a verdict", () => {
  assert.equal(verdictOfReview(rv({ state: "COMMENTED", body: "<!-- review-approved:" + OLD + " -->" }), HEAD), null);
  assert.equal(verdictOfReview(rv({ state: "COMMENTED", body: "<!-- review-approved:" + HEAD + " --><!-- review-changes:" + HEAD + " -->" }), HEAD), null);
  assert.equal(verdictOfReview(rv({ state: "COMMENTED", body: "<!-- review-approved:abc -->" }), HEAD), null);
});

test("verdicts from any account other than the App are ignored", () => {
  const human = { login: "maintainer-one", type: "User" };
  assert.equal(verdictOfReview(rv({ user: human }), HEAD), null);
  assert.equal(verdictOfReview(rv({ user: human, state: "COMMENTED", body: "<!-- review-approved:" + HEAD + " -->" }), HEAD), null);
  assert.equal(verdictOfReview(rv({ user: { login: "other-app[bot]", type: "Bot" } }), HEAD), null);
});

test("latest App verdict on the head wins, and a dismissal clears it", () => {
  assert.equal(codeReviewVerdict([
    rv({ id: 1, state: "CHANGES_REQUESTED" }),
    rv({ id: 2, state: "COMMENTED", submitted_at: "2026-12-29T21:00:00Z", body: "<!-- review-approved:" + HEAD + " -->" }),
  ], HEAD, APP_LOGIN), "approved");
  assert.equal(codeReviewVerdict([
    rv({ id: 1 }),
    rv({ id: 2, state: "DISMISSED", submitted_at: "2026-12-29T21:00:00Z" }),
  ], HEAD), null);
  assert.equal(codeReviewVerdict([rv({ user: { login: "maintainer-one", type: "User" } })], HEAD), null);
});

test("an App COMMENT marker counts only when the App authored the pull request", () => {
  const marker = rv({ state: "COMMENTED", body: "<!-- review-approved:" + HEAD + " -->" });
  assert.equal(verdictOfReview(marker, HEAD, "game-arena-grok-bot[bot]"), "approved");
  assert.equal(verdictOfReview(marker, HEAD, "some-contributor"), null);
  assert.equal(verdictOfReview(marker, HEAD), null);
  assert.equal(codeReviewVerdict([marker], HEAD, "some-contributor"), null);
  // A real App APPROVED review still counts whoever authored the pull request.
  assert.equal(verdictOfReview(rv(), HEAD, "some-contributor"), "approved");
});

test("marker head sha comparison is case-insensitive", () => {
  const upper = "A".repeat(40);
  assert.equal(verdictOfReview(rv({ state: "COMMENTED", body: "<!-- review-changes:" + upper + " -->" }), HEAD, APP_LOGIN), "changes");
});
