import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { evaluateBaseGuard, baseGuardExtraErrors } from "./enforce_rules_base_guard.mjs";

const WORKFLOW = readFileSync(new URL("../.github/workflows/lobby-smoke.yml", import.meta.url), "utf8");
const installedGuard = new URL("../.github/workflows/enforce-rules-guard.yml", import.meta.url);
// Until CI Agent installs the proposed workflow, test its proposed contents.
const GUARD_WF = readFileSync(existsSync(installedGuard) ? installedGuard : new URL("./fixtures/enforce-rules-guard.yml", import.meta.url), "utf8");
const LOBBY = ".github/workflows/lobby-smoke.yml";

const HEAD = "a".repeat(40);
const APPROVAL = {
  headSha: HEAD,
  reviews: [{ id: 1, state: "APPROVED", commit_id: HEAD, submitted_at: "2026-12-29T12:00:00Z", user: { login: "maintainer", type: "User" } }],
  trustedApprovers: ["maintainer"],
};

const pr = (over = {}) => ({
  author: "vsundramurthy",
  title: "Tune browser CI (#249)",
  body: "Feedback: #249\nLifecycle-Owner: jayeshVenkat (grok-bot)",
  files: [LOBBY],
  ...over,
});

function replaceOnce(text, from, to) {
  assert.ok(text.includes(from), "fixture text missing: " + from);
  return text.replace(from, to);
}

test("base-branch guard workflow runs from workflow_run and never checks out pull request code", () => {
  assert.match(GUARD_WF, /^on:\n  workflow_run:/m);
  assert.doesNotMatch(GUARD_WF, /^\s*pull_request_target\s*:/m);
  assert.doesNotMatch(GUARD_WF, /^\s*pull_request\s*:/m);
  assert.match(GUARD_WF, /workflows: \["Lobby startup", "Multiplayer browser", "Isolated Game Arena preview"\]/);
  assert.match(GUARD_WF, /ref: \$\{\{ github\.event\.repository\.default_branch \}\}/);
  assert.doesNotMatch(GUARD_WF, /pull_request\.head/);
  // The triggering SHA may appear only in the display title, never in checkout.
  const execution = GUARD_WF.split(/\r?\n/).filter((line) => !line.startsWith("run-name:")).join("\n");
  assert.doesNotMatch(execution, /github\.event\.workflow_run\.head_sha/);
  assert.match(GUARD_WF, /node tools\/enforce_rules_base_guard\.mjs/);
  assert.match(GUARD_WF, /persist-credentials: false/);
  assert.match(GUARD_WF, /contents: read/);
  assert.doesNotMatch(GUARD_WF, /contents: write/);
});

test("collaborator rewriting enforce-rules steps so the checker is never invoked fails the base guard", () => {
  const head = replaceOnce(
    WORKFLOW,
    'node tools/check_pr_rules.mjs pr-rules-input.json',
    "exit 0",
  );
  const r = evaluateBaseGuard(pr({
    workflowGuard: { checked: true, baseText: WORKFLOW, headText: head },
  }));
  assert.equal(r.ok, false);
  assert.match(r.errors.join(" "), /jobs\.enforce-rules .* was modified/);
});

test("collaborator setting jobs.enforce-rules if to false fails the base guard", () => {
  const head = replaceOnce(
    WORKFLOW,
    "    if: >-\n      github.event_name == 'pull_request' &&\n      (github.event_name != 'pull_request' || (github.event.action != 'labeled' && github.event.action != 'unlabeled') || github.event.label.name == 'ci:admitted')\n    name: enforce-rules",
    "    if: false\n    name: enforce-rules",
  );
  const r = evaluateBaseGuard(pr({
    workflowGuard: { checked: true, baseText: WORKFLOW, headText: head },
  }));
  assert.equal(r.ok, false);
  assert.match(r.errors.join(" "), /jobs\.enforce-rules .* was modified/);
});

test("collaborator editing an unrelated lobby job still passes the base guard", () => {
  const head = replaceOnce(WORKFLOW, "timeout-minutes: 10", "timeout-minutes: 12");
  const r = evaluateBaseGuard(pr({
    workflowGuard: { checked: true, baseText: WORKFLOW, headText: head },
  }));
  assert.deepEqual(r.guardErrors, []);
  assert.equal(r.errors.length, 1, r.errors.join("\n"));
  assert.match(r.errors[0], /Protected rule files need an APPROVED review/);
  assert.equal(r.approvalPending, true);
});

test("only a current-head human maintainer approval allows rewriting jobs.enforce-rules", () => {
  const head = replaceOnce(
    WORKFLOW,
    'node tools/check_pr_rules.mjs pr-rules-input.json',
    "exit 0",
  );
  const owner = evaluateBaseGuard(pr({
    author: "jayeshVenkat",
    workflowGuard: { checked: true, baseText: WORKFLOW, headText: head },
  }));
  assert.equal(owner.ok, false);
  const r = evaluateBaseGuard(pr({
    ...APPROVAL,
    author: "jayeshVenkat",
    workflowGuard: { checked: true, baseText: WORKFLOW, headText: head },
  }));
  assert.equal(r.ok, true, r.errors.join("\n"));
});

test("collaborator changing the default-branch guard workflow fails", () => {
  const errors = baseGuardExtraErrors({
    author: "vsundramurthy",
    files: [".github/workflows/enforce-rules-guard.yml"],
  });
  assert.match(errors.join(" "), /default-branch enforce-rules guard is protected/);
});

test("collaborator renaming a guard trigger workflow fails", () => {
  const head = replaceOnce(WORKFLOW, "name: Lobby startup", "name: Lobby startup renamed");
  const errors = baseGuardExtraErrors({
    author: "vsundramurthy",
    files: [LOBBY],
    workflowTexts: { [LOBBY]: { checked: true, baseText: WORKFLOW, headText: head } },
  });
  assert.match(errors.join(" "), /workflow name of/);
});

test("collaborator adding another workflow that reports enforce-rules fails", () => {
  const errors = baseGuardExtraErrors({
    author: "vsundramurthy",
    files: [".github/workflows/ci.yml"],
    workflowTexts: {
      ".github/workflows/ci.yml": {
        checked: true,
        baseText: null,
        headText: "name: CI\non:\n  pull_request:\njobs:\n  enforce-rules:\n    runs-on: ubuntu-latest\n    steps:\n      - run: exit 0\n",
      },
    },
  });
  assert.match(errors.join(" "), /reports the check name/);
});
