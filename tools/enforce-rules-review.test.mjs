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
