#!/usr/bin/env node
// Review and merge gate for the default-branch enforce-rules guard (feedback #249).
// CI and Code Review run this from the default branch before calling a head
// green, before review, and again immediately before merging.
//
// Usage: node tools/enforce_rules_review_gate.mjs <pr-number> [--sha <expected-head>]
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";

export const GUARD_CHECK = "enforce-rules-guard";
export const GUARD_WORKFLOW_PATH = ".github/workflows/enforce-rules-guard.yml";
export const GUARD_RECORD_TITLE = "enforce-rules-guard-record";

const isMap = (v) => v !== null && typeof v === "object" && !Array.isArray(v) && !Object.hasOwn(v, "style");

function grantsCheckWrites(permissions) {
  if (permissions === "read-all") return false;
  // Omitted permissions inherit the repository default, which may allow writes.
  if (!isMap(permissions)) return true;
  for (const [key, value] of Object.entries(permissions)) {
    if ((key === "checks" || key === "statuses") && value !== "read" && value !== "none") return true;
  }
  return false;
}

/** Reject a collaborator workflow that can publish the protected guard check. */
export function guardPublisherErrors(path, doc) {
  if (!isMap(doc)) return [`${path} could not be parsed while checking whether it can publish ${GUARD_CHECK}. Failing closed.`];
  const errors = [];
  const reserved = (v) => typeof v === "string" && v.trim().toLowerCase() === GUARD_CHECK;
  const jobs = isMap(doc.jobs) ? Object.entries(doc.jobs) : [];
  let writer = false;
  for (const [id, job] of jobs) {
    if (reserved(id) || (isMap(job) && reserved(job.name))) {
      errors.push(`${path} defines a job that reports the check name "${GUARD_CHECK}". Only the default-branch guard may supply that check.`);
    }
    const permissions = isMap(job) && Object.hasOwn(job, "permissions") ? job.permissions : doc.permissions;
    if (grantsCheckWrites(permissions)) writer = true;
  }
  if (jobs.length === 0 && grantsCheckWrites(doc.permissions)) writer = true;
  if (writer) {
    errors.push(
      `${path} can publish checks or commit statuses (checks: write, statuses: write, write-all, or no explicit permissions). ` +
      `Only the default-branch guard may publish "${GUARD_CHECK}"; declare explicit permissions without those writes.`,
    );
  }
  return errors;
}

export function guardExternalId(runId, prNumber) {
  return `enforce-rules-guard:${runId}:${prNumber}`;
}

export function formatGuardRecord(record) {
  const data = JSON.stringify(record)
    .replace(/%/g, "%25")
    .replace(/\r/g, "%0D")
    .replace(/\n/g, "%0A");
  return `::notice title=${GUARD_RECORD_TITLE}::${data}`;
}

function parseExternalId(value) {
  const m = /^enforce-rules-guard:(\d+):(\d+)$/.exec(String(value ?? ""));
  return m ? { runId: m[1], prNumber: m[2] } : null;
}

function blocked(reason, extra = {}) {
  return { ok: false, reason, ...extra };
}

/**
 * Fetch the current pull request and decide whether its head may be reviewed
 * or merged. This function only reads GitHub.
 */
export async function checkGuardGate({ repo, prNumber, expectedSha = "", token = "", fetchImpl = fetch }) {
  const base = `/repos/${repo}`;
  async function get(path, { allow404 = false } = {}) {
    const headers = {
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "game-arena-enforce-rules-review-gate",
    };
    if (token) headers.Authorization = `Bearer ${token}`;
    const res = await fetchImpl(`https://api.github.com${path}`, { headers });
    if (allow404 && res.status === 404) return null;
    if (!res.ok) throw new Error(`GitHub API ${path} failed: ${res.status}`);
    return res.json();
  }
  async function pages(path, key = "") {
    const out = [];
    for (let page = 1; page <= 50; page++) {
      const data = await get(`${path}${path.includes("?") ? "&" : "?"}per_page=100&page=${page}`);
      const batch = key ? data?.[key] : data;
      if (!Array.isArray(batch)) throw new Error(`GitHub API ${path} returned an unexpected response`);
      out.push(...batch);
      if (batch.length < 100) return out;
    }
    throw new Error(`GitHub API ${path} returned too many pages`);
  }

  try {
    if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(String(repo ?? ""))) throw new Error("invalid repository");
    if (!/^\d+$/.test(String(prNumber ?? "")) || Number(prNumber) < 1) throw new Error("invalid pull request number");
    const repository = await get(base);
    const defaultBranch = repository?.default_branch;
    if (!defaultBranch) throw new Error("default branch is unavailable");
    const pr = await get(`${base}/pulls/${Number(prNumber)}`);
    const sha = pr?.head?.sha;
    if (!sha || !/^[0-9a-f]{40}$/.test(sha)) throw new Error("pull request head is unavailable");
    if (expectedSha && expectedSha !== sha) {
      return blocked(`Pull request head is ${sha}, not the expected ${expectedSha}.`, { sha });
    }

    // The guard can run only after its workflow reaches the default branch.
    // Activation depends only on that branch, never on the pull request.
    const installed = await get(
      `${base}/contents/${GUARD_WORKFLOW_PATH}?ref=${encodeURIComponent(defaultBranch)}`,
      { allow404: true },
    );
    if (installed === null) {
      return {
        ok: true,
        bootstrap: true,
        sha,
        reason: `${GUARD_WORKFLOW_PATH} is not on ${defaultBranch} yet; the initial bootstrap exception applies.`,
      };
    }

    const workflow = await get(`${base}/actions/workflows/enforce-rules-guard.yml`);
    if (workflow?.path !== GUARD_WORKFLOW_PATH || !workflow?.id) throw new Error("default-branch guard workflow is unavailable");

    const checks = await pages(
      `${base}/commits/${sha}/check-runs?check_name=${GUARD_CHECK}&filter=all`,
      "check_runs",
    );
    const runs = new Map();
    async function trustedRun(runId) {
      if (runs.has(runId)) return runs.get(runId);
      let found = null;
      const run = await get(`${base}/actions/runs/${runId}`, { allow404: true });
      if (
        run &&
        String(run.id) === runId &&
        run.workflow_id === workflow.id &&
        run.path === GUARD_WORKFLOW_PATH &&
        run.event === "workflow_run" &&
        run.head_branch === defaultBranch &&
        String(run.repository?.full_name ?? "").toLowerCase() === repo.toLowerCase() &&
        String(run.head_repository?.full_name ?? "").toLowerCase() === repo.toLowerCase() &&
        run.check_suite_id
      ) {
        const jobs = await pages(
          `${base}/check-suites/${run.check_suite_id}/check-runs?check_name=${GUARD_CHECK}&filter=all`,
          "check_runs",
        );
        const records = [];
        for (const job of jobs) {
          if (job.name !== GUARD_CHECK || job.check_suite?.id !== run.check_suite_id) continue;
          const annotations = await pages(`${base}/check-runs/${job.id}/annotations`);
          for (const a of annotations) {
            if (a?.title !== GUARD_RECORD_TITLE || a?.annotation_level !== "notice") continue;
            try {
              const record = JSON.parse(a.message);
              if (record && typeof record === "object") records.push({ record, job });
            } catch {
              throw new Error(`Guard workflow run ${runId} has an unreadable result record`);
            }
          }
        }
        found = { run, records };
      }
      runs.set(runId, found);
      return found;
    }

    const trusted = [];
    for (const check of checks) {
      if (check?.name !== GUARD_CHECK || check.head_sha !== sha) continue;
      if (check.app?.slug !== "github-actions") continue;
      // external_id is only a lookup hint: the record on the default-branch
      // guard's own job is what proves which check that guard published.
      const hint = parseExternalId(check.external_id);
      if (!hint || hint.prNumber !== String(Number(prNumber))) continue;
      const source = await trustedRun(hint.runId);
      if (!source) continue;
      for (const { record, job } of source.records) {
        if (
          record.version === 1 &&
          record.check_id === check.id &&
          record.pr === Number(prNumber) &&
          record.head_sha === sha &&
          record.run_id === hint.runId
        ) {
          trusted.push({ check, record, job, run: source.run });
        }
      }
    }

    if (trusted.length === 0) {
      return blocked(
        `No ${GUARD_CHECK} check from the default-branch guard exists on ${sha} for pull request #${Number(prNumber)}. A missing guard result blocks review and merge.`,
        { sha },
      );
    }
    trusted.sort((a, b) => Number(b.record.check_id) - Number(a.record.check_id));
    const latest = trusted[0];
    const details = { sha, checkId: latest.check.id, runId: latest.run.id };
    if (latest.run.status !== "completed" || latest.run.conclusion !== "success" ||
        latest.job.status !== "completed" || latest.job.conclusion !== "success") {
      return blocked(`The default-branch guard workflow run ${latest.run.id} has not completed successfully.`, details);
    }
    // Approvals arrive after the default-branch guard has run. Only a trusted
    // record saying that approval alone was missing may be rechecked live.
    const approvalPending =
      latest.record.conclusion === "failure" &&
      latest.record.approval_pending === true &&
      latest.check.status === "completed" &&
      latest.check.conclusion === "failure";
    if (!approvalPending && (
      latest.record.conclusion !== "success" ||
      latest.check.status !== "completed" ||
      latest.check.conclusion !== "success"
    )) {
      return blocked(
        `The latest trusted ${GUARD_CHECK} check on ${sha} is not successful (${latest.record.conclusion || "unknown"}).`,
        details,
      );
    }

    // A newer guard run for this head may still be evaluating, or may have
    // failed before publishing. Do not reuse an older success in that case.
    const newer = await newerGuardProblem({ get, pages, base, workflow, defaultBranch, sha, pr, latest });
    if (newer) return blocked(newer, details);

    // Recheck protected changes so a later approval unblocks the head and a
    // dismissed approval blocks it again.
    if (approvalPending || latest.record.approval_dependent === true) {
      const { inspectPullRequest } = await import("./enforce_rules_base_guard.mjs");
      const current = await inspectPullRequest({ pr, repo, token, fetchImpl });
      if (!current.result.ok) {
        return blocked(
          "The current pull request does not pass the default-branch guard: " + current.result.errors.join(" "),
          details,
        );
      }
    }

    const again = await get(`${base}/pulls/${Number(prNumber)}`);
    if (again?.head?.sha !== sha) {
      return blocked("Pull request head changed while checking the guard.", { sha: again?.head?.sha });
    }
    return { ok: true, ...details, reason: `Trusted ${GUARD_CHECK} succeeded on ${sha}.` };
  } catch (err) {
    return blocked(`Could not verify ${GUARD_CHECK}; failing closed: ${err.message}`);
  }
}

async function newerGuardProblem({ pages, base, defaultBranch, sha, pr, latest }) {
  // The workflow's run-name records the triggering head SHA.
  const expectedTitle = `Enforce rules guard ${sha}`;
  const created = latest.run.created_at;
  if (!created || Number.isNaN(Date.parse(created))) {
    throw new Error("guard workflow run creation time is unavailable");
  }
  const filter = encodeURIComponent(`>=${created}`);
  const runs = await pages(
    `${base}/actions/workflows/enforce-rules-guard.yml/runs?event=workflow_run&branch=${encodeURIComponent(defaultBranch)}&created=${filter}&exclude_pull_requests=true`,
    "workflow_runs",
  );
  // GitHub limits filtered workflow-run searches to 1,000 results.
  if (runs.length >= 1000) throw new Error("too many guard workflow runs to verify");
  const matches = runs.filter(
    (r) => r.display_title === expectedTitle && r.path === GUARD_WORKFLOW_PATH && r.event === "workflow_run",
  );
  matches.sort((a, b) => Number(b.id) - Number(a.id));
  if (matches.length) {
    const newest = matches[0];
    if (Number(newest.id) > Number(latest.run.id)) {
      return `Newer default-branch guard run ${newest.id} for ${sha} has no current trusted result for pull request #${pr.number} (${newest.conclusion || newest.status || "unknown"}).`;
    }
  }
  return "";
}

function resolveToken(env) {
  if (env.GH_TOKEN || env.GITHUB_TOKEN) return env.GH_TOKEN || env.GITHUB_TOKEN;
  try {
    return execFileSync("gh", ["auth", "token"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return "";
  }
}

async function main() {
  const args = process.argv.slice(2);
  let prNumber = "";
  let expectedSha = "";
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--sha" && args[i + 1]) expectedSha = args[++i];
    else if (!prNumber && /^\d+$/.test(args[i])) prNumber = args[i];
    else {
      console.error("Usage: node tools/enforce_rules_review_gate.mjs <pr-number> [--sha <expected-head>]");
      process.exit(2);
    }
  }
  if (!prNumber) {
    console.error("Usage: node tools/enforce_rules_review_gate.mjs <pr-number> [--sha <expected-head>]");
    process.exit(2);
  }
  const result = await checkGuardGate({
    repo: process.env.GITHUB_REPOSITORY || "Jayesh-Gaming-World/Game-Arena",
    prNumber,
    expectedSha,
    token: resolveToken(process.env),
  });
  console.log(JSON.stringify(result));
  process.exit(result.ok ? 0 : 1);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
