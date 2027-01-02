import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  LABEL, ruleFileChanges, needsMaintainerApproval, labelAction,
  createClient, syncLabel,
} from "./maintainer-approval-label.mjs";
import { resolveTrustedApprovers, loadApproverConfig } from "./maintainer_approvers.mjs";

const OLD = "a".repeat(40);
const NEW = "b".repeat(40);
const LEGACY_LABEL = "needs-maintainer-approval";
const REPO = "Jayesh-Gaming-World/Game-Arena";
let reviewId = 0;
const review = (login = "maintainer", over = {}) => {
  reviewId++;
  return {
    id: reviewId, state: "APPROVED", commit_id: OLD,
    submitted_at: new Date(Date.UTC(2026, 11, 29, 20, 0, reviewId)).toISOString(),
    user: { login, type: "User" }, ...over,
  };
};

function fixture({ files = ["AGENTS.md"], reviews = [], labels = [], author = "contributor" } = {}) {
  const state = {
    pr: {
      number: 7, state: "open", user: { login: author },
      head: { sha: OLD, ref: "feature", repo: { id: 1, full_name: REPO } },
      base: { sha: "c".repeat(40) },
      labels: labels.map((name) => ({ name })),
    },
    files: files.map((f) => typeof f === "string" ? { filename: f } : f),
    reviews,
    calls: [],
    labelExists: true,
    permissionError: false,
  };
  const json = (data, status = 200) => new Response(status === 204 ? null : JSON.stringify(data), { status });
  const fetchImpl = async (input, options = {}) => {
    const url = new URL(input);
    const method = options.method || "GET";
    const path = url.pathname.replace("/repos/" + REPO + "/", "");
    state.calls.push(method + " " + path);
    if (method === "GET" && path === "pulls/7") {
      return json({ ...state.pr, changed_files: state.changedFiles ?? state.files.length });
    }
    if (method === "GET" && path === "pulls") return json([state.pr]);
    const page = Number(url.searchParams.get("page") || 1);
    const slice = (list) => list.slice((page - 1) * 100, page * 100);
    if (method === "GET" && path === "pulls/7/files") return json(slice(state.files));
    if (method === "GET" && path === "pulls/7/reviews") return json(slice(state.reviews));
    const perm = /^collaborators\/([^/]+)\/permission$/.exec(path);
    if (method === "GET" && perm) {
      if (state.permissionError) return json({ message: "server error" }, 500);
      const who = decodeURIComponent(perm[1]);
      if (who === "maintainer" || who === "contributor-maintainer") return json({ permission: "admin" });
      if (who === "outsider") return json({ permission: "write" });
      return json({ message: "Not Found" }, 404);
    }
    if (method === "GET" && path === "labels/" + encodeURIComponent(LABEL)) {
      return state.labelExists ? json({ name: LABEL }) : json({ message: "Not Found" }, 404);
    }
    if (method === "POST" && path === "labels") { state.labelExists = true; return json({ name: LABEL }, 201); }
    if (method === "DELETE" && path === "issues/7/labels/" + encodeURIComponent(LEGACY_LABEL)) {
      state.pr.labels = state.pr.labels.filter(l => l.name !== LEGACY_LABEL);
      return json(state.pr.labels);
    }
    if (method === "POST" && path === "issues/7/labels") {
      const body = JSON.parse(options.body);
      state.pr.labels.push(...body.labels.map((name) => ({ name })));
      if (state.afterWrite) { const fn = state.afterWrite; state.afterWrite = null; fn(); }
      return json(state.pr.labels);
    }
    if (method === "DELETE" && path === "issues/7/labels/" + encodeURIComponent(LABEL)) {
      state.pr.labels = state.pr.labels.filter((l) => l.name !== LABEL);
      if (state.afterWrite) { const fn = state.afterWrite; state.afterWrite = null; fn(); }
      return json(state.pr.labels);
    }
    throw new Error("Unexpected request: " + method + " " + path);
  };
  const ctx = { token: "test-token", repo: REPO, api: "https://api.github.test" };
  const client = createClient(ctx, { fetchImpl });
  const sync = (canWrite = true) => syncLabel(7, {
    client, canWrite, log: () => {},
    resolveApprovers: (r) => resolveTrustedApprovers(r, loadApproverConfig(), ctx, { fetchImpl }),
  });
  const labelsNow = () => state.pr.labels.map((l) => l.name);
  const writes = () => state.calls.filter((c) => !c.startsWith("GET "));
  return { state, client, sync, labelsNow, writes };
}

test("every rule file needs approval, including deleted and renamed rule files", () => {
  const rules = [
    "AGENTS.md", "CONTRIBUTING.md", "docs/agents/ownership.md",
    "docs/agents/maintainer/ci.md", "docs/skillsets/bot-admin/README.md", "docs/ci.md",
    "docs/pr-lifecycle-claims.md", ".github/actions/notify-failure/action.yml",
    ".github/CODEOWNERS", ".github/workflows/ci.yml", "tools/approved_contributor_gate.mjs",
  ];
  for (const p of rules) {
    assert.equal(needsMaintainerApproval({ files: [p], headSha: OLD, author: "a" }), true, p);
    assert.equal(needsMaintainerApproval({ files: [{ filename: p, status: "removed" }], headSha: OLD, author: "a" }), true, p);
    assert.equal(needsMaintainerApproval({ files: [{ filename: "moved.md", previous_filename: p }], headSha: OLD, author: "a" }), true, p);
  }
});

test("other files and similarly named paths do not need the label", () => {
  const files = ["README.md", "CLAUDE.md", "docs/review-knowledge.md", "docs/feedback-mcp.md", ".github/PULL_REQUEST_TEMPLATE.md", "docs/ci-commands.md", "docs/agents-old/a.md", "client/AGENTS.md"];
  assert.deepEqual(ruleFileChanges(files), []);
  assert.equal(needsMaintainerApproval({ files, headSha: OLD, author: "a" }), false);
  assert.equal(needsMaintainerApproval({ files, incompleteFiles: true, headSha: OLD, author: "a" }), true);
});

test("label follows approval, a new push, and approval of the new head", async () => {
  const f = fixture({ labels: ["actor:grok-bot"] });
  await f.sync();
  assert.deepEqual(f.labelsNow(), ["actor:grok-bot", LABEL]);
  await f.sync();
  assert.equal(f.writes().length, 1, "an unchanged state writes nothing");

  f.state.reviews = [review()];
  await f.sync();
  assert.deepEqual(f.labelsNow(), ["actor:grok-bot"]);

  f.state.pr.head.sha = NEW;
  await f.sync();
  assert.deepEqual(f.labelsNow(), ["actor:grok-bot", LABEL]);

  f.state.reviews.push(review("maintainer", { commit_id: NEW }));
  await f.sync();
  assert.deepEqual(f.labelsNow(), ["actor:grok-bot"]);
});

test("agent, author and untrusted approvals do not remove the label", async () => {
  const cases = [
    { author: "contributor", reviews: [review("maintainer", { user: { login: "maintainer", type: "Bot" } })] },
    { author: "contributor", reviews: [review("agent[bot]")] },
    { author: "maintainer", reviews: [review("maintainer")] },
    { author: "contributor", reviews: [review("outsider")] },
  ];
  for (const c of cases) {
    const f = fixture({ ...c, labels: [LABEL] });
    await f.sync();
    assert.deepEqual(f.labelsNow(), [LABEL]);
    assert.deepEqual(f.writes(), []);
  }
});

test("a comment keeps approval; dismissal and requested changes restore the label", async () => {
  const f = fixture({ reviews: [review(), review("maintainer", { state: "COMMENTED" })], labels: [LABEL] });
  await f.sync();
  assert.deepEqual(f.labelsNow(), []);

  f.state.reviews[0] = { ...f.state.reviews[0], state: "DISMISSED" };
  await f.sync();
  assert.deepEqual(f.labelsNow(), [LABEL]);

  f.state.reviews.push(review());
  await f.sync();
  assert.deepEqual(f.labelsNow(), []);
  f.state.reviews.push(review("maintainer", { state: "CHANGES_REQUESTED" }));
  await f.sync();
  assert.deepEqual(f.labelsNow(), [LABEL]);
});

test("rule files and approvals on later API pages are considered", async () => {
  const files = Array.from({ length: 100 }, (_, i) => "docs/page-" + i + ".md");
  files.push("docs/ci.md");
  const f = fixture({ files });
  await f.sync();
  assert.deepEqual(f.labelsNow(), [LABEL]);
  f.state.reviews = Array.from({ length: 100 }, () => review("maintainer", { state: "COMMENTED" }));
  f.state.reviews.push(review());
  await f.sync();
  assert.deepEqual(f.labelsNow(), []);
});

test("a pull request that no longer touches rule files loses only the approval label", async () => {
  const f = fixture({ files: ["README.md"], labels: [LABEL, "ci:admitted"] });
  await f.sync();
  assert.deepEqual(f.labelsNow(), ["ci:admitted"]);
  const none = fixture({ files: ["README.md"] });
  await none.sync();
  assert.deepEqual(none.writes(), []);
});

test("maintainer authors and non-sensitive files do not receive the contributor label", async () => {
  const maintainer = fixture({ author: "maintainer", labels: [LABEL] });
  await syncLabel(7, { client: maintainer.client, isMaintainer: async () => true, resolveApprovers: async () => [] , log: () => {} });
  assert.deepEqual(maintainer.labelsNow(), []);
  const ordinary = fixture({ files: ["CLAUDE.md", "docs/review-knowledge.md", ".github/PULL_REQUEST_TEMPLATE.md"] });
  await ordinary.sync();
  assert.deepEqual(ordinary.labelsNow(), []);
});

test("legacy approval label is removed during main reconciliation", async () => {
  const f = fixture({ labels: [LEGACY_LABEL] });
  await f.sync();
  assert.deepEqual(f.labelsNow(), [LABEL]);
});

test("approval lookup failure adds the label and reports the error", async () => {
  const f = fixture({ reviews: [review()] });
  f.state.permissionError = true;
  await assert.rejects(f.sync(), /HTTP 500/);
  assert.deepEqual(f.labelsNow(), [LABEL]);
  f.state.permissionError = false;
  await f.sync();
  assert.deepEqual(f.labelsNow(), []);
});

test("creates the new repository label when missing", async () => {
  const f = fixture();
  f.state.labelExists = false;
  await f.sync();
  assert.deepEqual(f.labelsNow(), [LABEL]);
  assert.ok(f.writes().some(call => call === "POST labels"));
});

test("a push racing with label removal restores the label", async () => {
  const f = fixture({ reviews: [review()], labels: [LABEL] });
  f.state.afterWrite = () => { f.state.pr.head.sha = NEW; };
  await f.sync();
  assert.deepEqual(f.labelsNow(), [LABEL]);
});

test("closed pull requests are left unchanged", async () => {
  const f = fixture();
  f.state.pr.state = "closed";
  assert.equal((await f.sync()).action, "closed");
  assert.deepEqual(f.writes(), []);
});

test("truncated file lists keep the label until the head is approved", async () => {
  const f = fixture({ files: ["README.md"] });
  f.state.changedFiles = 4000;
  await f.sync();
  assert.deepEqual(f.labelsNow(), [LABEL]);
  f.state.reviews = [review()];
  await f.sync();
  assert.deepEqual(f.labelsNow(), []);
});

test("label decisions are idempotent", () => {
  assert.equal(labelAction({ labels: [] }, true), "add");
  assert.equal(labelAction({ labels: [{ name: LABEL }] }, true), "none");
  assert.equal(labelAction({ labels: [LABEL] }, false), "remove");
  assert.equal(labelAction({ labels: [] }, false), "none");
});

test("main workflow runs contributor approval beside conflict scanning", () => {
  const workflow = readFileSync(new URL("../.github/workflows/lobby-smoke.yml", import.meta.url), "utf8");
  const approval = workflow.split("\n  contributor-approval-label:\n")[1].split("\n  notify-green:\n")[0];
  assert.match(approval, /needs: \[plan, ci-admission, security, game-performance, watchdog\]/);
  assert.match(approval, /github.event_name == 'push'/);
  assert.doesNotMatch(approval, /needs: \[[^\]]*check-pr-conflicts/);
  assert.match(workflow.split("\n  notify-green:\n")[1], /check-pr-conflicts, contributor-approval-label/);
});

test("the human Lifecycle-Owner of an App PR cannot clear the label", async () => {
  const f = fixture({ author: "agent[bot]", reviews: [review("maintainer")], labels: [LABEL] });
  f.state.pr.body = "Feedback: #93\nLifecycle-Owner: maintainer (chatgpt)";
  await f.sync();
  assert.deepEqual(f.labelsNow(), [LABEL]);
});

test("contributor label covers sensitive paths and leaves excluded docs alone", () => {
  const identity = { author: "contributor", owner: "contributor", trustedApprovers: [] };
  for (const file of [".github/workflows/browser-tests.yml", ".github/CODEOWNERS",
    "tools/check_pr_rules.mjs", "backend/app/auth.py", "docs/agents/maintainer/ci.md",
    "backend/app/pr_lifecycle.py", "backend/app/pr_workflow.py", "backend/app/workflow_backfill.py", "backend/app/workflow_evidence.py"]) {
    assert.equal(needsMaintainerApproval({ ...identity, files: [file] }), true, file);
  }
  for (const file of ["CLAUDE.md", "docs/review-knowledge.md", "docs/feedback-mcp.md"]) {
    assert.equal(needsMaintainerApproval({ ...identity, files: [file] }), false, file);
  }
});
