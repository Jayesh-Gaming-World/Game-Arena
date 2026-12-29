#!/usr/bin/env node
// GitHub API calls from CI with rate-limit retries (feedback #305).
//
// A GitHub API rate limit (primary or secondary) must never fail a CI job as if
// the author broke something. Rate-limited responses (HTTP 429, or HTTP 403
// whose body or headers say rate limit / secondary limit / abuse) are retried:
// Retry-After is honored first, then x-ratelimit-reset, otherwise exponential
// backoff with jitter. Retries stop after a budget of about 12 minutes, and the
// job then fails with "infra: GitHub API rate limit". Any other error fails at once.
// GITHUB_API_RETRY_BUDGET_MINUTES overrides that budget for a job (feedback #307).
// CLI calls share one cumulative waiting budget across requests and job steps.
//
// CLI (GET, paginated, writes JSON pages like gh api --paginate --slurp):
//   node tools/github-api-retry.mjs --paginate-slurp repos/OWNER/REPO/pulls/1/files?per_page=100 > pages.json

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

export const DEFAULT_BUDGET_MS = 12 * 60 * 1000;
export const RETRY_BUDGET_ENV = "GITHUB_API_RETRY_BUDGET_MINUTES";
export const INFRA_MESSAGE = "infra: GitHub API rate limit";

const sleepDefault = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function header(headers, name) {
  if (!headers) return null;
  if (typeof headers.get === "function") return headers.get(name);
  const key = Object.keys(headers).find((k) => k.toLowerCase() === name);
  return key ? headers[key] : null;
}

export function isRateLimited(status, headers, body) {
  if (status === 429) return true;
  if (status !== 403) return false;
  const text = typeof body === "string" ? body : JSON.stringify(body ?? "");
  if (/rate limit|secondary limit|abuse detection/i.test(text)) return true;
  if (header(headers, "retry-after") != null) return true;
  if (String(header(headers, "x-ratelimit-remaining") ?? "") === "0") return true;
  return false;
}

export function retryDelayMs({ headers, attempt, now = Date.now(), random = Math.random, baseMs = 5000, maxDelayMs = 120000 }) {
  const retryAfter = header(headers, "retry-after");
  if (retryAfter != null && retryAfter !== "") {
    const seconds = Number(retryAfter);
    if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
    const date = Date.parse(retryAfter);
    if (Number.isFinite(date)) return Math.max(0, date - now);
  }
  const reset = Number(header(headers, "x-ratelimit-reset"));
  if (String(header(headers, "x-ratelimit-remaining") ?? "") === "0" && Number.isFinite(reset) && reset > 0) {
    return Math.max(1000, reset * 1000 - now + 1000);
  }
  const exp = Math.min(maxDelayMs, baseMs * 2 ** attempt);
  return Math.round(exp / 2 + random() * (exp / 2));
}

export class RateLimitError extends Error {
  constructor(message) {
    super(INFRA_MESSAGE + ": " + message);
    this.name = "RateLimitError";
    this.infra = true;
  }
}

export function parseRetryBudgetMs(value) {
  if (value === undefined) return DEFAULT_BUDGET_MS;
  const text = String(value).trim();
  const ms = Number(text) * 60 * 1000;
  if (!/^(?:\d+(?:\.\d+)?|\.\d+)$/.test(text) || !Number.isFinite(ms)) {
    throw new Error(RETRY_BUDGET_ENV + " must be a non-negative number of minutes");
  }
  return ms;
}

// One budget for every request made by CLI entry points in a workflow job.
export function cliRetryDeps(env = process.env) {
  const budgetMs = parseRetryBudgetMs(env[RETRY_BUDGET_ENV]);
  let waited = 0;
  const file = env.GITHUB_ACTIONS === "true" && env.RUNNER_TEMP
    ? join(env.RUNNER_TEMP, "github-api-retry-" + [env.GITHUB_RUN_ID || "", env.GITHUB_RUN_ATTEMPT || "", env.GITHUB_JOB || ""].map((v) => String(v).replace(/[^A-Za-z0-9_-]/g, "_")).join("-") + ".txt")
    : null;
  const retryBudget = {
    read() {
      if (!file) return waited;
      try {
        const text = readFileSync(file, "utf8");
        const value = Number(text);
        if (text.trim() === "" || !Number.isFinite(value) || value < 0) throw new Error("invalid shared GitHub API retry budget state");
        return value;
      } catch (err) {
        if (err.code === "ENOENT") return 0;
        throw err;
      }
    },
    write(value) {
      waited = value;
      if (file) writeFileSync(file, String(value));
    },
  };
  return { budgetMs, retryBudget };
}

export async function fetchWithRetry(url, options = {}, deps = {}) {
  const fetchImpl = deps.fetchImpl ?? fetch;
  const sleep = deps.sleep ?? sleepDefault;
  const now = deps.now ?? Date.now;
  const random = deps.random ?? Math.random;
  const budgetMs = deps.budgetMs ?? DEFAULT_BUDGET_MS;
  const retryBudget = deps.retryBudget;
  const log = deps.log ?? ((m) => console.error(m));
  const start = now();
  for (let attempt = 0; ; attempt++) {
    const res = await fetchImpl(url, options);
    if (res.ok) return res;
    const body = await res.clone().text().catch(() => "");
    if (!isRateLimited(res.status, res.headers, body)) return res;
    const delay = retryDelayMs({ headers: res.headers, attempt, now: now(), random });
    const elapsed = now() - start;
    const used = retryBudget ? retryBudget.read() : elapsed;
    if (used + delay > budgetMs) {
      throw new RateLimitError("still limited after " + Math.round(elapsed / 1000) + "s and " + (attempt + 1) + " attempt(s) for " + url);
    }
    log("GitHub API rate limit (HTTP " + res.status + "); retrying in " + Math.round(delay / 1000) + "s.");
    if (retryBudget) retryBudget.write(used + delay);
    await sleep(delay);
  }
}

export async function getPages(path, { token, api = "https://api.github.com" } = {}, deps = {}) {
  const pages = [];
  let url = path.startsWith("http") ? path : api.replace(/\/+$/, "") + "/" + path.replace(/^\/+/, "");
  while (url) {
    const res = await fetchWithRetry(url, {
      headers: {
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "Game-Arena-CI",
        ...(token ? { Authorization: "Bearer " + token } : {}),
      },
    }, deps);
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      throw Object.assign(new Error("GET " + url + " failed: HTTP " + res.status + " " + body.slice(0, 300)), { status: res.status });
    }
    pages.push(await res.json());
    const link = res.headers.get("link") || "";
    const next = link.split(",").map((p) => p.trim()).find((p) => /rel="next"/.test(p));
    url = next ? (next.match(/<([^>]+)>/) || [])[1] : null;
  }
  return pages;
}

async function main() {
  const [flag, path, out] = process.argv.slice(2);
  if (flag !== "--paginate-slurp" || !path) {
    console.error("usage: github-api-retry.mjs --paginate-slurp <path> [output-file]");
    process.exit(2);
  }
  try {
    const pages = await getPages(path, { token: process.env.GH_TOKEN || process.env.GITHUB_TOKEN, api: process.env.GITHUB_API_URL || "https://api.github.com" }, cliRetryDeps(process.env));
    const text = JSON.stringify(pages) + "\n";
    if (out) writeFileSync(out, text); else process.stdout.write(text);
  } catch (err) {
    if (err instanceof RateLimitError) console.log("::error title=" + INFRA_MESSAGE + "::" + err.message + ". This is an infrastructure failure, not an author failure.");
    else console.log("::error::" + err.message);
    process.exit(1);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
