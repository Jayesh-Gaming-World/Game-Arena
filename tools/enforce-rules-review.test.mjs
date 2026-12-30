import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const workflow = readFileSync(new URL("../.github/workflows/lobby-smoke.yml", import.meta.url), "utf8");

test("Lobby startup re-runs enforce-rules when a review is submitted or dismissed", () => {
  assert.match(workflow, /pull_request_review:\n(?:    #.*\n)*    types: \[submitted, dismissed\]/);
  const start = workflow.indexOf("\n  enforce-rules:\n");
  const end = workflow.indexOf("\n  security:\n");
  const job = workflow.slice(start, end);
  assert.match(job, /github\.event_name == 'pull_request_review'/);
  assert.match(job, /pulls\/\$\{PR_NUMBER\}\/reviews/);
  assert.match(job, /PR_HEAD_SHA: \$\{\{ github\.event\.pull_request\.head\.sha \}\}/);
  assert.match(job, /node tools\/maintainer_approvers\.mjs pr-reviews-pages\.json pr-trusted-approvers\.json/);
  assert.match(job, /trustedApprovers,/);
});

test("a review event does not start plan, security, game-performance or watchdog", () => {
  for (const name of ["plan", "security", "game-performance", "watchdog"]) {
    const start = workflow.indexOf("\n  " + name + ":\n");
    assert.ok(start >= 0, name);
    const next = workflow.indexOf("\n  ", start + 4);
    const job = workflow.slice(start, start + 700);
    assert.match(job, /github\.event_name != 'pull_request_review'/, name);
  }
});

test("enforce-rules runs the checker and approver config from the base commit", () => {
  const start = workflow.indexOf("\n  enforce-rules:\n");
  const end = workflow.indexOf("\n  security:\n");
  const job = workflow.slice(start, end);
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
