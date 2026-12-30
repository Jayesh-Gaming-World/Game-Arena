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

async function api(env, method, path, fetchImpl, payload) {
  const token = env.GITHUB_TOKEN || env.GH_TOKEN || "";
  try {
    const res = await fetchImpl(apiBase(env) + path, {
      method,
      headers: {
        accept: "application/vnd.github+json",
        "x-github-api-version": "2022-11-28",
        ...(token ? { authorization: "Bearer " + token } : {}),
        ...(payload !== undefined ? { "content-type": "application/json" } : {}),
      },
      ...(payload !== undefined ? { body: JSON.stringify(payload) } : {}),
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
    if (job && job.status === "completed") return { completed: true, conclusion: job.conclusion, ...(positiveNumber(job.id) ? { jobId: positiveNumber(job.id) } : {}) };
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

function stoppedMarker(env) {
  return "<!-- ci-stopped:" + env.PR_HEAD_SHA + " -->";
}

function jobLogUrl(env, jobId) {
  const server = (env.GITHUB_SERVER_URL || "https://github.com").replace(/\/+$/, "");
  const run = server + "/" + env.GITHUB_REPOSITORY + "/actions/runs/" + env.GITHUB_RUN_ID;
  return positiveNumber(jobId) ? run + "/job/" + positiveNumber(jobId) : run;
}

export function stoppedComment(env, { jobId, cancelled = true, partial = false } = {}) {
  const check = env.MANDATORY_CHECK || "a mandatory check";
  const link = positiveNumber(jobId) ? "failed job log" : "workflow run log";
  let action = "This pull request's remaining CI runs were cancelled to free runners.";
  if (partial) {
    action += " Some CI runs could not be cancelled; check the pull request's checks for any that are still running.";
  }
  if (!cancelled) {
    action = "CI could not cancel this fork pull request's remaining CI runs.";
  }
  return [
    stoppedMarker(env),
    "The mandatory check `" + check + "` failed on commit `" + env.PR_HEAD_SHA + "`. See the [" + link + "](" + jobLogUrl(env, jobId) + ").",
    "",
    action,
    "",
    "Do not rerun a test failure. Fix the problem and push a new commit (no empty commits). The queue manager will start CI on the new head when a slot frees.",
  ].join("\n");
}

function forkEvent(env) {
  if (!env.GITHUB_EVENT_PATH) return false;
  try {
    const payload = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, "utf8"));
    const pr = payload && payload.pull_request;
    if (!pr || !pr.head) return false;
    const headRepo = pr.head.repo && pr.head.repo.full_name;
    const base = env.GITHUB_REPOSITORY || "";
    const isFork = !headRepo || String(headRepo).toLowerCase() !== String(base).toLowerCase();
    return isFork &&
      String(pr.number ?? payload.number ?? "") === pullRequestNumber(env) &&
      Boolean(env.PR_HEAD_SHA) && pr.head.sha === env.PR_HEAD_SHA;
  } catch {
    return false;
  }
}

function logCommentError(env, res) {
  const pr = pullRequestNumber(env);
  if (res.status === 401 || res.status === 403) {
    log("Skipped CI stopped comment on pull request #" + pr + ": HTTP " + res.status + "; GITHUB_TOKEN cannot post comments (fork pull requests usually get a read-only token).");
  } else if (res.status === 0) {
    log("Skipped CI stopped comment on pull request #" + pr + ": request failed: " + (res.error || "network error") + ".");
  } else {
    log("Skipped CI stopped comment on pull request #" + pr + ": HTTP " + res.status + ".");
  }
}

function hasStoppedMarker(comment, marker) {
  if (!comment || typeof comment.body !== "string") return false;
  if (comment.body.split(/\r?\n/, 1)[0] !== marker) return false;
  // Only the workflow bot's own notice suppresses a notification.
  return !comment.user || comment.user.login === "github-actions[bot]";
}

async function listStoppedComments(env, fetchImpl) {
  const repo = env.GITHUB_REPOSITORY;
  const pr = pullRequestNumber(env);
  const marker = stoppedMarker(env);
  const matches = [];
  for (let page = 1; ; page++) {
    const res = await api(env, "GET", "/repos/" + repo + "/issues/" + pr + "/comments?per_page=100&page=" + page, fetchImpl);
    if (!res.ok) return { ok: false, res };
    if (!Array.isArray(res.body)) return { ok: false, res: { status: res.status } };
    matches.push(...res.body.filter(c => hasStoppedMarker(c, marker)));
    if (res.body.length < 100) return { ok: true, matches };
  }
}

/** Post one issue comment per pull request head. Comment errors never change CI results. */
export async function postStoppedComment(env, opts = {}) {
  const { fetchImpl = fetch } = opts;
  if (!shouldCancel(env) || !env.GITHUB_REPOSITORY || !positiveNumber(env.GITHUB_RUN_ID) ||
      !pullRequestNumber(env) || !env.PR_HEAD_SHA) {
    return { posted: false, reason: "skipped" };
  }
  const repo = env.GITHUB_REPOSITORY;
  const pr = pullRequestNumber(env);
  try {
    const existing = await listStoppedComments(env, fetchImpl);
    if (!existing.ok) {
      logCommentError(env, existing.res);
      return { posted: false, reason: "error" };
    }
    if (existing.matches.length) {
      log("CI stopped comment already exists on pull request #" + pr + " for " + env.PR_HEAD_SHA + "; not posting another.");
      return { posted: false, reason: "duplicate" };
    }

    let jobId = positiveNumber(opts.jobId);
    if (!jobId) {
      const jobs = await api(env, "GET", "/repos/" + repo + "/actions/runs/" + env.GITHUB_RUN_ID + "/jobs?per_page=100&filter=latest", fetchImpl);
      if (jobs.ok && jobs.body && Array.isArray(jobs.body.jobs)) {
        const job = jobs.body.jobs.find(j => j && j.name === env.MANDATORY_CHECK);
        if (job) jobId = positiveNumber(job.id);
      }
    }

    const body = stoppedComment(env, { ...opts, jobId });
    const created = await api(env, "POST", "/repos/" + repo + "/issues/" + pr + "/comments", fetchImpl, { body });
    if (!created.ok) {
      logCommentError(env, created);
      return { posted: false, reason: "error" };
    }

    // Mandatory checks can fail on separate runners at the same time. Keep the
    // earliest workflow comment and remove only this worker's later duplicate.
    const createdId = positiveNumber(created.body && created.body.id);
    if (createdId) {
      const after = await listStoppedComments(env, fetchImpl);
      if (after.ok) {
        const earlier = after.matches.some(c => positiveNumber(c.id) && Number(c.id) < Number(createdId));
        if (earlier) {
          const removed = await api(env, "DELETE", "/repos/" + repo + "/issues/comments/" + createdId, fetchImpl);
          if (removed.ok) {
            log("Removed duplicate CI stopped comment on pull request #" + pr + ".");
            return { posted: false, reason: "duplicate" };
          }
          log("Could not remove duplicate CI stopped comment on pull request #" + pr + " (HTTP " + removed.status + ").");
        }
      } else {
        log("Could not recheck CI stopped comments on pull request #" + pr + " (HTTP " + after.res.status + ").");
      }
    }
    log("Posted CI stopped comment on pull request #" + pr + ".");
    return { posted: true, body };
  } catch (err) {
    log("Skipped CI stopped comment on pull request #" + pr + ": " + String(err && err.message || err));
    return { posted: false, reason: "error" };
  }
}

// Fork runs have no associated pull requests in the Actions API. Keep the
// cancellation rules unchanged, but try to tell the author why CI failed.
async function notifyFork(env, opts) {
  if (!shouldCancel(env) || !forkEvent(env)) return;
  await postStoppedComment(env, { ...opts, cancelled: false });
}

/** Cancel the current run and sibling runs for the same pull request. Never throws; always reports. */
export async function cancelPullRequestRuns(env, opts = {}) {
  const { fetchImpl = fetch } = opts;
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
    await notifyFork(env, opts);
    return { cancelled: [], skipped: true };
  }
  if (!current.body || String(current.body.id) !== runId ||
      workflowPath(current.body) !== LOBBY_WORKFLOW ||
      !belongsToThisPullRequest(current.body, env, prNumber)) {
    log("Run " + runId + " is not a Lobby startup run for pull request #" + prNumber + " at this head; nothing is cancelled.");
    if (current.body && String(current.body.id) === runId &&
        workflowPath(current.body) === LOBBY_WORKFLOW &&
        current.body.event === "pull_request" &&
        current.body.head_sha === env.PR_HEAD_SHA &&
        (!Array.isArray(current.body.pull_requests) || current.body.pull_requests.length === 0)) {
      await notifyFork(env, opts);
    }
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
  let partial = false;
  let currentRunAlreadyCancelled = false;
  for (const [id, name] of targets) {
    const res = await api(env, "POST", "/repos/" + repo + "/actions/runs/" + id + "/cancel", fetchImpl);
    if (res.ok) {
      cancelled.push(id);
      log("Requested cancellation of run " + id + " (" + name + ").");
    } else if (res.status === 409) {
      // The gate-fail-fast watcher for the same failed check may have cancelled
      // this Lobby startup run first. Still notify the author in that case.
      if (id === runId) {
        const after = await api(env, "GET", "/repos/" + repo + "/actions/runs/" + id, fetchImpl);
        if (after.ok && after.body && after.body.conclusion === "cancelled") currentRunAlreadyCancelled = true;
      }
      log("Run " + id + " (" + name + ") had already finished; nothing to cancel.");
    } else {
      partial = true;
      log("Could not cancel run " + id + " (" + name + "): " + describeFailure(res));
    }
  }
  if (cancelled.length) {
    await postStoppedComment(env, { ...opts, cancelled: true, partial });
  } else if (currentRunAlreadyCancelled) {
    log("This Lobby startup run was already cancelled after the mandatory check failed; posting the CI stopped comment.");
    await postStoppedComment(env, { ...opts, cancelled: true, partial });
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
    await notifyFork(env, opts);
    return;
  }
  log("Mandatory check " + env.MANDATORY_CHECK + " completed with conclusion " + wait.conclusion + ".");
  if (wait.conclusion !== "failure") {
    log("Not cancelling: " + (env.MANDATORY_CHECK || "the mandatory check") + " concluded " + wait.conclusion + ", not failure.");
    return;
  }
  await cancelPullRequestRuns(env, wait.jobId ? { ...opts, jobId: wait.jobId } : opts);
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
