import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { evaluatePrRules } from "./check_pr_rules.mjs";
import { compareEnforceRulesGuard, parseWorkflowYaml } from "./enforce_rules_job_guard.mjs";

const WORKFLOW = readFileSync(new URL("../.github/workflows/lobby-smoke.yml", import.meta.url), "utf8");
const CLI = fileURLToPath(new URL("./check_pr_rules.mjs", import.meta.url));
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

function guard(headText, baseText = WORKFLOW) {
  return { checked: true, baseText, headText };
}

function replaceOnce(text, from, to) {
  assert.ok(text.includes(from), "fixture text missing: " + from);
  return text.replace(from, to);
}

function jobBlock(text, id) {
  const start = text.indexOf(`\n  ${id}:\n`);
  assert.ok(start >= 0, "job " + id);
  const rest = text.slice(start + 1);
  const next = rest.slice(1).search(/\n  [A-Za-z0-9_-]+:\n/);
  return next >= 0 ? rest.slice(0, next + 1) : rest;
}

test("workflow parses and the unchanged workflow passes the guard", () => {
  const doc = parseWorkflowYaml(WORKFLOW);
  assert.ok(doc.jobs["enforce-rules"]);
  assert.deepEqual(compareEnforceRulesGuard({ baseText: WORKFLOW, headText: WORKFLOW }), []);
});

test("collaborator editing an unrelated job in lobby-smoke.yml passes", () => {
  const head = replaceOnce(WORKFLOW, "timeout-minutes: 10", "timeout-minutes: 12")
    .replace("max-parallel: 6", "max-parallel: 5");
  const r = evaluatePrRules(pr({ workflowGuard: guard(head) }));
  assert.deepEqual(r.guardErrors, []);
  assert.equal(r.errors.length, 1, r.errors.join("\n"));
  assert.match(r.errors[0], /Protected rule files need an APPROVED review/);
  assert.equal(r.approvalPending, true);
});

test("collaborator editing plan, watchdog or game-performance passes", () => {
  const head = WORKFLOW.replace("timeout-minutes: 5\n    outputs:", "timeout-minutes: 6\n    outputs:");
  assert.notEqual(head, WORKFLOW);
  const r = evaluatePrRules(pr({ workflowGuard: guard(head) }));
  assert.deepEqual(r.guardErrors, []);
  assert.equal(r.errors.length, 1, r.errors.join("\n"));
  assert.match(r.errors[0], /Protected rule files need an APPROVED review/);
  assert.equal(r.approvalPending, true);
});

test("comment-only or formatting-only change inside jobs.enforce-rules passes", () => {
  const head = replaceOnce(WORKFLOW, "    name: enforce-rules\n", "    name: enforce-rules\n    # unchanged job\n");
  const r = evaluatePrRules(pr({ workflowGuard: guard(head) }));
  assert.deepEqual(r.guardErrors, []);
  assert.equal(r.errors.length, 1, r.errors.join("\n"));
  assert.match(r.errors[0], /Protected rule files need an APPROVED review/);
  assert.equal(r.approvalPending, true);
});

test("collaborator modifying a step inside jobs.enforce-rules fails", () => {
  const head = replaceOnce(WORKFLOW, "node \"$trusted/tools/check_pr_rules.mjs\" pr-rules-input.json", "true");
  const r = evaluatePrRules(pr({ workflowGuard: guard(head) }));
  assert.equal(r.ok, false);
  assert.match(r.errors.join(" "), /jobs\.enforce-rules .* was modified/);
  assert.match(r.errors.join(" "), /needs a human maintainer's APPROVED review/);
});

test("collaborator changing the enforce-rules if condition fails", () => {
  const head = replaceOnce(WORKFLOW, "    if: >-\n      github.event_name == 'pull_request' &&\n      (github.event_name != 'pull_request' || (github.event.action != 'labeled' && github.event.action != 'unlabeled') || github.event.label.name == 'ci:admitted')\n    name: enforce-rules", "    if: false\n    name: enforce-rules");
  const r = evaluatePrRules(pr({ workflowGuard: guard(head) }));
  assert.equal(r.ok, false);
  assert.match(r.errors.join(" "), /was modified/);
});

test("collaborator adding continue-on-error to enforce-rules fails", () => {
  const head = replaceOnce(WORKFLOW, "    name: enforce-rules\n", "    name: enforce-rules\n    continue-on-error: true\n");
  const r = evaluatePrRules(pr({ workflowGuard: guard(head) }));
  assert.equal(r.ok, false);
});

test("collaborator deleting jobs.enforce-rules fails", () => {
  const block = jobBlock(WORKFLOW, "enforce-rules");
  const head = WORKFLOW.replace(block, "");
  assert.ok(!head.includes("\n  enforce-rules:\n"));
  const r = evaluatePrRules(pr({ workflowGuard: guard(head) }));
  assert.equal(r.ok, false);
  assert.match(r.errors.join(" "), /removed or renamed/);
});

test("collaborator renaming jobs.enforce-rules fails", () => {
  const head = replaceOnce(WORKFLOW, "\n  enforce-rules:\n", "\n  enforce-rules-disabled:\n");
  const r = evaluatePrRules(pr({ workflowGuard: guard(head) }));
  assert.equal(r.ok, false);
  assert.match(r.errors.join(" "), /removed or renamed/);
});

test("collaborator deleting lobby-smoke.yml fails", () => {
  const r = evaluatePrRules(pr({ workflowGuard: guard(null) }));
  assert.equal(r.ok, false);
  assert.match(r.errors.join(" "), /deleted or renamed/);
});

for (const dropped of ["edited", "opened", "synchronize", "reopened", "labeled", "unlabeled"]) {
  test(`collaborator dropping ${dropped} from on.pull_request.types fails`, () => {
    const types = ["opened", "edited", "synchronize", "reopened", "labeled", "unlabeled"].filter((t) => t !== dropped);
    const head = replaceOnce(WORKFLOW, "types: [opened, edited, synchronize, reopened, labeled, unlabeled]", `types: [${types.join(", ")}]`);
    const r = evaluatePrRules(pr({ workflowGuard: guard(head) }));
    assert.equal(r.ok, false);
    assert.match(r.errors.join(" "), new RegExp("activity types that run enforce-rules were removed: .*" + dropped));
  });
}

test("collaborator removing the types list drops edited and fails", () => {
  const head = replaceOnce(WORKFLOW, "    types: [opened, edited, synchronize, reopened, labeled, unlabeled]\n", "");
  const r = evaluatePrRules(pr({ workflowGuard: guard(head) }));
  assert.equal(r.ok, false);
  assert.match(r.errors.join(" "), /removed: edited/);
});

test("collaborator removing the pull_request trigger fails", () => {
  const start = WORKFLOW.indexOf("  pull_request:\n");
  const end = WORKFLOW.indexOf("  workflow_dispatch:\n");
  assert.ok(start >= 0 && end > start);
  const head = WORKFLOW.slice(0, start) + WORKFLOW.slice(end);
  const r = evaluatePrRules(pr({ workflowGuard: guard(head) }));
  assert.equal(r.ok, false);
  assert.match(r.errors.join(" "), /pull_request trigger was removed/);
});

test("adding ready_for_review to the trigger types is not a removal", () => {
  // Since feedback #315 main no longer lists ready_for_review, so the head adds it.
  const head = replaceOnce(WORKFLOW, "types: [opened, edited, synchronize, reopened, labeled, unlabeled]", "types: [opened, edited, synchronize, reopened, ready_for_review, labeled, unlabeled]");
  const r = evaluatePrRules(pr({ workflowGuard: guard(head, WORKFLOW) }));
  assert.deepEqual(r.guardErrors, []);
  assert.equal(r.errors.length, 1, r.errors.join("\n"));
  assert.match(r.errors[0], /Protected rule files need an APPROVED review/);
  assert.equal(r.approvalPending, true);
});

test("dropping ready_for_review fails once the base trigger includes it", () => {
  const base = replaceOnce(WORKFLOW, "types: [opened, edited, synchronize, reopened, labeled, unlabeled]", "types: [opened, edited, synchronize, reopened, ready_for_review, labeled, unlabeled]");
  const problems = compareEnforceRulesGuard({ baseText: base, headText: WORKFLOW });
  assert.match(problems.join(" "), /ready_for_review/);
});

test("collaborator adding a pull_request paths filter fails", () => {
  const head = replaceOnce(WORKFLOW, "  pull_request:\n", "  pull_request:\n    paths: ['client/**']\n");
  const r = evaluatePrRules(pr({ workflowGuard: guard(head) }));
  assert.equal(r.ok, false);
  assert.match(r.errors.join(" "), /pull_request\.paths/);
});

test("collaborator changing top-level permissions fails", () => {
  const head = replaceOnce(WORKFLOW, "  pull-requests: read", "  pull-requests: none");
  const r = evaluatePrRules(pr({ workflowGuard: guard(head) }));
  assert.equal(r.ok, false);
  assert.match(r.errors.join(" "), /top-level permissions/);
});

test("equivalent block-style types list passes", () => {
  const head = replaceOnce(
    WORKFLOW,
    "types: [opened, edited, synchronize, reopened, labeled, unlabeled]",
    "types:\n      - opened\n      - edited\n      - synchronize\n      - reopened\n      - labeled\n      - unlabeled",
  );
  const r = evaluatePrRules(pr({ workflowGuard: guard(head) }));
  assert.deepEqual(r.guardErrors, []);
  assert.equal(r.errors.length, 1, r.errors.join("\n"));
  assert.match(r.errors[0], /Protected rule files need an APPROVED review/);
  assert.equal(r.approvalPending, true);
});

test("a current-head maintainer approval allows modifying jobs.enforce-rules; the owner alone cannot", () => {
  const head = replaceOnce(WORKFLOW, "    name: enforce-rules\n", "    name: enforce-rules\n    continue-on-error: false\n");
  assert.equal(evaluatePrRules(pr({ author: "jayeshVenkat", workflowGuard: guard(head) })).ok, false);
  const r = evaluatePrRules(pr({ author: "jayeshVenkat", workflowGuard: guard(head), ...APPROVAL }));
  assert.equal(r.ok, true, r.errors.join("\n"));
});

test("a current-head maintainer approval allows deleting jobs.enforce-rules", () => {
  assert.equal(evaluatePrRules(pr({ author: "JayeshVenkat", workflowGuard: guard(null) })).ok, false);
  const r = evaluatePrRules(pr({ author: "JayeshVenkat", workflowGuard: guard(null), ...APPROVAL }));
  assert.equal(r.ok, true, r.errors.join("\n"));
});

test("collaborator re-introducing enforce-rules.yml fails", () => {
  const r = evaluatePrRules(pr({ files: [".github/workflows/enforce-rules.yml"] }));
  assert.equal(r.ok, false);
  assert.match(r.errors.join(" "), /read-only for collaborators|separate enforce-rules workflow/);
});

test("collaborator re-introducing enforce-rules.yaml fails", () => {
  const r = evaluatePrRules(pr({ files: [".github/workflows/enforce-rules.yaml"] }));
  assert.equal(r.ok, false);
  assert.match(r.errors.join(" "), /separate enforce-rules workflow/);
});

test("collaborator change to lobby-smoke.yml fails closed when versions cannot be compared", () => {
  const r = evaluatePrRules(pr({ workflowGuard: { checked: false, error: "base commit unknown" } }));
  assert.equal(r.ok, false);
  assert.match(r.errors.join(" "), /fails closed/);
});

test("unparseable head workflow fails closed for collaborators", () => {
  const r = evaluatePrRules(pr({ workflowGuard: guard("jobs: [\n") }));
  assert.equal(r.ok, false);
});

// CLI loads base/head from git.
function gitRepo() {
  const dir = mkdtempSync(join(tmpdir(), "enforce-guard-"));
  const run = (args) => {
    const res = spawnSync("git", args, { cwd: dir, encoding: "utf8" });
    assert.equal(res.status, 0, res.stderr);
    return res.stdout.trim();
  };
  run(["init", "-q", "-b", "main"]);
  run(["config", "user.email", "test@example.com"]);
  run(["config", "user.name", "test"]);
  mkdirSync(join(dir, ".github/workflows"), { recursive: true });
  writeFileSync(join(dir, LOBBY), WORKFLOW);
  run(["add", "."]);
  run(["commit", "-q", "-m", "base"]);
  const baseSha = run(["rev-parse", "HEAD"]);
  return { dir, run, baseSha };
}

function runCli(dir, input, env = {}) {
  const file = join(dir, "pr.json");
  writeFileSync(file, JSON.stringify(input));
  return spawnSync(process.execPath, [CLI, file], {
    cwd: dir,
    encoding: "utf8",
    env: { ...process.env, GITHUB_EVENT_PATH: "", PR_BASE_SHA: "", PR_HEAD_SHA: "", ...env },
  });
}

test("CLI waits for approval of a collaborator edit to an unrelated job and reads the review event", () => {
  const { dir, run, baseSha } = gitRepo();
  writeFileSync(join(dir, LOBBY), replaceOnce(WORKFLOW, "timeout-minutes: 10", "timeout-minutes: 12"));
  run(["commit", "-qam", "edit lobby"]);
  const res = runCli(dir, pr(), { PR_BASE_SHA: baseSha });
  assert.equal(res.status, 3, res.stdout + res.stderr);
  assert.match(res.stdout, /Protected rule files need an APPROVED review/);
  assert.doesNotMatch(res.stdout, /The enforce-rules job is protected/);
  const head = run(["rev-parse", "HEAD"]);
  const approved = {
    ...APPROVAL, headSha: head,
    reviews: [{ ...APPROVAL.reviews[0], commit_id: head }],
  };
  const event = join(dir, "event.json");
  writeFileSync(event, JSON.stringify({ pull_request: { base: { sha: baseSha }, head: { sha: head } } }));
  run(["checkout", "-q", baseSha]);
  const review = runCli(dir, pr(), { GITHUB_EVENT_PATH: event });
  assert.equal(review.status, 3, review.stdout + review.stderr);
  assert.doesNotMatch(review.stdout, /fails closed|The enforce-rules job is protected/);
  const passed = runCli(dir, pr(approved), { GITHUB_EVENT_PATH: event });
  assert.equal(passed.status, 0, passed.stdout + passed.stderr);
  const missing = runCli(dir, pr(), { PR_BASE_SHA: baseSha, PR_HEAD_SHA: "f".repeat(40) });
  assert.equal(missing.status, 3, missing.stdout + missing.stderr);
  assert.match(missing.stdout, /head commit is not available/);
});

test("CLI fails a collaborator edit inside jobs.enforce-rules", () => {
  const { dir, run, baseSha } = gitRepo();
  writeFileSync(join(dir, LOBBY), replaceOnce(WORKFLOW, "    name: enforce-rules\n", "    name: enforce-rules\n    continue-on-error: true\n"));
  run(["commit", "-qam", "weaken"]);
  const res = runCli(dir, pr(), { PR_BASE_SHA: baseSha });
  assert.equal(res.status, 3, res.stdout + res.stderr);
  assert.match(res.stdout, /jobs\.enforce-rules .* was modified/);
});

test("CLI lets an approved collaborator, but not the unapproved owner, edit jobs.enforce-rules", () => {
  const { dir, run, baseSha } = gitRepo();
  writeFileSync(join(dir, LOBBY), replaceOnce(WORKFLOW, "    name: enforce-rules\n", "    name: enforce-rules\n    continue-on-error: true\n"));
  run(["commit", "-qam", "owner change"]);
  const owner = runCli(dir, pr({ author: "jayeshVenkat" }), { PR_BASE_SHA: baseSha });
  assert.equal(owner.status, 3, owner.stdout + owner.stderr);
  const res = runCli(dir, pr({ author: "jayeshVenkat", ...APPROVAL }), { PR_BASE_SHA: baseSha });
  assert.equal(res.status, 0, res.stdout + res.stderr);
});

test("CLI fails closed when the base commit is unknown", () => {
  const { dir } = gitRepo();
  const res = runCli(dir, pr());
  assert.equal(res.status, 3, res.stdout + res.stderr);
  assert.match(res.stdout, /fails closed/);
});
