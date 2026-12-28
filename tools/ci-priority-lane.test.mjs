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
  coordinateSignal,
  pullForSignal,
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

test("resume only considers cancelled runs with no failed job", async () => {
  assert.equal(isHealthyCancelledRun({ status: "completed", conclusion: "cancelled" }, [{ conclusion: "cancelled" }, { conclusion: "success" }]), true);
  assert.equal(isHealthyCancelledRun({ status: "completed", conclusion: "cancelled" }, [{ conclusion: "failure" }]), false);
  assert.equal(isHealthyCancelledRun({ status: "completed", conclusion: "failure" }, []), false);
  const ids = yieldedRunIds([
    { body: "[yielded-to-priority:critical] run=44 sha=abc123 [priority-lane-resume]" },
    { body: "[yielded-to-priority:critical] run=45 sha=other [priority-lane-resume]" },
  ], "abc123");
  assert.deepEqual([...ids], [44]);
  assert.equal(isHealthyCancelledRun({ status: "completed", conclusion: "cancelled" }, null), false);
  const pr = { ...readyPr, draft: true };
  const run = { ...ciRun(44, "lobby-smoke.yml", "2026-12-28T21:01:35Z"), status: "completed", conclusion: "cancelled" };
  const patches = [], comments = [];
  const makeClient = (markerAuthor = "github-actions[bot]", jobs = [{ conclusion: "cancelled" }]) => ({
    log() {},
    async paginate(path) {
      if (path === "/pulls?state=open") return [pr];
      if (path.endsWith("/comments")) return [{ user: { login: markerAuthor },
        body: `[yielded-to-priority:critical] run=44 sha=${pr.head.sha}` }, ...comments];
      throw new Error(path);
    },
    async request(method, path, body) {
      if (method === "GET" && path.startsWith("/actions/runs?head_sha=")) return { ok: true, data: { workflow_runs: [run] } };
      if (method === "GET" && path.endsWith("filter=all")) return { ok: true, data: { total_count: jobs.length, jobs } };
      if (method === "GET" && path === `/pulls/${pr.number}`) return { ok: true, data: pr };
      if (method === "GET" && path.startsWith("/actions/runs?status=")) return { ok: true, data: { workflow_runs: [] } };
      if (method === "POST" && path.endsWith("/comments")) {
        comments.push({ user: { login: "github-actions[bot]" }, body: body.body });
        return { ok: true };
      }
      throw new Error(`workflow token must not PATCH PR: ${path}`);
    },
  });
  const app = { async request(method, path, body) {
    if (method === "GET") return { ok: true, data: pr };
    assert.equal(method, "PATCH");
    assert.equal(path, `/pulls/${pr.number}`);
    patches.push(body.state);
    return { ok: true, data: { ...pr, state: body.state } };
  } };
  assert.deepEqual((await resume(makeClient("user"), { restartClient: app })).resumed, []);
  assert.deepEqual((await resume(makeClient("github-actions[bot]", [{ conclusion: "failure" }]), { restartClient: app })).resumed, []);
  assert.deepEqual(patches, []);
  assert.deepEqual((await resume(makeClient(), { restartClient: app })).resumed, [pr.number]);
  assert.deepEqual(patches, ["closed", "open"]);
  assert.match(comments[0].body, /reserved sha=/);
  assert.deepEqual((await resume(makeClient(), { restartClient: app })).resumed, []);
  assert.deepEqual(patches, ["closed", "open"]);
});

test("workflow lanes, labeled gating, and queue rules", () => {
  const lobby = read(".github/workflows/lobby-smoke.yml");
  const multi = read(".github/workflows/multiplayer-browser.yml");
  const preview = read(".github/workflows/isolated-preview.yml");
  const promoter = read(".github/workflows/priority-lane.yml");
  const coordinator = read(".github/workflows/priority-lane-coordinate.yml");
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
  assert.doesNotMatch(promoter, /checkout|secrets\.|RESTART_APP_TOKEN|GITHUB_TOKEN|workflow_run:/);
  assert.match(promoter, /permissions: \{\}/);
  assert.match(coordinator, /workflow_run:/);
  assert.match(coordinator, /ref: \$\{\{ github\.sha \}\}/);
  assert.match(coordinator, /environment: priority-lane-restart/);
  assert.match(coordinator, /permission-pull-requests: write/);
  assert.match(coordinator, /RESTART_APP_TOKEN: \$\{\{ steps\.restart-app\.outputs\.token \}\}/);
  assert.doesNotMatch(coordinator, /pull_request_target|workflow_run\.head_sha|download-artifact|actions\/cache|pull_request:/);
  assert.doesNotMatch(coordinator, /rerun/);
  const files = readdirSync(new URL(".github/workflows/", root));
  assert.ok(files.includes("priority-lane.yml"));
  assert.ok(files.includes("priority-lane-coordinate.yml"));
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

function promotionClient({ pr, runs, promoteCreatedAt, jobs = [], forceCloseFailure = false }) {
  const cancelled = [];
  const patches = [];
  const mutations = [];
  const client = {
    log() {},
    async paginate() { return []; },
    async request(method, path, body) {
      if (method === "GET" && path === `/pulls/${pr.number}`) return { ok: true, status: 200, data: pr };
      if (method === "GET" && path === "/actions/runs/900") {
        return { ok: true, status: 200, data: { id: 900, created_at: promoteCreatedAt } };
      }
      if (method === "GET" && path.startsWith("/actions/runs?status=")) {
        const status = new URL(`https://api.github.com${path}`).searchParams.get("status");
        return { ok: true, status: 200, data: { workflow_runs: runs.filter((run) => run.status === status) } };
      }
      if (method === "GET" && path.startsWith("/actions/runs?head_sha=")) {
        return { ok: true, status: 200, data: { workflow_runs: runs } };
      }
      if (method === "GET" && /\/actions\/runs\/\d+\/jobs/.test(path)) {
        return { ok: true, status: 200, data: { total_count: jobs.length, jobs } };
      }
      const cancel = path.match(/^\/actions\/runs\/(\d+)\/cancel$/);
      if (method === "POST" && cancel) {
        cancelled.push(Number(cancel[1]));
        mutations.push("cancel");
        return { ok: true, status: 202, data: null };
      }
      if (method === "PATCH" && path === `/pulls/${pr.number}`) {
        throw new Error("GITHUB_TOKEN must never close or reopen a pull request");
      }
      return { ok: false, status: 404, data: null };
    },
  };
  const restartClient = {
    async request(method, path, body) {
      if (method === "GET") return client.request(method, path, body);
      assert.equal(method, "PATCH");
      assert.equal(path, `/pulls/${pr.number}`);
      mutations.push(body.state);
      patches.push(body);
      if (forceCloseFailure && body.state === "closed") return { ok: false, status: 403 };
      return { ok: true, status: 200, data: { ...pr, state: body.state } };
    },
  };
  return { client, restartClient, cancelled, patches, mutations };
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
  // Updated protocol: only snapshot and cancel the superseded old runs after a
  // successful App-authenticated restart, never via GITHUB_TOKEN.
  const draft = { ...readyPr, draft: true };
  const { client, restartClient, cancelled, patches, mutations } = promotionClient({
    pr: draft,
    promoteCreatedAt: "2026-12-28T21:24:23Z",
    runs: [ciRun(100, "lobby-smoke.yml", "2026-12-28T21:01:35Z")],
  });
  const event = { ACTION: "labeled", LABEL_NAME: HIGH_LABEL,
    PR_NUMBER: "297", RUN_ID: "900", SENDER: "jayeshVenkat", HEAD_SHA: draft.head.sha };
  const noCredential = await promote(client, event);
  assert.equal(noCredential.promoted, false);
  assert.match(noCredential.reason, /GitHub App credential/);
  assert.deepEqual(cancelled, []);
  assert.deepEqual(patches, []);
  assert.equal((await promote(client, event, { restartClient: client })).promoted, false);
  assert.equal((await promote(client, { ...event, HEAD_SHA: "stale" }, { restartClient })).promoted, false);
  const deny = promotionClient({ pr: draft, runs: [ciRun(100, "lobby-smoke.yml", "2026-12-28T21:01:35Z")], forceCloseFailure: true });
  assert.equal((await promote(deny.client, event, { restartClient: deny.restartClient })).promoted, false);
  assert.deepEqual(deny.cancelled, []);
  const failing = promotionClient({ pr: draft, runs: [ciRun(100, "lobby-smoke.yml", "2026-12-28T21:01:35Z")], jobs: [{ conclusion: "failure" }] });
  assert.equal((await promote(failing.client, event, { restartClient: failing.restartClient })).promoted, false);
  assert.deepEqual(failing.mutations, []);
  const result = await promote(client, event, { restartClient });
  assert.deepEqual(cancelled, [100]);
  assert.equal(result.restarted, true);
  assert.deepEqual(patches, [{ state: "closed" }, { state: "open" }]);
  assert.deepEqual(mutations, ["closed", "open", "cancel"]);

  const resumed = await resume(client);
  assert.deepEqual(resumed.resumed, []);
  assert.match(resumed.reason, /GitHub App credential/);
  const signal = { ...ciRun(99, "priority-lane.yml", "2026-12-28T21:24:23Z"), name: "Priority lane",
    status: "completed", conclusion: "success", run_attempt: 1, actor: { login: "jayeshVenkat" } };
  assert.equal(pullForSignal(signal, [draft]), draft);
  assert.equal(pullForSignal({ ...signal, head_sha: "stale" }, [draft]), null);
  assert.equal(pullForSignal({ ...signal, head_repository: null }, [draft]), null);
  assert.equal(pullForSignal({ ...signal, pull_requests: [] }, [draft, { ...draft, number: 3 }]), null);
  const signalClient = {
    log() {},
    request: async (method, path) => {
      assert.equal(method, "GET"); // absent credential cannot reserve, close, or cancel
      if (path === "/actions/runs/99") return { ok: true, data: signal };
      if (path.includes("/jobs")) return { ok: true, data: { total_count: 1, jobs: [{ name: "promote", conclusion: "success" }] } };
      throw new Error(path);
    },
    paginate: async (path) => {
      if (path === "/pulls?state=open") return [draft];
      if (path.endsWith("/events")) return [{ id: 1, event: "labeled", label: { name: HIGH_LABEL }, actor: { login: "jayeshVenkat" }, created_at: signal.created_at }];
      if (path.endsWith("/comments")) return [];
      throw new Error(path);
    },
  };
  assert.match((await coordinateSignal(signalClient, 99, null)).reason, /GitHub App credential/);
});

