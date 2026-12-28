// Feedback #260: cancel the rest of a pull request run when a mandatory check fails.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import {
  MANDATORY_CHECKS,
  shouldCancel,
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
    assert.match(step, /^        if: failure\(\) && github\.event_name == 'pull_request'$/m, name);
    assert.match(step, /^        continue-on-error: true$/m, name);
    assert.match(step, new RegExp("^          MANDATORY_CHECK: " + name + "$", "m"), name);
    assert.match(step, /node tools\/cancel-pr-run-on-mandatory-failure\.mjs --schedule/, name);
    assert.match(step, /exit 0/, name);
    assert.match(step, new RegExp("Mandatory check " + name + " failed on this pull request; cancelling the remaining sibling jobs"), name);
    // The cancel step is the last step, so nothing runs after it in that job.
    const body = job(name);
    assert.ok(body.trimEnd().endsWith("exit 0"), name + " cancel step should be last");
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
      const result = await runCli([mode], { GITHUB_EVENT_NAME: "pull_request", GITHUB_API_URL: url, GITHUB_REPOSITORY: "o/r", GITHUB_RUN_ID: "77", PR_HEAD_SHA: "abc", MANDATORY_CHECK: "watchdog", RUNNER_TEMP: "/tmp" });
      assert.equal(result.status, 0, mode + " " + result.stderr);
    }
    const direct = await runCli(["--now"], { GITHUB_EVENT_NAME: "pull_request", GITHUB_API_URL: url, GITHUB_REPOSITORY: "o/r", GITHUB_RUN_ID: "77", PR_HEAD_SHA: "abc", MANDATORY_CHECK: "watchdog" });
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
    if (req.method === "GET" && req.url.includes("/actions/runs?")) {
      res.end(JSON.stringify({ workflow_runs: [
        { id: 77, name: "Lobby startup", status: "in_progress" },
        { id: 88, name: "Multiplayer browser", status: "in_progress" },
        { id: 99, name: "Isolated Game Arena preview", status: "queued" },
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
      await runWorker({ GITHUB_EVENT_NAME: "pull_request", GITHUB_API_URL: url, GITHUB_REPOSITORY: "o/r", GITHUB_RUN_ID: "77", PR_HEAD_SHA: "abc", MANDATORY_CHECK: "security" }, { sleep: async () => {}, intervalMs: 1 });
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
    await runWorker({ GITHUB_EVENT_NAME: "pull_request", GITHUB_API_URL: url, GITHUB_REPOSITORY: "o/r", GITHUB_RUN_ID: "77", MANDATORY_CHECK: "security" }, { sleep: async () => {} });
    assert.equal(calls.filter(c => c.startsWith("POST")).length, 0);
  });
  const result = await cancelPullRequestRuns({ GITHUB_EVENT_NAME: "push", GITHUB_REPOSITORY: "o/r", GITHUB_RUN_ID: "1" }, { fetchImpl: async () => { throw new Error("must not call"); } });
  assert.equal(result.skipped, true);
});
