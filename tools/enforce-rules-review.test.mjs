import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";

const workflow = readFileSync(new URL("../.github/workflows/lobby-smoke.yml", import.meta.url), "utf8");
const review = readFileSync(new URL("../.github/workflows/enforce-rules-review.yml", import.meta.url), "utf8");
const yaml = createRequire(new URL("../client/package.json", import.meta.url))("js-yaml");
const workflowDir = new URL("../.github/workflows/", import.meta.url);

function triggers(doc) {
  const on = doc.on ?? doc.true ?? doc[true];
  if (typeof on === "string") return [on];
  if (Array.isArray(on)) return on;
  return Object.keys(on ?? {});
}

function lobbyJob() {
  const start = workflow.indexOf("\n  enforce-rules:\n");
  const end = workflow.indexOf("\n  security:\n");
  return workflow.slice(start, end);
}

test("a separate workflow re-runs enforce-rules when a review is submitted or dismissed", () => {
  const doc = yaml.load(review);
  assert.deepEqual(triggers(doc), ["pull_request_review"]);
  assert.deepEqual(doc.on.pull_request_review.types, ["submitted", "dismissed"]);
  assert.deepEqual(Object.keys(doc.jobs), ["enforce-rules"]);
  const job = doc.jobs["enforce-rules"];
  assert.equal(job.name, "enforce-rules");
  assert.match(review, /pulls\/\$\{PR_NUMBER\}\/reviews/);
  assert.match(review, /PR_HEAD_SHA: \$\{\{ github\.event\.pull_request\.head\.sha \}\}/);
  assert.match(review, /node tools\/maintainer_approvers\.mjs pr-reviews-pages\.json pr-trusted-approvers\.json/);
  assert.match(review, /trustedApprovers,/);
  assert.match(review, /ref: \$\{\{ github\.event\.pull_request\.base\.sha \}\}/);
  assert.match(review, /if \[ "\$status" -eq 3 \]; then\n\s+echo "approval_pending=true" >> "\$GITHUB_OUTPUT"/);
  // Both workflows check out and run the checker from the base commit.
  // Lobby startup extracts that commit's tools into a separate directory;
  // the review workflow runs the same base checkout directly.
  const lobbySteps = structuredClone(yaml.load(workflow).jobs["enforce-rules"].steps);
  const reviewSteps = job.steps;
  const lobbyRules = lobbySteps.find((step) => step.id === "rules");
  const reviewRules = reviewSteps.find((step) => step.id === "rules");
  assert.equal(job.steps[0].with.ref, "$" + "{{ github.event.pull_request.base.sha }}");
  assert.equal(job.steps[0].with["persist-credentials"], false);
  assert.match(lobbyRules.run, /git archive "\$BASE_SHA" tools/);
  assert.match(lobbyRules.run, /PR_BASE_SHA="\$BASE_SHA" node "\$trusted\/tools\/check_pr_rules\.mjs" pr-rules-input\.json/);
  assert.match(reviewRules.run, /^node tools\/check_pr_rules\.mjs pr-rules-input\.json$/m);
  assert.ok(lobbyRules.run.includes("# Run the checker from the base commit (feedback #249),"));
  const marker = "# Exit 3 means the only failure";
  const next = reviewRules.run.indexOf(marker);
  const lobbyNext = lobbyRules.run.indexOf(marker);
  assert.ok(next >= 0 && lobbyNext >= 0);
  const before = (text, end) => text.slice(0, end);
  assert.equal(
    before(lobbyRules.run, lobbyNext).split("# Run the checker from the base commit")[0],
    before(reviewRules.run, next),
  );
  assert.equal(
    lobbyRules.run.slice(lobbyNext).replace('PR_BASE_SHA="$BASE_SHA" node "$trusted/tools/check_pr_rules.mjs"', "node tools/check_pr_rules.mjs"),
    reviewRules.run.slice(next),
  );
  lobbyRules.run = reviewRules.run;
  assert.deepEqual(reviewSteps, lobbySteps);
  assert.equal(job.outputs.approval_pending, yaml.load(workflow).jobs["enforce-rules"].outputs.approval_pending);
  for (const name of ["security", "game-performance", "watchdog", "notify-green"]) {
    assert.ok(!Object.keys(doc.jobs).includes(name), name);
  }
  const lobby = yaml.load(workflow);
  assert.notEqual(doc.concurrency.group, lobby.concurrency.group);
  assert.match(doc.concurrency.group, /^enforce-rules-review-/);
  assert.deepEqual(doc.permissions, { contents: "read", "pull-requests": "read" });
});

test("no pull_request_review workflow defines security, game-performance or watchdog checks", () => {
  const reviewed = [];
  for (const file of readdirSync(workflowDir).filter((f) => /\.ya?ml$/.test(f))) {
    const doc = yaml.load(readFileSync(new URL(file, workflowDir), "utf8"));
    if (!triggers(doc).includes("pull_request_review")) continue;
    reviewed.push(file);
    for (const [id, job] of Object.entries(doc.jobs ?? {})) {
      for (const forbidden of ["security", "game-performance", "watchdog"]) {
        assert.notEqual(id, forbidden, file + ": " + id);
        assert.notEqual(job.name, forbidden, file + ": " + job.name);
        assert.ok(!String(job.name ?? "").startsWith(forbidden + " "), file + ": " + job.name);
      }
      assert.equal(job.uses, undefined, file + ": " + id + " must not call another workflow");
    }
  }
  assert.deepEqual(reviewed, ["enforce-rules-review.yml"]);
  assert.doesNotMatch(workflow, /pull_request_review/);
});

test("enforce-rules runs the checker and approver config from the base commit", () => {
  const job = lobbyJob();
  assert.match(job, /ref: \$\{\{ github\.event\.pull_request\.base\.sha \}\}/);
  assert.match(job, /id: rules/);
  assert.match(job, /outputs:\n      approval_pending: \$\{\{ steps\.rules\.outputs\.approval_pending \}\}/);
});

test("a missing maintainer approval fails enforce-rules without fail-fast cancellation", () => {
  const start = workflow.indexOf("\n  gate-fail-fast-enforce-rules:\n");
  const job = workflow.slice(start, start + 600);
  assert.match(job, /if: failure\(\) && needs\.enforce-rules\.outputs\.approval_pending != 'true'/);
  for (const name of ["security", "game-performance", "watchdog"]) {
    const s = workflow.indexOf("\n  gate-fail-fast-" + name + ":\n");
    assert.doesNotMatch(workflow.slice(s, s + 300), /approval_pending/, name);
  }
});
