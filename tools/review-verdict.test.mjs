import { test } from "node:test";
import assert from "node:assert/strict";
import { verdictOfReview, codeReviewVerdict , mcpReviewVerdict } from "./review_verdict.mjs";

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

// Feedback #407: human maintainer review verdicts in shadow_only mode.
import { humanMaintainerVerdict, shadowReviewVerdict } from "./review_verdict.mjs";

const HUMAN = { login: "maintainer-two", type: "User" };
const OTHER_HUMAN = { login: "maintainer-three", type: "User" };
const ctx = (over = {}) => ({ trustedApprovers: ["maintainer-two", "maintainer-three", "author-one", "owner-one", "delegate-one"], authorLogin: "author-one", ownerLogin: "owner-one", delegateLogins: ["delegate-one"], ...over });
const hv = (over = {}) => ({ id: 10, state: "APPROVED", commit_id: HEAD, submitted_at: "2026-12-30T10:00:00Z", user: HUMAN, body: "", ...over });

test("human maintainer APPROVED or CHANGES_REQUESTED on the current head is a verdict", () => {
  assert.equal(humanMaintainerVerdict([hv()], HEAD, ctx()), "approved");
  assert.equal(humanMaintainerVerdict([hv({ state: "CHANGES_REQUESTED" })], HEAD, ctx()), "changes");
});

test("human verdict needs a trusted approver and fails closed without the trusted list", () => {
  assert.equal(humanMaintainerVerdict([hv({ user: { login: "someone-else", type: "User" } })], HEAD, ctx()), null);
  assert.equal(humanMaintainerVerdict([hv()], HEAD, ctx({ trustedApprovers: [] })), null);
  assert.equal(humanMaintainerVerdict([hv()], HEAD), null);
});

test("human GitHub review excludes PR author (GitHub blocks self-approval) but allows maintainer delegates (#411)", () => {
  assert.equal(humanMaintainerVerdict([hv({ user: { login: "Author-One", type: "User" } })], HEAD, ctx()), null);
  assert.equal(humanMaintainerVerdict([hv({ user: { login: "delegate-one", type: "User" } })], HEAD, ctx()), "approved");
});

test("mcpReviewVerdict and shadowReviewVerdict accept exact-head maintainer MCP verdicts including self-review (#411)", () => {
  const mcpApproved = { state: "verdict_submitted", verdict: "approved", head_sha: HEAD, reviewer_login: "Author-One" };
  const mcpChanges = { state: "verdict_submitted", verdict: "changes_requested", head_sha: HEAD, reviewer_login: "Author-One" };
  const mcpStale = { state: "verdict_submitted", verdict: "approved", head_sha: OLD, reviewer_login: "Author-One" };
  const mcpUntrusted = { state: "verdict_submitted", verdict: "approved", head_sha: HEAD, reviewer_login: "someone-else" };
  assert.equal(mcpReviewVerdict(mcpApproved, HEAD, ctx()), "approved");
  assert.equal(mcpReviewVerdict(mcpChanges, HEAD, ctx()), "changes");
  assert.equal(mcpReviewVerdict(mcpStale, HEAD, ctx()), null);
  assert.equal(mcpReviewVerdict(mcpUntrusted, HEAD, ctx()), null);
  assert.equal(shadowReviewVerdict([], HEAD, "author-one", ctx({ mcpReview: mcpApproved })), "approved");
  assert.equal(shadowReviewVerdict([rv()], HEAD, "author-one", ctx({ mcpReview: mcpChanges })), "changes");
  assert.equal(shadowReviewVerdict([rv({ state: "CHANGES_REQUESTED" })], HEAD, "author-one", ctx({ mcpReview: mcpApproved })), "changes");
});

test("bot accounts and plain comments are never human verdicts", () => {
  assert.equal(humanMaintainerVerdict([hv({ user: { login: "maintainer-two", type: "Bot" } })], HEAD, ctx()), null);
  assert.equal(humanMaintainerVerdict([hv({ user: { login: "maintainer-two[bot]", type: "User" } })], HEAD, ctx()), null);
  assert.equal(humanMaintainerVerdict([hv({ state: "COMMENTED" })], HEAD, ctx()), null);
});

test("stale and dismissed human reviews do not count, and a later comment keeps the verdict", () => {
  assert.equal(humanMaintainerVerdict([hv({ commit_id: OLD })], HEAD, ctx()), null);
  assert.equal(humanMaintainerVerdict([hv(), hv({ id: 11, state: "DISMISSED", submitted_at: "2026-12-30T11:00:00Z" })], HEAD, ctx()), null);
  assert.equal(humanMaintainerVerdict([hv(), hv({ id: 11, state: "COMMENTED", submitted_at: "2026-12-30T11:00:00Z" })], HEAD, ctx()), "approved");
  assert.equal(humanMaintainerVerdict([hv({ state: "CHANGES_REQUESTED" }), hv({ id: 11, submitted_at: "2026-12-30T11:00:00Z" })], HEAD, ctx()), "approved");
});

test("changes requested by any eligible human wins over another human approval", () => {
  assert.equal(humanMaintainerVerdict([hv(), hv({ id: 12, user: OTHER_HUMAN, state: "CHANGES_REQUESTED" })], HEAD, ctx()), "changes");
});

test("shadow verdict accepts either source, and changes from either source win", () => {
  assert.equal(shadowReviewVerdict([hv()], HEAD, "author-one", ctx()), "approved");
  assert.equal(shadowReviewVerdict([rv()], HEAD, "author-one", ctx()), "approved");
  assert.equal(shadowReviewVerdict([rv(), hv({ state: "CHANGES_REQUESTED" })], HEAD, "author-one", ctx()), "changes");
  assert.equal(shadowReviewVerdict([rv({ state: "CHANGES_REQUESTED" }), hv()], HEAD, "author-one", ctx()), "changes");
  assert.equal(shadowReviewVerdict([], HEAD, "author-one", ctx()), null);
  // Without trusted approvers the shadow verdict is the App verdict only.
  assert.equal(shadowReviewVerdict([hv()], HEAD, "author-one"), null);
  assert.equal(codeReviewVerdict([hv()], HEAD), null);
});
