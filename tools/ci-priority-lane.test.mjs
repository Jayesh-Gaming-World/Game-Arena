// Feedback #272: priority:critical and priority:high CI lanes.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import {
  CRITICAL_LABEL,
  HIGH_LABEL,
  evaluatePriorityLabels,
  isHealthyCancelledRun,
  isUnrelatedLabelEvent,
  isOlderDraftLaneRun,
  laneForPullRequest,
  promote,
  resume,
  readyForReviewTransitionMs,
  lastLabelAppliers,
  preemptableRuns,
  runBelongsToPullRequest,
  supersededDuplicateRuns,
  yieldedRunIds,
} from "./ci-priority-lane.mjs";

const root = new URL("../", import.meta.url);
const read = (path) => readFileSync(new URL(path, root), "utf8");
const yaml = (await import("/tmp/gb-220/client/node_modules/js-yaml/index.js").catch(() => null));

test("lane selection: critical, high, ready-for-review and standard drafts", () => {
  assert.equal(laneForPullRequest({ draft: true, labels: [{ name: CRITICAL_LABEL }] }), "critical");
  assert.equal(laneForPullRequest({ draft: true, labels: [{ name: HIGH_LABEL }] }), "high");
  assert.equal(laneForPullRequest({ draft: true, labels: [{ name: CRITICAL_LABEL }, { name: HIGH_LABEL }] }), "critical");
  assert.equal(laneForPullRequest({ draft: true, labels: [{ name: "actor:grok-bot" }] }), "draft");
  assert.equal(laneForPullRequest({ draft: false, labels: [] }), "fast");
  assert.equal(laneForPullRequest({ draft: false, labels: [{ name: HIGH_LABEL }] }), "fast");
  assert.equal(laneForPullRequest({ draft: false, labels: [{ name: CRITICAL_LABEL }] }), "fast");
});

test("only priority labels are promotion events", () => {
  assert.equal(isUnrelatedLabelEvent("pull_request", "labeled", "actor:grok-bot"), true);
  assert.equal(isUnrelatedLabelEvent("pull_request", "labeled", "actor:chatgpt"), true);
  assert.equal(isUnrelatedLabelEvent("pull_request", "labeled", CRITICAL_LABEL), false);
  assert.equal(isUnrelatedLabelEvent("pull_request", "labeled", HIGH_LABEL), false);
  assert.equal(isUnrelatedLabelEvent("pull_request", "synchronize", "actor:grok-bot"), false);
});

test("maintainer check uses the last labeled event across pages", () => {
  const events = [
    { id: 1, event: "labeled", created_at: "2026-12-28T10:00:00Z", actor: { login: "jayeshVenkat" }, label: { name: HIGH_LABEL } },
    { id: 2, event: "unlabeled", created_at: "2026-12-28T10:01:00Z", actor: { login: "jayeshVenkat" }, label: { name: HIGH_LABEL } },
    { id: 3, event: "labeled", created_at: "2026-12-28T10:02:00Z", actor: { login: "vsundramurthy" }, label: { name: HIGH_LABEL } },
    { id: 4, event: "labeled", created_at: "2026-12-28T10:03:00Z", actor: { login: "jayeshVenkat" }, label: { name: "actor:chatgpt" } },
  ];
  assert.equal(lastLabelAppliers(events)[HIGH_LABEL], "vsundramurthy");
  const bad = evaluatePriorityLabels({ labels: [HIGH_LABEL], events });
  assert.equal(bad.ok, false);
  assert.match(bad.errors[0], /applied by vsundramurthy/);
  assert.match(bad.errors[0], /only jayeshvenkat may apply/i);

  const ok = evaluatePriorityLabels({
    labels: [CRITICAL_LABEL],
    events: [{ id: 9, event: "labeled", created_at: "2026-12-28T11:00:00Z", actor: { login: "JayeshVenkat" }, label: { name: CRITICAL_LABEL } }],
  });
  assert.equal(ok.ok, true);

  const missing = evaluatePriorityLabels({ labels: [CRITICAL_LABEL], events: [] });
  assert.equal(missing.ok, false);
  assert.match(missing.errors[0], /no labeled event/);

  const none = evaluatePriorityLabels({ labels: ["actor:grok-bot"], events: [] });
  assert.equal(none.ok, true);
});

test("preemption targets only healthy lower-tier draft pull request runs", () => {
  const prs = [
    { number: 1, draft: true, labels: [{ name: CRITICAL_LABEL }], head: { sha: "aaa", ref: "crit", repo: { full_name: "o/r" } } },
    { number: 2, draft: true, labels: [{ name: HIGH_LABEL }], head: { sha: "bbb", ref: "high", repo: { full_name: "o/r" } } },
    { number: 3, draft: true, labels: [], head: { sha: "ccc", ref: "draft", repo: { full_name: "o/r" } } },
    { number: 4, draft: false, labels: [], head: { sha: "ddd", ref: "ready", repo: { full_name: "o/r" } } },
    { number: 5, draft: true, labels: [{ name: CRITICAL_LABEL }], head: { sha: "eee", ref: "crit2", repo: { full_name: "o/r" } } },
  ];
  const run = (id, sha, branch, extra = {}) => ({
    id, head_sha: sha, head_branch: branch, event: "pull_request", status: "in_progress",
    path: ".github/workflows/lobby-smoke.yml", head_repository: { full_name: "o/r" }, ...extra,
  });
  const runs = [
    run(10, "aaa", "crit"),
    run(11, "bbb", "high"),
    run(12, "ccc", "draft"),
    run(13, "ddd", "ready"),
    run(14, "eee", "crit2"),
    run(15, "mainsha", "main", { event: "push" }),
    run(16, "ccc", "draft", { status: "completed" }),
  ];
  const targets = preemptableRuns(runs, prs, { criticalPrNumbers: [1] }).map((t) => t.run.id).sort();
  assert.deepEqual(targets, [11, 12]);
  assert.equal(runBelongsToPullRequest(run(15, "mainsha", "main", { event: "push" }), prs[2]), false);
});

test("resume only considers cancelled runs with no failed job", () => {
  assert.equal(isHealthyCancelledRun({ status: "completed", conclusion: "cancelled" }, [{ conclusion: "cancelled" }, { conclusion: "success" }]), true);
  assert.equal(isHealthyCancelledRun({ status: "completed", conclusion: "cancelled" }, [{ conclusion: "failure" }]), false);
  assert.equal(isHealthyCancelledRun({ status: "completed", conclusion: "failure" }, []), false);
  const ids = yieldedRunIds([
    { body: "[yielded-to-priority:critical] run=44 sha=abc123 [priority-lane-resume]" },
    { body: "[yielded-to-priority:critical] run=45 sha=other [priority-lane-resume]" },
  ], "abc123");
  assert.deepEqual([...ids], [44]);
});

test("workflow lanes, labeled gating, and queue rules", () => {
  const lobby = read(".github/workflows/lobby-smoke.yml");
  const multi = read(".github/workflows/multiplayer-browser.yml");
  const preview = read(".github/workflows/isolated-preview.yml");
  const promoter = read(".github/workflows/priority-lane.yml");
  for (const text of [lobby, multi, preview]) {
    assert.match(text, /queue: max/);
    assert.match(text, /cancel-in-progress: false/);
    assert.doesNotMatch(text.split(/\njobs:/)[0], /^\s*cancel-in-progress: true\s*$/m);
    assert.match(text, /draft-slot-/);
    assert.match(text, /priority:critical/);
    assert.match(text, /priority:high/);
    assert.doesNotMatch(text, /labeled/, "main CI workflows must not start on label events");
    assert.doesNotMatch(text, /ignored-label-event/);
    assert.doesNotMatch(text, /priority-promotion/);
    assert.match(text, /ready_for_review/);
  }
  assert.match(lobby, /&& 20/);
  assert.match(lobby, /&& 10/);
  assert.match(lobby, /\|\| 4/);
  assert.match(lobby, /node tools\/ci-priority-lane\.mjs check-labels/);
  assert.match(lobby, /node tools\/ci-priority-lane\.mjs gate/);
  assert.match(promoter, /types: \[labeled, ready_for_review\]/);
  assert.match(promoter, /github\.event\.label\.name == 'priority:critical'/);
  assert.match(promoter, /github\.event\.label\.name == 'priority:high'/);
  assert.doesNotMatch(promoter, /^\s*pull_request_target\s*:/m);
  assert.doesNotMatch(promoter, /rerun/);
  const files = readdirSync(new URL(".github/workflows/", root));
  assert.ok(files.includes("priority-lane.yml"));
  void yaml;
});

test("superseded priority runs are older duplicates of the same workflow", () => {
  const runs = [
    { id: 10, path: ".github/workflows/lobby-smoke.yml" },
    { id: 30, path: ".github/workflows/lobby-smoke.yml" },
    { id: 20, path: ".github/workflows/multiplayer-browser.yml" },
    { id: 11, path: ".github/workflows/isolated-preview.yml" },
  ];
  assert.deepEqual(supersededDuplicateRuns(runs).map((run) => run.id), [10]);
  assert.deepEqual(supersededDuplicateRuns(runs.filter((run) => run.id !== 30)), []);
  assert.doesNotMatch(read("tools/ci-priority-lane.mjs"), /priority-promotion/);
});

function promotionClient({ pr, runs, promoteCreatedAt }) {
  const cancelled = [];
  const patches = [];
  const client = {
    log() {},
    async request(method, path, body) {
      if (method === "GET" && path === `/pulls/${pr.number}`) return { ok: true, status: 200, data: pr };
      if (method === "GET" && path === "/actions/runs/900") {
        return { ok: true, status: 200, data: { id: 900, created_at: promoteCreatedAt } };
      }
      if (method === "GET" && path.startsWith("/actions/runs?status=")) {
        const status = new URL(`https://api.github.com${path}`).searchParams.get("status");
        return { ok: true, status: 200, data: { workflow_runs: runs.filter((run) => run.status === status) } };
      }
      const cancel = path.match(/^\/actions\/runs\/(\d+)\/cancel$/);
      if (method === "POST" && cancel) {
        cancelled.push(Number(cancel[1]));
        return { ok: true, status: 202, data: null };
      }
      if (method === "PATCH" && path === `/pulls/${pr.number}`) {
        patches.push(body);
        return { ok: true, status: 200, data: pr };
      }
      return { ok: false, status: 404, data: null };
    },
  };
  return { client, cancelled, patches };
}

const readyPr = {
  number: 297,
  state: "open",
  draft: false,
  labels: [{ name: HIGH_LABEL }],
  head: { sha: "556bb81", ref: "ci/272-priority-high-ci-fast-lane", repo: { full_name: "o/r" } },
};

function ciRun(id, workflow, createdAt, status = "in_progress") {
  return {
    id,
    name: workflow,
    path: `.github/workflows/${workflow}`,
    event: "pull_request",
    status,
    head_sha: "556bb81",
    head_branch: "ci/272-priority-high-ci-fast-lane",
    head_repository: { full_name: "o/r" },
    created_at: createdAt,
    pull_requests: [{ number: 297 }],
  };
}

test("ready_for_review promotion spares the fresh runs when draft checks already finished", async () => {
  const fresh = "2026-12-28T21:24:23Z";
  const { client, cancelled, patches } = promotionClient({
    pr: readyPr,
    promoteCreatedAt: fresh,
    runs: [
      ciRun(52388670088, "multiplayer-browser.yml", fresh, "queued"),
      ciRun(52388670198, "lobby-smoke.yml", fresh),
      ciRun(52388670096, "isolated-preview.yml", fresh),
      // Earlier draft runs on this head already completed, so they are not active.
      ciRun(52384770944, "lobby-smoke.yml", "2026-12-28T21:01:35Z", "completed"),
    ],
  });
  const result = await promote(client, {
    ACTION: "ready_for_review",
    PR_NUMBER: "297",
    RUN_ID: "900",
    EVENT_TIME: fresh,
    SENDER: "jayeshVenkat",
  });
  assert.deepEqual(cancelled, []);
  assert.deepEqual(result.cancelled, []);
  assert.equal(result.restarted, false);
  assert.equal(result.promoted, true);
  assert.deepEqual(patches, []);
});

test("ready_for_review promotion cancels only an older in-progress draft run", async () => {
  const fresh = "2026-12-28T21:24:23Z";
  const { client, cancelled } = promotionClient({
    pr: readyPr,
    promoteCreatedAt: fresh,
    runs: [
      ciRun(100, "lobby-smoke.yml", "2026-12-28T21:01:35Z"),
      ciRun(201, "lobby-smoke.yml", fresh),
      ciRun(202, "multiplayer-browser.yml", "2026-12-28T21:24:22Z", "queued"),
      ciRun(203, "isolated-preview.yml", fresh),
    ],
  });
  const result = await promote(client, {
    ACTION: "ready_for_review",
    PR_NUMBER: "297",
    RUN_ID: "900",
    EVENT_TIME: fresh,
  });
  assert.deepEqual(cancelled, [100]);
  assert.deepEqual(result.cancelled, [100]);
  assert.equal(result.restarted, false);
});

test("ready_for_review transition uses the earlier timestamp and spares unknown times", () => {
  assert.equal(
    readyForReviewTransitionMs("2026-12-28T21:24:23Z", "2026-12-28T21:24:24Z"),
    Date.parse("2026-12-28T21:24:23Z"),
  );
  assert.equal(isOlderDraftLaneRun({ created_at: "2026-12-28T21:24:23Z" }, Date.parse("2026-12-28T21:24:23Z")), false);
  assert.equal(isOlderDraftLaneRun({ created_at: "2026-12-28T21:01:35Z" }, Date.parse("2026-12-28T21:24:23Z")), true);
  assert.equal(isOlderDraftLaneRun({}, Date.parse("2026-12-28T21:24:23Z")), false);
  assert.equal(isOlderDraftLaneRun({ created_at: "2026-12-28T21:01:35Z" }, null), false);
});

test("priority label promotion still cancels active runs of that draft before reopening it", async () => {
  const draft = { ...readyPr, draft: true };
  const { client, cancelled, patches } = promotionClient({
    pr: draft,
    promoteCreatedAt: "2026-12-28T21:24:23Z",
    runs: [ciRun(100, "lobby-smoke.yml", "2026-12-28T21:01:35Z")],
  });
  const result = await promote(client, {
    ACTION: "labeled",
    LABEL_NAME: HIGH_LABEL,
    PR_NUMBER: "297",
    RUN_ID: "900",
    SENDER: "jayeshVenkat",
  }, { intervalMs: 0, attempts: 1 });
  assert.deepEqual(cancelled, [100]);
  assert.equal(result.restarted, true);
  assert.deepEqual(patches, [{ state: "closed" }, { state: "open" }]);
});


// Feedback #298: replacement runs created by the GITHUB_TOKEN close/reopen are
// held as action_required; promotion and resume approve exactly those runs.
function restartClient({ pr, held = [], approveStatus = 201, preexisting = [] }) {
  const calls = [];
  let reopened = false;
  const now = () => new Date().toISOString();
  const client = {
    log() {},
    async paginate(path) {
      if (path.includes("/comments")) return pr.comments ?? [];
      if (path.startsWith("/pulls?state=open")) return [pr];
      return [];
    },
    async request(method, path, body) {
      calls.push({ method, path, body });
      if (method === "GET" && path === "/pulls/" + pr.number) return { ok: true, status: 200, data: pr };
      if (method === "GET" && path === "/pulls?state=open&per_page=100&page=1") return { ok: true, status: 200, data: [pr] };
      if (method === "GET" && path.startsWith("/pulls?state=open")) return { ok: true, status: 200, data: [] };
      if (method === "GET" && path.startsWith("/actions/runs?status=")) return { ok: true, status: 200, data: { workflow_runs: [] } };
      if (method === "GET" && path.startsWith("/actions/runs?head_sha=")) {
        const fresh = reopened ? held.map((r) => ({ ...r, created_at: r.created_at ?? now() })) : [];
        return { ok: true, status: 200, data: { workflow_runs: [...preexisting, ...fresh] } };
      }
      if (method === "GET" && /\/actions\/runs\/\d+\/jobs/.test(path)) return { ok: true, status: 200, data: { jobs: [{ conclusion: "cancelled" }] } };
      if (method === "PATCH" && path === "/pulls/" + pr.number) {
        if (body.state === "open") reopened = true;
        return { ok: true, status: 200, data: pr };
      }
      if (method === "POST" && /\/actions\/runs\/\d+\/approve$/.test(path)) {
        return { ok: approveStatus < 300, status: approveStatus, data: null };
      }
      if (method === "POST") return { ok: true, status: 201, data: {} };
      return { ok: false, status: 404, data: null };
    },
  };
  return { client, calls };
}

const draft298 = {
  number: 296,
  state: "open",
  draft: true,
  labels: [{ name: HIGH_LABEL }],
  head: { sha: "0fd335a", ref: "feat/agent-communication-271", repo: { full_name: "o/r" } },
};

function heldRun(id, workflow, extra = {}) {
  return {
    id,
    path: ".github/workflows/" + workflow,
    event: "pull_request",
    status: "completed",
    conclusion: "action_required",
    head_sha: "0fd335a",
    head_branch: "feat/agent-communication-271",
    head_repository: { full_name: "o/r" },
    actor: { login: "github-actions[bot]" },
    triggering_actor: { login: "github-actions[bot]" },
    pull_requests: [{ number: 296 }],
    ...extra,
  };
}

const fast = { intervalMs: 0, attempts: 3 };
const approvals = (calls) => calls.filter((c) => c.method === "POST" && c.path.endsWith("/approve")).map((c) => Number(c.path.split("/")[3]));

test("#298 priority promotion approves the replacement runs GitHub held for approval", async () => {
  const { client, calls } = restartClient({
    pr: draft298,
    held: [heldRun(52399102424, "lobby-smoke.yml"), heldRun(52399102425, "multiplayer-browser.yml"), heldRun(52399102503, "isolated-preview.yml")],
  });
  const result = await promote(client, { ACTION: "labeled", LABEL_NAME: HIGH_LABEL, PR_NUMBER: "296", RUN_ID: "900", SENDER: "jayeshVenkat" }, fast);
  assert.equal(result.restarted, true);
  assert.deepEqual(approvals(calls).sort(), [52399102424, 52399102425, 52399102503]);
  assert.deepEqual(result.approved.sort(), [52399102424, 52399102425, 52399102503]);
  assert.deepEqual(result.approvalFailed, []);
  assert.equal(calls.some((c) => c.path.endsWith("/rerun")), false);
  const reopenIndex = calls.findIndex((c) => c.method === "PATCH" && c.body?.state === "open");
  const approveIndex = calls.findIndex((c) => c.path.endsWith("/approve"));
  assert.ok(reopenIndex >= 0 && approveIndex > reopenIndex, "approval happens after the reopen");
});

test("#298 promotion never approves runs it did not restart", async () => {
  const old = "2026-12-01T00:00:00Z";
  const { client, calls } = restartClient({
    pr: draft298,
    held: [
      heldRun(1, "lobby-smoke.yml", { triggering_actor: { login: "someone" }, actor: { login: "someone" } }),
      heldRun(2, "multiplayer-browser.yml", { pull_requests: [{ number: 999 }] }),
      heldRun(3, "isolated-preview.yml", { status: "queued", conclusion: null }),
      heldRun(4, "priority-lane.yml"),
    ],
    preexisting: [heldRun(5, "lobby-smoke.yml", { created_at: old })],
  });
  const result = await promote(client, { ACTION: "labeled", LABEL_NAME: HIGH_LABEL, PR_NUMBER: "296", RUN_ID: "900", SENDER: "jayeshVenkat" }, fast);
  assert.equal(result.restarted, true);
  assert.deepEqual(approvals(calls), []);
  assert.deepEqual(result.approved, []);
});

test("#298 a refused approval is reported instead of silently leaving the run held", async () => {
  const { client } = restartClient({ pr: draft298, held: [heldRun(7, "lobby-smoke.yml")], approveStatus: 403 });
  const result = await promote(client, { ACTION: "labeled", LABEL_NAME: HIGH_LABEL, PR_NUMBER: "296", RUN_ID: "900", SENDER: "jayeshVenkat" }, fast);
  assert.deepEqual(result.approved, []);
  assert.deepEqual(result.approvalFailed, [7]);
});

test("#298 resume approves held replacement runs of a yielded draft", async () => {
  const pr = { ...draft298, comments: [{ body: "[yielded-to-priority:critical] run=44 sha=0fd335a [priority-lane-resume]" }] };
  const { client, calls } = restartClient({
    pr,
    preexisting: [heldRun(44, "lobby-smoke.yml", { status: "completed", conclusion: "cancelled", created_at: "2026-12-01T00:00:00Z", triggering_actor: { login: "jayeshVenkat" }, actor: { login: "jayeshVenkat" } })],
    held: [heldRun(50, "lobby-smoke.yml"), heldRun(51, "multiplayer-browser.yml"), heldRun(52, "isolated-preview.yml")],
  });
  const result = await resume(client, fast);
  assert.deepEqual(result.resumed, [296]);
  assert.deepEqual(approvals(calls).sort(), [50, 51, 52]);
});
