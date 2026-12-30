#!/usr/bin/env node
// Base-branch enforce-rules guard (feedback #249).
//
// GitHub runs pull_request workflows from the pull request merge commit, so a
// collaborator can rewrite jobs.enforce-rules (exit 0, or if: false) and the
// in-workflow checker never runs. This script is executed only by
// .github/workflows/enforce-rules-guard.yml, which is triggered by
// workflow_run. GitHub loads workflow_run workflows from the default branch,
// so a pull request cannot replace this checker.
//
// pull_request_target is not used: this public repository rejects that event
// with a startup failure.
//
// The script never checks out or executes pull request code. It reads pull
// request metadata and file contents through the GitHub API, then runs the
// rule checker that was checked out from the default branch.

import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { evaluatePrRules, maintainerApprovedCurrentHead, PROTECTED_PATHS } from "./check_pr_rules.mjs";
import { loadApproverConfig, resolveTrustedApprovers } from "./maintainer_approvers.mjs";
import { LOBBY_WORKFLOW, parseWorkflowYaml } from "./enforce_rules_job_guard.mjs";
import { formatGuardRecord, guardExternalId, guardPublisherErrors } from "./enforce_rules_review_gate.mjs";

export const GUARD_WORKFLOW = ".github/workflows/enforce-rules-guard.yml";

// Files that define the trusted guard. A collaborator edit would not change
// the guard for the current pull request (it runs from the default branch),
// but merging that edit would weaken the guard for later pull requests.
export const TRUSTED_GUARD_PATHS = [
  GUARD_WORKFLOW,
  ".github/workflows/enforce-rules-guard.yaml",
  "tools/enforce_rules_base_guard.mjs",
  "tools/enforce_rules_review_gate.mjs",
  "tools/check_pr_rules.mjs",
  "tools/enforce_rules_job_guard.mjs",
  "tools/approved_contributor_gate.mjs",
  ".github/workflows/enforce-rules-review.yml",
  "tools/maintainer_approvers.mjs",
  "tools/maintainer-approvers.json",
];

// Display names that start the default-branch guard through workflow_run.
export const GUARD_TRIGGER_WORKFLOWS = [
  ".github/workflows/lobby-smoke.yml",
  ".github/workflows/multiplayer-browser.yml",
  ".github/workflows/isolated-preview.yml",
];

function normalizePath(p) {
  return String(p ?? "")
    .trim()
    .replace(/\\/g, "/")
    .replace(/^\.\//, "")
    .replace(/^\/+/, "");
}

export function changedFilePaths(files) {
  const out = [];
  for (const f of Array.isArray(files) ? files : []) {
    if (typeof f === "string") out.push(normalizePath(f));
    else if (f && typeof f === "object") {
      if (f.filename) out.push(normalizePath(f.filename));
      if (f.previous_filename) out.push(normalizePath(f.previous_filename));
    }
  }
  return [...new Set(out.filter(Boolean))];
}

function workflowName(text) {
  if (text == null) return null;
  try {
    const doc = parseWorkflowYaml(text);
    if (doc && typeof doc === "object" && typeof doc.name === "string") return doc.name;
    return "";
  } catch {
    return null;
  }
}

function jobReportsEnforceRules(text) {
  if (text == null) return false;
  try {
    const doc = parseWorkflowYaml(text);
    if (!doc || typeof doc !== "object" || !doc.jobs || typeof doc.jobs !== "object") return false;
    for (const [id, job] of Object.entries(doc.jobs)) {
      if (id === "enforce-rules") return true;
      if (job && typeof job === "object" && job.name === "enforce-rules") return true;
    }
    return false;
  } catch {
    // Unparseable new workflow: fail closed if the collaborator added a workflow.
    return true;
  }
}

/**
 * Extra checks that only the default-branch guard can enforce reliably.
 * workflowTexts maps a path to { baseText, headText }.
 */
export function baseGuardExtraErrors({ author = "", files = [], workflowTexts = {}, workflowGuard = null, approved = false } = {}) {
  const who = String(author ?? "").trim();
  if (approved === true) return [];
  const paths = changedFilePaths(files);
  const errors = [];
  const touched = paths.filter((p) => TRUSTED_GUARD_PATHS.includes(p));
  if (touched.length) {
    errors.push(
      `The default-branch enforce-rules guard is protected; changing it needs a human maintainer's APPROVED review on the current head SHA. Changed by "${who || "unknown"}": ${touched.join(", ")}.`,
    );
  }
  for (const path of GUARD_TRIGGER_WORKFLOWS) {
    if (!paths.includes(path)) continue;
    let pair = workflowTexts[path];
    if (!pair && path === LOBBY_WORKFLOW && workflowGuard && workflowGuard.checked) pair = workflowGuard;
    if (!pair || pair.checked === false) {
      errors.push(`${path} changed, but the base-branch guard could not compare its workflow name. Failing closed.`);
      continue;
    }
    const baseName = workflowName(pair.baseText);
    const headName = workflowName(pair.headText);
    if (baseName === null || headName === null) {
      errors.push(`${path} could not be parsed while checking its workflow name. Failing closed.`);
      continue;
    }
    if (pair.baseText != null && pair.headText == null) {
      errors.push(`${path} was deleted or renamed, which can stop the default-branch enforce-rules guard from running.`);
      continue;
    }
    if (baseName !== headName) {
      errors.push(
        `The workflow name of ${path} changed from "${baseName}" to "${headName}". Renaming it can stop the default-branch enforce-rules guard from running.`,
      );
    }
  }
  for (const path of paths) {
    if (!/^\.github\/workflows\/[^/]+\.ya?ml$/.test(path)) continue;
    if (!TRUSTED_GUARD_PATHS.includes(path)) {
      let pair = workflowTexts[path];
      if (!pair && path === LOBBY_WORKFLOW && workflowGuard?.checked) pair = workflowGuard;
      if (pair && pair.checked !== false && typeof pair.headText === "string") {
        try {
          errors.push(...guardPublisherErrors(path, parseWorkflowYaml(pair.headText)));
        } catch {
          errors.push(path + " could not be parsed while checking whether it can publish enforce-rules-guard. Failing closed.");
        }
      } else if (!(pair && pair.checked !== false && pair.headText === null)) {
        errors.push(path + " changed, but the base-branch guard could not verify whether it can publish enforce-rules-guard. Failing closed.");
      }
    }
    if (path === LOBBY_WORKFLOW) continue;
    if (TRUSTED_GUARD_PATHS.includes(path)) continue;
    const pair = workflowTexts[path];
    const headText = pair ? pair.headText : undefined;
    if (headText === undefined) {
      errors.push(`${path} changed, but the base-branch guard could not read it. Failing closed.`);
      continue;
    }
    if (headText == null) continue; // deleted
    if (jobReportsEnforceRules(headText)) {
      errors.push(
        `${path} defines a job that reports the check name "enforce-rules". A second workflow must not supply that check.`,
      );
    }
  }
  return errors;
}

export function needsApprovalLookup(files) {
  return changedFilePaths(files).some((p) =>
    PROTECTED_PATHS.includes(p) || TRUSTED_GUARD_PATHS.includes(p) ||
    (p.startsWith('.github/workflows/') && ['.yml', '.yaml'].some((ext) => p.endsWith(ext))));
}

export function evaluateBaseGuard({ author = "", title = "", body = "", files = [], workflowGuard = null, workflowTexts = {}, reviews = [], headSha = "", trustedApprovers = [] } = {}) {
  const result = evaluatePrRules({ author, title, body, files, workflowGuard, reviews, headSha, trustedApprovers });
  const approved = maintainerApprovedCurrentHead(reviews, headSha, trustedApprovers, author);
  const extra = baseGuardExtraErrors({ author, files, workflowTexts, workflowGuard, approved });
  const errors = [...result.errors, ...extra];
  const approvalPending = result.ok ? extra.length > 0 : result.approvalPending;
  return { ...result, errors, ok: errors.length === 0, extraErrors: extra, approvalPending };
}

function apiHeaders(token, accept = "application/vnd.github+json") {
  return {
    Authorization: `Bearer ${token}`,
    Accept: accept,
    "X-GitHub-Api-Version": "2022-11-28",
    "User-Agent": "game-arena-enforce-rules-guard",
  };
}

async function ghJson(fetchImpl, token, path) {
  const res = await fetchImpl(`https://api.github.com${path}`, { headers: apiHeaders(token) });
  if (!res.ok) {
    const err = new Error(`GitHub API ${path} failed: ${res.status}`);
    err.status = res.status;
    throw err;
  }
  return res.json();
}

async function ghRaw(fetchImpl, token, repo, path, ref) {
  const url = `https://api.github.com/repos/${repo}/contents/${path.split("/").map(encodeURIComponent).join("/")}?ref=${encodeURIComponent(ref)}`;
  const res = await fetchImpl(url, { headers: apiHeaders(token, "application/vnd.github.raw") });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`GitHub contents ${path}@${ref} failed: ${res.status}`);
  return res.text();
}

async function listPullFiles(fetchImpl, token, repo, number) {
  const files = [];
  for (let page = 1; page <= 30; page++) {
    const batch = await ghJson(fetchImpl, token, `/repos/${repo}/pulls/${number}/files?per_page=100&page=${page}`);
    if (!Array.isArray(batch) || batch.length === 0) break;
    for (const f of batch) {
      files.push({ filename: f.filename, previous_filename: f.previous_filename, status: f.status });
    }
    if (batch.length < 100) break;
  }
  return files;
}

async function pullsForCommit(fetchImpl, token, repo, sha) {
  const res = await fetchImpl(`https://api.github.com/repos/${repo}/commits/${sha}/pulls?per_page=100`, {
    headers: apiHeaders(token),
  });
  if (!res.ok) throw new Error(`GitHub commit pulls failed: ${res.status}`);
  const body = await res.json();
  return Array.isArray(body) ? body : [];
}

export async function resolvePullRequests({ event, repo, token, fetchImpl = fetch }) {
  const run = event?.workflow_run;
  if (!run) return { skip: true, reason: "not a workflow_run event" };
  if (run.event !== "pull_request") return { skip: true, reason: `triggering event is ${run.event || "unknown"}` };
  const listed = Array.isArray(run.pull_requests) ? run.pull_requests : [];
  const numbers = listed.map((p) => p.number).filter(Boolean);
  if (numbers.length === 0 && run.head_sha) {
    const found = await pullsForCommit(fetchImpl, token, repo, run.head_sha);
    for (const p of found) if (p?.number) numbers.push(p.number);
  }
  const unique = [...new Set(numbers)];
  if (unique.length === 0) return { skip: false, missing: true, pulls: [] };
  const pulls = [];
  for (const number of unique) {
    pulls.push(await ghJson(fetchImpl, token, `/repos/${repo}/pulls/${number}`));
  }
  return { skip: false, missing: false, pulls };
}

async function loadPair(fetchImpl, token, repo, path, baseRef, headRepo, headRef) {
  const baseText = baseRef ? await ghRaw(fetchImpl, token, repo, path, baseRef) : null;
  const headText = headRef ? await ghRaw(fetchImpl, token, headRepo, path, headRef) : null;
  return { checked: true, baseText, headText };
}

export async function inspectPullRequest({ pr, repo, token, fetchImpl = fetch }) {
  const number = pr.number;
  const author = pr.user?.login ?? "";
  const title = pr.title ?? "";
  const body = pr.body ?? "";
  const baseSha = pr.base?.sha ?? "";
  const headSha = pr.head?.sha ?? "";
  const headRepo = pr.head?.repo?.full_name || repo;
  const files = await listPullFiles(fetchImpl, token, repo, number);
  const paths = changedFilePaths(files);

  let mergeBase = baseSha;
  if (baseSha && headSha) {
    try {
      const cmp = await ghJson(
        fetchImpl,
        token,
        `/repos/${repo}/compare/${encodeURIComponent(baseSha)}...${encodeURIComponent(headSha)}`,
      );
      mergeBase = cmp?.merge_base_commit?.sha || baseSha;
    } catch {
      mergeBase = baseSha;
    }
  }

  let workflowGuard = null;
  if (paths.includes(LOBBY_WORKFLOW)) {
    try {
      const pair = await loadPair(fetchImpl, token, repo, LOBBY_WORKFLOW, mergeBase, headRepo, headSha);
      workflowGuard = pair;
    } catch (err) {
      workflowGuard = { checked: false, error: err.message };
    }
  }

  const workflowTexts = {};
  const interesting = new Set([
    ...GUARD_TRIGGER_WORKFLOWS,
    ...paths.filter((p) => /^\.github\/workflows\/[^/]+\.ya?ml$/.test(p)),
  ]);
  for (const path of interesting) {
    if (!paths.includes(path) && !GUARD_TRIGGER_WORKFLOWS.includes(path)) continue;
    if (!paths.includes(path)) continue;
    try {
      workflowTexts[path] = await loadPair(fetchImpl, token, repo, path, mergeBase, headRepo, headSha);
    } catch (err) {
      workflowTexts[path] = { checked: false, error: err.message };
    }
  }

  let reviews = [];
  let trustedApprovers = [];
  if (needsApprovalLookup(files)) {
    for (let page = 1; ; page++) {
      if (page > 30) throw new Error("Too many pull request reviews to inspect.");
      const batch = await ghJson(fetchImpl, token, "/repos/" + repo + "/pulls/" + number + "/reviews?per_page=100&page=" + page);
      if (!Array.isArray(batch)) throw new Error("Pull request reviews could not be read.");
      reviews.push(...batch);
      if (batch.length < 100) break;
    }
    trustedApprovers = await resolveTrustedApprovers(reviews, loadApproverConfig(),
      { repo, token, api: "https://api.github.com" }, { fetchImpl });
  }

  const result = evaluateBaseGuard({ author, title, body, files, workflowGuard, workflowTexts, reviews, headSha, trustedApprovers });
  return { number, author, headSha, result, approvalDependent: needsApprovalLookup(files) };
}


export async function publishPullRequestCheck({ repo, token, sha, conclusion, summary, fetchImpl = fetch, runId = process.env.GITHUB_RUN_ID, prNumber = null }) {
  const res = await fetchImpl(`https://api.github.com/repos/${repo}/check-runs`, {
    method: "POST",
    headers: { ...apiHeaders(token), "Content-Type": "application/json" },
    body: JSON.stringify({
      name: "enforce-rules-guard",
      head_sha: sha,
      status: "completed",
      ...(runId && prNumber ? {
        external_id: guardExternalId(runId, prNumber),
        details_url: "https://github.com/" + repo + "/actions/runs/" + runId,
      } : {}),
      conclusion,
      output: {
        title: conclusion === "success" ? "enforce-rules-guard passed" : "enforce-rules-guard failed",
        summary: String(summary || "").slice(0, 60000),
      },
    }),
  });
  if (!res.ok) throw new Error(`Could not publish enforce-rules-guard on ${sha}: ${res.status}`);
  return res.json();
}

// This annotation belongs to the default-branch guard's own job. The review
// and merge gate reads it from that job to authenticate the published check.
export function guardRecordAnnotation({ check, prNumber, sha, conclusion, runId, approvalPending = false, approvalDependent = false }) {
  if (!check || !Number.isSafeInteger(check.id)) throw new Error("Published enforce-rules-guard check has no id");
  if (!/^\d+$/.test(String(runId ?? ""))) throw new Error("Guard workflow run id is unavailable");
  return formatGuardRecord({
    version: 1,
    check_id: check.id,
    pr: Number(prNumber),
    head_sha: sha,
    run_id: String(runId),
    conclusion,
    ...(approvalPending ? { approval_pending: true } : {}),
    ...(approvalDependent ? { approval_dependent: true } : {}),
  });
}
async function main() {
  const eventPath = process.env.GITHUB_EVENT_PATH;
  const repo = process.env.GITHUB_REPOSITORY || process.env.REPO;
  const token = process.env.GH_TOKEN || process.env.GITHUB_TOKEN;
  if (!eventPath || !repo || !token) {
    console.error("enforce-rules-guard: GITHUB_EVENT_PATH, GITHUB_REPOSITORY and GH_TOKEN are required.");
    process.exit(2);
  }
  const event = JSON.parse(readFileSync(eventPath, "utf8"));
  let resolved;
  try {
    resolved = await resolvePullRequests({ event, repo, token });
  } catch (err) {
    console.error(`::error title=enforce-rules-guard::Could not resolve the pull request: ${err.message}`);
    process.exit(1);
  }
  if (resolved.skip) {
    console.log(`enforce-rules-guard: skipped (${resolved.reason}).`);
    return;
  }
  if (resolved.missing) {
    const sha = event?.workflow_run?.head_sha;
    console.error("::error title=enforce-rules-guard::No pull request is associated with this workflow run; failing closed.");
    if (sha) {
      await publishPullRequestCheck({
        repo,
        token,
        sha,
        conclusion: "failure",
        summary: "No pull request is associated with this workflow run; failing closed.",
      });
    }
    return;
  }
  for (const pr of resolved.pulls) {
    const sha = pr.head?.sha || event?.workflow_run?.head_sha;
    if (pr.state && pr.state !== "open") {
      console.log(`enforce-rules-guard: pull request #${pr.number} is ${pr.state}; skipped.`);
      continue;
    }
    let conclusion = "failure";
    let summary = "";
    let approvalPending = false;
    let approvalDependent = false;
    try {
      const inspected = await inspectPullRequest({ pr, repo, token });
      const { result } = inspected;
      approvalPending = !result.ok && result.approvalPending === true;
      approvalDependent = inspected.approvalDependent === true;
      if (result.ok) {
        conclusion = "success";
        summary = `Pull request #${pr.number} passed the default-branch enforce-rules guard.`;
        console.log(`enforce-rules-guard: pull request #${pr.number} passed.`);
      } else {
        summary = result.errors.join("\n");
        console.log(`enforce-rules-guard: pull request #${pr.number} failed.`);
        for (const e of result.errors) console.log(`::error title=enforce-rules-guard::${String(e).replace(/\r?\n/g, " ")}`);
      }
    } catch (err) {
      summary = `Pull request #${pr.number} could not be inspected: ${err.message}`;
      console.error(`::error title=enforce-rules-guard::${summary}`);
    }
    if (!sha) throw new Error(`Pull request #${pr.number} has no head SHA`);
    // Publish on the pull request head. workflow_run jobs themselves are
    // attached to the default branch, so a failed job there would look like a
    // main failure and would not appear on the pull request.
    const runId = process.env.GITHUB_RUN_ID;
    if (!/^\d+$/.test(String(runId ?? ""))) throw new Error("Guard workflow run id is unavailable");
    const check = await publishPullRequestCheck({ repo, token, sha, conclusion, summary, runId, prNumber: pr.number });
    console.log(guardRecordAnnotation({ check, prNumber: pr.number, sha, conclusion, runId, approvalPending, approvalDependent }));
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error(`::error title=enforce-rules-guard::${err.message}`);
    process.exit(1);
  });
}
