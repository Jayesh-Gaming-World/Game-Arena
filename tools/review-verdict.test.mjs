import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { verdictOfReview, codeReviewVerdict } from "./review_verdict.mjs";
import { loadMaintainerApps, registeredAppFor } from "./maintainer_apps.mjs";
import { maintainerApprovedCurrentHead } from "./check_pr_rules.mjs";

const HEAD = "a".repeat(40);
const OLD = "b".repeat(40);
// The current App, registered by its IDs. Its login changes to
// jayeshvenkat-grok[bot] when it is renamed; the IDs stay the same.
const APP_ID = 6441075;
const BOT_USER_ID = 374928987;
const APP = { id: BOT_USER_ID, login: "game-arena-grok-bot[bot]", type: "Bot" };
const RENAMED = { id: BOT_USER_ID, login: "jayeshvenkat-grok[bot]", type: "Bot" };
const APP_AUTHOR = { id: BOT_USER_ID, login: "game-arena-grok-bot[bot]", type: "Bot" };
const HUMAN_AUTHOR = { id: 12345, login: "some-contributor", type: "User" };
const rv = (over = {}) => ({ id: 1, state: "APPROVED", commit_id: HEAD, submitted_at: "2026-12-29T20:00:00Z", user: APP, body: "", ...over });

test("the checked-in registry registers the current App by its IDs", () => {
  const apps = loadMaintainerApps();
  assert.ok(apps.some((a) => a.app_id === APP_ID && a.bot_user_id === BOT_USER_ID));
});

test("App APPROVED and CHANGES_REQUESTED on the current head are verdicts", () => {
  assert.equal(verdictOfReview(rv(), HEAD, APP_AUTHOR), "approved");
  assert.equal(verdictOfReview(rv({ state: "CHANGES_REQUESTED" }), HEAD, HUMAN_AUTHOR), "changes");
});

test("the registered App stays trusted after its rename", () => {
  assert.equal(verdictOfReview(rv({ user: RENAMED }), HEAD, HUMAN_AUTHOR), "approved");
  assert.equal(codeReviewVerdict([rv({ user: RENAMED, state: "CHANGES_REQUESTED" })], HEAD, HUMAN_AUTHOR), "changes");
});

test("a human review made through the registered App is not a Code Review Agent verdict", () => {
  const human = { id: 12345, login: "maintainer-one", type: "User" };
  const via = { id: APP_ID };
  for (const state of ["APPROVED", "CHANGES_REQUESTED"]) {
    const review = rv({ user: human, state, performed_via_github_app: via });
    assert.equal(verdictOfReview(review, HEAD, APP_AUTHOR), null, state);
    assert.equal(codeReviewVerdict([review], HEAD, APP_AUTHOR), null, state);
    assert.equal(registeredAppFor(review), null, state);
  }
  const marker = rv({ user: human, state: "COMMENTED", body: "<!-- review-approved:" + HEAD + " -->", performed_via_github_app: via });
  assert.equal(verdictOfReview(marker, HEAD, APP_AUTHOR), null);
  const dismissal = rv({ id: 2, user: human, state: "DISMISSED", submitted_at: "2026-12-29T21:00:00Z", performed_via_github_app: via });
  assert.equal(codeReviewVerdict([rv(), dismissal], HEAD, APP_AUTHOR), "approved");
  // Both conditions are required: type Bot, and a registered bot user ID.
  for (const user of [
    { login: "jayeshvenkat-grok[bot]", type: "Bot" },
    { id: BOT_USER_ID, login: "jayeshvenkat-grok[bot]", type: "User" },
    { id: BOT_USER_ID, login: "jayeshvenkat-grok[bot]" },
    { id: 999000111, login: "jayeshvenkat-grok[bot]", type: "Bot" },
  ]) {
    assert.equal(verdictOfReview(rv({ user, performed_via_github_app: via }), HEAD, APP_AUTHOR), null, JSON.stringify(user));
  }
  // A human pull request author is not the App either.
  assert.equal(codeReviewVerdict([rv({ state: "COMMENTED", body: "<!-- review-approved:" + HEAD + " -->" })], HEAD, human), null);
});

test("an unregistered App with a maintainer-looking name is not trusted", () => {
  for (const login of ["jayeshvenkat-grok[bot]", "vsundramurthy-chatgpt[bot]", "vsundramurthy-claude[bot]", "game-arena-grok-bot[bot]"]) {
    const impostor = { id: 999000111, login, type: "Bot" };
    assert.equal(verdictOfReview(rv({ user: impostor }), HEAD, HUMAN_AUTHOR), null, login);
    assert.equal(verdictOfReview(rv({ user: impostor, state: "CHANGES_REQUESTED" }), HEAD, HUMAN_AUTHOR), null, login);
    assert.equal(codeReviewVerdict([rv({ user: impostor })], HEAD, HUMAN_AUTHOR), null, login);
    assert.equal(registeredAppFor({ user: impostor }), null, login);
  }
  // A registered login with no ID at all is not trusted either.
  assert.equal(verdictOfReview(rv({ user: { login: "game-arena-grok-bot[bot]", type: "Bot" } }), HEAD, HUMAN_AUTHOR), null);
});

test("a failed registry lookup means untrusted", () => {
  const dir = mkdtempSync(join(tmpdir(), "maintainer-apps-"));
  const missing = join(dir, "missing.json");
  const broken = join(dir, "broken.json");
  writeFileSync(broken, "{ not json");
  const wrongShape = join(dir, "shape.json");
  writeFileSync(wrongShape, JSON.stringify({ apps: "nope" }));
  for (const path of [missing, broken, wrongShape]) {
    const apps = loadMaintainerApps(path);
    assert.deepEqual(apps, [], path);
    assert.equal(verdictOfReview(rv(), HEAD, APP_AUTHOR, apps), null, path);
    assert.equal(codeReviewVerdict([rv()], HEAD, APP_AUTHOR, apps), null, path);
  }
});

test("a bot approval never satisfies the human maintainer check", () => {
  for (const user of [APP, RENAMED, { id: 999000111, login: "jayeshvenkat-grok[bot]", type: "Bot" }]) {
    const reviews = [rv({ user })];
    assert.equal(maintainerApprovedCurrentHead(reviews, HEAD, [user.login], "someone"), false, user.login);
    // Even if a lookup wrongly listed the bot as a trusted approver.
    assert.equal(maintainerApprovedCurrentHead(reviews, HEAD, [user.login, "maintainer-one"], "someone"), false, user.login);
  }
  const human = [{ id: 2, state: "APPROVED", commit_id: HEAD, submitted_at: "2026-12-29T20:00:00Z", user: { login: "maintainer-one", type: "User" } }];
  assert.equal(maintainerApprovedCurrentHead(human, HEAD, ["maintainer-one"], "someone"), true);
});

test("App verdicts on an older head do not count", () => {
  assert.equal(verdictOfReview(rv({ commit_id: OLD }), HEAD, HUMAN_AUTHOR), null);
});

test("App COMMENT with a marker for the current head is a verdict", () => {
  assert.equal(verdictOfReview(rv({ state: "COMMENTED", body: "Looks good.\n<!-- review-approved:" + HEAD + " -->" }), HEAD, APP_AUTHOR), "approved");
  assert.equal(verdictOfReview(rv({ state: "COMMENTED", body: "<!-- review-changes:" + HEAD + " -->" }), HEAD, { id: BOT_USER_ID, type: "Bot" }), "changes");
});

test("App COMMENT marker for an older head, or both markers, is not a verdict", () => {
  assert.equal(verdictOfReview(rv({ state: "COMMENTED", body: "<!-- review-approved:" + OLD + " -->" }), HEAD, APP_AUTHOR), null);
  assert.equal(verdictOfReview(rv({ state: "COMMENTED", body: "<!-- review-approved:" + HEAD + " --><!-- review-changes:" + HEAD + " -->" }), HEAD, APP_AUTHOR), null);
  assert.equal(verdictOfReview(rv({ state: "COMMENTED", body: "<!-- review-approved:abc -->" }), HEAD, APP_AUTHOR), null);
});

test("verdicts from any account other than a registered App are ignored", () => {
  const human = { login: "maintainer-one", type: "User" };
  assert.equal(verdictOfReview(rv({ user: human }), HEAD, HUMAN_AUTHOR), null);
  assert.equal(verdictOfReview(rv({ user: human, state: "COMMENTED", body: "<!-- review-approved:" + HEAD + " -->" }), HEAD, APP_AUTHOR), null);
  assert.equal(verdictOfReview(rv({ user: { login: "other-app[bot]", type: "Bot" } }), HEAD, HUMAN_AUTHOR), null);
});

test("latest App verdict on the head wins, and a dismissal clears it", () => {
  assert.equal(codeReviewVerdict([
    rv({ id: 1, state: "CHANGES_REQUESTED" }),
    rv({ id: 2, state: "COMMENTED", submitted_at: "2026-12-29T21:00:00Z", body: "<!-- review-approved:" + HEAD + " -->" }),
  ], HEAD, APP_AUTHOR), "approved");
  assert.equal(codeReviewVerdict([
    rv({ id: 1 }),
    rv({ id: 2, state: "DISMISSED", submitted_at: "2026-12-29T21:00:00Z" }),
  ], HEAD, HUMAN_AUTHOR), null);
  assert.equal(codeReviewVerdict([rv({ user: { login: "maintainer-one", type: "User" } })], HEAD, HUMAN_AUTHOR), null);
});

test("an App COMMENT marker counts only when a registered App authored the pull request", () => {
  const marker = rv({ state: "COMMENTED", body: "<!-- review-approved:" + HEAD + " -->" });
  assert.equal(verdictOfReview(marker, HEAD, APP_AUTHOR), "approved");
  assert.equal(verdictOfReview(marker, HEAD, RENAMED), "approved");
  // A login string, even the App's own, is not proof of who authored the pull request.
  assert.throws(() => verdictOfReview(marker, HEAD, "game-arena-grok-bot[bot]"), { name: "TypeError", message: /prAuthor must be/ });
  assert.equal(verdictOfReview(marker, HEAD, { id: 999000111, login: "jayeshvenkat-grok[bot]", type: "Bot" }), null);
  assert.throws(() => verdictOfReview(marker, HEAD, { login: "some-contributor" }), { name: "TypeError", message: /prAuthor must be/ });
  assert.throws(() => verdictOfReview(marker, HEAD), { name: "TypeError", message: /prAuthor must be/ });
  assert.throws(() => codeReviewVerdict([marker], HEAD, { login: "some-contributor" }), { name: "TypeError", message: /prAuthor must be/ });
  // A real App APPROVED review still counts whoever authored the pull request.
  assert.equal(verdictOfReview(rv(), HEAD, HUMAN_AUTHOR), "approved");
});

const AUTHOR_ERROR = { name: "TypeError", message: /prAuthor must be the pull request's user object/ };
const appMarker = () => rv({ state: "COMMENTED", body: "<!-- review-approved:" + HEAD + " -->" });

function assertBothThrow(...authorArgs) {
  for (const review of [appMarker(), rv()]) {
    assert.throws(() => verdictOfReview(review, HEAD, ...authorArgs), AUTHOR_ERROR);
    assert.throws(() => codeReviewVerdict([review], HEAD, ...authorArgs), AUTHOR_ERROR);
  }
  // Also when no review comes from a registered App.
  assert.throws(() => verdictOfReview(rv({ user: HUMAN_AUTHOR }), HEAD, ...authorArgs), AUTHOR_ERROR);
  assert.throws(() => codeReviewVerdict([], HEAD, ...authorArgs), AUTHOR_ERROR);
}

test("verdict readers throw when the pull request author is a bare login string", () => {
  assertBothThrow("game-arena-grok-bot[bot]");
  assertBothThrow("some-contributor");
});

test("verdict readers throw when the pull request author object has no valid id", () => {
  for (const author of [{ login: "some-contributor" }, { login: "game-arena-grok-bot[bot]", type: "Bot" }, { id: null }, { id: 0 }, { id: "abc" }, [], { user: APP }]) {
    assertBothThrow(author);
  }
});

test("verdict readers throw when the pull request author is null or omitted", () => {
  assertBothThrow(null);
  assertBothThrow(undefined);
  assertBothThrow();
});

test("marker head sha comparison is case-insensitive", () => {
  const upper = "A".repeat(40);
  assert.equal(verdictOfReview(rv({ state: "COMMENTED", body: "<!-- review-changes:" + upper + " -->" }), HEAD, APP_AUTHOR), "changes");
});
