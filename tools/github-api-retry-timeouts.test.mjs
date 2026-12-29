// Feedback #307: every job using GitHub API retries must outlive its retry budget,
// so an exhausted rate limit is reported as an infrastructure failure.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createRequire } from "node:module";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import {
  DEFAULT_BUDGET_MS, RETRY_BUDGET_ENV, INFRA_MESSAGE, RateLimitError,
  parseRetryBudgetMs, cliRetryDeps, fetchWithRetry, getPages,
} from "./github-api-retry.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const yaml = createRequire(new URL("../client/package.json", import.meta.url))("js-yaml");
const HELPER = "tools/github-api-retry.mjs";

function isFile(p) {
  try { return statSync(path.join(root, p)).isFile(); } catch { return false; }
}

function dependencies(text, from) {
  const out = new Set();
  for (const m of text.matchAll(/(?:from\s*|import\s*\(?\s*|require\s*\(\s*)["']([^"']+)["']/g)) {
    if (!m[1].startsWith(".")) continue;
    const p = path.posix.normalize(path.posix.join(path.posix.dirname(from), m[1]));
    if (isFile(p)) out.add(p);
  }
  for (const m of text.matchAll(/(?:^|[\s"'\x60=;&|(])((?:\.\/)?(?:tools|scripts|\.github)\/[A-Za-z0-9_.\/-]+)/g)) {
    const p = path.posix.normalize(m[1]);
    if (isFile(p)) out.add(p);
    else for (const n of ["action.yml", "action.yaml"]) {
      const action = path.posix.join(p, n);
      if (isFile(action)) out.add(action);
    }
  }
  return [...out].filter((p) =>
    /\.(?:mjs|cjs|js|py|sh|ts|ya?ml)$/.test(p) &&
    !/(?:\.test\.|\.browser\.)/.test(p) &&
    !p.startsWith(".github/workflows/"));
}

function usesHelper(step, file) {
  const text = (step.run || "") + "\n " + (step.uses || "");
  const queue = dependencies(text, file);
  const seen = new Set();
  while (queue.length) {
    const p = queue.shift();
    if (seen.has(p)) continue;
    seen.add(p);
    if (p === HELPER) return true;
    queue.push(...dependencies(readFileSync(path.join(root, p), "utf8"), p));
  }
  return false;
}

function loadWorkflows() {
  const result = {};
  for (const f of readdirSync(path.join(root, ".github/workflows")).sort()) {
    if (!/\.ya?ml$/.test(f)) continue;
    const file = ".github/workflows/" + f;
    result[file] = yaml.load(readFileSync(path.join(root, file), "utf8"));
  }
  return result;
}

function checkTimeouts(workflows) {
  const found = [];
  for (const [file, doc] of Object.entries(workflows)) {
    for (const [name, job] of Object.entries(doc.jobs || {})) {
      for (const step of job.steps || []) {
        if (!usesHelper(step, file)) continue;
        const label = file + ": " + name + " / " + (step.name || step.id || "step");
        const env = { ...doc.env, ...job.env, ...step.env };
        const budget = parseRetryBudgetMs(env[RETRY_BUDGET_ENV]);
        const timeout = job["timeout-minutes"];
        assert.equal(typeof timeout, "number", label + " must set a numeric job timeout-minutes");
        assert.ok(timeout * 60000 > budget,
          label + ": timeout-minutes " + timeout + " must be greater than the retry budget of " + budget / 60000 + " minutes");
        if (step["timeout-minutes"] !== undefined) {
          const stepTimeout = step["timeout-minutes"];
          assert.equal(typeof stepTimeout, "number", label + " must set a numeric step timeout-minutes");
          assert.ok(stepTimeout * 60000 > budget,
            label + ": step timeout-minutes must be greater than the retry budget");
        }
        found.push({ file, name, label, timeout, budget });
      }
    }
  }
  return found;
}

test("every workflow job using the GitHub API retry helper has a timeout greater than its retry budget", () => {
  const workflows = loadWorkflows();
  const found = checkTimeouts(workflows);
  for (const name of ["Check PR rules", "Check priority labels were applied by the maintainer"]) {
    assert.ok(found.some((f) => f.file === ".github/workflows/lobby-smoke.yml" &&
      f.name === "enforce-rules" && f.label.endsWith("/ " + name)), "detects enforce-rules step: " + name);
  }
  const job = workflows[".github/workflows/lobby-smoke.yml"].jobs["enforce-rules"];
  assert.equal(job["timeout-minutes"], 12);
  assert.equal(parseRetryBudgetMs(job.env[RETRY_BUDGET_ENV]), 8 * 60000);
});

test("the timeout check detects direct and indirect helper use and rejects insufficient timeouts", () => {
  for (const run of ["node tools/github-api-retry.mjs --paginate-slurp x", "node tools/ci-priority-lane.mjs check-labels"]) {
    const workflows = { "test.yml": { jobs: { example: { "timeout-minutes": 5, steps: [{ run }] } } } };
    assert.throws(() => checkTimeouts(workflows), /must be greater than the retry budget/);
    const job = workflows["test.yml"].jobs.example;
    job["timeout-minutes"] = DEFAULT_BUDGET_MS / 60000;
    assert.throws(() => checkTimeouts(workflows), /must be greater than the retry budget/);
    delete job["timeout-minutes"];
    assert.throws(() => checkTimeouts(workflows), /must set a numeric job timeout/);
    job["timeout-minutes"] = 20;
    assert.equal(checkTimeouts(workflows).length, 1);
  }
});

const limited = (seconds) => new Response("API rate limit exceeded", {
  status: 429, headers: { "retry-after": String(seconds) },
});

function temp(t) {
  const dir = mkdtempSync(path.join(tmpdir(), "github-api-retry-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("CLI retry budget is shared across pages and workflow steps", async (t) => {
  const dir = temp(t);
  const env = {
    GITHUB_ACTIONS: "true", RUNNER_TEMP: dir, GITHUB_RUN_ID: "1",
    GITHUB_RUN_ATTEMPT: "1", GITHUB_JOB: "enforce-rules",
    [RETRY_BUDGET_ENV]: "8",
  };
  let time = 0;
  const waits = [];
  const clock = { now: () => time, sleep: async (ms) => { waits.push(ms); time += ms; }, log() {} };
  const replies = [
    limited(180), new Response("[]", { status: 200, headers: { link: '<https://api.github.com/next>; rel="next"' } }),
    limited(180), new Response("[]", { status: 200 }),
    limited(120), new Response("[]", { status: 200 }),
    limited(1),
  ];
  const fetchImpl = async () => replies.shift();

  const first = cliRetryDeps(env);
  assert.equal(first.budgetMs, 8 * 60000);
  await getPages("first", {}, { ...first, ...clock, fetchImpl });
  assert.deepEqual(waits, [180000, 180000]);

  // A later step starts a new process and continues with the same budget.
  const second = cliRetryDeps(env);
  await fetchWithRetry("https://api.github.com/x", {}, { ...second, ...clock, fetchImpl });
  assert.equal(second.retryBudget.read(), 8 * 60000);
  await assert.rejects(
    fetchWithRetry("https://api.github.com/x", {}, { ...second, ...clock, fetchImpl }),
    (err) => err instanceof RateLimitError && err.message.startsWith(INFRA_MESSAGE),
  );
  assert.equal(time, 8 * 60000);

  // A rerun or a different job gets a fresh budget.
  assert.equal(cliRetryDeps({ ...env, GITHUB_RUN_ATTEMPT: "2" }).retryBudget.read(), 0);
  assert.equal(cliRetryDeps({ ...env, GITHUB_JOB: "other" }).retryBudget.read(), 0);
});

test("retry budget configuration uses the default or rejects invalid values", () => {
  assert.equal(parseRetryBudgetMs(undefined), DEFAULT_BUDGET_MS);
  assert.equal(parseRetryBudgetMs("8"), 480000);
  assert.equal(parseRetryBudgetMs("0"), 0);
  for (const value of ["", "-1", "abc", "Infinity", "1e3"]) {
    assert.throws(() => parseRetryBudgetMs(value), new RegExp(RETRY_BUDGET_ENV));
  }
});

test("both enforce-rules CLI steps report the infra error when the shared budget is exhausted", async (t) => {
  const dir = temp(t);
  let requests = 0;
  const server = createServer((req, res) => {
    requests++;
    if (requests === 1) {
      res.writeHead(429, { "retry-after": "0.01" });
      res.end("API rate limit exceeded");
    } else if (requests === 2) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end("[]");
    } else {
      res.writeHead(429, { "retry-after": "60" });
      res.end("API rate limit exceeded");
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const api = "http://127.0.0.1:" + server.address().port;
  const env = {
    PATH: process.env.PATH,
    GITHUB_ACTIONS: "true", RUNNER_TEMP: dir, GITHUB_RUN_ID: "2",
    GITHUB_RUN_ATTEMPT: "1", GITHUB_JOB: "enforce-rules",
    [RETRY_BUDGET_ENV]: "8",
    GH_TOKEN: "test-token", GITHUB_API_URL: api,
    REPO: "owner/repo", PR_NUMBER: "1",
    PR_LABELS: JSON.stringify([{ name: "priority:high" }]),
  };
  // Redirect every request to the local server, including the priority label check.
  const preload = path.join(dir, "preload.mjs");
  writeFileSync(preload, [
    "const original = globalThis.fetch;",
    "globalThis.fetch = (url, options) => {",
    "  const target = new URL(url);",
    "  return original(process.env.GITHUB_API_URL + target.pathname + target.search, options);",
    "};",
  ].join("\n"));
  const run = (args, extra = {}) => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["--import", pathToFileURL(preload).href, ...args], {
      cwd: root, env: { ...env, ...extra }, timeout: 10000,
    });
    let output = "";
    child.stdout.on("data", (d) => { output += d; });
    child.stderr.on("data", (d) => { output += d; });
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, output }));
  });

  assert.equal((await run(["tools/github-api-retry.mjs", "--paginate-slurp", "files"])).code, 0);
  assert.equal(cliRetryDeps(env).retryBudget.read(), 10);
  cliRetryDeps(env).retryBudget.write(8 * 60000);

  for (const args of [
    ["tools/github-api-retry.mjs", "--paginate-slurp", "files"],
    ["tools/ci-priority-lane.mjs", "check-labels"],
  ]) {
    const result = await run(args);
    assert.equal(result.code, 1, result.output);
    assert.ok(result.output.includes(INFRA_MESSAGE), result.output);
  }

  // A configured smaller budget also applies to the first rate-limited request.
  const result = await run(["tools/github-api-retry.mjs", "--paginate-slurp", "files"], {
    [RETRY_BUDGET_ENV]: "0.5", GITHUB_JOB: "fresh",
  });
  assert.equal(result.code, 1, result.output);
  assert.ok(result.output.includes(INFRA_MESSAGE), result.output);
});
