#!/usr/bin/env node
// Keeps the existing needs-maintainer-approval label in sync (feedback #378).
// Uses only GitHub API metadata and the approval logic of enforce-rules.
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { changedPaths, maintainerApprovedCurrentHead, PROTECTED_PATHS, PROTECTED_PREFIXES, parseLifecycleOwner } from "./check_pr_rules.mjs";
import { loadRegistry } from "./pr-owner-labels.mjs";
import { loadApproverConfig, resolveTrustedApprovers } from "./maintainer_approvers.mjs";
import { RULE_FILES } from "./rules-sha.mjs";
import { cliRetryDeps, fetchWithRetry } from "./github-api-retry.mjs";

export const LABEL = "needs-maintainer-approval";
const RULES = [...RULE_FILES, "docs/bots"];
const DIRECTORIES = new Set(["docs/agents", "docs/bots", ".github"]);

export function ruleFileChanges(files) {
  return changedPaths(files).filter((p) =>
    RULES.some((rule) => DIRECTORIES.has(rule) ? p.startsWith(rule + "/") : p === rule) ||
    PROTECTED_PATHS.includes(p) || PROTECTED_PREFIXES.some((prefix) => p.startsWith(prefix)));
}

let cachedRegisteredAppLogins = null;
function registeredAppLogins() {
  if (cachedRegisteredAppLogins) return cachedRegisteredAppLogins;
  try {
    const reg = loadRegistry();
    const entries = reg?.owners instanceof Map ? [...reg.owners.values()] : Object.values(reg?.owners ?? {});
    cachedRegisteredAppLogins = new Set(
      entries
        .flatMap((entry) => (Array.isArray(entry?.identities) ? entry.identities : []))
        .map((v) => String(v ?? "").trim().toLowerCase())
        .filter((v) => v.endsWith("[bot]"))
    );
  } catch {
    cachedRegisteredAppLogins = new Set();
  }
  return cachedRegisteredAppLogins;
}

export function needsMaintainerApproval({ files = [], reviews = [], headSha = "", trustedApprovers = [], author = "", owner = "", incompleteFiles = false } = {}) {
  if (!incompleteFiles && ruleFileChanges(files).length === 0) return false;
  const who = String(author ?? "").trim();
  if (!who) return true;
  const login = who.toLowerCase();
  const ownerLogin = String(owner ?? "").trim().toLowerCase();
  const trusted = new Set((Array.isArray(trustedApprovers) ? trustedApprovers : []).map((value) => String(value ?? "").trim().toLowerCase()).filter(Boolean));
  const appAuthor = registeredAppLogins().has(login);
  // Rule-file PRs from an authorized maintainer no longer require separate human approval (#411).
  if (!incompleteFiles && ownerLogin && trusted.has(ownerLogin) && (appAuthor || (trusted.has(login) && login === ownerLogin))) {
    return false;
  }
  return !maintainerApprovedCurrentHead(reviews, headSha, trustedApprovers, author, owner);
}

export function labelAction(pr, needed) {
  const has = (Array.isArray(pr?.labels) ? pr.labels : [])
    .some((l) => String(typeof l === "string" ? l : l?.name ?? "").toLowerCase() === LABEL);
  if (needed && !has) return "add";
  if (!needed && has) return "remove";
  return "none";
}

export function createClient({ token, repo, api = "https://api.github.com" }, deps = {}) {
  if (!token) throw new Error("GITHUB_TOKEN is required");
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo ?? "")) throw new Error("GITHUB_REPOSITORY is required");
  async function call(method, path, body) {
    const url = api.replace(/\/+$/, "") + "/repos/" + repo + "/" + path;
    const res = await fetchWithRetry(url, {
      method,
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: "Bearer " + token,
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "Game-Arena-CI",
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }, deps);
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw Object.assign(new Error(method + " " + path + " failed: HTTP " + res.status + " " + text.slice(0, 200)), { status: res.status });
    }
    if (res.status === 204) return null;
    const text = await res.text();
    return text ? JSON.parse(text) : null;
  }
  async function pages(path) {
    const out = [];
    for (let page = 1; ; page++) {
      const batch = await call("GET", path + (path.includes("?") ? "&" : "?") + "per_page=100&page=" + page);
      if (!Array.isArray(batch)) throw new Error("Unexpected response from " + path);
      out.push(...batch);
      if (batch.length < 100) return out;
    }
  }
  return {
    getPull: (n) => call("GET", "pulls/" + n),
    listOpen: () => pages("pulls?state=open"),
    listFiles: (n) => pages("pulls/" + n + "/files"),
    listReviews: (n) => pages("pulls/" + n + "/reviews"),
    async add(n) {
      // Never create the label: it must already exist in the repository.
      await call("GET", "labels/" + encodeURIComponent(LABEL));
      await call("POST", "issues/" + n + "/labels", { labels: [LABEL] });
    },
    async remove(n) {
      try {
        await call("DELETE", "issues/" + n + "/labels/" + encodeURIComponent(LABEL));
      } catch (err) {
        if (err.status !== 404) throw err;
      }
    },
  };
}

/** Recompute from live data, so a stale event never decides the label. */
export async function syncLabel(n, { client, resolveApprovers, canWrite = true, log = console.log }) {
  let changed = false;
  let action = "none";
  for (let attempt = 0; attempt < 4; attempt++) {
    const pr = await client.getPull(n);
    if (pr.state !== "open") return { number: n, action: "closed" };
    const files = await client.listFiles(n);
    const incompleteFiles = typeof pr.changed_files === "number" && files.length < pr.changed_files;
    const author = pr.user?.login ?? "";
    const owner = parseLifecycleOwner(pr.body);
    let needed = false;
    let approvalError = null;
    if (incompleteFiles || ruleFileChanges(files).length > 0) {
      try {
        const reviews = await client.listReviews(n);
        const trustedApprovers = await resolveApprovers(reviews, [owner.valid ? owner.login : "", author]);
        needed = needsMaintainerApproval({ files, reviews, headSha: pr.head?.sha, trustedApprovers, author, owner: owner.valid ? owner.login : "", incompleteFiles });
      } catch (err) {
        // Fail closed: an unknown approval state keeps or adds the label.
        needed = true;
        approvalError = err;
      }
    }
    const live = await client.getPull(n);
    if (live.state !== "open") return { number: n, action: "closed" };
    if (live.head?.sha !== pr.head?.sha || live.base?.sha !== pr.base?.sha || live.body !== pr.body) continue;
    action = labelAction(live, needed);
    log("#" + n + " at " + String(pr.head?.sha ?? "").slice(0, 7) + ": " + LABEL + " " + action);
    if (!canWrite) {
      if (approvalError) throw approvalError;
      return { number: n, action, readOnly: true };
    }
    if (action === "none") {
      if (approvalError) throw approvalError;
      return { number: n, action: changed ? "updated" : "none" };
    }
    if (action === "add") await client.add(n);
    else await client.remove(n);
    changed = true;
    // Read again after writing to repair a race with another run.
  }
  throw new Error("#" + n + ": approval label did not settle after repeated changes");
}

export function isReadOnlyPull(pr, repo) {
  return !pr?.head?.repo?.full_name || pr.head.repo.full_name !== repo || pr.user?.login === "dependabot[bot]";
}

export async function selectPulls({ eventName, event = {}, repo }, client) {
  if (eventName === "pull_request" || eventName === "pull_request_review") {
    const n = event.pull_request?.number;
    if (!Number.isInteger(n) || n <= 0) throw new Error("The event has no pull request number");
    return { numbers: [n], canWrite: !isReadOnlyPull(event.pull_request, repo) };
  }
  if (["push", "schedule", "workflow_dispatch"].includes(eventName)) {
    const pulls = await client.listOpen();
    return { numbers: pulls.map((p) => p.number), canWrite: true };
  }
  throw new Error("Unsupported event: " + eventName);
}

async function main() {
  const env = process.env;
  const ctx = {
    repo: env.GITHUB_REPOSITORY,
    token: env.GITHUB_TOKEN,
    api: env.GITHUB_API_URL || "https://api.github.com",
  };
  const deps = cliRetryDeps(env);
  const client = createClient(ctx, deps);
  const config = loadApproverConfig();
  const event = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, "utf8"));
  const { numbers, canWrite } = await selectPulls({ eventName: env.GITHUB_EVENT_NAME, event, repo: ctx.repo }, client);
  for (const n of numbers) {
    try {
      await syncLabel(n, {
        client,
        canWrite,
        resolveApprovers: (reviews, extraLogins = []) => resolveTrustedApprovers(reviews, config, ctx, deps, extraLogins),
      });
    } catch (err) {
      console.error("::error title=Maintainer approval label::#" + n + ": " + String(err?.message ?? err).replace(/\r?\n/g, " "));
      process.exitCode = 1;
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error("::error title=Maintainer approval label::" + String(err?.message ?? err).replace(/\r?\n/g, " "));
    process.exitCode = 1;
  });
}
