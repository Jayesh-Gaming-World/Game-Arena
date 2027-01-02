import { test } from "node:test";
import assert from "node:assert/strict";
import { verdictOfReview, codeReviewVerdict, MERGE_APP_LOGIN } from "./review_verdict.mjs";

const HEAD = "a".repeat(40);
const OLD = "b".repeat(40);
const APP = { login: "game-arena-grok-bot[bot]", type: "Bot" };
const APP_LOGIN = "game-arena-grok-bot[bot]";
const rv = (over = {}) => ({ id: 1, state: "APPROVED", commit_id: HEAD, submitted_at: "2026-12-29T20:00:00Z", user: APP, body: "", ...over });

test("Only an independent App's current decisive review counts", () => {
  assert.equal(verdictOfReview(rv(), HEAD, "contributor"), "approved");
  assert.equal(verdictOfReview(rv({ state: "CHANGES_REQUESTED" }), HEAD, "contributor"), "changes");
  assert.equal(verdictOfReview(rv({ commit_id: OLD }), HEAD, "contributor"), null);
  assert.equal(verdictOfReview(rv(), HEAD), null);
  assert.equal(verdictOfReview(rv(), HEAD, APP_LOGIN.toUpperCase()), null);
  assert.equal(verdictOfReview(rv({ user: { login: "other-app[bot]", type: "Bot" } }), HEAD, "contributor"), null);
});

test("Legacy App self-review markers cannot approve a PR or override a real review", () => {
  const marker = rv({ id: 2, state: "COMMENTED", body: "<!-- review-approved:" + HEAD + " -->" });
  assert.equal(codeReviewVerdict([marker], HEAD, APP_LOGIN), null);
  assert.equal(codeReviewVerdict([rv({ state: "CHANGES_REQUESTED" }), marker], HEAD, "contributor"), "changes");
  assert.equal(codeReviewVerdict([rv(), rv({ id: 2, state: "DISMISSED" })], HEAD, "contributor"), null);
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

test("human reviewer must be independent of author, Lifecycle-Owner and repair delegates", () => {
  assert.equal(humanMaintainerVerdict([hv({ user: { login: "Author-One", type: "User" } })], HEAD, ctx()), null);
  assert.equal(humanMaintainerVerdict([hv({ user: { login: "owner-one", type: "User" } })], HEAD, ctx()), null);
  assert.equal(humanMaintainerVerdict([hv({ user: { login: "delegate-one", type: "User" } })], HEAD, ctx()), null);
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


test("An App-authored PR needs an independent reviewer and verified matching author", () => {
  const context = ctx({ authorLogin: APP_LOGIN });
  assert.equal(shadowReviewVerdict([rv()], HEAD, APP_LOGIN, context), null);
  assert.equal(shadowReviewVerdict([rv(), hv()], HEAD, APP_LOGIN, context), "approved");
  assert.equal(shadowReviewVerdict([rv()], HEAD, APP_LOGIN, ctx()), null);
  assert.equal(shadowReviewVerdict([rv()], HEAD, "author-one", ctx({ delegateLogins: [APP_LOGIN] })), null);
});


test("game-arena-vs-merge-bot[bot] counts as an independent review principal for vsundramurthy PRs when driving agent is not the fixer", () => {
  const mergeReview = (overrides = {}) => ({
    id: 50,
    state: "APPROVED",
    commit_id: HEAD,
    submitted_at: "2026-12-31T12:00:00Z",
    user: { login: MERGE_APP_LOGIN, type: "Bot" },
    ...overrides,
  });
  const vsCtx = (extra = {}) => ({
    trustedApprovers: ["vsundramurthy", "jayeshvenkat"],
    authorLogin: "vsundramurthy",
    ownerLogin: "vsundramurthy",
    ownerActor: "chatgpt",
    ...extra,
  });
  assert.equal(shadowReviewVerdict([mergeReview()], HEAD, "vsundramurthy", vsCtx({ drivingActor: "grok-bot", fixerActor: "chatgpt" })), "approved");
  assert.equal(shadowReviewVerdict([mergeReview()], HEAD, "vsundramurthy", vsCtx({ drivingActor: "chatgpt", fixerActor: "chatgpt" })), null);
  assert.equal(shadowReviewVerdict([mergeReview()], HEAD, "vsundramurthy", vsCtx({ drivingActor: "grok-bot", builderActors: ["grok-bot"] })), null);
  assert.equal(shadowReviewVerdict([mergeReview({ state: "CHANGES_REQUESTED" }), hv()], HEAD, "vsundramurthy", vsCtx({ drivingActor: "grok-bot" })), "changes");
  assert.equal(humanMaintainerVerdict([mergeReview()], HEAD, vsCtx()), null);
});
