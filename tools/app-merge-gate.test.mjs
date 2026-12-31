import { test } from "node:test";
import assert from "node:assert/strict";
import { evaluateAppMergeGate, REQUIRED_CHECKS } from "./app-merge-gate.mjs";
import { MERGE_APP_LOGIN } from "./review_verdict.mjs";

const HEAD = "a".repeat(40);
const OTHER_HEAD = "b".repeat(40);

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
    drivingActor: "grok-bot",
    fixerActor: "chatgpt",
  });
  assert.equal(res.allowed, true, res.reasons.join("; "));
  assert.equal(res.verdict, "approved");
});

test("blocks when driving agent is the PR fixer or owner actor (no self-review through App)", () => {
  const sameFixer = evaluateAppMergeGate({
    pr: basePr(),
    headSha: HEAD,
    checkRuns: greenChecks(),
    reviews: [appApproval()],
    files: [{ filename: "backend/app/model_gateway.py", status: "modified" }],
    trustedApprovers: ["vsundramurthy", "jayeshvenkat"],
    mainGreen: true,
    drivingActor: "chatgpt",
    fixerActor: "chatgpt",
  });
  assert.equal(sameFixer.allowed, false);
  assert.match(sameFixer.reasons.join(" "), /independent review/i);

  const sameOwnerActor = evaluateAppMergeGate({
    pr: basePr(),
    headSha: HEAD,
    checkRuns: greenChecks(),
    reviews: [appApproval()],
    files: [{ filename: "backend/app/model_gateway.py", status: "modified" }],
    trustedApprovers: ["vsundramurthy", "jayeshvenkat"],
    mainGreen: true,
    drivingActor: "chatgpt",
  });
  assert.equal(sameOwnerActor.allowed, false);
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

test("requires independent human approval for sensitive protected files even when App approved", () => {
  const files = [{ filename: "AGENTS.md", status: "modified" }];
  const withoutHuman = evaluateAppMergeGate({
    pr: basePr(),
    headSha: HEAD,
    checkRuns: greenChecks(),
    reviews: [appApproval()],
    files,
    trustedApprovers: ["vsundramurthy", "jayeshvenkat"],
    mainGreen: true,
    drivingActor: "grok-bot",
    fixerActor: "chatgpt",
  });
  assert.equal(withoutHuman.allowed, false);
  assert.match(withoutHuman.reasons.join(" "), /human maintainer APPROVED/i);

  const withHuman = evaluateAppMergeGate({
    pr: basePr(),
    headSha: HEAD,
    checkRuns: greenChecks(),
    reviews: [appApproval(), humanApproval("jayeshvenkat")],
    files,
    trustedApprovers: ["vsundramurthy", "jayeshvenkat"],
    mainGreen: true,
    drivingActor: "grok-bot",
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
    drivingActor: "grok-bot",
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
    drivingActor: "grok-bot",
    fixerActor: "chatgpt",
  });
  assert.equal(allowedFix.allowed, true, allowedFix.reasons.join("; "));
});

test("rules-only runs cannot replace the exact full CI run or conceal selected failures", async () => {
  const { checksForMerge } = await import("./app-merge-gate.mjs");
  const literal = "security-backend (${{ matrix.shard }})";
  const names = [...REQUIRED_CHECKS, "security-node", "security-prepare"];
  const suite = (id, edited) => [...names, edited ? literal : "security-backend (1)"].map(name => ({
    name, status: "completed", conclusion: edited && name !== "enforce-rules" ? "skipped" : "success",
    app: { slug: "github-actions" }, head_sha: HEAD, check_suite: { id },
    details_url: "https://github.com/x/y/actions/runs/" + id + "/job/1",
    completed_at: new Date(id * 1000).toISOString(),
  }));
  const full = suite(1, false);
  const edited = suite(2, true);
  const evaluate = checks => evaluateAppMergeGate({
    pr: basePr(), headSha: HEAD, checkRuns: checksForMerge(checks, HEAD, 1),
    reviews: [appApproval()], mainGreen: true, drivingActor: "grok-bot", fixerActor: "chatgpt",
  }).allowed;
  assert.equal(evaluate([...full, ...edited, ...suite(3, true)]), true);
  assert.throws(() => evaluate(edited), /full verified/);
  assert.throws(() => evaluate(full.map(c => ({ ...c, head_sha: OTHER_HEAD }))), /Incomplete/);
  for (const conclusion of ["failure", "cancelled", "skipped"]) {
    assert.equal(evaluate(full.map(c => c.name.endsWith("(1)") ? { ...c, conclusion } : c)), false);
  }
  assert.equal(evaluate([...full, ...edited.map(c => c.name === "enforce-rules" ?
    { ...c, conclusion: "failure" } : c)]), false);
  assert.equal(evaluate([...full, ...edited, { ...edited[0], name: "unknown", conclusion: "skipped" }]), false);
});

test("a human approval cannot bypass missing driver or driver independence", () => {
  for (const drivingActor of ["", "chatgpt", "claude", "builder"]) {
    const decision = evaluateAppMergeGate({
      pr: basePr(), headSha: HEAD, checkRuns: greenChecks(), mainGreen: true,
      reviews: [humanApproval()], trustedApprovers: ["jayeshvenkat"],
      drivingActor, fixerActor: "claude", builderActors: ["builder"],
    });
    assert.equal(decision.allowed, false);
  }
});
