#!/usr/bin/env node
// Priority lanes for GitHub Actions CI (feedback #272).
//
// GitHub-hosted runners have no native priority queue, so Game Arena builds
// three lanes from workflow concurrency groups, matrix max-parallel caps and a
// trusted coordinator workflow (.github/workflows/priority-lane-coordinate.yml):
//
//   Tier 1  priority:critical draft  -> own per-PR group, Lobby max-parallel 20,
//           preempts healthy in-flight tier 2 drafts and tier 3 drafts.
//   Tier 2  priority:high draft, every ready-for-review PR, main pushes and
//           manual runs -> own per-PR group, Lobby max-parallel 10. Never preempted
//           unless it is a draft carrying priority:high.
//   Tier 3  standard draft (no priority label) -> 2 shared draft slots with
//           queue: max, Lobby max-parallel 4. Yields while tier 1 is active.
//
// Subcommands use GITHUB_TOKEN for reads/cancellation only. A separate App token is required to restart PRs:
//   node tools/ci-priority-lane.mjs check-labels   enforce-rules: priority labels must be applied by jayeshVenkat
//   node tools/ci-priority-lane.mjs gate           legacy PR-side hook (cancellation belongs to trusted coordinator)
//   node tools/ci-priority-lane.mjs coordinate     trusted workflow_run: verify signal, promote, preempt or resume
//   node tools/ci-priority-lane.mjs preempt        a tier 1 pull request started: preempt lower-tier drafts
//   node tools/ci-priority-lane.mjs resume         a run completed: restart preempted drafts once no tier 1 run is active
//
// Every subcommand exits 0 unless check-labels finds a violation (exit 1) or
// bad input (exit 2). Promotion, preemption and resume never call the rerun
// API: failed jobs are never rerun.

import { appendFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

export const CRITICAL_LABEL = "priority:critical";
export const HIGH_LABEL = "priority:high";
export const PRIORITY_LABELS = [CRITICAL_LABEL, HIGH_LABEL];
export const MAINTAINER = "jayeshvenkat";
export const CI_WORKFLOWS = ["lobby-smoke.yml", "multiplayer-browser.yml", "isolated-preview.yml"];
export const ACTIVE_STATUSES = ["queued", "in_progress", "pending", "waiting", "requested"];
// Preempted runs carry this marker in their display title so resume can find
// exactly the runs that yielded, and never a run somebody cancelled by hand.
export const YIELD_MARKER = "[yielded-to-priority:critical]";
export const RESUME_MARKER = "[priority-lane-resume]";

const RESTART_BLOCKED = "restart unavailable: a trusted GitHub App credential is required; no draft was closed or cancelled";
const FAILED_JOB = new Set(["failure", "timed_out", "startup_failure", "action_required", "stale", "neutral"]);
const labelNames = (pr) => (pr?.labels ?? []).map((l) => (typeof l === "string" ? l : l?.name)).filter(Boolean);

/** Lane of a pull request from its draft flag and labels. */
export function laneForPullRequest(pr) {
  if (!pr) return "fast";
  const labels = labelNames(pr);
  if (pr.draft === true && labels.includes(CRITICAL_LABEL)) return "critical";
  if (pr.draft !== true) return "fast";
  if (labels.includes(HIGH_LABEL)) return "high";
  return "draft";
}

/** Lane of a workflow run. Push and manual runs are treated like the fast lane. */
export function laneForRun(run, pr) {
  if (!run || run.event !== "pull_request") return "fast";
  return laneForPullRequest(pr);
}

/** True when a labeled event must not start CI work (any label except the two priority labels). */
export function isUnrelatedLabelEvent(eventName, action, labelName) {
  return eventName === "pull_request" && action === "labeled" && !PRIORITY_LABELS.includes(String(labelName ?? ""));
}

/**
 * Last actor who applied each priority label, from issue events (any order,
 * any number of pages). Returns { "priority:critical": login|null, ... }.
 */
export function lastLabelAppliers(events, labels = PRIORITY_LABELS) {
  const result = Object.fromEntries(labels.map((l) => [l, null]));
  const sorted = [...(events ?? [])]
    .map((e, i) => ({ e, i }))
    .sort((a, b) => {
      const ta = Date.parse(a.e?.created_at ?? "") || 0;
      const tb = Date.parse(b.e?.created_at ?? "") || 0;
      if (ta !== tb) return ta - tb;
      const ia = Number(a.e?.id ?? a.i);
      const ib = Number(b.e?.id ?? b.i);
      return ia - ib;
    })
    .map((x) => x.e);
  for (const e of sorted) {
    if (e?.event !== "labeled") continue;
    const name = e?.label?.name;
    if (labels.includes(name)) result[name] = e?.actor?.login ?? null;
  }
  return result;
}

/**
 * Maintainer-only rule: every priority label currently on the PR must have
 * been applied last by jayeshVenkat.
 */
export function evaluatePriorityLabels({ labels, events, maintainer = MAINTAINER }) {
  const present = (labels ?? []).map((l) => (typeof l === "string" ? l : l?.name)).filter((n) => PRIORITY_LABELS.includes(n));
  const appliers = lastLabelAppliers(events);
  const errors = [];
  const checked = [];
  for (const label of PRIORITY_LABELS) {
    if (!present.includes(label)) continue;
    const actor = appliers[label];
    checked.push({ label, actor });
    if (!actor) {
      errors.push(
        `The ${label} label is on this pull request, but no labeled event shows who applied it. ` +
          `Only ${maintainer} may apply ${PRIORITY_LABELS.join(" or ")}. Remove the label, or ask ${maintainer} to apply it.`,
      );
    } else if (actor.toLowerCase() !== maintainer.toLowerCase()) {
      errors.push(
        `The ${label} label was applied by ${actor}, but only ${maintainer} may apply ${PRIORITY_LABELS.join(" or ")}. ` +
          `Remove the ${label} label; ${maintainer} can add it if this pull request should use the priority lane.`,
      );
    }
  }
  return { ok: errors.length === 0, errors, checked };
}

/** Runs that belong to a pull request: same head repository, branch and head SHA. */
export function runBelongsToPullRequest(run, pr) {
  if (!run || !pr || run.event !== "pull_request") return false;
  const headRepo = pr.head?.repo?.full_name;
  const runRepo = run.head_repository?.full_name;
  if (headRepo && runRepo && headRepo !== runRepo) return false;
  if (run.head_branch && pr.head?.ref && run.head_branch !== pr.head.ref) return false;
  const ids = (run.pull_requests ?? []).map((p) => p.number);
  if (ids.length && !ids.includes(pr.number)) return false;
  return run.head_sha === pr.head?.sha;
}

export function isActive(run) {
  return ACTIVE_STATUSES.includes(run?.status);
}

export function yieldComment(runId, sha) {
  return `${YIELD_MARKER} run=${runId} sha=${sha} ${RESUME_MARKER}`;
}

/** Run ids recorded as yielded in pull request comments. */
export function yieldedRunIds(comments, sha) {
  const ids = new Set();
  const re = /\[yielded-to-priority:critical\] run=(\d+) sha=([0-9a-f]+)/g;
  for (const c of comments ?? []) {
    for (const m of String(c?.body ?? "").matchAll(re)) {
      if (!sha || m[2] === sha) ids.add(Number(m[1]));
    }
  }
  return ids;
}

async function markYielded(client, prNumber, runId, sha) {
  const res = await client.request("POST", `/issues/${prNumber}/comments`, { body: yieldComment(runId, sha ?? "") + "\nThis draft CI run yielded so a `priority:critical` pull request can use the runners. It resumes automatically after that run finishes, unless a job had failed." });
  if (!res.ok) client.log(`Could not record yielded run ${runId} on PR #${prNumber}: HTTP ${res.status}`);
  return res.ok;
}

/** A completed run is healthy when no job failed (cancelled or successful jobs only). */
export function isHealthyCancelledRun(run, jobs) {
  if (!run || run.status !== "completed" || run.conclusion !== "cancelled") return false;
  return Array.isArray(jobs) && !jobs.some((j) => FAILED_JOB.has(j?.conclusion));
}

// ---------------------------------------------------------------------------
// GitHub API client
// ---------------------------------------------------------------------------

export function createClient({ token, repo, api = "https://api.github.com", fetchImpl = fetch, log = console.log } = {}) {
  const headers = {
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  };
  async function request(method, path, body) {
    const url = path.startsWith("http") ? path : `${api}/repos/${repo}${path}`;
    const res = await fetchImpl(url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    let data = null;
    const text = await res.text();
    try { data = text ? JSON.parse(text) : null; } catch { data = text; }
    return { ok: res.ok, status: res.status, data };
  }
  async function paginate(path) {
    const out = [];
    for (let page = 1; page < 50; page++) {
      const sep = path.includes("?") ? "&" : "?";
      const res = await request("GET", `${path}${sep}per_page=100&page=${page}`);
      if (!res.ok) throw Object.assign(new Error(`GET ${path} failed: HTTP ${res.status}`), { status: res.status });
      const items = Array.isArray(res.data) ? res.data : [];
      out.push(...items);
      if (items.length < 100) break;
    }
    return out;
  }
  return { request, paginate, log, repo };
}

async function listOpenPulls(client) {
  return client.paginate("/pulls?state=open");
}

async function listActiveRuns(client) {
  const runs = [];
  for (const status of ["queued", "in_progress", "pending", "waiting", "requested"]) {
    const res = await client.request("GET", `/actions/runs?status=${status}&per_page=100`);
    if (res.ok) runs.push(...(res.data?.workflow_runs ?? []));
  }
  const seen = new Set();
  return runs.filter((r) => (seen.has(r.id) ? false : (seen.add(r.id), true)));
}

function workflowFile(run) {
  return String(run?.path ?? "").split("/").pop();
}

function isCiRun(run) {
  return CI_WORKFLOWS.includes(workflowFile(run));
}

/** Map every open PR to its lane, and return the PRs in the critical lane. */
function indexPulls(pulls) {
  return pulls.map((pr) => ({ pr, lane: laneForPullRequest(pr) }));
}

function pullForRun(run, pulls) {
  return pulls.find((pr) => runBelongsToPullRequest(run, pr)) ?? null;
}

async function activeCriticalRuns(client, pulls, { excludePr } = {}) {
  const critical = pulls.filter((pr) => laneForPullRequest(pr) === "critical" && pr.number !== excludePr);
  if (!critical.length) return [];
  const runs = (await listActiveRuns(client)).filter(isCiRun);
  return runs.filter((run) => critical.some((pr) => runBelongsToPullRequest(run, pr)));
}

async function cancelRun(client, run, reason) {
  const res = await client.request("POST", `/actions/runs/${run.id}/cancel`);
  if (res.ok || res.status === 202) {
    client.log(`Cancelled run ${run.id} (${run.name}, ${run.status}): ${reason}`);
    return true;
  }
  client.log(`Could not cancel run ${run.id}: HTTP ${res.status}${res.status === 403 ? " (read-only token, for example a fork pull request)" : ""}`);
  return false;
}

async function runJobs(client, run) {
  const res = await client.request("GET", `/actions/runs/${run.id}/jobs?per_page=100&filter=all`);
  return res.ok && Array.isArray(res.data?.jobs) && res.data.total_count === res.data.jobs.length ? res.data.jobs : null;
}

function summary(line) {
  if (process.env.GITHUB_STEP_SUMMARY) {
    try { appendFileSync(process.env.GITHUB_STEP_SUMMARY, line + "\n"); } catch { /* best effort */ }
  }
}

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

export async function checkLabels(client, prNumber) {
  const pr = await client.request("GET", `/pulls/${prNumber}`);
  if (!pr.ok) throw new Error(`Could not read pull request #${prNumber}: HTTP ${pr.status}`);
  const labels = labelNames(pr.data);
  if (!labels.some((l) => PRIORITY_LABELS.includes(l))) {
    return { ok: true, errors: [], checked: [], skipped: true };
  }
  const events = await client.paginate(`/issues/${prNumber}/events`);
  return evaluatePriorityLabels({ labels, events });
}

/** Compatibility hook: PR-controlled jobs may not cancel CI. */
export async function gate() {
  return { yielded: false, reason: "the trusted priority coordinator owns cancellation" };
}

/** Lower-tier draft runs that tier 1 may preempt. */
export function preemptableRuns(runs, pulls, { criticalPrNumbers = [] } = {}) {
  const out = [];
  for (const run of runs) {
    if (!isCiRun(run) || !isActive(run) || run.event !== "pull_request") continue;
    const pr = pullForRun(run, pulls);
    if (!pr) continue;
    if (criticalPrNumbers.includes(pr.number)) continue;
    if (pr.draft !== true) continue; // ready-for-review PRs are never preempted
    const lane = laneForPullRequest(pr);
    if (lane === "critical") continue; // other priority:critical PRs are never preempted
    out.push({ run, pr, lane });
  }
  return out;
}

export async function preempt(client, { criticalPr }) {
  const pulls = await listOpenPulls(client);
  const runs = await listActiveRuns(client);
  const targets = preemptableRuns(runs, pulls, { criticalPrNumbers: [Number(criticalPr)] });
  const cancelled = [];
  for (const { run, pr, lane } of targets) {
    // Do not cancel a run with a failed job or when the job inventory is incomplete.
    const jobs = await runJobs(client, run);
    if (!jobs || jobs.some((job) => FAILED_JOB.has(job.conclusion))) continue;
    if (!await markYielded(client, pr.number, run.id, run.head_sha)) continue;
    if (await cancelRun(client, run, `preempted by priority:critical PR #${criticalPr} (PR #${pr.number}, lane ${lane})`)) cancelled.push(run.id);
  }
  return { cancelled, candidates: targets.length };
}

// ready_for_review creates the promote run and the fresh CI runs within the
// same second. A run created this close to that transition belongs to the
// ready-for-review event, not to the earlier draft lane. Older draft runs
// are created when the draft was opened, pushed, or reopened, before this.
export const READY_FOR_REVIEW_TRIGGER_WINDOW_MS = 15_000;

/**
 * Time of the ready_for_review transition. The event payload's pull request
 * updated_at is that transition; the promote run's created_at is the same
 * event. The earlier of the two is used so a fresh run is not treated as old.
 */
export function readyForReviewTransitionMs(eventTime, promoteCreatedAt) {
  const times = [eventTime, promoteCreatedAt]
    .map((value) => Date.parse(value ?? ""))
    .filter((value) => Number.isFinite(value));
  return times.length ? Math.min(...times) : null;
}

/**
 * True only for an older draft-lane run: created before the ready_for_review
 * transition, outside the short trigger window. Unknown timestamps are spared
 * so promotion cannot cancel the checks that ready_for_review just started.
 */
export function isOlderDraftLaneRun(run, transitionMs, windowMs = READY_FOR_REVIEW_TRIGGER_WINDOW_MS) {
  if (!Number.isFinite(transitionMs)) return false;
  const created = Date.parse(run?.created_at ?? "");
  if (!Number.isFinite(created)) return false;
  return created < transitionMs - windowMs;
}

async function promoteRunCreatedAt(client, runId) {
  if (!runId) return null;
  const res = await client.request("GET", `/actions/runs/${runId}`);
  return res.ok ? res.data?.created_at ?? null : null;
}

/** Only a verified, non-workflow App client may mutate PR state. */
async function restartDraft(client, restartClient, expected) {
  if (!restartClient || restartClient === client) return { restarted: false, reason: RESTART_BLOCKED };
  const path = `/pulls/${expected.number}`;
  const current = await client.request("GET", path);
  if (!current.ok || !sameDraftHead(current.data, expected)) {
    return { restarted: false, reason: "draft or head changed before restart" };
  }
  let closed;
  try { closed = await restartClient.request("PATCH", path, { state: "closed" }); }
  catch {
    client.log(`::error::PR #${expected.number} close outcome is uncertain. Reconcile GitHub state manually before retrying.`);
    return { restarted: false, reason: "close outcome uncertain; do not retry blindly" };
  }
  // On an uncertain close outcome, inspect the current state. Never blindly
  // close again. A successful close must be followed by an attempt to reopen.
  if (!closed.ok) return { restarted: false, reason: `close failed: HTTP ${closed.status}` };
  let reopened;
  try { reopened = await restartClient.request("PATCH", path, { state: "open" }); }
  catch {
    client.log(`::error::PR #${expected.number} reopen outcome is uncertain; the maintainer must reconcile GitHub state before retrying.`);
    return { restarted: false, reason: "reopen outcome uncertain; reconcile" };
  }
  if (!reopened.ok) {
    client.log(`::error::PR #${expected.number} was closed for restart but could not be reopened: HTTP ${reopened.status}. Notify the maintainer; reconcile state before another attempt.`);
    return { restarted: false, reason: "close succeeded; reopen needs reconciliation" };
  }
  if (!sameDraftHead(reopened.data, expected)) {
    return { restarted: false, reason: "reopened, but the head changed; verify the new head separately" };
  }
  client.log(`Reopened PR #${expected.number} using the GitHub App on ${expected.head.sha}; check the new pull_request runs for the expected head.`);
  return { restarted: true };
}

function sameDraftHead(current, expected) {
  return current?.state === "open" && current.draft === true &&
    current.number === expected.number &&
    Boolean(expected.head?.sha && expected.head?.ref && expected.head?.repo?.full_name) &&
    current.head?.sha === expected.head.sha &&
    current.head?.ref === expected.head.ref &&
    current.head?.repo?.full_name === expected.head.repo.full_name;
}

/** Inspect every latest main CI workflow on this head, not only the yielded one. */
async function headRuns(client, pr) {
  const runs = [];
  for (let page = 1; page <= 10; page++) {
    const res = await client.request("GET", `/actions/runs?head_sha=${pr.head.sha}&per_page=100&page=${page}`);
    if (!res.ok || !Array.isArray(res.data?.workflow_runs)) return null;
    runs.push(...res.data.workflow_runs);
    if (res.data.workflow_runs.length < 100) return runs.filter((r) => isCiRun(r) && runBelongsToPullRequest(r, pr));
  }
  return null; // incomplete inventory, no destructive action
}
async function latestHeadHasFailure(client, runs) {
  if (!runs) return true;
  const latest = new Map();
  for (const run of runs) {
    const key = workflowFile(run);
    if (!latest.has(key) || Number(latest.get(key).id) < Number(run.id)) latest.set(key, run);
  }
  for (const run of latest.values()) {
    if (FAILED_JOB.has(run.conclusion) || run.status === "action_required") return true;
    const jobs = await runJobs(client, run);
    if (!jobs || jobs.some((job) => FAILED_JOB.has(job.conclusion))) return true;
  }
  return false;
}

export async function promote(client, env, { restartClient = null } = {}) {
  const ready = env.ACTION === "ready_for_review";
  const label = ready ? "ready_for_review" : env.LABEL_NAME;
  if (!ready && !PRIORITY_LABELS.includes(label)) return { promoted: false, reason: `label ${label} is not a priority label` };
  const sender = String(env.SENDER ?? "");
  if (!ready && sender.toLowerCase() !== MAINTAINER) {
    return { promoted: false, reason: `${label} was applied by ${sender || "unknown"}, not ${MAINTAINER}; enforce-rules reports the violation` };
  }
  const prNumber = Number(env.PR_NUMBER);
  const prRes = await client.request("GET", `/pulls/${prNumber}`);
  if (!prRes.ok || prRes.data.state !== "open") return { promoted: false, reason: "pull request is not open" };
  const pr = prRes.data;
  const headSha = pr.head?.sha;
  if (env.HEAD_SHA && env.HEAD_SHA !== headSha) return { promoted: false, reason: "signal head is stale" };
  if (!ready) {
    if (!pr.draft || !labelNames(pr).includes(label)) return { promoted: false, reason: "draft/priority label no longer present" };
    if (!restartClient || restartClient === client) return { promoted: false, reason: RESTART_BLOCKED };
    if (await latestHeadHasFailure(client, await headRuns(client, pr))) {
      return { promoted: false, reason: "head CI failed or its inventory is incomplete; fix the failure, do not restart" };
    }
    // Verify the exact draft head and authenticate the distinct credential
    // before touching older runs. A missing/unusable App must leave them alone.
    const check = await restartClient.request("GET", `/pulls/${prNumber}`);
    if (!check.ok || !sameDraftHead(check.data, pr)) return { promoted: false, reason: "App cannot verify this exact draft head" };
  }
  // Cancel older queued/in-progress runs of this PR for the same head SHA so the
  // throttled run does not keep runner slots next to the new priority run.
  // The main CI workflows do not listen to labeled. Capture old runs before
  // App-driven close/reopen, cancel them only after success. The new event
  // payload has the current labels. ready_for_review already starts that run.
  const active = (await listActiveRuns(client)).filter(isCiRun);
  // ready_for_review already started the fast-lane CI runs. Cancel only older
  // draft-lane runs of this head, never those fresh runs. A label promotion
  // does not start CI, so it cancels old runs of this head only after a
  // successful App-driven restart.
  const transitionMs = ready
    ? readyForReviewTransitionMs(env.EVENT_TIME, await promoteRunCreatedAt(client, env.RUN_ID))
    : null;
  let restarted = false;
  if (!ready) {
    const result = await restartDraft(client, restartClient, pr);
    if (!result.restarted) return { promoted: false, ...result, cancelled: [] };
    restarted = true;
  }
  // Cancel only the former runs captured before restart, never a new run.
  const cancelled = [];
  for (const run of active) {
    if (!runBelongsToPullRequest(run, pr) || run.head_sha !== headSha) continue;
    if (String(run.id) === String(env.RUN_ID)) continue;
    if (ready && !isOlderDraftLaneRun(run, transitionMs)) continue;
    if (await cancelRun(client, run, `superseded by ${label} promotion of PR #${prNumber}`)) cancelled.push(run.id);
  }
  // Critical preemption is handled by the trusted coordinator on CI startup.
  const preempted = { cancelled: [] };
  return { promoted: true, lane: laneForPullRequest(pr), cancelled, preempted: preempted.cancelled, restarted };
}

/**
 * Resume drafts that yielded to priority:critical. A yielded run is a completed
 * cancelled run whose id was recorded in a yield comment, for an open draft PR
 * at its current head, with no failed job, and with no newer CI run for that
 * head. Resume closes and reopens the draft PR, which starts a fresh
 * pull_request run (never the rerun API).
 */
export async function resume(client, { dryRun = false, restartClient = null } = {}) {
  if (!dryRun && (!restartClient || restartClient === client)) return { resumed: [], reason: RESTART_BLOCKED };
  const pulls = await listOpenPulls(client);
  const critical = await activeCriticalRuns(client, pulls);
  if (critical.length) return { resumed: [], reason: `priority:critical run ${critical[0].id} still active` };
  const resumed = [];
  const seenPr = new Set();
  for (const pr of pulls) {
    if (pr.draft !== true) continue;
    const runs = await headRuns(client, pr);
    if (!runs || await latestHeadHasFailure(client, runs)) continue;
    const comments = await client.paginate(`/issues/${pr.number}/comments`);
    const ids = yieldedRunIds(comments.filter((c) => c.user?.login === "github-actions[bot]"), pr.head.sha);
    const yielded = runs.filter((r) => ids.has(r.id));
    if (!yielded.length || seenPr.has(pr.number)) continue;
    const resumedAlready = (comments ?? []).some((c) => c.user?.login === "github-actions[bot]" &&
      ["reserved", "resumed"].some((state) => String(c?.body ?? "").includes(`${RESUME_MARKER} ${state} sha=${pr.head.sha}`)));
    if (resumedAlready) continue;
    let eligible = false;
    for (const run of yielded) {
      const newer = runs.filter((r) => workflowFile(r) === workflowFile(run) && r.id > run.id && !ids.has(r.id));
      if (newer.length) continue;
      if (run.status !== "completed") continue;
      const jobs = await runJobs(client, run);
      if (!isHealthyCancelledRun(run, jobs)) continue;
      eligible = true;
    }
    if (!eligible) continue;
    seenPr.add(pr.number);
    if (dryRun) { resumed.push(pr.number); continue; }
    const check = await restartClient.request("GET", `/pulls/${pr.number}`);
    if (!check.ok || !sameDraftHead(check.data, pr)) continue;
    const reserved = await client.request("POST", `/issues/${pr.number}/comments`, {
      body: `${RESUME_MARKER} reserved sha=${pr.head.sha}\nTrusted restart requested. Reconcile current GitHub state before another attempt.`,
    });
    if (!reserved.ok) continue;
    const result = await restartDraft(client, restartClient, pr);
    if (!result.restarted) { client.log(result.reason); continue; }
    await client.request("POST", `/issues/${pr.number}/comments`, { body: `${RESUME_MARKER} resumed sha=${pr.head.sha}\nResumed this draft after the priority:critical run finished. A fresh pull_request run starts on this head.` });
    client.log(`Resumed PR #${pr.number} by reopening it; a fresh pull_request run starts on ${pr.head.sha}.`);
    resumed.push(pr.number);
  }
  return { resumed };
}


/** workflow_run: if any priority:critical draft run is active, preempt lower-tier drafts. */
export async function preemptActive(client) {
  const pulls = await listOpenPulls(client);
  const critical = pulls.filter((pr) => laneForPullRequest(pr) === "critical");
  if (!critical.length) return { cancelled: [], reason: "no open priority:critical draft" };
  const active = await activeCriticalRuns(client, pulls);
  if (!active.length) return { cancelled: [], reason: "no priority:critical run is active" };
  const cancelled = [];
  for (const pr of critical) {
    if (!active.some((run) => runBelongsToPullRequest(run, pr))) continue;
    const provenance = await checkLabels(client, pr.number);
    if (!provenance.ok || provenance.skipped) continue;
    const r = await preempt(client, { criticalPr: pr.number });
    cancelled.push(...r.cancelled);
  }
  return { cancelled };
}


/**
 * Older active runs of one CI workflow for the same pull request and head.
 * Promotion no longer renames runs, so a newer run of the same workflow is the
 * signal that an earlier throttled run was superseded by close-and-reopen or
 * by ready_for_review. Runs of different workflows are left alone.
 */
export function supersededDuplicateRuns(runs) {
  const groups = new Map();
  for (const run of runs ?? []) {
    const key = workflowFile(run);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(run);
  }
  const superseded = [];
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    const newest = Math.max(...group.map((run) => Number(run.id)));
    for (const run of group) {
      if (Number(run.id) !== newest) superseded.push(run);
    }
  }
  return superseded;
}

/**
 * When a priority pull request has more than one active run of the same CI
 * workflow for the same head, cancel the older runs.
 * Used for fork pull requests, whose pull_request token cannot cancel runs.
 */
export async function cancelSupersededPriorityRuns(client) {
  const pulls = await listOpenPulls(client);
  const priority = pulls.filter((pr) => {
    const lane = laneForPullRequest(pr);
    return lane === "critical" || lane === "high" || pr.draft !== true;
  });
  if (!priority.length) return [];
  const active = (await listActiveRuns(client)).filter(isCiRun);
  const cancelled = [];
  for (const pr of priority) {
    const mine = active.filter((run) => runBelongsToPullRequest(run, pr));
    for (const run of supersededDuplicateRuns(mine)) {
      if (await cancelRun(client, run, `superseded by a newer run of PR #${pr.number}`)) cancelled.push(run.id);
    }
  }
  return cancelled;
}

const PROMOTION_MARKER = "[priority-lane-promotion]";
/** Identify the PR from immutable workflow-run metadata. Empty fork PR
 * associations are allowed only when repository, branch and SHA uniquely match. */
export function pullForSignal(run, pulls) {
  if (run?.event !== "pull_request" || !run.head_repository?.full_name || !run.head_branch || !run.head_sha) return null;
  const matches = pulls.filter((pr) => runBelongsToPullRequest(run, pr));
  return matches.length === 1 ? matches[0] : null;
}

export async function coordinateSignal(client, runId, restartClient) {
  const info = await client.request("GET", `/actions/runs/${runId}`);
  const run = info.data;
  if (!info.ok || run?.name !== "Priority lane" || workflowFile(run) !== "priority-lane.yml" ||
      run.status !== "completed" || run.conclusion !== "success" || run.run_attempt !== 1) {
    return { promoted: false, reason: "not an initial completed priority signal" };
  }
  const jobs = await runJobs(client, run);
  if (!jobs?.some((job) => job.name === "promote" && job.conclusion === "success")) {
    return { promoted: false, reason: "no successful priority signal job (unrelated label)" };
  }
  const pr = pullForSignal(run, await listOpenPulls(client));
  if (!pr) return { promoted: false, reason: "priority signal does not uniquely match a current PR head" };
  const events = await client.paginate(`/issues/${pr.number}/events`);
  const signalTime = Date.parse(run.created_at);
  const recent = (event) => Number.isFinite(signalTime) &&
    Math.abs(Date.parse(event.created_at) - signalTime) <= 60_000;
  // A ready event starts new CI on its own. Require independently confirmed
  // ready transition; a later unrelated label on a ready PR is not a transition.
  if (!pr.draft) {
    const readyEvent = events.filter((e) => ["ready_for_review", "convert_to_draft"].includes(e.event))
      .sort((a,b) => Number(b.id)-Number(a.id))[0];
    if (readyEvent?.event !== "ready_for_review" || !recent(readyEvent) ||
        readyEvent.actor?.login !== run.actor?.login) {
      return { promoted: false, reason: "no matching ready-for-review transition" };
    }
    return promote(client, { ACTION: "ready_for_review", PR_NUMBER: pr.number,
      RUN_ID: run.id, EVENT_TIME: readyEvent.created_at, HEAD_SHA: run.head_sha });
  }
  if (String(run.actor?.login ?? "").toLowerCase() !== MAINTAINER) {
    return { promoted: false, reason: "signal was not initiated by the maintainer" };
  }
  // The PR workflow itself is untrusted. A recent real maintainer label event
  // and current label state must independently corroborate the signal.
  const labels = labelNames(pr).filter((label) => PRIORITY_LABELS.includes(label));
  if (!evaluatePriorityLabels({ labels, events }).ok) return { promoted: false, reason: "priority label provenance is invalid" };
  const candidate = events.filter((e) => e.event === "labeled" && labels.includes(e.label?.name) &&
    String(e.actor?.login ?? "").toLowerCase() === MAINTAINER &&
    recent(e) &&
    Number.isSafeInteger(e.id))
    .sort((a, b) => Number(b.id) - Number(a.id))[0];
  if (!candidate) return { promoted: false, reason: "no current maintainer priority-label event matches the signal" };
  const marker = `${PROMOTION_MARKER} event=${candidate.id} sha=${pr.head.sha}`;
  const comments = await client.paginate(`/issues/${pr.number}/comments`);
  if (comments.some((c) => c.user?.login === "github-actions[bot]" && c.body?.includes(marker))) {
    return { promoted: false, reason: "priority label event already handled" };
  }
  // Recheck that the actual signal's matching label has not been removed and
  // reapplied. Never use a stale label event as a new restart operation.
  const latest = events.filter((e) => e.label?.name === candidate.label.name &&
    ["labeled", "unlabeled"].includes(e.event)).sort((a,b) => Number(b.id)-Number(a.id))[0];
  if (latest?.id !== candidate.id) return { promoted: false, reason: "priority label event is stale" };
  if (!restartClient || restartClient === client) return { promoted: false, reason: RESTART_BLOCKED };
  // Reserve before the external mutation. An interrupted or uncertain attempt
  // needs maintainer reconciliation instead of a duplicate close/reopen.
  // Do not consume the event if the App credential cannot even read the draft.
  const verify = await restartClient.request("GET", `/pulls/${pr.number}`);
  if (!verify.ok || !sameDraftHead(verify.data, pr)) return { promoted: false, reason: "App cannot verify the current draft" };
  const reserved = await client.request("POST", `/issues/${pr.number}/comments`, { body: `${marker} reserved. Trusted restart requested; reconcile GitHub before another attempt.` });
  if (!reserved.ok) return { promoted: false, reason: "could not reserve priority event" };
  return promote(client, {
    ACTION: "labeled", LABEL_NAME: candidate.label.name, SENDER: MAINTAINER,
    PR_NUMBER: pr.number, RUN_ID: run.id, HEAD_SHA: run.head_sha,
  }, { restartClient });
}

export async function coordinate(client, env, restartClient = null) {
  if (env.SIGNAL_WORKFLOW === "Priority lane") {
    if (env.RUN_ACTION !== "completed") return { promoted: false, reason: "priority signal still running" };
    return coordinateSignal(client, env.SIGNAL_RUN_ID, restartClient);
  }
  // No preemption if restart capability is unavailable: otherwise a lower
  // tier draft could be stranded. Ready/main and existing checks remain valid.
  if (env.RUN_ACTION === "completed") return resume(client, { restartClient });
  const superseded = await cancelSupersededPriorityRuns(client);
  const r = restartClient ? await preemptActive(client) : { cancelled: [], reason: RESTART_BLOCKED };
  return { ...r, superseded };
}

async function main() {
  const cmd = process.argv[2];
  const env = process.env;
  const client = createClient({ token: env.GITHUB_TOKEN || env.GH_TOKEN, repo: env.REPO || env.GITHUB_REPOSITORY });
  const restartClient = env.RESTART_APP_TOKEN && env.RESTART_APP_TOKEN !== (env.GITHUB_TOKEN || env.GH_TOKEN)
    ? createClient({ token: env.RESTART_APP_TOKEN, repo: env.REPO || env.GITHUB_REPOSITORY })
    : null;
  try {
    if (cmd === "coordinate") {
      const result = await coordinate(client, env, restartClient);
      console.log(`priority coordinate: ${JSON.stringify(result)}`);
      summary(`Priority coordination: ${JSON.stringify(result)}`);
      return;
    }
    if (cmd === "check-labels") {
      const result = await checkLabels(client, env.PR_NUMBER);
      if (result.skipped) console.log("priority labels: none on this pull request.");
      for (const c of result.checked) console.log(`priority labels: ${c.label} last applied by ${c.actor ?? "unknown"}`);
      if (!result.ok) {
        for (const e of result.errors) console.log(`::error title=enforce-rules::${e}`);
        process.exit(1);
      }
      console.log("priority labels: ok");
      return;
    }
    if (cmd === "gate") {
      const r = await gate(client, { EVENT_NAME: env.EVENT_NAME, PR_NUMBER: env.PR_NUMBER, RUN_ID: env.RUN_ID, WORKFLOW_NAME: env.WORKFLOW_NAME });
      console.log(`priority gate: ${r.yielded ? "yielded" : "continue"} (${r.reason})`);
      return;
    }
    if (cmd === "promote") {
      const r = await promote(client, env, { restartClient });
      console.log(`priority promote: ${JSON.stringify(r)}`);
      summary(`Priority promotion: \`${JSON.stringify(r)}\``);
      return;
    }
    if (cmd === "preempt") {
      console.log("priority preempt: deferred to trusted coordinator");
      return;
    }
    if (cmd === "preempt-active") {
      const superseded = await cancelSupersededPriorityRuns(client);
      const r = restartClient ? await preemptActive(client) : { cancelled: [], reason: RESTART_BLOCKED };
      console.log(`priority preempt-active: ${JSON.stringify({ ...r, superseded })}`);
      return;
    }
    if (cmd === "resume") {
      const r = await resume(client, { dryRun: env.DRY_RUN === "1", restartClient });
      console.log(`priority resume: ${JSON.stringify(r)}`);
      return;
    }
    console.error("usage: ci-priority-lane.mjs check-labels|gate|coordinate|promote|preempt|preempt-active|resume");
    process.exit(2);
  } catch (err) {
    if (cmd === "check-labels") {
      console.log(`::error title=enforce-rules::Could not verify who applied the priority labels: ${err.message}`);
      process.exit(1);
    }
    console.log(`::warning title=priority-lane::${cmd} failed: ${err.message}`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();

