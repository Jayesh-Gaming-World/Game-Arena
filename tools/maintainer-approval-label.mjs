#!/usr/bin/env node
// Reconciles the contributor approval label after a green main push.
// Uses only GitHub API metadata and the approval logic of enforce-rules.
import { pathToFileURL } from "node:url";
import { changedPaths, maintainerApprovedCurrentHead, parseLifecycleOwner } from "./check_pr_rules.mjs";
import { isTrustedApprover, loadApproverConfig, resolveTrustedApprovers } from "./maintainer_approvers.mjs";
import { cliRetryDeps, fetchWithRetry } from "./github-api-retry.mjs";

export const LABEL = "approval:contributor";
export const LEGACY_LABEL = "needs-maintainer-approval";
export const COLOR = "D93F0B";
const SENSITIVE_FILES = new Set([
  "AGENTS.md", "CONTRIBUTING.md", "docs/ci.md", "docs/pr-lifecycle-claims.md",
  ".github/CODEOWNERS", "tools/check_pr_rules.mjs", "tools/approved_contributor_gate.mjs",
  "tools/maintainer_approvers.mjs", "tools/maintainer-approvers.json",
  "tools/review_verdict.mjs", "tools/pr-owner-labels.mjs", "tools/maintainer-approval-label.mjs",
  "backend/app/distributed_review.py", "backend/app/maintainer_merge.py",
  "backend/app/app_merge.py",
  "backend/app/maintainer_ci.py", "backend/app/pr_lifecycle.py",
  "backend/app/pr_workflow.py", "backend/app/workflow_backfill.py", "backend/app/workflow_evidence.py",
  "backend/app/pr_repair_provenance.py", "backend/app/auth.py",
  "backend/app/api_security.py", "backend/app/contributors.py",
  "backend/app/feedback_access.py", "backend/app/feedback_mcp.py",
  "backend/app/mcp_oauth.py", "backend/app/gateway_auth.py",
  "backend/app/agent_management.py",
]);
const SENSITIVE_PREFIXES = ["docs/agents/", "docs/skillsets/bot-admin/",
  "backend/app/agent_skillsets/", ".github/workflows/", ".github/actions/"];

export function ruleFileChanges(files) {
  return changedPaths(files).filter(p => SENSITIVE_FILES.has(p) ||
    SENSITIVE_PREFIXES.some(prefix => p.startsWith(prefix)));
}

export function needsMaintainerApproval({ files = [], reviews = [], headSha = "", trustedApprovers = [], author = "", owner = "", incompleteFiles = false } = {}) {
  if (!incompleteFiles && ruleFileChanges(files).length === 0) return false;
  if (!String(author ?? "").trim()) return true;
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
    readInstruction: async (path, ref) => decodeInstructionContent(await call("GET",
      "contents/" + path.split("/").map(encodeURIComponent).join("/") + "?ref=" + ref)),
    listOpen: () => pages("pulls?state=open"),
    listFiles: (n) => pages("pulls/" + n + "/files"),
    listReviews: (n) => pages("pulls/" + n + "/reviews"),
    async mainSha() { return (await call("GET", "commits/main")).sha; },
    async add(n) {
      try { await call("GET", "labels/" + encodeURIComponent(LABEL)); }
      catch (err) {
        if (err.status !== 404) throw err;
        try { await call("POST", "labels", { name: LABEL, color: COLOR, description: "Contributor approval required for sensitive changes" }); }
        catch (createError) { if (createError.status !== 422) throw createError; }
      }
      await call("POST", "issues/" + n + "/labels", { labels: [LABEL] });
    },
    async remove(n, label = LABEL) {
      try {
        await call("DELETE", "issues/" + n + "/labels/" + encodeURIComponent(label));
      } catch (err) {
        if (err.status !== 404) throw err;
      }
    },
  };
}

/** Recompute from live data, so a stale event never decides the label. */
export async function syncLabel(n, { client, resolveApprovers, isMaintainer = async () => false, assertMainCurrent = async () => true, canWrite = true, log = console.log }) {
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
      // A failed author lookup must not classify a maintainer as a contributor.
      const maintainer = await isMaintainer(author);
      if (!maintainer) {
        try {
          const reviews = await client.listReviews(n);
          const trustedApprovers = await resolveApprovers(reviews, owner.valid ? owner.login : "");
          needed = needsMaintainerApproval({ files, reviews, headSha: pr.head?.sha, trustedApprovers, author, owner: owner.valid ? owner.login : "", incompleteFiles });
        } catch (err) {
          // An unknown review state keeps a contributor's label.
          needed = true;
          approvalError = err;
        }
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
    if (action !== "none") {
      if (!await assertMainCurrent()) return { number: n, action: "stale-main" };
      if (action === "add") await client.add(n);
      else await client.remove(n);
      changed = true;
    }
    if (live.labels.some(label => (typeof label === "string" ? label : label.name) === LEGACY_LABEL)) {
      if (!await assertMainCurrent()) return { number: n, action: "stale-main" };
      await client.remove(n, LEGACY_LABEL);
      changed = true;
    }
    if (action === "none") {
      if (approvalError) throw approvalError;
      return { number: n, action: changed ? "updated" : "none" };
    }
    // Read again after writing to repair a race with another run.
  }
  throw new Error("#" + n + ": approval label did not settle after repeated changes");
}

async function main() {
  const env = process.env;
  if (env.GITHUB_EVENT_NAME !== "push" || env.GITHUB_REF !== "refs/heads/main")
    throw new Error("Contributor approval labeling runs only on main pushes");
  const ctx = { repo: env.GITHUB_REPOSITORY, token: env.GITHUB_TOKEN,
    api: env.GITHUB_API_URL || "https://api.github.com" };
  const deps = cliRetryDeps(env);
  const client = createClient(ctx, deps);
  const config = loadApproverConfig();
  const expectedSha = env.GITHUB_SHA;
  const current = async () => (await client.mainSha()) === expectedSha;
  if (!expectedSha || !await current()) {
    console.log("Main advanced; contributor approval scan skipped");
    return;
  }
  const pulls = await client.listOpen();
  let scanned = 0;
  let failed = 0;
  for (const pr of pulls) {
    if (!await current()) { console.log("Main advanced; stopping contributor approval scan"); break; }
    if (pr.base?.ref !== "main") continue;
    scanned++;
    try {
      await syncLabel(pr.number, {
        client, assertMainCurrent: current,
        isMaintainer: login => isTrustedApprover(login, config, ctx, deps),
        resolveApprovers: (reviews, owner) => resolveTrustedApprovers(reviews, config, ctx, deps, owner),
      });
    } catch (err) {
      failed++;
      console.error("::warning title=Contributor approval label::#" + pr.number + ": " + String(err?.message ?? err).replace(/\r?\n/g, " "));
    }
  }
  console.log(`Contributor approval scan: scanned=${scanned} warnings=${failed}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error("::error title=Contributor approval label::" + String(err?.message ?? err).replace(/\r?\n/g, " "));
    process.exitCode = 1;
  });
}
