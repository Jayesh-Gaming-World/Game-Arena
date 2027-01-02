import { test } from "node:test";
import assert from "node:assert/strict";
import { evaluateAppMergeGate, main, mergeSubject, OPTIONAL_SKIPPED, REQUIRED_CHECKS } from "./app-merge-gate.mjs";
import { MERGE_APP_LOGIN } from "./review_verdict.mjs";

const HEAD = "a".repeat(40);
const OTHER_HEAD = "b".repeat(40);

test("App merge requires planning and all four mandatory checks without CI admission", () => {
  assert.deepEqual(REQUIRED_CHECKS, ["enforce-rules", "security", "game-performance", "watchdog", "plan"]);
});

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

test("skipped placeholder jobs never hide or replace real results", () => {
  const gate = (checkRuns) => evaluateAppMergeGate({
    pr: basePr(), headSha: HEAD, checkRuns, reviews: [appApproval()], files: [],
    trustedApprovers: ["vsundramurthy"], mainGreen: true, drivingActor: "grok-bot", fixerActor: "chatgpt",
  });
  // A description edit adds a later run on the same head where only the rules ran.
  const rulesOnly = [...REQUIRED_CHECKS, ...OPTIONAL_SKIPPED].filter((name) => name !== "enforce-rules")
    .map((name) => ({ name, status: "completed", conclusion: "skipped", completed_at: "2026-12-31T13:00:00Z" }));
  const passed = gate([...greenChecks(), ...rulesOnly]);
  assert.equal(passed.allowed, true, passed.reasons.join("; "));

  const failed = greenChecks().map((c) => (c.name === "security" ? { ...c, conclusion: "failure" } : c));
  assert.match(gate([...failed, ...rulesOnly]).reasons.join(), /security did not succeed \(failure\)/);
  assert.match(gate(rulesOnly).reasons.join(), /Missing required check: security/);
  const extra = (run) => gate([...greenChecks(), { name: "security-node", ...run }]).reasons.join();
  assert.match(extra({ status: "completed", conclusion: "skipped" }), /security-node did not succeed \(skipped\)/);
  assert.match(extra({ status: "completed", conclusion: "cancelled" }), /cancelled/);
  assert.match(extra({ status: "in_progress", conclusion: null }), /in_progress/);
});

// Runs the real entry point against a fake GitHub, so wiring mistakes show up.
async function runMain(t, { files = [], reviews = [appApproval()], flags = ["--dry-run"] } = {}) {
  const calls = [];
  const pages = { "check-runs": greenChecks(), reviews, files };
  t.mock.method(globalThis, "fetch", async (url, options = {}) => {
    const { origin, pathname, searchParams } = new URL(url);
    const method = options.method ?? "GET";
    calls.push({ method, url: origin + pathname, body: options.body && JSON.parse(options.body) });
    const kind = pathname.split("/").at(-1);
    const page = Number(searchParams.get("page") ?? 1);
    const rows = pages[kind]?.slice((page - 1) * 100, page * 100);
    const body = kind === "check-runs" ? { check_runs: rows }
      : rows ?? (kind === "runs" ? { workflow_runs: [{ status: "completed", conclusion: "success" }] }
        : kind === "permission" ? { permission: "admin" }
          : kind === "merge" ? { merged: true, sha: OTHER_HEAD } : basePr());
    return new Response(JSON.stringify(body), { status: 200 });
  });
  const lines = [];
  t.mock.method(console, "log", (line) => lines.push(line));
  const exitCode = process.exitCode;
  await main(["--pr", "426", "--head", HEAD, "--driving-actor", "grok-bot", "--fixer-actor", "chatgpt", ...flags],
    { GITHUB_REPOSITORY: "octo/arena", GITHUB_TOKEN: "test-token" });
  process.exitCode = exitCode;
  return { calls, decision: JSON.parse(lines[0]) };
}

test("the command reaches a decision and a dry run never writes", async (t) => {
  const { calls, decision } = await runMain(t);
  assert.equal(decision.allowed, true, decision.reasons.join("; "));
  assert.ok(calls.some((c) => c.url === "https://api.github.com/repos/octo/arena/collaborators/vsundramurthy/permission"));
  assert.ok(calls.every((c) => c.method === "GET"));
});

test("the command merges only the exact head, and only when allowed", async (t) => {
  const { calls } = await runMain(t, { flags: [] });
  const writes = calls.filter((c) => c.method !== "GET");
  assert.equal(writes.length, 1);
  assert.equal(writes[0].url, "https://api.github.com/repos/octo/arena/pulls/426/merge");
  assert.equal(writes[0].body.sha, HEAD);
});

test("the command reads evidence past the first page", async (t) => {
  const quiet = Array.from({ length: 100 }, (_, i) => ({
    id: 10 + i, state: "COMMENTED", commit_id: HEAD, user: { login: "someone", type: "User" },
  }));
  const blocked = appApproval({ id: 999, state: "CHANGES_REQUESTED", submitted_at: "2026-12-31T14:00:00Z" });
  const { calls, decision } = await runMain(t, { reviews: [appApproval(), ...quiet, blocked], flags: [] });
  assert.match(decision.reasons.join(), /requested changes/);
  assert.ok(calls.every((c) => c.method === "GET"));
});
