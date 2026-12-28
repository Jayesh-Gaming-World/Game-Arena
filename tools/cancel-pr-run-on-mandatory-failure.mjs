#!/usr/bin/env node
// Fail-fast cancellation for pull request CI (feedback #260).
//
// When one of the four mandatory checks (enforce-rules, security,
// game-performance, watchdog) fails on a pull request, the remaining sibling
// jobs of that pull request are cancelled so runners are freed and the failure
// can be fixed right away.
//
//   node tools/cancel-pr-run-on-mandatory-failure.mjs --schedule   (workflow step)
//   node tools/cancel-pr-run-on-mandatory-failure.mjs --worker     (detached)
//
// The workflow step only schedules a detached worker and exits, so the failing
// job finishes and keeps its "failure" conclusion. The worker waits until that
// job has completed, then cancels the Lobby startup run and the sibling
// two-players / preview runs for the same pull request head.
//
// It never cancels anything unless GITHUB_EVENT_NAME is "pull_request", so
// pushes to main are never cancelled. It also never cancels on a pull_request
// "edited" event (title or body change), which only re-runs enforce-rules. It always exits 0: a read-only
// GITHUB_TOKEN on a fork pull request (HTTP 403) or any other API error is
// logged and never changes the job result.

import { spawn } from "node:child_process";
import { appendFileSync, openSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

export const MANDATORY_CHECKS = ["enforce-rules", "security", "game-performance", "watchdog"];
const ACTIVE = new Set(["queued", "in_progress", "waiting", "pending", "requested"]);
// Allowlist by workflow file. Every other workflow, including Priority lane,
// is left alone.
const LOBBY_WORKFLOW = ".github/workflows/lobby-smoke.yml";
const SIBLING_WORKFLOWS = new Map([
  [".github/workflows/multiplayer-browser.yml", "Multiplayer browser"],
  [".github/workflows/isolated-preview.yml", "Isolated Game Arena preview"],
]);

// The pull_request action (opened, synchronize, reopened, edited). The workflow
// passes PR_EVENT_ACTION; fall back to the event payload GitHub writes.
export function eventAction(env) {
  if (env.PR_EVENT_ACTION) return env.PR_EVENT_ACTION;
  if (env.GITHUB_EVENT_PATH) {
    try {
      const payload = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, "utf8"));
      return (payload && payload.action) || "";
    } catch {
      return "";
    }
  }
  return "";
}

// Title/body edits (pull_request "edited") re-run only enforce-rules. If that
// fails, cancelling would stop an earlier opened/synchronize/reopened Lobby
// startup run and its sibling two-players and preview runs for the same head,
// and fixing the title or body would not rerun them. So "edited" never cancels.
export function shouldCancel(env) {
  if (env.GITHUB_EVENT_NAME !== "pull_request") return false;
  return eventAction(env) !== "edited";
}

function skipReason(env) {
  if (env.GITHUB_EVENT_NAME !== "pull_request") {
    return "Event is " + (env.GITHUB_EVENT_NAME || "unknown") + ", not pull_request; nothing is cancelled (pushes to main are never cancelled).";
  }
  return "Pull request event is edited (title or body change); nothing is cancelled, so an earlier run for the same head and its sibling two-players and preview runs keep going.";
}

function positiveNumber(value) {
  const text = String(value ?? "");
  return /^[1-9]\d*$/.test(text) ? text : "";
}

// The pull request that started this run. The workflow passes PR_NUMBER;
// fall back to the event payload or the pull request ref GitHub provides.
export function pullRequestNumber(env) {
  if (env.PR_NUMBER) return positiveNumber(env.PR_NUMBER);
  if (env.GITHUB_EVENT_PATH) {
    try {
      const payload = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, "utf8"));
      const number = positiveNumber(payload && (payload.pull_request?.number ?? payload.number));
      if (number) return number;
    } catch {
      // Fall through to the ref.
    }
  }
  const ref = /^refs\/pull\/([1-9]\d*)\/(?:merge|head)$/.exec(env.GITHUB_REF || "");
  return ref ? ref[1] : "";
}

function workflowPath(run) {
  return typeof run.path === "string" ? run.path.split("@")[0] : "";
}

// GitHub does not list pull requests for fork runs. Without an explicit
// association, leave the run alone rather than matching only the head SHA.
function belongsToThisPullRequest(run, env, prNumber) {
  return Boolean(run) &&
    run.event === "pull_request" &&
    Boolean(env.PR_HEAD_SHA) &&
    run.head_sha === env.PR_HEAD_SHA &&
    Array.isArray(run.pull_requests) &&
    run.pull_requests.some(pr => pr && String(pr.number) === prNumber);
}

function log(message) {
  console.log("[cancel-pr-run] " + message);
}

function apiBase(env) {
  return (env.GITHUB_API_URL || "https://api.github.com").replace(/\/+$/, "");
}

async function api(env, method, path, fetchImpl) {
  const token = env.GITHUB_TOKEN || env.GH_TOKEN || "";
  try {
    const res = await fetchImpl(apiBase(env) + path, {
      method,
      headers: {
        accept: "application/vnd.github+json",
        "x-github-api-version": "2022-11-28",
        ...(token ? { authorization: "Bearer " + token } : {}),
      },
    });
    let body = null;
    try { body = await res.json(); } catch { body = null; }
    return { status: res.status, ok: res.status >= 200 && res.status < 300, body };
  } catch (err) {
    return { status: 0, ok: false, body: null, error: String(err && err.message || err) };
  }
}

function describeFailure(res) {
  if (res.status === 403 || res.status === 401) {
    return "HTTP " + res.status + ": GITHUB_TOKEN cannot cancel runs (fork pull requests get a read-only token). Leaving the remaining jobs to finish on their own.";
  }
  if (res.status === 0) return "request failed: " + (res.error || "network error");
  return "HTTP " + res.status;
}

/** Wait until the failed mandatory job has completed, so cancelling cannot turn its failure into "cancelled". */
export async function waitForJobCompletion(env, { fetchImpl = fetch, sleep = ms => new Promise(r => setTimeout(r, ms)), timeoutMs = 180000, intervalMs = 3000 } = {}) {
  const repo = env.GITHUB_REPOSITORY;
  const runId = env.GITHUB_RUN_ID;
  const check = env.MANDATORY_CHECK;
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const res = await api(env, "GET", "/repos/" + repo + "/actions/runs/" + runId + "/jobs?per_page=100&filter=latest", fetchImpl);
    if (!res.ok) return { completed: false, reason: describeFailure(res) };
    const jobs = (res.body && res.body.jobs) || [];
    const job = jobs.find(j => j.name === check);
    if (job && job.status === "completed") return { completed: true, conclusion: job.conclusion };
    await sleep(intervalMs);
  }
  return { completed: false, reason: "timed out waiting for " + check + " to complete" };
}

async function listActivePullRequestRuns(env, fetchImpl) {
  const repo = env.GITHUB_REPOSITORY;
  const head = env.PR_HEAD_SHA;
  const runs = [];
  for (let page = 1; page <= 5; page++) {
    const res = await api(env, "GET", "/repos/" + repo + "/actions/runs?event=pull_request&head_sha=" + encodeURIComponent(head) + "&per_page=100&page=" + page, fetchImpl);
    if (!res.ok) return { ok: false, res };
    const batch = (res.body && res.body.workflow_runs) || [];
    runs.push(...batch);
    if (batch.length < 100) break;
  }
  return { ok: true, runs: runs.filter(r => ACTIVE.has(r.status)) };
}

/** Cancel the current run and sibling runs for the same pull request. Never throws; always reports. */
export async function cancelPullRequestRuns(env, { fetchImpl = fetch } = {}) {
  const check = env.MANDATORY_CHECK || "a mandatory check";
  if (!shouldCancel(env)) {
    log(skipReason(env));
    return { cancelled: [], skipped: true };
  }
  const repo = env.GITHUB_REPOSITORY;
  const runId = positiveNumber(env.GITHUB_RUN_ID);
  const prNumber = pullRequestNumber(env);
  log("Mandatory check " + check + " failed on this pull request; cancelling the remaining sibling jobs in the pull request run so the failure can be fixed immediately.");

  if (!runId || !prNumber || !env.PR_HEAD_SHA) {
    log("Could not identify this run and its pull request; nothing is cancelled.");
    return { cancelled: [], skipped: true };
  }

  const current = await api(env, "GET", "/repos/" + repo + "/actions/runs/" + runId, fetchImpl);
  if (!current.ok) {
    log("Could not verify this workflow run (" + describeFailure(current) + "); nothing is cancelled.");
    return { cancelled: [], skipped: true };
  }
  if (!current.body || String(current.body.id) !== runId ||
      workflowPath(current.body) !== LOBBY_WORKFLOW ||
      !belongsToThisPullRequest(current.body, env, prNumber)) {
    log("Run " + runId + " is not a Lobby startup run for pull request #" + prNumber + " at this head; nothing is cancelled.");
    return { cancelled: [], skipped: true };
  }

  const targets = new Map();
  targets.set(runId, "Lobby startup");
  const listed = await listActivePullRequestRuns(env, fetchImpl);
  if (listed.ok) {
    for (const r of listed.runs) {
      if (!r || !belongsToThisPullRequest(r, env, prNumber)) continue;
      const name = SIBLING_WORKFLOWS.get(workflowPath(r));
      const id = positiveNumber(r.id);
      if (name && id) targets.set(id, name);
    }
  } else {
    log("Could not list sibling pull request runs (" + describeFailure(listed.res) + "); cancelling only this workflow run.");
  }

  const cancelled = [];
  for (const [id, name] of targets) {
    const res = await api(env, "POST", "/repos/" + repo + "/actions/runs/" + id + "/cancel", fetchImpl);
    if (res.ok) {
      cancelled.push(id);
      log("Requested cancellation of run " + id + " (" + name + ").");
    } else if (res.status === 409) {
      log("Run " + id + " (" + name + ") had already finished; nothing to cancel.");
    } else {
      log("Could not cancel run " + id + " (" + name + "): " + describeFailure(res));
    }
  }
  return { cancelled, skipped: false };
}

export async function runWorker(env, opts = {}) {
  if (!shouldCancel(env)) {
    log(skipReason(env));
    return;
  }
  const wait = await waitForJobCompletion(env, opts);
  if (!wait.completed) {
    log("Not cancelling: " + wait.reason + ". The failed " + (env.MANDATORY_CHECK || "mandatory") + " job keeps its own result.");
    return;
  }
  log("Mandatory check " + env.MANDATORY_CHECK + " completed with conclusion " + wait.conclusion + ".");
  await cancelPullRequestRuns(env, opts);
}

export function scheduleWorker(env, { spawnImpl = spawn, logPath } = {}) {
  const check = env.MANDATORY_CHECK || "a mandatory check";
  if (!shouldCancel(env)) {
    log(skipReason(env));
    return false;
  }
  log("Mandatory check " + check + " failed on this pull request. Scheduling cancellation of the remaining sibling jobs in the pull request run once this job has recorded its failure, so the failure can be fixed immediately.");
  const file = logPath || join(env.RUNNER_TEMP || "/tmp", "cancel-pr-run-" + (env.GITHUB_RUN_ID || "local") + ".log");
  let out = "ignore";
  try { out = openSync(file, "a"); } catch { out = "ignore"; }
  const childEnv = { ...env };
  // Without the runner tracking id the detached worker survives the job cleanup.
  delete childEnv.RUNNER_TRACKING_ID;
  const child = spawnImpl(process.execPath, [new URL(import.meta.url).pathname, "--worker"], {
    detached: true,
    stdio: ["ignore", out, out],
    env: childEnv,
  });
  child.unref();
  if (typeof out === "number") {
    try { appendFileSync(file, ""); } catch {}
  }
  return true;
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  const mode = process.argv[2] || "--schedule";
  try {
    if (mode === "--worker") await runWorker(process.env);
    else if (mode === "--now") await cancelPullRequestRuns(process.env);
    else scheduleWorker(process.env);
  } catch (err) {
    log("Cancellation helper error (ignored so the job result is unchanged): " + (err && err.message || err));
  }
  process.exit(0);
}
