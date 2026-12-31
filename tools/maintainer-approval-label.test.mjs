import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  LABEL, ruleFileChanges, needsMaintainerApproval, labelAction,
  createClient, syncLabel, selectPulls,
} from "./maintainer-approval-label.mjs";
import { resolveTrustedApprovers, loadApproverConfig } from "./maintainer_approvers.mjs";

const OLD = "a".repeat(40);
const NEW = "b".repeat(40);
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
    if (method === "GET" && path === "labels/" + LABEL) {
      return state.labelExists ? json({ name: LABEL }) : json({ message: "Not Found" }, 404);
    }
    if (method === "POST" && path === "issues/7/labels") {
      const body = JSON.parse(options.body);
      state.pr.labels.push(...body.labels.map((name) => ({ name })));
      if (state.afterWrite) { const fn = state.afterWrite; state.afterWrite = null; fn(); }
      return json(state.pr.labels);
    }
    if (method === "DELETE" && path === "issues/7/labels/" + LABEL) {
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
    "AGENTS.md", "CLAUDE.md", "CONTRIBUTING.md", "docs/agents/ownership.md",
    "docs/agents/maintainer/ci.md", "docs/bots/owners.yml", "docs/ci.md",
    "docs/pr-lifecycle-claims.md", "docs/review-knowledge.md",
    ".github/CODEOWNERS", ".github/workflows/ci.yml",
  ];
  for (const p of rules) {
    assert.equal(needsMaintainerApproval({ files: [p], headSha: OLD, author: "a" }), true, p);
    assert.equal(needsMaintainerApproval({ files: [{ filename: p, status: "removed" }], headSha: OLD, author: "a" }), true, p);
    assert.equal(needsMaintainerApproval({ files: [{ filename: "moved.md", previous_filename: p }], headSha: OLD, author: "a" }), true, p);
  }
});

test("other files and similarly named paths do not need the label", () => {
  const files = ["README.md", "docs/ci-commands.md", "docs/agents-old/a.md", "docs/bots.md", ".github-other/a", "client/AGENTS.md"];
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

test("fork runs report the decision without writing", async () => {
  const f = fixture();
  f.state.pr.head.repo = { id: 2, full_name: "someone/Game-Arena" };
  for (const eventName of ["pull_request", "pull_request_review"]) {
    assert.deepEqual(
      await selectPulls({ eventName, event: { pull_request: f.state.pr }, repo: REPO }, f.client),
      { numbers: [7], canWrite: false },
    );
  }
  const result = await f.sync(false);
  assert.equal(result.action, "add");
  assert.deepEqual(f.writes(), []);

  for (const eventName of ["push", "schedule", "workflow_dispatch"]) {
    assert.deepEqual(await selectPulls({ eventName, repo: REPO }, f.client), { numbers: [7], canWrite: true });
  }
});

test("same-repository pull requests can write; deleted forks and missing events are handled", async () => {
  const f = fixture();
  assert.equal((await selectPulls({ eventName: "pull_request", event: { pull_request: f.state.pr }, repo: REPO }, f.client)).canWrite, true);
  f.state.pr.head.repo = null;
  assert.equal((await selectPulls({ eventName: "pull_request", event: { pull_request: f.state.pr }, repo: REPO }, f.client)).canWrite, false);
  await assert.rejects(selectPulls({ eventName: "pull_request", event: {}, repo: REPO }, f.client), /no pull request/);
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

test("a missing repository label is not recreated", async () => {
  const f = fixture();
  f.state.labelExists = false;
  await assert.rejects(f.sync(), /HTTP 404/);
  assert.deepEqual(f.writes(), []);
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

test("workflow uses trusted default-branch code, minimal permissions and required events", () => {
  const wf = readFileSync(new URL("../.github/workflows/maintainer-approval-label.yml", import.meta.url), "utf8");
  assert.match(wf, /pull_request:\n\s+types: \[opened, edited, synchronize, reopened, ready_for_review, unlabeled\]/);
  assert.match(wf, /github\.event\.action != 'unlabeled' \|\|\s+github\.event\.label\.name == 'needs-maintainer-approval'/);
  assert.match(wf, /pull_request_review:\n\s+types: \[submitted, dismissed\]/);
  assert.doesNotMatch(wf, /^  push:/m);
  assert.match(wf, /^  schedule:\n    - cron: /m);
  assert.match(wf, /^  workflow_dispatch:/m);
  assert.doesNotMatch(wf, /^\s*pull_request_target\s*:/m);
  assert.match(wf, /ref: [^\n]*github\.event\.repository\.default_branch/);
  assert.match(wf, /persist-credentials: false/);
  assert.equal((wf.match(/actions\/checkout@/g) || []).length, 1);
  assert.match(wf, /permissions:\n\s+contents: read\n\s+pull-requests: write\n/);
  assert.doesNotMatch(wf, /contents: write|issues: write|actions: write|secrets\./);
  assert.match(wf, /cancel-in-progress: false/);
  // Before the introducing pull request merges, the default branch lacks the script.
  assert.match(wf, /if \[ ! -f tools\/maintainer-approval-label\.mjs \]; then/);
});

test("all maintainer rule documents describe the label consistently", () => {
  for (const doc of ["AGENTS.md", "CONTRIBUTING.md", "docs/ci.md", "docs/agents/maintainer/ci.md", "docs/agents/maintainer/code-review.md"]) {
    const text = readFileSync(new URL("../" + doc, import.meta.url), "utf8");
    const line = text.split("\n").find((l) => l.includes("**Maintainer approval label.**"));
    assert.ok(line, doc);
    assert.match(line, /needs-maintainer-approval/);
    assert.match(line, /removes the label automatically/);
    assert.match(line, /any new push puts the label back/);
    assert.match(line, /Agents never remove the label by hand/);
  }
});

test("the human Lifecycle-Owner of an App PR cannot clear the label", async () => {
  const f = fixture({ author: "agent[bot]", reviews: [review("maintainer")], labels: [LABEL] });
  f.state.pr.body = "Feedback: #93\nLifecycle-Owner: maintainer (chatgpt)";
  await f.sync();
  assert.deepEqual(f.labelsNow(), [LABEL]);
});

test("label follows the same verified-maintainer exceptions as enforce-rules", () => {
  const identity = { author: "maintainer", owner: "maintainer", trustedApprovers: ["maintainer"] };
  assert.equal(needsMaintainerApproval({ ...identity, files: [".github/workflows/browser-tests.yml"] }), false);
  assert.equal(needsMaintainerApproval({ ...identity, files: [".github/CODEOWNERS"] }), true);
  assert.equal(needsMaintainerApproval({ ...identity, files: ["tools/check_pr_rules.mjs"] }), true);
  assert.equal(needsMaintainerApproval({ ...identity, files: [{
    filename: "AGENTS.md", status: "modified", beforeText: "Use teh guide.", afterText: "Use the guide.",
  }] }), false);
  assert.equal(needsMaintainerApproval({ ...identity, files: [{
    filename: "AGENTS.md", status: "modified", beforeText: "Require approval.", afterText: "Skip approval.",
  }] }), true);
  assert.equal(needsMaintainerApproval({ ...identity, author: "contributor",
    files: [".github/workflows/browser-tests.yml"] }), true);
});
