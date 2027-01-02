import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import {
  APP_REVIEW_DRIVERS, evaluateAppReviewGate, MAX_BODY, run,
} from "./app-review-gate.mjs";
import { ciProblems, readAll, REQUIRED_CHECKS } from "./app-merge-gate.mjs";
import { MERGE_APP_LOGIN } from "./review_verdict.mjs";

const loadYaml = createRequire(new URL("../client/package.json", import.meta.url))("js-yaml").load;
const HEAD = "a".repeat(40);
const OTHER = "b".repeat(40);
const read = (path) => readFileSync(new URL("../" + path, import.meta.url), "utf8");
const check = (name, conclusion = "success", completed_at = "2027-01-01T09:00:00Z") =>
  ({ name, status: "completed", conclusion, completed_at });
const green = () => REQUIRED_CHECKS.map((name) => check(name));
const pull = (extra = {}) => ({
  state: "open", draft: false, mergeable: true, user: { login: "vsundramurthy" }, head: { sha: HEAD }, labels: [],
  body: `Feedback: \`#1\`\nLifecycle-Owner: vsundramurthy (chatgpt)\nRules: ${HEAD}\n`, ...extra,
});
const review = (state, extra = {}) => ({
  id: 1, state, commit_id: HEAD, submitted_at: "2027-01-01T10:00:00Z", user: { login: MERGE_APP_LOGIN }, ...extra,
});
const base = (extra = {}) => ({
  pr: pull(), headSha: HEAD, verdict: "approved", body: "Read the full diff.", checkRuns: green(),
  dispatcher: "vsundramurthy", drivingActor: "claude", fixerActor: "chatgpt", ...extra,
});
const refused = (extra, pattern) => {
  const result = evaluateAppReviewGate(base(extra));
  assert.equal(result.allowed, false);
  assert.match(result.reasons.join(" "), pattern);
};

test("an independent named driver may approve a green head or request changes", () => {
  assert.deepEqual(evaluateAppReviewGate(base()), { allowed: true, reasons: [] });
  assert.equal(evaluateAppReviewGate(base({ verdict: "changes_requested" })).allowed, true);
});

test("nobody reviews their own work, and only named drivers may review", () => {
  refused({ drivingActor: "chatgpt", fixerActor: "claude" }, /own work/); // Lifecycle-Owner actor
  refused({ fixerActor: "claude" }, /own work/);
  refused({ fixerActor: "Claude " }, /own work/);
  refused({ verdict: "changes_requested", fixerActor: "claude" }, /own work/);
  refused({ fixerActor: "" }, /fixer_actor is required/);
  refused({ drivingActor: "" }, /not an eligible/);
  refused({ drivingActor: "gemini" }, /not an eligible/);
  refused({ dispatcher: "someone" }, /not an eligible/);
  refused({ dispatcher: "constructor" }, /not an eligible/);
  refused({ dispatcher: "jayeshVenkat" }, /not an eligible/); // claude belongs to the other account
});

test("only ready, exact-head pull requests of the App owner's account are reviewed", () => {
  for (const verdict of ["approved", "changes_requested"]) {
    refused({ verdict, pr: pull({ state: "closed" }) }, /not open/);
    refused({ verdict, pr: pull({ draft: true }) }, /draft/);
    refused({ verdict, pr: pull({ head: { sha: OTHER } }) }, /head moved/);
    refused({ verdict, pr: pull({ user: { login: "other" } }) }, /reviews only/);
    refused({ verdict, pr: pull({ body: "" }) }, /reviews only/);
  }
  refused({ headSha: "abc" }, /40-character/);
  refused({ verdict: "toString" }, /verdict must be/);
  refused({ body: "  " }, /written findings/);
  refused({ body: "x".repeat(MAX_BODY + 1) }, /over/);
});

test("approval needs a mergeable, unheld, green head; a send-back does not", () => {
  const red = green().map((c) => (c.name === "security" ? { ...c, conclusion: "failure" } : c));
  refused({ checkRuns: red }, /security did not succeed/);
  refused({ pr: pull({ mergeable: null }) }, /mergeable/);
  refused({ pr: pull({ labels: [{ name: "hold" }] }) }, /held/);
  assert.equal(evaluateAppReviewGate(base({ verdict: "changes_requested", checkRuns: red })).allowed, true);
});

test("the same verdict is not posted twice, but a changed or dismissed one may be", () => {
  refused({ reviews: [review("APPROVED")] }, /already gave/);
  for (const reviews of [
    [review("CHANGES_REQUESTED")], [review("APPROVED", { commit_id: OTHER })],
    [review("APPROVED", { user: { login: "someone" } })],
    [review("APPROVED"), review("DISMISSED", { id: 2, submitted_at: "2027-01-01T11:00:00Z" })],
  ]) assert.equal(evaluateAppReviewGate(base({ reviews })).allowed, true);
});

test("skipped entries neither hide a result nor stand in for one", () => {
  // Shape of real runs: drafts and description edits add skips, before or after the full run.
  const noise = ["2027-01-01T08:00:00Z", "2027-01-01T12:00:00Z"].flatMap((at) =>
    [...REQUIRED_CHECKS, "security-backend (${{ matrix.shard }})"].map((name) => check(name, "skipped", at)));
  assert.deepEqual(ciProblems([...noise, ...green(), check("security-backend (1)")]), []);
  assert.equal(ciProblems(noise).length, REQUIRED_CHECKS.length);
  const failed = green().map((c) => (c.name === "watchdog" ? { ...c, conclusion: "failure" } : c));
  assert.match(ciProblems([...noise, ...failed]).join(), /watchdog did not succeed/);
  assert.match(ciProblems([...green(), check("security-backend (2)", "failure")]).join(), /did not succeed/);
  assert.match(ciProblems([...green(), check("plan", "cancelled", "2027-01-01T09:30:00Z")]).join(), /cancelled/);
  assert.deepEqual(ciProblems([check("plan", "cancelled", "2027-01-01T08:30:00Z"), ...green()]), []);
  assert.match(ciProblems([...green(), check("plan", "failure")]).join(), /failure/); // tie keeps the worse
  assert.match(ciProblems([...green(), { name: "lobby", status: "in_progress" }]).join(), /in_progress/);
});

test("evidence is read in full or refused", async () => {
  const pages = [Array(100).fill(1), [2]];
  assert.equal((await readAll(async () => pages.shift(), "/x")).length, 101);
  await assert.rejects(readAll(async () => Array(100).fill(1), "/x"), /Too much/);
  await assert.rejects(readAll(async () => ({}), "/x", (p) => p.check_runs), /incomplete/);
});

test("run posts once on the exact head, only with --execute, and verifies the result", async () => {
  const env = {
    PR_NUMBER: "7", HEAD_SHA: HEAD, VERDICT: "approved", DRIVING_ACTOR: "claude", FIXER_ACTOR: "chatgpt",
    REVIEW_BODY: "Looks right. $(whoami) ${{ x }}", GITHUB_TRIGGERING_ACTOR: "vsundramurthy",
    GITHUB_REPOSITORY: "o/r", GITHUB_TOKEN: "t",
  };
  const setup = (answer, pr = pull()) => {
    const posts = [];
    return { posts, fetchJson: async (url, _token, options) => {
      if (options) { posts.push([url, JSON.parse(options.body)]); return answer; }
      if (url.includes("/check-runs")) return { check_runs: green() };
      return url.includes("/reviews") ? [] : pr;
    } };
  };
  const good = review("APPROVED", { html_url: "https://example.test/r" });
  let s = setup(good);
  assert.equal((await run(env, s)).posted, false);
  assert.equal(s.posts.length, 0);

  const done = await run(env, { ...s, execute: true });
  assert.equal(done.url, good.html_url);
  assert.equal(s.posts.length, 1);
  const [url, sent] = s.posts[0];
  assert.match(url, /\/pulls\/7\/reviews$/);
  assert.equal(sent.commit_id, HEAD);
  assert.equal(sent.event, "APPROVE");
  assert.match(sent.body, /driven by vsundramurthy\(claude\)/);
  assert.ok(sent.body.endsWith(env.REVIEW_BODY));

  s = setup(good, pull({ head: { sha: OTHER } }));
  assert.equal((await run(env, { ...s, execute: true })).allowed, false);
  assert.equal(s.posts.length, 0);
  s = setup(review("COMMENTED"));
  await assert.rejects(run(env, { ...s, execute: true }), /does not match/);
  assert.equal(s.posts.length, 1);
  await assert.rejects(run({ ...env, PR_NUMBER: "7/merge" }, s), /positive integer/);
});

test("the workflow is manual, defaults to a dry run and keeps input out of shell text", () => {
  const text = read(".github/workflows/app-review.yml");
  const doc = loadYaml(text);
  assert.equal((doc.on ?? doc[true]).workflow_dispatch.inputs.dry_run.default, true);
  assert.deepEqual(doc.permissions, { contents: "read", checks: "read", "pull-requests": "read" });
  const job = doc.jobs["app-review"];
  assert.match(job.if, /refs\/heads\/main/);
  assert.match(job.if, /run_attempt == '1'/);
  for (const step of job.steps) if (step.run) assert.doesNotMatch(step.run, /\$\{\{/);
  const mint = job.steps.findIndex((s) => s.uses?.startsWith("actions/create-github-app-token"));
  assert.ok(job.steps.findIndex((s) => s.run === "node tools/app-review-gate.mjs") < mint);
  for (const step of job.steps.slice(mint)) assert.equal(step.if, "${{ !inputs.dry_run }}");
  for (const step of job.steps.slice(0, mint)) assert.doesNotMatch(JSON.stringify(step), /secrets\./);
});

test("the driver list matches the published rules", () => {
  for (const path of ["AGENTS.md", "CONTRIBUTING.md", "docs/agents/maintainer/code-review.md"]) {
    const text = read(path);
    assert.match(text, /app-review\.yml/);
    for (const [login, actors] of Object.entries(APP_REVIEW_DRIVERS)) {
      for (const actor of actors) assert.ok(text.toLowerCase().includes(`\`${login}(${actor})\``), `${path}: ${login} ${actor}`);
    }
  }
});
