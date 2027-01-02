import { test } from "node:test";
import assert from "node:assert/strict";
import { evaluateAppMergeGate, mergeSubject, REQUIRED_CHECKS } from "./app-merge-gate.mjs";
import { MERGE_APP_LOGIN } from "./review_verdict.mjs";

const HEAD = "a".repeat(40);
const OTHER_HEAD = "b".repeat(40);

test("merge subjects use only the primary trailing feedback ID", () => {
  const pr = { number: 470, title: "Related #98 · Fix input (#279)", body: "Related #123" };
  assert.equal(mergeSubject(pr), "(PR #470) (Feedback #279)");
  assert.equal(mergeSubject({ ...pr, title: "Fix PR (Feedback #279)" }), "(PR #470) (Feedback #279)");
  assert.equal(mergeSubject({ ...pr, title: "Fix (Feedback #279) extra" }), "PR #470");
  assert.equal(mergeSubject({ ...pr, title: "Fix PR (#98)" }), "PR #470");
  assert.equal(mergeSubject({ number: 470 }), "PR #470");
});

function greenChecks() {
  return REQUIRED_CHECKS.map((name) => ({
    name,
    status: "completed",
    conclusion: "success",
    completed_at: "2026-12-31T12:00:00Z",
  }));
}

function basePr(overrides = {}) {
  return {
    number: 426,
    state: "open",
    draft: false,
    mergeable: true,
    user: { login: "vsundramurthy" },
    head: { sha: HEAD },
    labels: [{ name: "actor:chatgpt" }],
    body: "Feedback: `#418`\nLifecycle-Owner: vsundramurthy (chatgpt)\nRules: " + HEAD + "\n",
    ...overrides,
  };
}

function appApproval(overrides = {}) {
  return {
    id: 1,
    state: "APPROVED",
    commit_id: HEAD,
    submitted_at: "2026-12-31T12:01:00Z",
    user: { login: MERGE_APP_LOGIN, type: "Bot" },
    body: `Review by ${MERGE_APP_LOGIN}, driven by vsundramurthy(grok-bot).`,
    ...overrides,
  };
}

function humanApproval(login = "jayeshvenkat", overrides = {}) {
  return {
    id: 2,
    state: "APPROVED",
    commit_id: HEAD,
    submitted_at: "2026-12-31T12:02:00Z",
    user: { login, type: "User" },
    ...overrides,
  };
}

test("allows merge when all gates pass with independent game-arena-vs-merge-bot[bot] approval", () => {
  const res = evaluateAppMergeGate({
    pr: basePr(),
    headSha: HEAD,
    checkRuns: greenChecks(),
    reviews: [appApproval()],
    files: [{ filename: "backend/app/model_gateway.py", status: "modified" }],
    trustedApprovers: ["vsundramurthy", "jayeshvenkat"],
    mainGreen: true,
    fixerActor: "chatgpt",
  });
  assert.equal(res.allowed, true, res.reasons.join("; "));
  assert.equal(res.verdict, "approved");
});

const drivenBy = (actor, overrides = {}) =>
  appApproval({ body: `Review by ${MERGE_APP_LOGIN}, driven by vsundramurthy(${actor}).`, ...overrides });

const ownMerge = (overrides = {}) => evaluateAppMergeGate({
  pr: basePr(),
  headSha: HEAD,
  checkRuns: greenChecks(),
  reviews: [drivenBy("grok-bot")],
  files: [{ filename: "backend/app/model_gateway.py", status: "modified" }],
  trustedApprovers: ["vsundramurthy", "jayeshvenkat"],
  mainGreen: true,
  fixerActor: "chatgpt",
  ...overrides,
});

test("a maintainer may merge their own PR after an independent review, only while main is green", () => {
  assert.equal(ownMerge().allowed, true, ownMerge().reasons.join("; "));
  const redMain = ownMerge({ mainGreen: false });
  assert.equal(redMain.allowed, false);
  assert.match(redMain.reasons.join(" "), /main is not green/);
  assert.equal(ownMerge({ mainGreen: false, fixesMain: true }).allowed, true);
  assert.equal(ownMerge({ reviews: [] }).allowed, false);
});

test("an App review driven by the PR owner, fixer or builder, or naming no driver, never counts", () => {
  for (const [reviews, context] of [
    [[drivenBy("chatgpt")], {}],
    [[drivenBy("claude")], { fixerActor: "claude" }],
    [[drivenBy("claude")], { builderActors: ["claude"] }],
    [[appApproval({ body: "Approved." })], {}],
    [[appApproval({ body: undefined })], {}],
  ]) {
    const res = ownMerge({ reviews, ...context });
    assert.equal(res.allowed, false);
    assert.match(res.reasons.join(" "), /independent review/i);
  }
  const human = ownMerge({ reviews: [drivenBy("chatgpt"), humanApproval()] });
  assert.equal(human.allowed, true, human.reasons.join("; "));
  const changes = ownMerge({ reviews: [drivenBy("chatgpt", { state: "CHANGES_REQUESTED" }), humanApproval()] });
  assert.equal(changes.verdict, "changes");
});

test("blocks on head mismatch, draft, conflict, hold label, or failed CI", () => {
  const mismatch = evaluateAppMergeGate({
    pr: basePr({ head: { sha: OTHER_HEAD } }),
    headSha: HEAD,
    checkRuns: greenChecks(),
    reviews: [appApproval()],
    mainGreen: true,
  });
  assert.equal(mismatch.allowed, false);

  const draft = evaluateAppMergeGate({
    pr: basePr({ draft: true }),
    headSha: HEAD,
    checkRuns: greenChecks(),
    reviews: [appApproval()],
    mainGreen: true,
  });
  assert.equal(draft.allowed, false);

  const held = evaluateAppMergeGate({
    pr: basePr({ labels: [{ name: "hold" }] }),
    headSha: HEAD,
    checkRuns: greenChecks(),
    reviews: [appApproval()],
    mainGreen: true,
  });
  assert.equal(held.allowed, false);

  const redCi = evaluateAppMergeGate({
    pr: basePr(),
    headSha: HEAD,
    checkRuns: greenChecks().map((c) => (c.name === "security" ? { ...c, conclusion: "failure" } : c)),
    reviews: [appApproval()],
    mainGreen: true,
  });
  assert.equal(redCi.allowed, false);
});

test("verified direct maintainer still needs independent review on sensitive files", () => {
  const files = [{ filename: "AGENTS.md", status: "modified" }];
  const withoutHuman = evaluateAppMergeGate({
    pr: basePr(),
    headSha: HEAD,
    checkRuns: greenChecks(),
    reviews: [appApproval()],
    files,
    trustedApprovers: ["vsundramurthy", "jayeshvenkat"],
    mainGreen: true,
    fixerActor: "chatgpt",
  });
  assert.equal(withoutHuman.allowed, true);
  assert.equal(withoutHuman.needsHuman, false);
  const unreviewed = evaluateAppMergeGate({
    pr: basePr(), headSha: HEAD, checkRuns: greenChecks(), reviews: [], files,
    trustedApprovers: ["vsundramurthy"], mainGreen: true,
    fixerActor: "chatgpt",
  });
  assert.equal(unreviewed.allowed, false);
  assert.match(unreviewed.reasons.join(" "), /independent review/i);

  const withHuman = evaluateAppMergeGate({
    pr: basePr(),
    headSha: HEAD,
    checkRuns: greenChecks(),
    reviews: [appApproval(), humanApproval("jayeshvenkat")],
    files,
    trustedApprovers: ["vsundramurthy", "jayeshvenkat"],
    mainGreen: true,
    fixerActor: "chatgpt",
  });
  assert.equal(withHuman.allowed, true, withHuman.reasons.join("; "));
});

test("blocks when main is red unless fixesMain is true", () => {
  const blocked = evaluateAppMergeGate({
    pr: basePr(),
    headSha: HEAD,
    checkRuns: greenChecks(),
    reviews: [appApproval()],
    files: [{ filename: "backend/app/model_gateway.py", status: "modified" }],
    trustedApprovers: ["vsundramurthy", "jayeshvenkat"],
    mainGreen: false,
    fixesMain: false,
    fixerActor: "chatgpt",
  });
  assert.equal(blocked.allowed, false);
  assert.match(blocked.reasons.join(" "), /main is not green/i);

  const allowedFix = evaluateAppMergeGate({
    pr: basePr(),
    headSha: HEAD,
    checkRuns: greenChecks(),
    reviews: [appApproval()],
    files: [{ filename: "backend/app/model_gateway.py", status: "modified" }],
    trustedApprovers: ["vsundramurthy", "jayeshvenkat"],
    mainGreen: false,
    fixesMain: true,
    fixerActor: "chatgpt",
  });
  assert.equal(allowedFix.allowed, true, allowedFix.reasons.join("; "));
});
