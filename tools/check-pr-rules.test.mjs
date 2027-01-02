import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { evaluatePrRules, findFeedbackIds, isTestFile, changedPaths, PROTECTED_PATHS, PROTECTED_PREFIXES } from "./check_pr_rules.mjs";

const CLI = fileURLToPath(new URL("./check_pr_rules.mjs", import.meta.url));

const base = (over = {}) => ({
  author: "jayeshVenkat",
  title: "Add collaborator rule enforcement (#93)",
  body: "Feedback: #93\nLifecycle-Owner: jayeshVenkat (grok-bot)\n\nAdds the enforce-rules check.",
  files: ["tools/check-pr-rules.test.mjs", "README.md"],
  ...over,
});

// ---------- passing baseline ----------

test("owner PR with one feedback reference passes", () => {
  const r = evaluatePrRules(base());
  assert.equal(r.ok, true, r.errors.join("\n"));
  assert.deepEqual(r.feedbackIds, [93]);
});

// ---------- Rule 1: protected files ----------

test("protected path list matches CODEOWNERS scope", () => {
  assert.deepEqual(PROTECTED_PATHS, [
    "AGENTS.md",
    "CLAUDE.md",
    "CONTRIBUTING.md",
    "docs/pr-lifecycle-claims.md",
    "docs/review-knowledge.md",
    "docs/feedback-mcp.md",
    ".github/CODEOWNERS",
    ".github/workflows/enforce-rules.yml",
    ".github/PULL_REQUEST_TEMPLATE.md",
    "tools/check_pr_rules.mjs",
    "tools/maintainer_approvers.mjs",
    "tools/maintainer-approvers.json",
    "tools/review_verdict.mjs",
    "tools/app-merge-gate.mjs",
    "tools/app-review-gate.mjs",
    "tools/pr-owner-labels.mjs",
    "tools/maintainer-approval-label.mjs",
    "backend/app/distributed_review.py",
    "backend/app/maintainer_merge.py",
    "backend/app/maintainer_ci.py",
    "backend/app/pr_lifecycle.py",
    "backend/app/pr_workflow.py",
    "backend/app/workflow_backfill.py", "backend/app/workflow_evidence.py",
    ".github/workflows/lobby-smoke.yml",
    ".github/workflows/enforce-rules-review.yml",
    "docs/ci.md",
  ]);
  assert.deepEqual(PROTECTED_PREFIXES, [".github/", "docs/agents/"]);
});

for (const p of PROTECTED_PATHS) {
  test(`collaborator cannot modify protected file ${p}`, () => {
    const r = evaluatePrRules(base({ author: "vsundramurthy", files: [p, "README.md"] }));
    assert.equal(r.ok, false);
    assert.match(r.errors.join(" "), /current head SHA/);
    assert.match(r.errors.join(" "), /from a human maintainer/);
    assert.deepEqual(r.protectedChanges, [p]);
  });

  test(`the former owner author does not pass protected file ${p} without an approval`, () => {
    const r = evaluatePrRules(base({ author: "jayeshVenkat", files: [p] }));
    assert.equal(r.ok, false);
  });

  test(`a trusted maintainer approval on the current head passes protected file ${p}`, () => {
    const head = "a".repeat(40);
    const r = evaluatePrRules(base({
      author: "game-arena-grok-bot[bot]",
      files: [p, "backend/tests/test_maintainer_merge.py"],
      headSha: head,
      reviews: [{ id: 1, state: "APPROVED", commit_id: head, submitted_at: "2026-12-29T20:00:00Z", user: { login: "maintainer-one" } }],
      trustedApprovers: ["maintainer-one", "jayeshVenkat"],
    }));
    assert.equal(r.ok, true, r.errors.join("\n"));
  });
}

test("a maintainer author alone does not pass a protected-file change", () => {
  const r = evaluatePrRules(base({ author: "JayeshVenkat", files: ["AGENTS.md"] }));
  assert.equal(r.ok, false);
});

test("collaborator renaming a protected file away is rejected", () => {
  const r = evaluatePrRules(base({
    author: "y3shw8nth",
    files: [{ filename: "AGENTS-old.md", previous_filename: "AGENTS.md", status: "renamed" }],
  }));
  assert.equal(r.ok, false);
  assert.deepEqual(r.protectedChanges, ["AGENTS.md"]);
});

test("all workflow files are protected", () => {
  const r = evaluatePrRules(base({ author: "vsundramurthy", files: [".github/workflows/multiplayer-browser.yml", "docs/ci-commands.md"] }));
  assert.equal(r.ok, false);
  assert.deepEqual(r.protectedChanges, [".github/workflows/multiplayer-browser.yml"]);
});

test("similarly named but unprotected paths are not protected", () => {
  const r = evaluatePrRules(base({ author: "vsundramurthy", files: ["client/AGENTS.md", "docs/AGENTS.md", ".github-other/workflows/enforce-rules.yaml"] }));
  assert.equal(r.ok, true, r.errors.join("\n"));
});

test("missing author is treated as a collaborator for protected files", () => {
  const r = evaluatePrRules(base({ author: "", files: [".github/CODEOWNERS"] }));
  assert.equal(r.ok, false);
});

test("changedPaths normalizes strings and API objects", () => {
  assert.deepEqual(changedPaths(["./AGENTS.md", { filename: "a.js" }, { filename: "b.js", previous_filename: "c.js" }]), ["AGENTS.md", "a.js", "b.js", "c.js"]);
});

// ---------- Rule 2: exactly one feedback item ----------

test("recognizes Feedback: #N in body", () => {
  assert.deepEqual(findFeedbackIds({ title: "Something", body: "Feedback: #12" }), [12]);
});

test("recognizes Feedback #N", () => {
  assert.deepEqual(findFeedbackIds({ title: "Feedback #7: fix", body: "" }), [7]);
});

test("recognizes feedback item #N case-insensitively", () => {
  assert.deepEqual(findFeedbackIds({ title: "", body: "Implements feedback item #42." }), [42]);
});

test("recognizes markdown-emphasized feedback label", () => {
  assert.deepEqual(findFeedbackIds({ title: "", body: "**Feedback:** #5" }), [5]);
  assert.deepEqual(findFeedbackIds({ title: "", body: "- **Feedback**: #6" }), [6]);
});

test("recognizes trailing (#N) in the title only", () => {
  assert.deepEqual(findFeedbackIds({ title: "Fix score sync (#88)", body: "" }), [88]);
  assert.deepEqual(findFeedbackIds({ title: "Fix score sync", body: "See notes (#88)" }), []);
});

test("same feedback ID repeated counts once", () => {
  const r = evaluatePrRules(base({ title: "Expandable learnings (#91)", body: "Feedback: #91\nLifecycle-Owner: jayeshVenkat (human)\nAlso feedback item #91." }));
  assert.equal(r.ok, true, r.errors.join("\n"));
  assert.deepEqual(r.feedbackIds, [91]);
});

test("PR number mentions are not feedback references", () => {
  assert.deepEqual(findFeedbackIds({ title: "Follow-up", body: "Builds on PR #127 and pull/128. See pull request #129." }), []);
  assert.deepEqual(findFeedbackIds({ title: "Follow-up", body: "Fixes PR #127. Closes PR #128. Merges PR #129." }), []);
  assert.deepEqual(findFeedbackIds({ title: "Follow-up (PR #127)", body: "" }), []);
  assert.deepEqual(findFeedbackIds({ title: "Follow-up PR (#127)", body: "" }), []);
});

test("feedback reference plus PR mentions still resolves to one feedback item", () => {
  const r = evaluatePrRules(base({
    title: "Turbo Rush score sync (#88)",
    body: "Feedback: #88\nLifecycle-Owner: jayeshVenkat (grok-bot)\n\nFollows PR #128 and pull request #129 (https://github.com/Jayesh-Gaming-World/Game-Arena/pull/127).",
  }));
  assert.equal(r.ok, true, r.errors.join("\n"));
  assert.deepEqual(r.feedbackIds, [88]);
});

test("bare #N without a feedback label is not a feedback reference", () => {
  assert.deepEqual(findFeedbackIds({ title: "Fix #12", body: "Closes #13" }), []);
});

test("missing feedback reference fails with guidance pointing to AGENTS.md", () => {
  const r = evaluatePrRules(base({ title: "Misc cleanup", body: "No reference here. PR #12." }));
  assert.equal(r.ok, false);
  assert.match(r.errors.join(" "), /No feedback item referenced/);
  assert.match(r.errors.join(" "), /AGENTS\.md/);
});

test("more than one distinct feedback item fails", () => {
  const r = evaluatePrRules(base({ title: "Two things (#91)", body: "Feedback: #92" }));
  assert.equal(r.ok, false);
  assert.match(r.errors.join(" "), /More than one feedback item/);
  assert.match(r.errors.join(" "), /#91, #92/);
});

test("null title and body are handled", () => {
  const r = evaluatePrRules({ author: "jayeshVenkat", title: null, body: null, files: [] });
  assert.equal(r.ok, false);
});

test("passes when title ends with (#218) and body has Feedback: #218", () => {
  const r = evaluatePrRules(base({
    title: "Guard Git Workflow stale PR snapshots (#218)",
    body: "Feedback: #218\nLifecycle-Owner: jayeshVenkat (grok-bot)",
  }));
  assert.equal(r.ok, true, r.errors.join("\n"));
  assert.deepEqual(r.feedbackIds, [218]);
});

test("fails when body has Feedback: #218 but title omits trailing (#218)", () => {
  const r = evaluatePrRules(base({
    title: "Guard Git Workflow stale PR snapshots",
    body: "Feedback: #218\nLifecycle-Owner: jayeshVenkat (grok-bot)",
  }));
  assert.equal(r.ok, false);
  assert.match(r.errors.join(" "), /PR title must end with "\(Feedback #<id>\)" matching the linked feedback item/);
  assert.match(r.errors.join(" "), /Fix lobby layout \(Feedback #<id>\)/);
});

test("fails when title ends with (#218) and body has Feedback: #219", () => {
  const r = evaluatePrRules(base({
    title: "Guard Git Workflow stale PR snapshots (#218)",
    body: "Feedback: #219\nLifecycle-Owner: jayeshVenkat (grok-bot)",
  }));
  assert.equal(r.ok, false);
  assert.match(r.errors.join(" "), /More than one feedback item|#218.*#219|#219.*#218/);
});

test("fails when title ends with PR (#218)", () => {
  const r = evaluatePrRules(base({
    title: "Follow-up PR (#218)",
    body: "Feedback: #218\nLifecycle-Owner: jayeshVenkat (grok-bot)",
  }));
  assert.equal(r.ok, false);
  assert.match(r.errors.join(" "), /PR title must end with "\(Feedback #<id>\)" matching the linked feedback item/);
});

test("fails when title ends with pull request (#218)", () => {
  const r = evaluatePrRules(base({
    title: "Follow-up pull request (#218)",
    body: "Feedback: #218\nLifecycle-Owner: jayeshVenkat (grok-bot)",
  }));
  assert.equal(r.ok, false);
  assert.match(r.errors.join(" "), /PR title must end with "\(Feedback #<id>\)"/);
});

test("fails when only the title has trailing (#218) and the body lacks Feedback: #<id>", () => {
  const r = evaluatePrRules(base({
    title: "Guard Git Workflow stale PR snapshots (#218)",
    body: "Lifecycle-Owner: jayeshVenkat (grok-bot)",
  }));
  assert.equal(r.ok, false);
  assert.ok(r.errors.join(" ").includes('PR body must include "Feedback: `#<id>`"'));
});

// ---------- Rule 3: tests for code changes ----------

test("backend/app change without tests fails", () => {
  const r = evaluatePrRules(base({ files: ["backend/app/main.py"] }));
  assert.equal(r.ok, false);
  assert.match(r.errors.join(" "), /without a changed test file/);
});

test("backend/tools change without tests fails", () => {
  const r = evaluatePrRules(base({ files: ["backend/tools/feedback.py"] }));
  assert.equal(r.ok, false);
});

test("client/src change without tests fails", () => {
  const r = evaluatePrRules(base({ files: ["client/src/club/duel.ts"] }));
  assert.equal(r.ok, false);
});

test("code change with backend/tests change passes", () => {
  const r = evaluatePrRules(base({ files: ["backend/app/main.py", "backend/tests/test_main.py"] }));
  assert.equal(r.ok, true, r.errors.join("\n"));
});

test("code change with tools/*.test.mjs change passes", () => {
  const r = evaluatePrRules(base({ files: ["client/src/App.tsx", "tools/feedback-ux.test.mjs"] }));
  assert.equal(r.ok, true, r.errors.join("\n"));
});

test("code change with client test change passes", () => {
  const r = evaluatePrRules(base({ files: ["client/src/App.tsx", "client/src/__tests__/app.test.tsx"] }));
  assert.equal(r.ok, true, r.errors.join("\n"));
});

test("code change with top-level tests/ change passes", () => {
  const r = evaluatePrRules(base({ files: ["client/src/App.tsx", "tests/app.spec.ts"] }));
  assert.equal(r.ok, true, r.errors.join("\n"));
});

test("code change with non-empty No-tests-reason passes", () => {
  const r = evaluatePrRules(base({ files: ["backend/app/main.py"], body: "Feedback: #93\nLifecycle-Owner: jayeshVenkat (grok-bot)\nNo-tests-reason: comment-only change" }));
  assert.equal(r.ok, true, r.errors.join("\n"));
});

test("empty No-tests-reason does not satisfy the test rule", () => {
  const r = evaluatePrRules(base({ files: ["backend/app/main.py"], body: "Feedback: #93\nNo-tests-reason:   " }));
  assert.equal(r.ok, false);
});

test("changed test file under client/src alone is not a code change", () => {
  const r = evaluatePrRules(base({ files: ["client/src/foo.test.ts"] }));
  assert.equal(r.ok, true, r.errors.join("\n"));
  assert.deepEqual(r.codeChanges, []);
});

test("docs-only change does not require tests", () => {
  const r = evaluatePrRules(base({ files: ["README.md", "docs/ci-commands.md"] }));
  assert.equal(r.ok, true, r.errors.join("\n"));
});

test("isTestFile classification", () => {
  assert.equal(isTestFile("backend/tests/test_x.py"), true);
  assert.equal(isTestFile("tools/a.test.mjs"), true);
  assert.equal(isTestFile("tools/nested/a.test.mjs"), false);
  assert.equal(isTestFile("client/src/a.test.tsx"), true);
  assert.equal(isTestFile("tests/x.py"), true);
  assert.equal(isTestFile("backend/app/main.py"), false);
});

test("multiple violations are all reported", () => {
  const r = evaluatePrRules({ author: "someone", title: "No ref", body: "", files: ["AGENTS.md", "backend/app/x.py"] });
  assert.equal(r.ok, false);
  assert.equal(r.errors.length, 5);
  assert.match(r.errors[0], /authorized maintainer author and matching Lifecycle-Owner/);
  assert.match(r.errors[1], /APPROVED review from a human maintainer on the current head SHA/);
  assert.match(r.errors[2], /No feedback item referenced/);
  assert.match(r.errors[3], /No lifecycle owner line found/);
  assert.match(r.errors[4], /without a changed test file/);
});

// ---------- CLI ----------

function runCli(args, opts = {}) {
  return spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8", ...opts });
}

test("CLI reads a JSON file and exits 0 on pass", () => {
  const dir = mkdtempSync(join(tmpdir(), "pr-rules-"));
  const file = join(dir, "pr.json");
  const summary = join(dir, "summary.md");
  writeFileSync(file, JSON.stringify(base()));
  const res = runCli([file], { env: { ...process.env, GITHUB_STEP_SUMMARY: summary } });
  assert.equal(res.status, 0, res.stdout + res.stderr);
  assert.match(res.stdout, /passed/);
  assert.match(readFileSync(summary, "utf8"), /enforce-rules: passed/);
});

test("CLI reads stdin and exits 1 on failure with annotations", () => {
  const res = runCli(["-"], { input: JSON.stringify(base({ title: "No ref", body: "" })) });
  assert.equal(res.status, 1);
  assert.match(res.stdout, /::error title=enforce-rules::No feedback item referenced/);
});

test("CLI reads PR_* environment variables", () => {
  const res = runCli([], {
    input: "",
    env: { ...process.env, PR_AUTHOR: "vsundramurthy", PR_TITLE: "Docs (#93)", PR_BODY: "", PR_FILES: "AGENTS.md\nREADME.md" },
  });
  assert.equal(res.status, 1);
  assert.match(res.stdout, /current head SHA/);
});

test("CLI exits 2 on invalid input", () => {
  const res = runCli(["-"], { input: "{not json" });
  assert.equal(res.status, 2);
});

// ---------- Rule 1: maintainer approval on the current head ----------

const HEAD = "a".repeat(40);
const OLD = "b".repeat(40);

const review = (over = {}) => ({
  id: 1,
  state: "APPROVED",
  commit_id: HEAD,
  submitted_at: "2026-12-29T20:00:00Z",
  user: { login: "maintainer-one" },
  ...over,
});

const protectedPr = (over = {}) => base({
  author: "game-arena-grok-bot[bot]",
  files: ["AGENTS.md"],
  headSha: HEAD,
  reviews: [],
  trustedApprovers: ["maintainer-one", "maintainer-two", "jayeshVenkat"],
  ...over,
});

test("verified author and owner must match for the maintainer exemption", () => {
  const body = "Feedback: #93\nLifecycle-Owner: maintainer-one (chatgpt)";
  const direct = protectedPr({ author: "Maintainer-One", body, reviews: [review({ user: { login: "maintainer-two", type: "User" } })] });
  assert.equal(evaluatePrRules(direct).ok, true);
  assert.equal(evaluatePrRules({ ...direct, reviews: [] }).ok, true);
  assert.equal(evaluatePrRules({ ...direct, author: "outsider", body: "Feedback: #93\nLifecycle-Owner: outsider (chatgpt)" }).ok, false);
  assert.equal(evaluatePrRules({ ...direct, body: "Feedback: #93\nLifecycle-Owner: maintainer-two (chatgpt)" }).ok, false);
});

test("a registered App owner's own approval does not count", () => {
  const r = evaluatePrRules(protectedPr({ reviews: [review({ user: { login: "JayeshVenkat", type: "User" } })] }));
  assert.equal(r.ok, false);
  assert.equal(r.approvalPending, true);
});

test("a mismatched maintainer cannot use the exemption", () => {
  for (const author of ["maintainer-one", "maintainer-two"]) {
    const r = evaluatePrRules(protectedPr({ author }));
    assert.equal(r.ok, false, author);
    assert.match(r.errors.join(" "), /APPROVED review from a human maintainer on the current head SHA/);
  }
});

test("a trusted maintainer approval on the current head passes a protected-file change", () => {
  const r = evaluatePrRules(protectedPr({ reviews: [review()] }));
  assert.equal(r.ok, true, r.errors.join("\n"));
});

test("a second trusted maintainer's approval on the current head also passes", () => {
  const r = evaluatePrRules(protectedPr({ reviews: [review({ user: { login: "Maintainer-Two" } })] }));
  assert.equal(r.ok, true, r.errors.join("\n"));
});

test("a trusted maintainer approval on an older head fails a protected-file change", () => {
  const r = evaluatePrRules(protectedPr({ reviews: [review({ commit_id: OLD })] }));
  assert.equal(r.ok, false);
  assert.match(r.errors.join(" "), /current head SHA/);
});

test("an approval from an account that is not a trusted approver fails", () => {
  const r = evaluatePrRules(protectedPr({ reviews: [review({ user: { login: "some-contributor" } })] }));
  assert.equal(r.ok, false);
  assert.match(r.errors.join(" "), /not a maintainer/);
});

test("with no trusted approvers resolved, no approval passes", () => {
  const r = evaluatePrRules(protectedPr({ reviews: [review()], trustedApprovers: [] }));
  assert.equal(r.ok, false);
});

test("a trusted approver cannot approve their own pull request", () => {
  const r = evaluatePrRules(protectedPr({ author: "Maintainer-One", reviews: [review()] }));
  assert.equal(r.ok, false);
});

test("a dismissed maintainer approval fails a protected-file change", () => {
  const r = evaluatePrRules(protectedPr({
    reviews: [
      review({ id: 1, state: "APPROVED" }),
      review({ id: 2, state: "DISMISSED", submitted_at: "2026-12-29T21:00:00Z" }),
    ],
  }));
  assert.equal(r.ok, false);
});

test("a maintainer approval superseded by CHANGES_REQUESTED fails a protected-file change", () => {
  const r = evaluatePrRules(protectedPr({
    reviews: [
      review({ id: 1, state: "APPROVED" }),
      review({ id: 2, state: "CHANGES_REQUESTED", submitted_at: "2026-12-29T21:00:00Z" }),
    ],
  }));
  assert.equal(r.ok, false);
});

test("a later comment does not replace a maintainer's approval on the current head", () => {
  const r = evaluatePrRules(protectedPr({
    reviews: [
      review({ id: 1, state: "APPROVED" }),
      review({ id: 2, state: "COMMENTED", submitted_at: "2026-12-29T21:00:00Z" }),
    ],
  }));
  assert.equal(r.ok, true, r.errors.join("\n"));
});

test("one maintainer's standing approval passes even if another reviewer requested changes", () => {
  const r = evaluatePrRules(protectedPr({
    reviews: [
      review({ id: 1, state: "APPROVED" }),
      review({ id: 2, state: "CHANGES_REQUESTED", submitted_at: "2026-12-29T21:00:00Z", user: { login: "maintainer-two" } }),
    ],
  }));
  assert.equal(r.ok, true, r.errors.join("\n"));
});

test("an approval from a bot account never passes a protected-file change", () => {
  const byType = evaluatePrRules(protectedPr({ reviews: [review({ user: { login: "maintainer-one", type: "Bot" } })] }));
  assert.equal(byType.ok, false);
  const byLogin = evaluatePrRules(protectedPr({
    reviews: [review({ user: { login: "game-arena-grok-bot[bot]", type: "Bot" } })],
    trustedApprovers: ["game-arena-grok-bot[bot]"],
  }));
  assert.equal(byLogin.ok, false);
});

test("a human maintainer approval with user.type User passes", () => {
  const r = evaluatePrRules(protectedPr({ reviews: [review({ user: { login: "maintainer-one", type: "User" } })] }));
  assert.equal(r.ok, true, r.errors.join("\n"));
});

test("a missing maintainer approval alone exits 3 and marks approval_pending", () => {
  const dir = mkdtempSync(join(tmpdir(), "approval-pending-"));
  const out = join(dir, "output.txt");
  writeFileSync(out, "");
  const input = JSON.stringify(protectedPr({ reviews: [] }));
  const res = runCli(["-"], { input, env: { ...process.env, GITHUB_OUTPUT: out } });
  assert.equal(res.status, 3);
  assert.match(readFileSync(out, "utf8"), /^approval_pending=true$/m);
});

test("a missing approval together with another rule failure exits 1", () => {
  const res = runCli(["-"], { input: JSON.stringify(protectedPr({ reviews: [], title: "No feedback id" })) });
  assert.equal(res.status, 1);
});

test("the gate scripts and approver config are protected paths", () => {
  for (const p of ["tools/check_pr_rules.mjs", "tools/maintainer_approvers.mjs", "tools/maintainer-approvers.json", "tools/review_verdict.mjs"]) {
    assert.ok(PROTECTED_PATHS.includes(p), p);
    const r = evaluatePrRules(base({ author: "some-contributor", files: [p] }));
    assert.equal(r.ok, false, p);
    assert.equal(r.approvalPending, false, p);
  }
});

// ---------- Feedback #379: generated test catalog ----------

test("a pull request that edits the generated test catalog fails enforce-rules", () => {
  const r = evaluatePrRules(base({ files: ["tools/check-pr-rules.test.mjs", "backend/app/test_suites_catalog.json"] }));
  assert.equal(r.ok, false);
  assert.match(r.errors.join("\n"), /owned by the post-merge job on main/);
  assert.match(r.errors.join("\n"), /git checkout origin\/main -- backend\/app\/test_suites_catalog\.json/);
});

test("renaming the generated test catalog away also fails", () => {
  const r = evaluatePrRules(base({ files: [{ filename: "backend/app/old_catalog.json", previous_filename: "backend/app/test_suites_catalog.json", status: "renamed" }] }));
  assert.equal(r.ok, false);
  assert.match(r.errors.join("\n"), /must not change it/);
});

test("a pull request that leaves the generated test catalog alone passes", () => {
  const r = evaluatePrRules(base({ files: ["tools/a.test.mjs", "backend/app/test_suites_catalog.backup.json"] }));
  assert.equal(r.ok, true, r.errors.join("\n"));
});

test("a catalog edit plus a missing maintainer approval is not approval-pending", () => {
  const r = evaluatePrRules(base({ files: ["AGENTS.md", "backend/app/test_suites_catalog.json"] }));
  assert.equal(r.ok, false);
  assert.equal(r.approvalPending, false);
});

test("verified direct maintainers are exempt on every protected path", async () => {
  const { requiresHumanApproval, safeInstructionEdit } = await import("./check_pr_rules.mjs");
  const identity = { author: "maintainer", owner: "maintainer", trustedApprovers: ["maintainer"] };
  assert.equal(requiresHumanApproval([".github/workflows/browser-tests.yml"], identity), false);
  for (const path of [...PROTECTED_PATHS, ".github/CODEOWNERS", "tools/maintainer-approvers.json",
    "tools/check_pr_rules.mjs", "backend/app/distributed_review.py",
    ".github/workflows/lobby-smoke.yml", "AGENTS.md"]) {
    assert.equal(requiresHumanApproval([path], identity), false, path);
  }
  assert.equal(requiresHumanApproval([".github/workflows/browser-tests.yml"],
    { ...identity, author: "contributor" }), true);
  assert.equal(requiresHumanApproval([".github/workflows/browser-tests.yml"],
    { ...identity, author: "app[bot]" }), true);
  const cases = JSON.parse(readFileSync(new URL("./fixtures/agent-instruction-edits.json", import.meta.url), "utf8"));
  for (const c of cases) {
    const file = { filename: "AGENTS.md", status: "modified", ...c };
    assert.equal(safeInstructionEdit(file), c.safe, c.name);
    assert.equal(requiresHumanApproval([file], identity), false, c.name);
    assert.equal(requiresHumanApproval([file], { ...identity, author: "contributor" }), true, c.name);
    assert.equal(safeInstructionEdit({ ...file, previous_filename: "old.md" }), false, c.name);
  }
});

test("related feedback and dependencies leave only the primary feedback ID", () => {
  for (const note of [
    "Related to #475", "Depends on #475", "Related feedback: #475",
    "Related to feedback #475", "- **Depends on:** Feedback item `#475`",
    "This is the server portion of the agent health panel follow-up to feedback #475.",
    "Related: feedback #475. Depends on feedback #474.",
  ]) {
    const r = evaluatePrRules(base({body: base().body + "\n" + note}));
    assert.equal(r.ok, true, note + " " + r.errors.join(" "));
    assert.deepEqual(r.feedbackIds, [93]);
  }
});

test("context cannot replace the primary header or conceal another implementation", () => {
  for (const body of [
    "Related to feedback #93\nLifecycle-Owner: jayeshVenkat (grok-bot)",
    base().body + "\nRelated to feedback #475. Implements feedback #477.",
    base().body + "\nDepends on feedback #475\nFeedback: `#477`",
    base().body + "\nFeedback: `#93`",
    base().body + "\nRelated to\nFeedback: #475",
  ]) assert.equal(evaluatePrRules(base({body})).ok, false, body);
});

test("paired review and CI backend edits still require a verified direct maintainer", () => {
  const input = protectedPr({
    author: "maintainer-one",
    body: "Feedback: #93\nLifecycle-Owner: maintainer-one (chatgpt)",
    files: ["backend/app/distributed_review.py", "backend/app/maintainer_ci.py",
            "backend/tests/test_distributed_review.py"],
  });
  const direct = evaluatePrRules(input);
  assert.equal(direct.ok, true, direct.errors.join("\n"));
  assert.equal(direct.protectedChanges.length, 2);
  assert.equal(direct.approvalPending, false);
  assert.equal(evaluatePrRules({ ...input, trustedApprovers: [] }).ok, false);
  assert.equal(evaluatePrRules({ ...input, author: "maintainer-two" }).ok, false);
  assert.equal(evaluatePrRules({ ...input, author: "game-arena-grok-bot[bot]" }).approvalPending, true);
});

test("explicit feedback suffix matches one header even after PR mentions", () => {
  const body = "Feedback: `#218`\nLifecycle-Owner: jayeshVenkat (human)\nRelated PRs #22 and #23";
  for (const title of ["Fix lobby (Feedback #218)", "Fix PR (Feedback #218)", "Fix lobby (#218)"]) {
    const result = evaluatePrRules(base({ title, body }));
    assert.equal(result.ok, true, result.errors.join("\n"));
    assert.deepEqual(result.feedbackIds, [218]);
  }
  for (const title of ["Fix (Feedback #219)", "Fix (Feedback #218) extra", "Fix (PR #218)", "Fix (Feedback #abc)"]) {
    assert.equal(evaluatePrRules(base({ title, body })).ok, false, title);
  }
});

test("a labeled title matches only the primary ticket when the body cites dependencies", () => {
  const body = base().body + "\nDepends on feedback #475";
  const result = evaluatePrRules(base({ title: "Fix lobby layout (Feedback #93)", body }));
  assert.equal(result.ok, true, result.errors.join("\n"));
  assert.deepEqual(result.feedbackIds, [93]);
  assert.equal(evaluatePrRules(base({ title: "Fix lobby layout (Feedback #475)", body })).ok, false);
});
