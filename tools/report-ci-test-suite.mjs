#!/usr/bin/env node
// Lightweight, zero-dependency CI telemetry reporter for Game Arena Test Suites.
// Parses JUnit XML (from pytest or node --test) or accepts suite-level timing flags,
// enriches each test case with its plain-English description and GitHub file:line
// from backend/app/test_suites_catalog.json (generated at build time, not in git;
// generated fresh here when missing), and POSTs to /api/dev/test-suites/ingest.
//
// HARD SAFETY RULE: This script NEVER fails a CI check. If the secret/URL is unset
// or if the upload fails for any reason, it logs a concise message and exits 0.

import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const REPO_ROOT = fileURLToPath(new URL("..", import.meta.url));
const DEFAULT_CATALOG_PATH = join(REPO_ROOT, "backend/app/test_suites_catalog.json");

function decodeXmlEntities(text) {
  return String(text || "")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

function parseAttributes(attrText) {
  const attrs = {};
  const re = /([A-Za-z_][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let m;
  while ((m = re.exec(attrText)) !== null) {
    attrs[m[1]] = decodeXmlEntities(m[2] ?? m[3] ?? "");
  }
  return attrs;
}

export function parseJunitXml(xmlText) {
  const cases = [];
  const text = String(xmlText || "");
  const tcRegex = /<testcase\b([^>]*?)(?:\/>|>([\s\S]*?)<\/testcase>)/g;
  let match;
  while ((match = tcRegex.exec(text)) !== null) {
    const attrs = parseAttributes(match[1]);
    const body = match[2] || "";
    const name = attrs.name || "unnamed";
    const classname = attrs.classname || "";
    const file = attrs.file || "";
    const line = attrs.line ? Number(attrs.line) : null;
    const durationSec = attrs.time ? Number(attrs.time) : 0;
    const durationMs = Number.isFinite(durationSec) ? Math.max(0, Math.round(durationSec * 1000)) : 0;

    let status = "passed";
    let errorSummary = null;
    const failMatch = body.match(/<(failure|error)\b([^>]*)>([\s\S]*?)<\/\1>/);
    const skipMatch = body.match(/<skipped\b([^>]*)(?:\/>|>([\s\S]*?)<\/skipped>)/);
    if (failMatch) {
      status = "failed";
      const failAttrs = parseAttributes(failMatch[2]);
      const msg = failAttrs.message || decodeXmlEntities(failMatch[3]).trim();
      errorSummary = msg.replace(/\s+/g, " ").trim().slice(0, 400) || "Test failed";
    } else if (skipMatch) {
      status = "skipped";
    }

    cases.push({
      name,
      classname,
      file,
      line: Number.isFinite(line) && line > 0 ? line : null,
      status,
      duration_ms: durationMs,
      error_summary: errorSummary,
    });
  }
  return cases;
}

export function loadCatalogIndex(catalogPath = DEFAULT_CATALOG_PATH, suiteName = "") {
  const byId = new Map();
  const byName = new Map();
  const byTail = new Map();
  let cleanup = null;
  if (!catalogPath || !existsSync(catalogPath)) {
    // Feedback #381: the catalog is generated at build time and not stored in
    // git, so a CI checkout may not have it. Generate a fresh copy to a
    // temporary file; if that fails, raw JUnit names still work.
    const fresh = catalogPath === DEFAULT_CATALOG_PATH ? generateCatalogToTemp() : null;
    if (!fresh) return { byId, byName, byTail };
    catalogPath = fresh.path;
    cleanup = fresh.dir;
  }
  try {
    const cat = JSON.parse(readFileSync(catalogPath, "utf8"));
    const suites = suiteName
      ? (cat.suites || []).filter((s) => s.suite_name === suiteName)
      : (cat.suites || []);
    for (const suite of suites) {
      for (const t of suite.tests || []) {
        byId.set(t.test_id, t);
        if (!byName.has(t.test_name)) byName.set(t.test_name, t);
        const tail = t.test_name.split("::").pop();
        if (tail && !byTail.has(tail)) byTail.set(tail, t);
      }
    }
  } catch {
    // Ignore corrupt or missing catalog; raw JUnit names still work.
  } finally {
    if (cleanup) rmSync(cleanup, { recursive: true, force: true });
  }
  return { byId, byName, byTail };
}

function generateCatalogToTemp() {
  try {
    const dir = mkdtempSync(join(tmpdir(), "test-catalog-report-"));
    const path = join(dir, "test_suites_catalog.json");
    const generator = join(REPO_ROOT, "tools/generate-test-catalog.mjs");
    const run = spawnSync(process.execPath, [generator, path], { cwd: REPO_ROOT, encoding: "utf8", timeout: 120000 });
    if (run.status === 0 && existsSync(path)) return { dir, path };
    rmSync(dir, { recursive: true, force: true });
  } catch {
    // Never fail CI.
  }
  return null;
}

export function enrichTestCase(tc, index) {
  const baseName = tc.name.replace(/\[.*\]$/, ""); // Strip pytest parametrize suffix for catalog lookup
  const match =
    (tc.file && index.byId.get(`${tc.file}::${tc.name}`)) ||
    (tc.file && index.byId.get(`${tc.file}::${baseName}`)) ||
    index.byName.get(tc.name) ||
    index.byName.get(baseName) ||
    index.byTail.get(tc.name) ||
    index.byTail.get(baseName) ||
    null;

  const filePath = match?.file_path || tc.file || "";
  const lineNumber = match?.line_number || tc.line || null;
  const testId = match?.test_id || (filePath ? `${filePath}::${tc.name}` : tc.classname ? `${tc.classname}::${tc.name}` : tc.name);
  const description = match?.description || tc.name;

  return {
    test_id: testId,
    test_name: tc.name,
    description,
    file_path: filePath,
    line_number: lineNumber,
    status: tc.status,
    duration_ms: tc.duration_ms,
    error_summary: tc.error_summary,
  };
}

/**
 * Resolve the numeric GitHub Actions job id for the current job.
 *
 * GitHub Actions does not set GITHUB_JOB_ID (GITHUB_JOB is the YAML job key),
 * so the reporter looks the job up through the Actions jobs API using the
 * workflow token. Jobs are matched by display name: GITHUB_JOB, the --suite
 * name, or a matrix name that starts with "<GITHUB_JOB> (". Returns 0 when the
 * id cannot be resolved (no token, API error, ambiguous match); the backend
 * then reconciles the row with the Sync GitHub row for the same run and suite.
 * Never throws, so telemetry can never fail a CI check.
 */
export async function resolveGithubJobId(options = {}, env = process.env, fetchImpl = fetch) {
  const explicit = Number(env.GITHUB_JOB_ID || options.jobId || 0);
  if (Number.isFinite(explicit) && explicit > 0) return explicit;
  const runId = String(env.GITHUB_RUN_ID || options.runId || "").trim();
  const repo = String(env.GITHUB_REPOSITORY || "").trim();
  const token = String(env.GITHUB_TOKEN || env.GH_TOKEN || "").trim();
  if (!runId || !repo || !token) return 0;
  const api = String(env.GITHUB_API_URL || "https://api.github.com").replace(/\/+$/, "");
  const attempt = String(env.GITHUB_RUN_ATTEMPT || "1").trim() || "1";
  const url = api + "/repos/" + repo + "/actions/runs/" + encodeURIComponent(runId) + "/attempts/" + encodeURIComponent(attempt) + "/jobs?per_page=100";
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8_000);
    const res = await fetchImpl(url, {
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: "Bearer " + token,
        "User-Agent": "Game-Arena-CI-Metrics",
        "X-GitHub-Api-Version": "2022-11-28",
      },
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (!res.ok) return 0;
    const jobs = (await res.json())?.jobs;
    if (!Array.isArray(jobs)) return 0;
    const candidates = [env.GITHUB_JOB, options.suite].map((v) => String(v || "").trim()).filter(Boolean);
    for (const candidate of candidates) {
      const exact = jobs.filter((j) => String(j?.name || "").trim() === candidate);
      if (exact.length === 1) return Number(exact[0].id) || 0;
      const matrix = jobs.filter((j) => String(j?.name || "").trim().startsWith(candidate + " ("));
      if (exact.length === 0 && matrix.length === 1) return Number(matrix[0].id) || 0;
    }
    return 0;
  } catch {
    return 0;
  }
}

export function buildPayload(options, env = process.env) {
  const suiteName = options.suite;
  const suiteType = options.type || "ui";
  const index = loadCatalogIndex(options.catalog || DEFAULT_CATALOG_PATH, suiteName);

  let tests = [];
  if (options.junit && existsSync(options.junit)) {
    const rawCases = parseJunitXml(readFileSync(options.junit, "utf8"));
    // Deduplicate parametrized/repeated test_ids by keeping full name when needed.
    const seen = new Set();
    for (const raw of rawCases) {
      const enriched = enrichTestCase(raw, index);
      let tid = enriched.test_id;
      if (seen.has(tid)) {
        tid = `${tid}::${raw.name}`;
        if (seen.has(tid)) tid = `${tid}#${seen.size}`;
      }
      seen.add(tid);
      tests.push({ ...enriched, test_id: tid });
    }
  }

  const testsPassed = tests.filter((t) => t.status === "passed").length;
  const testsFailed = tests.filter((t) => t.status === "failed").length;
  const testsSkipped = tests.filter((t) => t.status === "skipped").length;
  const testsTotal = tests.length;

  let status = options.status || (testsFailed > 0 ? "failed" : "passed");
  if (status === "success") status = "passed";
  if (status === "failure") status = "failed";

  let durationMs = options.durationMs ? Number(options.durationMs) : 0;
  if (!durationMs && options.startedAt) {
    const startMs = Date.parse(options.startedAt);
    if (Number.isFinite(startMs)) durationMs = Math.max(0, Date.now() - startMs);
  }
  if (!durationMs && tests.length) {
    durationMs = tests.reduce((sum, t) => sum + (t.duration_ms || 0), 0);
  }

  const repo = env.GITHUB_REPOSITORY || "Jayesh-Gaming-World/Game-Arena";
  const runId = Number(env.GITHUB_RUN_ID || options.runId || 0);
  const jobId = Number(options.resolvedJobId || env.GITHUB_JOB_ID || options.jobId || 0) || 0;
  const runUrl = options.runUrl || (runId ? `https://github.com/${repo}/actions/runs/${runId}` : "");
  const branch = env.GITHUB_HEAD_REF || env.GITHUB_REF_NAME || "";
  const prMatch = (env.GITHUB_REF || "").match(/^refs\/pull\/(\d+)\//);
  const prNumber = options.prNumber ? Number(options.prNumber) : prMatch ? Number(prMatch[1]) : null;

  return {
    suite_name: suiteName,
    suite_type: suiteType,
    workflow_name: env.GITHUB_WORKFLOW || options.workflow || "Lobby startup",
    github_run_id: runId,
    github_job_id: jobId,
    run_url: runUrl,
    branch,
    pr_number: prNumber,
    commit_sha: env.GITHUB_SHA || "",
    status,
    queue_ms: Number(options.queueMs || 0),
    duration_ms: Math.max(0, Math.round(durationMs)),
    tests_total: testsTotal,
    tests_passed: testsPassed,
    tests_failed: testsFailed,
    tests_skipped: testsSkipped,
    started_at: options.startedAt || null,
    completed_at: new Date().toISOString(),
    tests,
  };
}

function parseCliArgs(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => argv[++i];
    if (a === "--suite") opts.suite = next();
    else if (a === "--type") opts.type = next();
    else if (a === "--junit") opts.junit = next();
    else if (a === "--status") opts.status = next();
    else if (a === "--duration-ms") opts.durationMs = next();
    else if (a === "--started-at") opts.startedAt = next();
    else if (a === "--catalog") opts.catalog = next();
    else if (a === "--workflow") opts.workflow = next();
    else if (a === "--dry-run") opts.dryRun = true;
  }
  return opts;
}

async function main() {
  const opts = parseCliArgs(process.argv.slice(2));
  if (!opts.suite) {
    console.log("[ci-metrics] Skipping: --suite is required.");
    return;
  }
  const baseUrl = (process.env.GAME_ARENA_CI_METRICS_URL || "").trim().replace(/\/+$/, "");
  const secret = (process.env.CI_TEST_METRICS_SECRET || "").trim();
  const resolvedJobId = await resolveGithubJobId(opts, process.env);
  const payload = buildPayload({ ...opts, resolvedJobId }, process.env);

  if (opts.dryRun) {
    console.log(JSON.stringify(payload, null, 2));
    return;
  }
  if (!baseUrl || !secret) {
    console.log(`[ci-metrics] Skipping upload for "${opts.suite}" (GAME_ARENA_CI_METRICS_URL or CI_TEST_METRICS_SECRET not set).`);
    return;
  }
  if (!payload.github_run_id) {
    console.log(`[ci-metrics] Skipping upload for "${opts.suite}" (GITHUB_RUN_ID not set).`);
    return;
  }

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10_000);
    const res = await fetch(`${baseUrl}/api/dev/test-suites/ingest`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-CI-Metrics-Secret": secret,
      },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (!res.ok) {
      console.log(`[ci-metrics] Upload warning for "${opts.suite}": HTTP ${res.status} (continuing).`);
    } else {
      console.log(`[ci-metrics] Uploaded "${opts.suite}" (${payload.status}, ${payload.tests_total} tests, ${payload.duration_ms}ms).`);
    }
  } catch (err) {
    console.log(`[ci-metrics] Upload skipped for "${opts.suite}" due to error: ${err?.message || err} (continuing).`);
  }
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
  await main();
}
