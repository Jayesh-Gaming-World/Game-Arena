// Feedback #260: cancel the rest of a pull request run when a mandatory check fails.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as helper from "./cancel-pr-run-on-mandatory-failure.mjs";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import {
  MANDATORY_CHECKS,
  shouldCancel,
  eventAction,
  scheduleWorker,
  runWorker,
  cancelPullRequestRuns,
} from "./cancel-pr-run-on-mandatory-failure.mjs";

const root = new URL("../", import.meta.url);
const workflow = readFileSync(new URL(".github/workflows/lobby-smoke.yml", root), "utf8");
const SCRIPT = "tools/cancel-pr-run-on-mandatory-failure.mjs";

function job(name) {
  const start = workflow.search(new RegExp("\\n  " + name + ":\\n"));
  assert.ok(start >= 0, "missing job " + name);
  const rest = workflow.slice(start + 1);
  const next = rest.slice(1).search(/\n  [A-Za-z][\w-]*:\n/);
  return next < 0 ? rest : rest.slice(0, next + 1);
}

function cancelStep(name) {
  const body = job(name);
  const marker = "      - name: Cancel the pull request run after " + name + " fails\n";
  const at = body.indexOf(marker);
  assert.ok(at >= 0, name + " is missing its cancel step");
  const rest = body.slice(at + marker.length);
  const next = rest.search(/\n      - /);
  return next < 0 ? rest : rest.slice(0, next);
}

test("all four mandatory jobs cancel the pull request run only after a failure on pull_request", () => {
  assert.deepEqual(MANDATORY_CHECKS, ["enforce-rules", "security", "game-performance", "watchdog"]);
  for (const name of MANDATORY_CHECKS) {
    const step = cancelStep(name);
    assert.match(step, /^        if: failure\(\) && github\.event_name == 'pull_request' && github\.event\.action != 'edited'$/m, name);
    assert.match(step, /^        continue-on-error: true$/m, name);
    assert.match(step, new RegExp("^          MANDATORY_CHECK: " + name + "$", "m"), name);
    assert.match(step, /node tools\/cancel-pr-run-on-mandatory-failure\.mjs --schedule/, name);
    assert.match(step, /exit 0/, name);
    assert.match(step, new RegExp("Mandatory check " + name + " failed on this pull request; cancelling the remaining sibling jobs"), name);
    // The cancel step is the last step, so nothing runs after it in that job.
    const body = job(name);
    // Trailing comment lines introduce the next job (for example the manual-browser-build note).
    const tail = body.replace(/(\n  #[^\n]*)+\s*$/, "").trimEnd();
    assert.ok(tail.endsWith("exit 0"), name + " cancel step should be last");
  }
});

test("cancellation is restricted to pull requests and never applies to pushes to main", () => {
  for (const name of MANDATORY_CHECKS) {
    const step = cancelStep(name);
    const cond = /^        if: (.*)$/m.exec(step)[1];
    assert.ok(cond.includes("github.event_name == 'pull_request'"), name);
    assert.ok(!/always\(/.test(cond), name);
    assert.ok(!cond.includes("||"), name + " must not widen the condition");
  }
  // No other job cancels runs.
  const others = workflow.split("node tools/cancel-pr-run-on-mandatory-failure.mjs").length - 1;
  assert.equal(others, 4);
  assert.equal(shouldCancel({ GITHUB_EVENT_NAME: "pull_request" }), true);
  assert.equal(shouldCancel({ GITHUB_EVENT_NAME: "push" }), false);
  assert.equal(shouldCancel({ GITHUB_EVENT_NAME: "workflow_dispatch" }), false);
  assert.match(workflow, /^  actions: write$/m);
  // enforce-rules itself is unchanged.
  assert.match(job("enforce-rules"), /node tools\/check_pr_rules\.mjs/);
  assert.match(job("enforce-rules"), /^    if: github\.event_name == 'pull_request'$/m);
});

test("the scheduling step never starts a worker outside pull requests", () => {
  let spawned = 0;
  const spawnImpl = () => { spawned++; return { unref() {} }; };
  assert.equal(scheduleWorker({ GITHUB_EVENT_NAME: "push", MANDATORY_CHECK: "security" }, { spawnImpl }), false);
  assert.equal(spawned, 0);
  assert.equal(scheduleWorker({ GITHUB_EVENT_NAME: "pull_request", MANDATORY_CHECK: "security", RUNNER_TRACKING_ID: "abc" }, { spawnImpl: (cmd, args, opts) => {
    spawned++;
    assert.equal(args[1], "--worker");
    assert.equal(opts.detached, true);
    assert.equal(opts.env.RUNNER_TRACKING_ID, undefined);
    return { unref() {} };
  } }), true);
  assert.equal(spawned, 1);
});

async function withServer(handler, fn) {
  const calls = [];
  const server = createServer((req, res) => {
    calls.push(req.method + " " + req.url);
    handler(req, res);
  });
  await new Promise(r => server.listen(0, "127.0.0.1", r));
  const url = "http://127.0.0.1:" + server.address().port;
  try { return await fn(url, calls); } finally { server.closeAllConnections(); server.close(); }
}

// Async spawn: spawnSync would block this process's event loop, so the local
// mock API server could never answer the child and the test would deadlock.
function runCli(args, env) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [SCRIPT, ...args], { cwd: new URL(".", root), env: { ...process.env, ...env } });
    let stdout = "", stderr = "";
    child.stdout.on("data", d => { stdout += d; });
    child.stderr.on("data", d => { stderr += d; });
    child.on("close", status => resolve({ status, stdout, stderr }));
  });
}

test("a push event never calls the cancel API", async () => {
  await withServer((req, res) => { res.statusCode = 500; res.end("{}"); }, async (url, calls) => {
    const result = await runCli(["--now"], { GITHUB_EVENT_NAME: "push", GITHUB_API_URL: url, GITHUB_REPOSITORY: "o/r", GITHUB_RUN_ID: "1", MANDATORY_CHECK: "security" });
    assert.equal(result.status, 0);
    assert.match(result.stdout, /not pull_request; nothing is cancelled/);
    assert.equal(calls.length, 0);
  });
});

test("fork pull requests that answer 403 are logged and do not fail the step", async () => {
  await withServer((req, res) => { res.statusCode = 403; res.end(JSON.stringify({ message: "Resource not accessible by integration" })); }, async (url) => {
    for (const mode of ["--now", "--worker", "--schedule"]) {
      const result = await runCli([mode], { GITHUB_EVENT_NAME: "pull_request", GITHUB_API_URL: url, GITHUB_REPOSITORY: "o/r", GITHUB_RUN_ID: "77", PR_NUMBER: "287", PR_HEAD_SHA: "abc", MANDATORY_CHECK: "watchdog", RUNNER_TEMP: "/tmp" });
      assert.equal(result.status, 0, mode + " " + result.stderr);
    }
    const direct = await runCli(["--now"], { GITHUB_EVENT_NAME: "pull_request", GITHUB_API_URL: url, GITHUB_REPOSITORY: "o/r", GITHUB_RUN_ID: "77", PR_NUMBER: "287", PR_HEAD_SHA: "abc", MANDATORY_CHECK: "watchdog" });
    assert.match(direct.stdout, /Mandatory check watchdog failed/);
    assert.match(direct.stdout, /HTTP 403/);
    assert.match(direct.stdout, /read-only token/);
  });
});

test("the worker waits for the failed job to complete, then cancels this run and active sibling pull request runs", async () => {
  let polls = 0;
  await withServer((req, res) => {
    res.setHeader("content-type", "application/json");
    if (req.method === "GET" && req.url.includes("/actions/runs/77/jobs")) {
      polls++;
      res.end(JSON.stringify({ jobs: [{ name: "security", status: polls < 2 ? "in_progress" : "completed", conclusion: "failure" }] }));
      return;
    }
    if (req.method === "GET" && req.url === "/repos/o/r/actions/runs/77") {
      res.end(JSON.stringify(scopedRun(77, "lobby-smoke")));
      return;
    }
    if (req.method === "GET" && req.url.includes("/actions/runs?")) {
      res.end(JSON.stringify({ workflow_runs: [
        scopedRun(77, "lobby-smoke"),
        scopedRun(88, "multiplayer-browser"),
        scopedRun(99, "isolated-preview", { status: "queued" }),
        { id: 55, name: "Old", status: "completed" },
      ] }));
      return;
    }
    if (req.method === "POST" && /\/cancel$/.test(req.url)) { res.statusCode = 202; res.end("{}"); return; }
    res.statusCode = 404; res.end("{}");
  }, async (url, calls) => {
    const logs = [];
    const orig = console.log;
    console.log = m => logs.push(String(m));
    try {
      await runWorker({ GITHUB_EVENT_NAME: "pull_request", PR_NUMBER: "287", GITHUB_API_URL: url, GITHUB_REPOSITORY: "o/r", GITHUB_RUN_ID: "77", PR_NUMBER: "287", PR_HEAD_SHA: "abc", MANDATORY_CHECK: "security" }, { sleep: async () => {}, intervalMs: 1 });
    } finally { console.log = orig; }
    assert.ok(polls >= 2, "waited until the failed job completed");
    const cancels = calls.filter(c => c.startsWith("POST"));
    assert.deepEqual(cancels.sort(), [
      "POST /repos/o/r/actions/runs/77/cancel",
      "POST /repos/o/r/actions/runs/88/cancel",
      "POST /repos/o/r/actions/runs/99/cancel",
    ]);
    const firstCancel = calls.findIndex(c => c.startsWith("POST"));
    const lastPoll = calls.map(c => c.includes("/jobs")).lastIndexOf(true);
    assert.ok(lastPoll < firstCancel, "cancellation happens only after the failed job completed");
    assert.ok(logs.some(l => l.includes("Mandatory check security failed")));
  });
});

test("if the failed job cannot be confirmed complete, nothing is cancelled", async () => {
  await withServer((req, res) => { res.statusCode = 403; res.end("{}"); }, async (url, calls) => {
    await runWorker({ GITHUB_EVENT_NAME: "pull_request", PR_NUMBER: "287", GITHUB_API_URL: url, GITHUB_REPOSITORY: "o/r", GITHUB_RUN_ID: "77", MANDATORY_CHECK: "security" }, { sleep: async () => {} });
    assert.equal(calls.filter(c => c.startsWith("POST")).length, 0);
  });
  const result = await cancelPullRequestRuns({ GITHUB_EVENT_NAME: "push", GITHUB_REPOSITORY: "o/r", GITHUB_RUN_ID: "1" }, { fetchImpl: async () => { throw new Error("must not call"); } });
  assert.equal(result.skipped, true);
});

test("a failed enforce-rules on a pull_request edited event never schedules cancellation", () => {
  for (const name of MANDATORY_CHECKS) {
    const step = cancelStep(name);
    const cond = /^        if: (.*)$/m.exec(step)[1];
    assert.ok(cond.includes("github.event.action != 'edited'"), name + " must skip edited events");
    assert.match(step, /^          PR_EVENT_ACTION: \$\{\{ github\.event\.action \}\}$/m, name + " passes the event action to the helper");
  }
  assert.equal(shouldCancel({ GITHUB_EVENT_NAME: "pull_request", PR_EVENT_ACTION: "edited" }), false);
  for (const action of ["opened", "synchronize", "reopened"]) {
    assert.equal(shouldCancel({ GITHUB_EVENT_NAME: "pull_request", PR_EVENT_ACTION: action }), true, action);
  }
  let spawned = 0;
  const spawnImpl = () => { spawned++; return { unref() {} }; };
  assert.equal(scheduleWorker({ GITHUB_EVENT_NAME: "pull_request", PR_EVENT_ACTION: "edited", MANDATORY_CHECK: "enforce-rules" }, { spawnImpl }), false);
  assert.equal(spawned, 0);
  assert.equal(scheduleWorker({ GITHUB_EVENT_NAME: "pull_request", PR_EVENT_ACTION: "synchronize", MANDATORY_CHECK: "enforce-rules" }, { spawnImpl }), true);
  assert.equal(spawned, 1);
});

test("an edited event reads its action from the event payload and cancels nothing for the same head", async () => {
  const { mkdtempSync, writeFileSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const dir = mkdtempSync(join(tmpdir(), "cancel-pr-edited-"));
  const edited = join(dir, "edited.json");
  const sync = join(dir, "sync.json");
  writeFileSync(edited, JSON.stringify({ action: "edited", pull_request: { head: { sha: "abc" } } }));
  writeFileSync(sync, JSON.stringify({ action: "synchronize", pull_request: { head: { sha: "abc" } } }));
  assert.equal(eventAction({ GITHUB_EVENT_PATH: edited }), "edited");
  assert.equal(shouldCancel({ GITHUB_EVENT_NAME: "pull_request", GITHUB_EVENT_PATH: edited }), false);
  assert.equal(shouldCancel({ GITHUB_EVENT_NAME: "pull_request", GITHUB_EVENT_PATH: sync }), true);
  // An unreadable payload does not disable cancellation for real synchronize runs.
  assert.equal(shouldCancel({ GITHUB_EVENT_NAME: "pull_request", GITHUB_EVENT_PATH: join(dir, "missing.json") }), true);

  await withServer((req, res) => {
    res.setHeader("content-type", "application/json");
    if (req.method === "GET" && req.url.includes("/jobs")) {
      res.end(JSON.stringify({ jobs: [{ name: "enforce-rules", status: "completed", conclusion: "failure" }] }));
      return;
    }
    if (req.method === "GET" && req.url.includes("/actions/runs?")) {
      res.end(JSON.stringify({ workflow_runs: [
        { id: 11, name: "Lobby startup", status: "in_progress" },
        { id: 12, name: "Multiplayer", status: "in_progress" },
        { id: 13, name: "Isolated preview", status: "queued" },
      ] }));
      return;
    }
    res.statusCode = 202; res.end("{}");
  }, async (url, calls) => {
    for (const mode of ["--now", "--worker", "--schedule"]) {
      const result = await runCli([mode], { GITHUB_EVENT_NAME: "pull_request", GITHUB_EVENT_PATH: edited, PR_EVENT_ACTION: "", GITHUB_API_URL: url, GITHUB_REPOSITORY: "o/r", GITHUB_RUN_ID: "21", PR_HEAD_SHA: "abc", MANDATORY_CHECK: "enforce-rules", RUNNER_TEMP: dir });
      assert.equal(result.status, 0, mode + " " + result.stderr);
      if (mode !== "--schedule") assert.match(result.stdout, /edited \(title or body change\); nothing is cancelled/, mode);
    }
    const direct = await cancelPullRequestRuns({ GITHUB_EVENT_NAME: "pull_request", PR_EVENT_ACTION: "edited", GITHUB_API_URL: url, GITHUB_REPOSITORY: "o/r", GITHUB_RUN_ID: "21", PR_HEAD_SHA: "abc", MANDATORY_CHECK: "enforce-rules" }, { fetchImpl: async () => { throw new Error("must not call"); } });
    assert.equal(direct.skipped, true);
    assert.deepEqual(direct.cancelled, []);
    await new Promise(r => setTimeout(r, 300));
    assert.equal(calls.filter(c => c.startsWith("POST")).length, 0, "no run is cancelled on edited");
    assert.equal(calls.length, 0, "edited events do not even list runs");
  });
});

function scopedRun(id, file, overrides = {}) {
  const names = {
    "lobby-smoke": "Lobby startup",
    "multiplayer-browser": "Multiplayer browser",
    "isolated-preview": "Isolated Game Arena preview",
    "priority-lane": "Priority lane",
  };
  return {
    id,
    name: names[file] || file,
    path: ".github/workflows/" + file + ".yml",
    event: "pull_request",
    head_sha: "abc",
    head_branch: "feature",
    status: "in_progress",
    pull_requests: [{ number: 287 }],
    ...overrides,
  };
}

function scopedFetch(runs, { listStatus = 200, pages } = {}) {
  const calls = [];
  const fetchImpl = async (url, options = {}) => {
    const u = new URL(url);
    const method = options.method || "GET";
    calls.push(method + " " + u.pathname + u.search);
    const respond = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
    if (method === "GET" && u.pathname.endsWith("/jobs")) {
      return respond({ jobs: [{ name: "security", status: "completed", conclusion: "failure" }] });
    }
    if (method === "GET" && u.pathname === "/repos/o/r/actions/runs") {
      if (listStatus !== 200) return respond({}, listStatus);
      const page = Number(u.searchParams.get("page") || 1);
      return respond({ workflow_runs: pages ? (pages[page - 1] || []) : runs });
    }
    const single = /^\/repos\/o\/r\/actions\/runs\/(\d+)$/.exec(u.pathname);
    if (method === "GET" && single) {
      const run = runs.find(r => String(r.id) === single[1]);
      return run ? respond(run) : respond({}, 404);
    }
    if (method === "POST" && u.pathname.endsWith("/cancel")) return respond({}, 202);
    return respond({}, 404);
  };
  const posted = () => calls.filter(c => c.startsWith("POST")).map(c => Number(c.split("/").at(-2))).sort((a, b) => a - b);
  return { calls, fetchImpl, posted };
}

const scopedEnv = {
  GITHUB_EVENT_NAME: "pull_request",
  PR_EVENT_ACTION: "synchronize",
  GITHUB_API_URL: "http://mock.invalid",
  GITHUB_REPOSITORY: "o/r",
  GITHUB_RUN_ID: "77",
  PR_NUMBER: "287",
  PR_HEAD_SHA: "abc",
  MANDATORY_CHECK: "security",
};

test("cancels only this pull request's current Lobby startup run and its two-players and preview runs", async () => {
  const other = [{ number: 288 }];
  const runs = [
    scopedRun(77, "lobby-smoke"),
    scopedRun(88, "multiplayer-browser"),
    scopedRun(99, "isolated-preview", { status: "queued" }),
    // Priority lane promote closes and reopens a PR; interrupting it can leave the PR closed.
    scopedRun(100, "priority-lane", { status: "queued" }),
    scopedRun(101, "priority-lane", { event: "workflow_run" }),
    scopedRun(102, "priority-lane", { name: "Lobby startup" }),
    scopedRun(103, "unrelated", { name: "Multiplayer browser" }),
    // Another pull request on the same branch and head SHA.
    scopedRun(110, "lobby-smoke", { pull_requests: other }),
    scopedRun(111, "multiplayer-browser", { pull_requests: other }),
    scopedRun(112, "isolated-preview", { pull_requests: other }),
    // No pull request association: never fall back to matching only the head SHA.
    scopedRun(114, "multiplayer-browser", { pull_requests: [] }),
    scopedRun(115, "isolated-preview", { pull_requests: undefined }),
    // Other events never get cancelled.
    ...["push", "workflow_run", "workflow_dispatch", "pull_request_target"].flatMap((event, i) => [
      scopedRun(120 + i * 3, "lobby-smoke", { event, head_branch: "main" }),
      scopedRun(121 + i * 3, "multiplayer-browser", { event, head_branch: "main" }),
      scopedRun(122 + i * 3, "isolated-preview", { event, head_branch: "main" }),
    ]),
    scopedRun(140, "multiplayer-browser", { head_sha: "different" }),
    scopedRun(141, "isolated-preview", { status: "completed" }),
    // Earlier or edit-triggered Lobby startup runs are not the current run.
    scopedRun(142, "lobby-smoke"),
  ];
  const mock = scopedFetch(runs);
  await runWorker(scopedEnv, { fetchImpl: mock.fetchImpl, sleep: async () => {} });
  assert.deepEqual(mock.posted(), [77, 88, 99]);
  for (const name of MANDATORY_CHECKS) {
    assert.match(cancelStep(name), /^          PR_NUMBER: \$\{\{ github\.event\.pull_request\.number \}\}$/m, name);
  }
});

test("nothing is cancelled when the current run or pull request cannot be verified", async () => {
  const invalidCurrent = [
    scopedRun(77, "priority-lane"),
    scopedRun(77, "lobby-smoke", { event: "push", head_branch: "main" }),
    scopedRun(77, "lobby-smoke", { event: "workflow_run" }),
    scopedRun(77, "lobby-smoke", { pull_requests: [{ number: 288 }] }),
    scopedRun(77, "lobby-smoke", { pull_requests: [] }),
    scopedRun(77, "lobby-smoke", { head_sha: "different" }),
  ];
  for (const current of invalidCurrent) {
    const mock = scopedFetch([current, scopedRun(88, "multiplayer-browser")]);
    const result = await cancelPullRequestRuns(scopedEnv, { fetchImpl: mock.fetchImpl });
    assert.deepEqual(mock.posted(), [], JSON.stringify(current));
    assert.deepEqual(result.cancelled, []);
  }
  for (const overrides of [{ PR_NUMBER: "" }, { PR_NUMBER: "invalid" }, { PR_HEAD_SHA: "" }, { GITHUB_RUN_ID: "" }]) {
    const mock = scopedFetch([scopedRun(77, "lobby-smoke"), scopedRun(88, "multiplayer-browser")]);
    await cancelPullRequestRuns({ ...scopedEnv, ...overrides }, { fetchImpl: mock.fetchImpl });
    assert.deepEqual(mock.posted(), [], JSON.stringify(overrides));
  }
});

test("pull request number can come from the event payload or pull request ref", () => {
  const dir = mkdtempSync(join(tmpdir(), "cancel-pr-number-"));
  try {
    const file = join(dir, "event.json");
    writeFileSync(file, JSON.stringify({ action: "synchronize", pull_request: { number: 287 } }));
    assert.equal(helper.pullRequestNumber({ GITHUB_EVENT_PATH: file }), "287");
    assert.equal(helper.pullRequestNumber({ GITHUB_REF: "refs/pull/288/merge" }), "288");
    assert.equal(helper.pullRequestNumber({ PR_NUMBER: "289", GITHUB_EVENT_PATH: file }), "289");
    assert.equal(helper.pullRequestNumber({}), "");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("later pages are filtered and a failed listing cancels only the verified current run", async () => {
  const first = Array.from({ length: 100 }, (_, i) => scopedRun(1000 + i, "priority-lane"));
  const second = [scopedRun(88, "multiplayer-browser"), scopedRun(89, "multiplayer-browser", { pull_requests: [{ number: 288 }] })];
  const paged = scopedFetch([scopedRun(77, "lobby-smoke")], { pages: [first, second] });
  await cancelPullRequestRuns(scopedEnv, { fetchImpl: paged.fetchImpl });
  assert.deepEqual(paged.posted(), [77, 88]);

  const failed = scopedFetch([scopedRun(77, "lobby-smoke"), scopedRun(88, "multiplayer-browser")], { listStatus: 500 });
  await cancelPullRequestRuns(scopedEnv, { fetchImpl: failed.fetchImpl });
  assert.deepEqual(failed.posted(), [77]);
});
