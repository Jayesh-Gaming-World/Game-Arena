import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { createRequire } from "node:module";
import { verdictOfReview, codeReviewVerdict, fetchCodeReviewVerdict } from "./review_verdict.mjs";
import { loadMaintainerApps, registeredAppFor, fetchMaintainerApps, refreshMaintainerApps, MAINTAINER_APPS_URL } from "./maintainer_apps.mjs";
import { maintainerApprovedCurrentHead, evaluateCiPrRules } from "./check_pr_rules.mjs";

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

const ENV = { MAINTAINER_APPS_CI_TOKEN: "test-only-token" };
const quiet = () => {};
const reply = (data, status = 200) => async () => new Response(typeof data === "string" ? data : JSON.stringify(data), { status });
const good = { apps: [{ bot_user_id: BOT_USER_ID, maintainer_login: "maintainer-one" }] };
const opts = (fetchImpl) => ({ env: ENV, fetchImpl, log: quiet });

test("no App is trusted before the registry is fetched, and there is no repository registry", () => {
  assert.deepEqual(initialApps, []);
  assert.equal(existsSync(new URL("./maintainer-apps.json", import.meta.url)), false);
});
const initialApps = [...loadMaintainerApps()];
await refreshMaintainerApps(opts(reply(good)));

test("the registry is fetched from the authenticated backend endpoint", async () => {
  const calls = [];
  const apps = await fetchMaintainerApps(opts(async (url, init) => {
    calls.push({ url, init });
    return new Response(JSON.stringify(good), { status: 200 });
  }));
  assert.deepEqual(apps, [{ bot_user_id: BOT_USER_ID, maintainer: "maintainer-one" }]);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, MAINTAINER_APPS_URL);
  assert.equal(calls[0].init.method, "GET");
  assert.equal(calls[0].init.headers.Authorization, "Bearer test-only-token");
  assert.equal(calls[0].init.redirect, "error");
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

const failures = [
  ["network error", opts(async () => { throw new Error("offline"); })],
  ["timeout", opts(async () => { throw new DOMException("timeout", "TimeoutError"); })],
  ["unauthorized", opts(reply(good, 401))],
  ["unavailable", opts(reply(good, 503))],
  ["other success status", opts(reply(good, 201))],
  ["empty list", opts(reply({ apps: [] }))],
  ["invalid JSON", opts(reply("{ not json"))],
  ["null", opts(reply(null))],
  ["array", opts(reply([]))],
  ["wrong shape", opts(reply({ apps: "nope" }))],
  ["string id", opts(reply({ apps: [{ bot_user_id: String(BOT_USER_ID), maintainer_login: "maintainer-one" }] }))],
  ["missing maintainer", opts(reply({ apps: [{ bot_user_id: BOT_USER_ID }] }))],
  ["inactive", opts(reply({ apps: [{ ...good.apps[0], active: false }] }))],
  ["duplicate", opts(reply({ apps: [...good.apps, ...good.apps] }))],
  ["partially malformed", opts(reply({ apps: [...good.apps, null] }))],
  ["missing secret", { env: {}, fetchImpl: async () => { throw new Error("must not be called"); }, log: quiet }],
];

test("a failed registry lookup means untrusted", async () => {
  for (const [name, options] of failures) {
    const apps = await fetchMaintainerApps(options);
    assert.deepEqual(apps, [], name);
    assert.equal(verdictOfReview(rv(), HEAD, APP_AUTHOR, apps), null, name);
    assert.equal(codeReviewVerdict([rv()], HEAD, APP_AUTHOR, apps), null, name);
    assert.equal(await fetchCodeReviewVerdict([rv()], HEAD, APP_AUTHOR, options), null, name);
  }
  assert.equal(await fetchCodeReviewVerdict([rv()], HEAD, APP_AUTHOR, opts(reply(good))), "approved");
});

const ciInput = (reviews, over = {}) => ({
  author: APP.login,
  authorUser: APP_AUTHOR,
  title: "Change rules (#377)",
  body: "Feedback: " + String.fromCharCode(96) + "#377" + String.fromCharCode(96) + "\nLifecycle-Owner: jayeshVenkat (grok-bot)",
  files: ["AGENTS.md"],
  reviews,
  headSha: HEAD,
  trustedApprovers: ["maintainer-one", APP.login],
  ...over,
});
const humanApproval = { id: 3, state: "APPROVED", commit_id: HEAD, submitted_at: "2026-12-29T20:00:00Z", user: { id: 77, login: "maintainer-one", type: "User" } };

test("enforce-rules reads the Code Review Agent verdict from the backend registry", async () => {
  const marker = rv({ state: "COMMENTED", body: "<!-- review-approved:" + HEAD + " -->" });
  const r = await evaluateCiPrRules(ciInput([marker]), opts(reply(good)));
  assert.deepEqual(r.codeReview, { registryAvailable: true, verdict: "approved", registeredAppAuthor: true });
  // The App verdict never satisfies the human maintainer gate.
  assert.equal(r.ok, false);
  assert.equal(r.approvalPending, true);
  const both = await evaluateCiPrRules(ciInput([rv(), humanApproval]), opts(reply(good)));
  assert.equal(both.ok, true);
  assert.equal(both.codeReview.verdict, "approved");
  const disguised = rv({ user: { id: BOT_USER_ID, login: "maintainer-one", type: "User" } });
  assert.equal((await evaluateCiPrRules(ciInput([disguised]), opts(reply(good)))).ok, false);
});

test("enforce-rules fails closed when the backend registry is unavailable", async () => {
  for (const [name, options] of failures) {
    const r = await evaluateCiPrRules(ciInput([rv()]), options);
    assert.deepEqual(r.codeReview, { registryAvailable: false, verdict: null, registeredAppAuthor: false }, name);
    assert.equal(r.ok, false, name);
    assert.equal(r.approvalPending, true, name);
    // A human maintainer's approval is independent of the App registry.
    assert.equal((await evaluateCiPrRules(ciInput([humanApproval]), options)).ok, true, name);
  }
});

test("verdict readers and enforce-rules reject an author object with an id but no type", async () => {
  for (const type of [undefined, null, "", "bot", 1]) {
    const author = { id: BOT_USER_ID, login: APP.login };
    if (type !== undefined) author.type = type;
    assert.throws(() => verdictOfReview(rv(), HEAD, author), TypeError);
    assert.throws(() => codeReviewVerdict([rv()], HEAD, author), TypeError);
    await assert.rejects(() => fetchCodeReviewVerdict([rv()], HEAD, author, opts(reply(good))), TypeError);
    const r = await evaluateCiPrRules(ciInput([humanApproval], { authorUser: author }), opts(reply(good)));
    assert.equal(r.ok, false);
    assert.equal(r.approvalPending, false);
  }
});

test("both enforce-rules workflows pass the author, review identities and registry secret", () => {
  const yaml = createRequire(new URL("../client/package.json", import.meta.url))("js-yaml");
  for (const name of ["lobby-smoke.yml", "enforce-rules-review.yml"]) {
    const doc = yaml.load(readFileSync(new URL("../.github/workflows/" + name, import.meta.url), "utf8"));
    const step = doc.jobs["enforce-rules"].steps.find((x) => x.id === "rules");
    assert.equal(step.env.PR_RULES_CHECK_MAINTAINER_APPS, "1");
    assert.equal(step.env.MAINTAINER_APPS_CI_TOKEN, "$" + "{{ secrets.MAINTAINER_APPS_CI_TOKEN }}");
    assert.equal(step.env.PR_AUTHOR_ID, "$" + "{{ github.event.pull_request.user.id }}");
    assert.equal(step.env.PR_AUTHOR_TYPE, "$" + "{{ github.event.pull_request.user.type }}");
    assert.match(step.run, /authorUser:/);
    assert.match(step.run, /id: r\.user\?\.id/);
    assert.match(step.run, /body: r\.body/);
  }
  const owners = yaml.load(readFileSync(new URL("../.github/workflows/pr-owner-labels.yml", import.meta.url), "utf8"));
  const step = owners.jobs["pr-owner-labels"].steps.find((x) => x.env?.GITHUB_TOKEN);
  assert.equal(step.env.MAINTAINER_APPS_CI_TOKEN, "$" + "{{ secrets.MAINTAINER_APPS_CI_TOKEN }}");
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
