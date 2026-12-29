#!/usr/bin/env node
// Priority lanes for GitHub Actions CI (feedback #272).
//
// GitHub-hosted runners have no native priority queue, so Game Arena builds
// three lanes from workflow concurrency groups, matrix max-parallel caps and a
// small promoter/resume workflow (.github/workflows/priority-lane.yml):
//
//   Tier 1  priority:critical draft  -> own per-PR group, Lobby max-parallel 20,
//           preempts healthy in-flight tier 2 drafts and tier 3 drafts.
//   Tier 2  priority:high draft, every ready-for-review PR, main pushes and
//           manual runs -> own per-PR group, Lobby max-parallel 20. Never preempted
//           unless it is a draft carrying priority:high.
//   Tier 3  standard draft (no priority label) -> 15 shared draft slots with
//           queue: max, Lobby max-parallel 20. Yields while tier 1 is active.
//
// Subcommands (all use the GitHub REST API with GITHUB_TOKEN):
//   node tools/ci-priority-lane.mjs check-labels   enforce-rules: priority labels must be applied by jayeshVenkat
//   node tools/ci-priority-lane.mjs gate           tier 2/3 runs cancel themselves while a tier 1 run is active
//   node tools/ci-priority-lane.mjs promote        priority label added: verify maintainer, cancel older runs of this PR, preempt for tier 1
//   node tools/ci-priority-lane.mjs preempt        a tier 1 pull request started: preempt lower-tier drafts
//   node tools/ci-priority-lane.mjs resume         a run completed: restart preempted drafts once no tier 1 run is active
//
// Every subcommand exits 0 unless check-labels finds a violation (exit 1) or
// bad input (exit 2). Promotion, preemption and resume never call the rerun
// API: this automation never reruns failed jobs. Replacement runs that GitHub
// holds for approval because GITHUB_TOKEN reopened the pull request are approved (#298).

import { appendFileSync } from "node:fs";
import { fetchWithRetry, cliRetryDeps, RateLimitError, INFRA_MESSAGE } from "./github-api-retry.mjs";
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
  return !(jobs ?? []).some((j) => ["failure", "timed_out", "startup_failure", "action_required"].includes(j?.conclusion));
}

// ---------------------------------------------------------------------------
// GitHub API client
// ---------------------------------------------------------------------------

export function createClient({ token, repo, api = "https://api.github.com", fetchImpl = fetch, log = console.log, retryDeps = {} } = {}) {
  const headers = {
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  };
  async function request(method, path, body) {
    const url = path.startsWith("http") ? path : `${api}/repos/${repo}${path}`;
    const res = await fetchWithRetry(url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }, { ...retryDeps, fetchImpl });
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
  return res.ok ? res.data?.jobs ?? [] : [];
}

function summary(line) {
  if (process.env.GITHUB_STEP_SUMMARY) {
    try { appendFileSync(process.env.GITHUB_STEP_SUMMARY, line + "\n"); } catch { /* best effort */ }
  }
}

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

export async function checkLabels(client, prNumber, eventLabels) {
  let labels;
  if (Array.isArray(eventLabels)) {
    // The pull_request payload already lists the labels; no API call needed.
    labels = labelNames({ labels: eventLabels });
  } else {
    const pr = await client.request("GET", `/pulls/${prNumber}`);
    if (!pr.ok) throw new Error(`Could not read pull request #${prNumber}: HTTP ${pr.status}`);
    labels = labelNames(pr.data);
  }
  if (!labels.some((l) => PRIORITY_LABELS.includes(l))) {
    return { ok: true, errors: [], checked: [], skipped: true };
  }
  const events = await client.paginate(`/issues/${prNumber}/events`);
  return evaluatePriorityLabels({ labels, events });
}

/** Tier 2/3 gate: returns true when this run yielded (cancelled itself). */
export async function gate(client, env) {
  if (env.EVENT_NAME !== "pull_request") return { yielded: false, reason: "not a pull request" };
  const prRes = await client.request("GET", `/pulls/${env.PR_NUMBER}`);
  if (!prRes.ok) return { yielded: false, reason: `could not read PR: HTTP ${prRes.status}` };
  const lane = laneForPullRequest(prRes.data);
  if (lane === "critical" || lane === "fast" && prRes.data.draft !== true) return { yielded: false, reason: `lane ${lane} never yields` };
  if (prRes.data.draft !== true) return { yielded: false, reason: "ready-for-review pull requests never yield" };
  const pulls = await listOpenPulls(client);
  const critical = await activeCriticalRuns(client, pulls, { excludePr: Number(env.PR_NUMBER) });
  if (!critical.length) return { yielded: false, reason: `lane ${lane}; no priority:critical run active` };
  await markYielded(client, Number(env.PR_NUMBER), env.RUN_ID, env.HEAD_SHA);
  const ok = await cancelRun(client, { id: env.RUN_ID, name: env.WORKFLOW_NAME ?? "this workflow", status: "in_progress" }, `yielding to active priority:critical run ${critical[0].id}`);
  return { yielded: ok, reason: "priority:critical active" };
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
    await markYielded(client, pr.number, run.id, run.head_sha);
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


// Feedback #298. When a workflow closes and reopens a pull request with
// GITHUB_TOKEN, GitHub creates the reopened pull_request runs in an
// approval-required state (conclusion action_required, no jobs), even for
// same-repository pull requests. The GITHUB_TOKEN security docs say that
// pull_request opened, synchronize or reopened events caused by GITHUB_TOKEN
// need approval from a user with write access. A replacement run tests the
// same head SHA that already ran CI, and only a maintainer priority label (or
// the resume of a healthy yielded draft) reaches this path, so the promoter
// approves exactly those replacement runs itself.
export const APPROVAL_POLL_ATTEMPTS = 10;
export const APPROVAL_POLL_INTERVAL_MS = 1500;
const BOT_LOGIN = "github-actions[bot]";

export function isApprovalRequired(run) {
  return Boolean(run) && (run.status === "action_required" || run.conclusion === "action_required");
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Approve the CI runs that the close-and-reopen of pr just created.
 * Only runs that are all of these are approved:
 *   - a Lobby startup, Multiplayer browser or Isolated Game Arena preview run,
 *   - a pull_request run of this pull request at its current head SHA,
 *   - created at or after sinceMs (just before the close),
 *   - triggered by github-actions[bot],
 *   - waiting for approval (action_required).
 * Runs that started normally are left alone. Never calls the rerun API.
 */
export async function approveRestartedRuns(client, pr, { sinceMs, attempts = APPROVAL_POLL_ATTEMPTS, intervalMs = APPROVAL_POLL_INTERVAL_MS, sleepImpl = sleep } = {}) {
  const approved = [];
  const failed = [];
  const started = new Set();
  const expected = new Set(CI_WORKFLOWS);
  for (let attempt = 0; attempt < attempts; attempt++) {
    if (intervalMs > 0) await sleepImpl(intervalMs);
    const res = await client.request("GET", "/actions/runs?head_sha=" + pr.head.sha + "&per_page=100");
    if (!res.ok) continue;
    for (const run of res.data?.workflow_runs ?? []) {
      if (!isCiRun(run) || !runBelongsToPullRequest(run, pr)) continue;
      if (run.head_sha !== pr.head?.sha) continue;
      const created = Date.parse(run.created_at ?? "");
      if (!Number.isFinite(created) || created < sinceMs) continue;
      const actor = run.triggering_actor?.login ?? run.actor?.login;
      if (actor !== BOT_LOGIN) continue;
      if (approved.includes(run.id) || started.has(run.id)) continue;
      const file = workflowFile(run);
      if (isApprovalRequired(run)) {
        const ok = await client.request("POST", "/actions/runs/" + run.id + "/approve");
        if (ok.ok) {
          approved.push(run.id);
          expected.delete(file);
          client.log("Approved replacement " + file + " run " + run.id + " for PR #" + pr.number + "; GitHub held it for approval because github-actions[bot] reopened the pull request.");
        } else {
          if (!failed.includes(run.id)) failed.push(run.id);
          client.log("::warning title=priority-lane::Could not approve replacement run " + run.id + " for PR #" + pr.number + ": HTTP " + ok.status + ". A maintainer must approve it.");
        }
      } else if (!["queued", "requested", "pending", "waiting"].includes(run.status)) {
        // Still queued: it may yet be held for approval, so look again.
        started.add(run.id);
        expected.delete(file);
      }
    }
    if (expected.size === 0) break;
  }
  return { approved, approvalFailed: failed.filter((id) => !approved.includes(id)), startedWithoutApproval: [...started] };
}

/**
 * Close and reopen an open draft so GitHub starts fresh pull_request runs
 * whose payload carries the current labels, then approve those replacement
 * runs if GitHub held them for approval (feedback #298).
 */
async function restartDraftRuns(client, pr, purpose, options = {}) {
  // Two minutes of slack covers clock skew between this runner and GitHub.
  // An older held replacement run from an earlier bot reopen of the same head
  // may also be approved, which is harmless.
  const sinceMs = Date.now() - 120_000;
  const closed = await client.request("PATCH", "/pulls/" + pr.number, { state: "closed" });
  if (!closed.ok) {
    client.log("Could not close PR #" + pr.number + " to " + purpose + ": HTTP " + closed.status);
    return { restarted: false, approved: [], approvalFailed: [] };
  }
  const reopened = await client.request("PATCH", "/pulls/" + pr.number, { state: "open" });
  if (!reopened.ok) {
    client.log("::error::PR #" + pr.number + " was closed for " + purpose + " but could not be reopened: HTTP " + reopened.status + ". Reopen it manually.");
    return { restarted: false, approved: [], approvalFailed: [] };
  }
  const approval = await approveRestartedRuns(client, pr, { sinceMs, ...options });
  return { restarted: true, ...approval };
}

export async function promote(client, env, restartOptions = {}) {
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
  // Cancel older queued/in-progress runs of this PR for the same head SHA so the
  // throttled run does not keep runner slots next to the new priority run.
  // The main CI workflows do not listen to labeled, so a label cannot start a
  // second copy of their checks. Cancel the older throttled runs first, then
  // close and reopen a draft so GitHub starts a fresh pull_request run whose
  // event payload has the new labels. ready_for_review already starts that run.
  const active = (await listActiveRuns(client)).filter(isCiRun);
  // ready_for_review already started the fast-lane CI runs. Cancel only older
  // draft-lane runs of this head, never those fresh runs. A label promotion
  // does not start CI, so it still cancels every active run of this head
  // before the draft is closed and reopened.
  const transitionMs = ready
    ? readyForReviewTransitionMs(env.EVENT_TIME, await promoteRunCreatedAt(client, env.RUN_ID))
    : null;
  const cancelled = [];
  for (const run of active) {
    if (!runBelongsToPullRequest(run, pr) || run.head_sha !== headSha) continue;
    if (String(run.id) === String(env.RUN_ID)) continue;
    if (ready && !isOlderDraftLaneRun(run, transitionMs)) continue;
    if (await cancelRun(client, run, `superseded by ${label} promotion of PR #${prNumber}`)) cancelled.push(run.id);
  }
  let preempted = { cancelled: [] };
  if (!ready && label === CRITICAL_LABEL && pr.draft === true) {
    preempted = await preempt(client, { criticalPr: prNumber });
  }
  let restarted = false;
  let approved = [];
  let approvalFailed = [];
  if (!ready && pr.draft === true) {
    const restart = await restartDraftRuns(client, pr, "start its priority run", restartOptions);
    restarted = restart.restarted;
    approved = restart.approved;
    approvalFailed = restart.approvalFailed;
    if (restarted) client.log(`Started a fresh pull_request run for PR #${prNumber} in the ${laneForPullRequest(pr)} lane by reopening it.`);
  }
  return { promoted: true, lane: laneForPullRequest(pr), cancelled, preempted: preempted.cancelled, restarted, approved, approvalFailed };
}

/**
 * Resume drafts that yielded to priority:critical. A yielded run is a completed
 * cancelled run whose id was recorded in a yield comment, for an open draft PR
 * at its current head, with no failed job, and with no newer CI run for that
 * head. Resume closes and reopens the draft PR, which starts a fresh
 * pull_request run (never the rerun API).
 */
export async function resume(client, { dryRun = false, ...restartOptions } = {}) {
  const pulls = await listOpenPulls(client);
  const critical = await activeCriticalRuns(client, pulls);
  if (critical.length) return { resumed: [], reason: `priority:critical run ${critical[0].id} still active` };
  const resumed = [];
  const seenPr = new Set();
  for (const pr of pulls) {
    if (pr.draft !== true) continue;
    const res = await client.request("GET", `/actions/runs?head_sha=${pr.head.sha}&per_page=100`);
    const runs = (res.ok ? res.data?.workflow_runs ?? [] : []).filter((r) => isCiRun(r) && runBelongsToPullRequest(r, pr));
    const comments = await client.paginate(`/issues/${pr.number}/comments`);
    const ids = yieldedRunIds(comments, pr.head.sha);
    const yielded = runs.filter((r) => ids.has(r.id));
    if (!yielded.length || seenPr.has(pr.number)) continue;
    const resumedAlready = (comments ?? []).some((c) => String(c?.body ?? "").includes(`${RESUME_MARKER} resumed sha=${pr.head.sha}`));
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
    const restart = await restartDraftRuns(client, pr, "resume it", restartOptions);
    if (!restart.restarted) continue;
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

async function main() {
  const cmd = process.argv[2];
  const env = process.env;
  try {
    const client = createClient({ token: env.GITHUB_TOKEN || env.GH_TOKEN, repo: env.REPO || env.GITHUB_REPOSITORY, retryDeps: cliRetryDeps(env) });
    if (cmd === "check-labels") {
      let eventLabels;
      try { eventLabels = env.PR_LABELS ? JSON.parse(env.PR_LABELS) : undefined; } catch { eventLabels = undefined; }
      const result = await checkLabels(client, env.PR_NUMBER, eventLabels);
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
      const r = await promote(client, env);
      console.log(`priority promote: ${JSON.stringify(r)}`);
      summary(`Priority promotion: \`${JSON.stringify(r)}\``);
      return;
    }
    if (cmd === "preempt") {
      const prRes = await client.request("GET", `/pulls/${env.PR_NUMBER}`);
      if (!prRes.ok || laneForPullRequest(prRes.data) !== "critical") {
        console.log("priority preempt: this pull request is not an active priority:critical draft; nothing to preempt.");
        return;
      }
      const r = await preempt(client, { criticalPr: env.PR_NUMBER });
      console.log(`priority preempt: ${JSON.stringify(r)}`);
      return;
    }
    if (cmd === "preempt-active") {
      const superseded = await cancelSupersededPriorityRuns(client);
      const r = await preemptActive(client);
      console.log(`priority preempt-active: ${JSON.stringify({ ...r, superseded })}`);
      return;
    }
    if (cmd === "resume") {
      const r = await resume(client, { dryRun: env.DRY_RUN === "1" });
      console.log(`priority resume: ${JSON.stringify(r)}`);
      return;
    }
    console.error("usage: ci-priority-lane.mjs check-labels|gate|promote|preempt|preempt-active|resume");
    process.exit(2);
  } catch (err) {
    if (cmd === "check-labels" && err instanceof RateLimitError) {
      console.log(`::error title=${INFRA_MESSAGE}::${err.message}. This is an infrastructure failure, not an author failure.`);
      process.exit(1);
    }
    if (cmd === "check-labels") {
      console.log(`::error title=enforce-rules::Could not verify who applied the priority labels: ${err.message}`);
      process.exit(1);
    }
    console.log(`::warning title=priority-lane::${cmd} failed: ${err.message}`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
