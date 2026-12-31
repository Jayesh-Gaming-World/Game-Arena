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
const currentWorkflow = readFileSync(new URL(".github/workflows/lobby-smoke.yml", root), "utf8");
// The workflow integration is proposed separately for a maintainer pull request.
// Before it lands, test the proposed configuration without changing the workflow.
// Afterwards, test the actual workflow.
const workflowIntegrated = currentWorkflow.includes("node tools/cancel-pr-run-on-mandatory-failure.mjs");
function proposedWorkflow(source) {
  const changes = JSON.parse(readFileSync(new URL("./cancel-pr-run-proposed-workflow.json", import.meta.url), "utf8"));
  let result = source;
  for (const change of changes) {
    assert.ok(change.old.length > 0 && result.includes(change.old), "proposed workflow context must exist");
    assert.equal(result.indexOf(change.old), result.lastIndexOf(change.old), "proposed workflow context must be unique");
    result = result.replace(change.old, () => change.new);
  }
  return result;
}
const workflow = workflowIntegrated ? currentWorkflow : proposedWorkflow(currentWorkflow);

test("current workflow either leaves the helper inactive or contains all proposed steps", () => {
  const count = currentWorkflow.split("node tools/cancel-pr-run-on-mandatory-failure.mjs").length - 1;
  assert.ok(count === 0 || count === 4, "cancellation steps must be integrated together");
});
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
    const pending = name === "enforce-rules" ? " && steps.rules.outputs.approval_pending != 'true'" : "";
    const condition = /^        if: (.*)$/m.exec(step)?.[1];
    assert.equal(condition, "failure() && github.event_name == 'pull_request' && github.event.action != 'edited'" + pending, name);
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

test("enforce-rules waiting only for human approval does not cancel the other checks", () => {
  const enforce = job("enforce-rules");
  assert.ok(enforce.includes("id: rules"));
  assert.ok(enforce.includes("approval_pending=true"));
  const condition = /^        if: (.*)$/m.exec(cancelStep("enforce-rules"))[1];
  const evaluate = (failed, pending) => {
    const expr = condition
      .replace("failure()", failed ? "true" : "false")
      .replaceAll("github.event_name", JSON.stringify("pull_request"))
      .replaceAll("github.event.action", JSON.stringify("synchronize"))
      .replaceAll("steps.rules.outputs.approval_pending", JSON.stringify(pending));
    return Function("return (" + expr + ")")();
  };
  assert.equal(evaluate(true, "true"), false);
  assert.equal(evaluate(true, ""), true);
  assert.equal(evaluate(false, ""), false);
  for (const name of ["security", "game-performance", "watchdog"]) {
    assert.ok(!cancelStep(name).includes("approval_pending"), name);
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
  assert.match(job("enforce-rules"), /^    if: >-\n      github\.event_name == 'pull_request' &&\n      \(github\.event_name != 'pull_request' \|\| github\.event\.pull_request\.draft == false\)\n    name: enforce-rules$/m);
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


function commentMock({ comments = [], listStatus = 200, postStatus = 201, cancelStatus = 202, fork = false, readStatus = 200 } = {}) {
  const runs = [
    scopedRun(77, "lobby-smoke", fork ? { pull_requests: [] } : {}),
    scopedRun(88, "multiplayer-browser", fork ? { pull_requests: [] } : {}),
  ];
  const base = scopedFetch(runs);
  const calls = [];
  const response = (body, status = 200) => new Response(status === 204 ? null : JSON.stringify(body), {
    status, headers: { "content-type": "application/json" },
  });
  const fetchImpl = async (url, options = {}) => {
    const u = new URL(url);
    const method = options.method || "GET";
    calls.push(method + " " + u.pathname + u.search);
    if (u.pathname === "/repos/o/r/issues/287/comments") {
      if (method === "GET") {
        if (listStatus !== 200) return response({ message: "denied" }, listStatus);
        const page = Number(u.searchParams.get("page") || 1);
        return response(comments.slice((page - 1) * 100, page * 100));
      }
      if (method === "POST") {
        if (postStatus !== 201) return response({ message: "denied" }, postStatus);
        assert.equal(options.headers["content-type"], "application/json");
        const id = Math.max(0, ...comments.map(c => c.id || 0)) + 1;
        const comment = { id, body: JSON.parse(options.body).body, user: { login: "github-actions[bot]" } };
        comments.push(comment);
        return response(comment, 201);
      }
    }
    if (method === "DELETE" && u.pathname.startsWith("/repos/o/r/issues/comments/")) {
      const id = Number(u.pathname.split("/").at(-1));
      const index = comments.findIndex(c => c.id === id);
      if (index >= 0) comments.splice(index, 1);
      return response(null, 204);
    }
    if (method === "GET" && u.pathname.endsWith("/jobs")) {
      return response({ jobs: [{ id: 555, name: "security", status: "completed", conclusion: "failure" }] }, readStatus);
    }
    if (method === "POST" && u.pathname.endsWith("/cancel") && cancelStatus !== 202) {
      return response({}, cancelStatus);
    }
    return base.fetchImpl(url, options);
  };
  return { calls, comments, fetchImpl, commentPosts: () => calls.filter(c => c === "POST /repos/o/r/issues/287/comments") };
}

async function captureLogs(fn) {
  const logs = [];
  const orig = console.log;
  console.log = m => logs.push(String(m));
  try { await fn(); } finally { console.log = orig; }
  return logs;
}

test("CI stopped comment names the failed check, links its log and tells the author how to fix it", () => {
  for (const check of MANDATORY_CHECKS) {
    const body = helper.stoppedComment({ ...scopedEnv, MANDATORY_CHECK: check }, { jobId: 555 });
    assert.equal(body.split("\n")[0], "<!-- ci-stopped:abc -->");
    assert.ok(body.includes("The mandatory check `" + check + "` failed"));
    assert.ok(body.includes("https://github.com/o/r/actions/runs/77/job/555"));
    assert.match(body, /remaining CI runs were cancelled to free runners/);
    assert.match(body, /Do not rerun a test failure/);
    assert.match(body, /Fix the problem and push a new commit \(no empty commits\)/);
    assert.match(body, /queue manager will start CI on the new head when a slot frees/);
  }
  const fallback = helper.stoppedComment({ ...scopedEnv, GITHUB_SERVER_URL: "https://github.example/" });
  assert.ok(fallback.includes("[workflow run log](https://github.example/o/r/actions/runs/77)"));
});

test("worker posts one comment after cancelling and deduplicates it for the same head", async () => {
  const mock = commentMock();
  await captureLogs(async () => {
    await runWorker(scopedEnv, { fetchImpl: mock.fetchImpl, sleep: async () => {} });
    assert.equal(mock.commentPosts().length, 1);
    assert.ok(mock.comments[0].body.includes("/actions/runs/77/job/555"));
    const postedAt = mock.calls.indexOf("POST /repos/o/r/issues/287/comments");
    const lastCancel = mock.calls.map(c => c.endsWith("/cancel")).lastIndexOf(true);
    assert.ok(lastCancel >= 0 && lastCancel < postedAt);

    const duplicate = await helper.postStoppedComment({ ...scopedEnv, MANDATORY_CHECK: "watchdog" }, { fetchImpl: mock.fetchImpl });
    assert.deepEqual(duplicate, { posted: false, reason: "duplicate" });
    assert.equal(mock.commentPosts().length, 1);

    const next = await helper.postStoppedComment({ ...scopedEnv, PR_HEAD_SHA: "def" }, { fetchImpl: mock.fetchImpl });
    assert.equal(next.posted, true);
    assert.equal(mock.comments.length, 2);
    assert.equal(mock.comments[1].body.split("\n")[0], "<!-- ci-stopped:def -->");
    assert.ok(mock.comments[1].body.includes("/actions/runs/77/job/555"), "looks up the job when no job id was passed");
  });
});

test("deduplication checks later comment pages and ignores markers from other users", async () => {
  const first = Array.from({ length: 100 }, (_, i) => ({ id: i + 1, body: "ordinary comment", user: { login: "someone" } }));
  const comments = [...first, { id: 101, body: "<!-- ci-stopped:abc -->\nEarlier notice", user: { login: "github-actions[bot]" } }];
  const mock = commentMock({ comments });
  await captureLogs(async () => {
    assert.equal((await helper.postStoppedComment(scopedEnv, { fetchImpl: mock.fetchImpl })).reason, "duplicate");
    assert.equal(mock.commentPosts().length, 0);
    assert.ok(mock.calls.includes("GET /repos/o/r/issues/287/comments?per_page=100&page=2"));

    const other = commentMock({ comments: [{ id: 1, body: "<!-- ci-stopped:abc -->\nCopied marker", user: { login: "someone" } }] });
    assert.equal((await helper.postStoppedComment(scopedEnv, { fetchImpl: other.fetchImpl })).posted, true);
  });
});

test("concurrent failures leave only the earliest CI stopped comment", async () => {
  const mock = commentMock();
  let initialReads = 0;
  let release;
  const barrier = new Promise(r => { release = r; });
  const fetchImpl = async (url, options = {}) => {
    if ((options.method || "GET") === "GET" && new URL(url).pathname === "/repos/o/r/issues/287/comments" && initialReads < 2) {
      initialReads++;
      if (initialReads === 2) release();
      await barrier;
      return new Response("[]", { status: 200 });
    }
    return mock.fetchImpl(url, options);
  };
  await captureLogs(async () => {
    await Promise.all([
      helper.postStoppedComment(scopedEnv, { fetchImpl, jobId: 555 }),
      helper.postStoppedComment({ ...scopedEnv, MANDATORY_CHECK: "watchdog" }, { fetchImpl, jobId: 556 }),
    ]);
  });
  assert.equal(mock.commentPosts().length, 2);
  assert.equal(mock.comments.length, 1);
  assert.equal(mock.comments[0].id, 1);
});

test("comment permission errors are logged and do not undo or prevent cancellation", async () => {
  for (const options of [{ postStatus: 403 }, { postStatus: 401 }, { listStatus: 403 }, { listStatus: 401 }]) {
    const mock = commentMock(options);
    const logs = await captureLogs(async () => {
      const result = await cancelPullRequestRuns(scopedEnv, { fetchImpl: mock.fetchImpl, jobId: 555 });
      assert.deepEqual(result, { cancelled: ["77", "88"], skipped: false });
    });
    const status = options.postStatus || options.listStatus;
    assert.ok(logs.some(l => l.includes("Skipped CI stopped comment") && l.includes("HTTP " + status)), logs.join("\n"));
    assert.equal(mock.comments.length, 0);
    assert.equal(mock.commentPosts().length, options.listStatus ? 0 : 1);
  }
});

test("unreadable existing comments or network errors skip posting without throwing", async () => {
  await captureLogs(async () => {
    const failed = commentMock({ listStatus: 500 });
    assert.deepEqual(await helper.postStoppedComment(scopedEnv, { fetchImpl: failed.fetchImpl }), { posted: false, reason: "error" });
    assert.equal(failed.commentPosts().length, 0);
    const network = await helper.postStoppedComment(scopedEnv, { fetchImpl: async () => { throw new Error("offline"); } });
    assert.deepEqual(network, { posted: false, reason: "error" });
  });
});

test("fork pull requests try to notify the author and skip gracefully when the token is read-only", async () => {
  const dir = mkdtempSync(join(tmpdir(), "cancel-pr-fork-"));
  try {
    const file = join(dir, "event.json");
    writeFileSync(file, JSON.stringify({
      action: "synchronize",
      pull_request: { number: 287, head: { sha: "abc", repo: { full_name: "contributor/r" } } },
    }));
    const env = { ...scopedEnv, GITHUB_EVENT_PATH: file };
    for (const options of [{ fork: true, postStatus: 403 }, { fork: true, readStatus: 403, postStatus: 403 }, { fork: true }]) {
      const mock = commentMock(options);
      const logs = await captureLogs(async () => {
        await runWorker(env, { fetchImpl: mock.fetchImpl, sleep: async () => {} });
      });
      assert.equal(mock.calls.some(c => c.endsWith("/cancel")), false, "fork cancellation remains unchanged");
      assert.equal(mock.commentPosts().length, 1);
      if (options.postStatus === 403) {
        assert.equal(mock.comments.length, 0);
        assert.ok(logs.some(l => l.includes("Skipped CI stopped comment") && l.includes("HTTP 403")), logs.join("\n"));
      } else {
        assert.equal(mock.comments.length, 1);
        assert.match(mock.comments[0].body, /could not cancel this fork pull request/);
        assert.doesNotMatch(mock.comments[0].body, /were cancelled/);
      }
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("no comment is posted outside cancellation events or when no run was cancelled", async () => {
  await captureLogs(async () => {
    for (const env of [
      { ...scopedEnv, GITHUB_EVENT_NAME: "push" },
      { ...scopedEnv, GITHUB_EVENT_NAME: "workflow_run" },
      { ...scopedEnv, PR_EVENT_ACTION: "edited" },
    ]) {
      const mock = commentMock();
      await runWorker(env, { fetchImpl: mock.fetchImpl });
      assert.deepEqual(mock.calls, []);
    }
    for (const cancelStatus of [403, 409, 500]) {
      const mock = commentMock({ cancelStatus });
      await cancelPullRequestRuns(scopedEnv, { fetchImpl: mock.fetchImpl });
      assert.equal(mock.commentPosts().length, 0);
    }
  });
});

test("comment write permission is limited to authorized CI, browser and owner label jobs", () => {
  const defaults = workflow.slice(workflow.indexOf("\npermissions:\n"), workflow.indexOf("\njobs:\n"));
  assert.match(defaults, /^  issues: read$/m);
  assert.match(defaults, /^  pull-requests: read$/m);
  const expected = /^    permissions:\n      contents: read\n      pull-requests: read\n      actions: write\n      # .+\n      issues: write$/m;
  for (const name of ["plan", ...MANDATORY_CHECKS]) assert.match(job(name), expected, name);
  // Since feedback #371 the separate Browser tests workflow calls Multiplayer
  // browser and preview. The caller must grant those workflows the permissions
  // they declare, and pull request CI must not call them.
  const browserWorkflow = readFileSync(new URL(".github/workflows/browser-tests.yml", root), "utf8");
  for (const [name, file] of [["multiplayer", "multiplayer-browser.yml"], ["preview", "isolated-preview.yml"]]) {
    assert.equal(workflow.includes("uses: ./.github/workflows/" + file), false, name);
    const callers = browserWorkflow.split(/^  (?=[A-Za-z][\w-]*:$)/m).filter(part => part.includes("    uses: ./.github/workflows/" + file + "\n"));
    assert.equal(callers.length, 1, name);
    assert.match(callers[0], /^    permissions:\n      contents: read\n      pull-requests: read\n      actions: write\n      issues: write$/m, name);
    const called = readFileSync(new URL(".github/workflows/" + file, root), "utf8");
    assert.match(called.split("\njobs:\n")[0], /^  issues: write$/m, file);
  }
  const ownerLabels = job("post-merge-owner-labels");
  assert.match(ownerLabels, /^    if: github\.event_name == 'push' && github\.ref == 'refs\/heads\/main'$/m);
  assert.match(ownerLabels, /^    permissions:\n      contents: read\n      pull-requests: write\n      issues: write$/m);
  assert.equal((workflow.match(/issues: write/g) || []).length, 6);
  assert.equal((workflow.match(/pull-requests: write/g) || []).length, 1);
});

test("the worker cancels nothing when the completed mandatory job did not conclude failure", async () => {
  for (const conclusion of ["cancelled", "success", "skipped", null]) {
    const mock = commentMock();
    const fetchImpl = async (url, options = {}) => {
      const u = new URL(url);
      if ((options.method || "GET") === "GET" && u.pathname.endsWith("/jobs")) {
        return new Response(JSON.stringify({ jobs: [{ id: 555, name: "security", status: "completed", conclusion }] }), { status: 200 });
      }
      return mock.fetchImpl(url, options);
    };
    await captureLogs(async () => {
      await runWorker(scopedEnv, { fetchImpl, sleep: async () => {} });
    });
    assert.equal(mock.calls.filter(c => c.includes("/cancel")).length, 0, String(conclusion));
    assert.equal(mock.commentPosts().length, 0, String(conclusion));
  }
});

test("the CI stopped comment is still posted when a gate-fail-fast watcher already cancelled the run", async () => {
  const mock = commentMock({ cancelStatus: 409 });
  const fetchImpl = async (url, options = {}) => {
    const u = new URL(url);
    if ((options.method || "GET") === "GET" && u.pathname === "/repos/o/r/actions/runs/77") {
      mock.calls.push("GET " + u.pathname);
      const reads = mock.calls.filter(c => c === "GET /repos/o/r/actions/runs/77").length;
      const run = scopedRun(77, "lobby-smoke", reads > 1 ? { status: "completed", conclusion: "cancelled" } : {});
      return new Response(JSON.stringify(run), { status: 200 });
    }
    return mock.fetchImpl(url, options);
  };
  await captureLogs(async () => {
    await runWorker(scopedEnv, { fetchImpl, sleep: async () => {} });
  });
  assert.equal(mock.commentPosts().length, 1);
  assert.ok(mock.comments[0].body.startsWith("<!-- ci-stopped:abc -->"));
});
