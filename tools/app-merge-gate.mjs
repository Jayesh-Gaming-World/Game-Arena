#!/usr/bin/env node
// Gated merge executor for GitHub App game-arena-vs-merge-bot[bot]
// (App ID 6481788, installation 199830389; feedback #440).
//
// Re-verifies every merge gate against live GitHub evidence before calling
// PUT /repos/{owner}/{repo}/pulls/{pr_number}/merge with sha=head_sha:
//   1. PR is open, ready (not draft), mergeable, and not held by label.
//   2. Live PR head SHA equals the requested exact head_sha.
//   3. Exact-head CI is green: all four mandatory checks (enforce-rules,
//      security, game-performance, watchdog) plus plan and ci-admission passed,
//      and no selected check failed or is pending.
//   4. Independent code review approved on exact head_sha (via shadowReviewVerdict,
//      recognizing game-arena-vs-merge-bot[bot] as a separate principal when the
//      driving agent is not the PR's fixer/owner actor for that head).
//   5. Protected-file human approval gate (requiresHumanApproval +
//      maintainerApprovedCurrentHead from tools/check_pr_rules.mjs) is satisfied
//      whenever required; bot/App reviews never count as human approval.
//   6. Upstream main is green on its latest push Lobby startup run, unless
//      fixes_main is true.

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
  requiresHumanApproval,
  maintainerApprovedCurrentHead,
  parseLifecycleOwner,
} from "./check_pr_rules.mjs";
import { resolveTrustedApprovers } from "./maintainer_approvers.mjs";
import { shadowReviewVerdict, MERGE_APP_LOGIN } from "./review_verdict.mjs";

export const MANDATORY_CHECKS = ["enforce-rules", "security", "game-performance", "watchdog"];
export const REQUIRED_CHECKS = [...MANDATORY_CHECKS, "plan", "ci-admission"];
export const OPTIONAL_SKIPPED = new Set([
  "production-alias",
  "notify-green",
  "check-pr-conflicts",
  "contributor-approval-label",
  "security-backend",
  "security-backend (${{ matrix.shard }})",
  "post-merge-owner-labels",
  "post-merge-test-catalog",
  "post-merge-test-catalog / regenerate-test-catalog",
]);
export const HOLD_LABELS = new Set(["hold", "do-not-merge", "wip", "conflict:main"]);

const FULL_SHA = /^[0-9a-f]{40}$/i;

export function latestChecksByName(checkRuns = []) {
  const latest = new Map();
  for (const run of Array.isArray(checkRuns) ? checkRuns : []) {
    const name = String(run?.name ?? "").trim();
    if (!name) continue;
    const t = Date.parse(run?.completed_at ?? run?.started_at ?? "") || 0;
    const prev = latest.get(name);
    if (!prev || t >= prev.time) {
      latest.set(name, {
        name,
        status: String(run?.status ?? "").toLowerCase(),
        conclusion: String(run?.conclusion ?? "").toLowerCase(),
        time: t,
      });
    }
  }
  return latest;
}

export function evaluateAppMergeGate({
  pr,
  headSha,
  checkRuns = [],
  reviews = [],
  files = [],
  trustedApprovers = [],
  mainGreen = false,
  fixesMain = false,
  drivingActor = "",
  fixerActor = "",
  builderActors = [],
} = {}) {
  const reasons = [];
  const wantHead = String(headSha ?? "").trim().toLowerCase();
  if (!FULL_SHA.test(wantHead)) {
    return { allowed: false, reasons: ["head_sha must be a 40-character commit SHA."] };
  }
  if (!pr || typeof pr !== "object") {
    return { allowed: false, reasons: ["Pull request metadata is missing."] };
  }
  if (pr.state !== "open") reasons.push(`PR state is "${pr.state ?? "unknown"}", expected "open".`);
  if (pr.draft !== false) reasons.push("PR is a draft.");
  if (pr.mergeable !== true) reasons.push(`PR is not mergeable (mergeable=${String(pr.mergeable)}).`);
  const liveHead = String(pr?.head?.sha ?? "").trim().toLowerCase();
  if (liveHead !== wantHead) {
    reasons.push(`Live PR head ${liveHead || "missing"} does not match requested head_sha ${wantHead}.`);
  }
  const labels = (Array.isArray(pr.labels) ? pr.labels : [])
    .map((l) => String(l?.name ?? l ?? "").trim().toLowerCase());
  const held = labels.filter((l) => HOLD_LABELS.has(l));
  if (held.length) reasons.push(`PR is held by label(s): ${held.join(", ")}.`);

  // Exact-head CI verification
  const latest = latestChecksByName(checkRuns);
  for (const name of REQUIRED_CHECKS) {
    const check = latest.get(name);
    if (!check) {
      reasons.push(`Missing required check: ${name}.`);
    } else if (check.status !== "completed" || check.conclusion !== "success") {
      reasons.push(`Required check ${name} is not green (${check.status}/${check.conclusion || "none"}).`);
    }
  }
  for (const [name, check] of latest.entries()) {
    if (REQUIRED_CHECKS.includes(name)) continue;
    if (check.status !== "completed") {
      reasons.push(`Selected check ${name} is still ${check.status || "pending"}.`);
    } else if (check.conclusion !== "success" && !(OPTIONAL_SKIPPED.has(name) && check.conclusion === "skipped")) {
      reasons.push(`Selected check ${name} did not succeed (${check.conclusion || "none"}).`);
    }
  }

  // Ownership + independent review verdict
  const authorLogin = String(pr?.user?.login ?? "").trim().toLowerCase();
  const parsedOwner = parseLifecycleOwner(pr?.body ?? "");
  const ownerLogin = parsedOwner?.valid ? parsedOwner.login.toLowerCase() : "";
  const ownerActor = parsedOwner?.valid ? parsedOwner.actor.toLowerCase() : "";
  if (!authorLogin) reasons.push("PR author login is missing.");
  if (!ownerLogin) reasons.push("PR Lifecycle-Owner header is missing or malformed.");

  if (!drivingActor || !fixerActor || drivingActor === ownerActor || drivingActor === fixerActor ||
      builderActors.includes(drivingActor)) {
    reasons.push("A verified independent review and independent merge driver are required.");
  }
  const verdict = shadowReviewVerdict(reviews, wantHead, authorLogin, {
    trustedApprovers,
    authorLogin,
    ownerLogin,
    ownerActor,
    drivingActor,
    fixerActor,
    builderActors,
  });
  if (verdict !== "approved") {
    reasons.push(
      verdict === "changes"
        ? "Independent review requested changes on this head."
        : `No approved independent review verdict on head ${wantHead} (including ${MERGE_APP_LOGIN}).`
    );
  }

  // Protected-file human approval gate (bot/App reviews never count)
  const needsHuman = requiresHumanApproval(files, {
    author: authorLogin,
    owner: ownerLogin,
    trustedApprovers,
  });
  if (needsHuman && !maintainerApprovedCurrentHead(reviews, wantHead, trustedApprovers, authorLogin, ownerLogin)) {
    reasons.push("Protected or sensitive files require an independent human maintainer APPROVED review on this head.");
  }

  // Upstream main health gate
  if (!fixesMain && !mainGreen) {
    reasons.push("Upstream main is not green on its latest push Lobby startup run (set fixes_main=true only for a main fix).");
  }

  return { allowed: reasons.length === 0, reasons, verdict, needsHuman };
}

async function gh(path, token, { method = "GET", body } = {}) {
  const res = await fetch(`https://api.github.com${path}`, {
    redirect: "error",
    method,
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${token}`,
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "game-arena-app-merge-gate",
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { /* plain text */ }
  if (!res.ok) {
    const msg = json?.message || text || `HTTP ${res.status}`;
    throw new Error(`GitHub API ${method} ${path} failed (${res.status}): ${msg}`);
  }
  return json;
}

// The server has verified a complete, successful Lobby run for this exact
// head. Ignore only skipped placeholders in a separate rules-only suite.
// A partial suite, failed rules job or unknown skipped check stays blocking.
export function checksForMerge(checks, head, runId) {
  if (!Array.isArray(checks) || !Number.isSafeInteger(runId) || runId <= 0 ||
      checks.some(c => c.head_sha !== head || !c.check_suite?.id)) throw Error("Incomplete check evidence.");
  const suites = new Map();
  for (const check of checks) {
    const id = check.check_suite.id;
    if (!suites.has(id)) suites.set(id, []);
    suites.get(id).push(check);
  }
  const full = checks.filter(c => c.details_url?.includes("/actions/runs/" + runId + "/job/") &&
    c.app?.slug === "github-actions");
  const required = [...REQUIRED_CHECKS, "security-node", "security-prepare"].filter(n => n !== "enforce-rules");
  if (!required.every(n => full.some(c => c.name === n && c.status === "completed" && c.conclusion === "success"))) {
    throw Error("Missing full verified Lobby run.");
  }
  const placeholders = new Set();
  for (const suite of suites.values()) {
    const skipped = suite.filter(c => c.name !== "enforce-rules");
    if (suite.every(c => c.app?.slug === "github-actions" && c.status === "completed") &&
        suite.some(c => c.name === "enforce-rules" && c.conclusion === "success") &&
        required.every(n => skipped.some(c => c.name === n)) &&
        skipped.every(c => c.conclusion === "skipped" && (required.includes(c.name) || OPTIONAL_SKIPPED.has(c.name)))) {
      for (const c of skipped) placeholders.add(c);
    }
  }
  return checks.filter(c => !placeholders.has(c));
}

async function authorize(pr, head, generation, actor, mode) {
  const url = new URL(process.env.ACTIONS_ID_TOKEN_REQUEST_URL);
  const audience = ["game-arena", "merge", pr, head, generation, actor, mode].join(":");
  url.searchParams.set("audience", audience);
  const oidc = await fetch(url, { redirect: "error", headers: {
    Authorization: "Bearer " + process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN,
  }});
  if (!oidc.ok) throw Error("Workflow identity unavailable.");
  const { value } = await oidc.json();
  const path = [pr, head, generation, actor, mode].join("/");
  const response = await fetch("https://game-arena-live.vercel.app/api/ci/app-merge/" + path, {
    redirect: "error", headers: { Authorization: "Bearer " + value },
  });
  if (!response.ok) throw Error("Game Arena did not verify the Merge role, reservation and gates.");
  const proof = await response.json();
  if (proof.allowed !== true || !proof.fixer_actor || !Number.isSafeInteger(proof.ci_run_id)) {
    throw Error("Invalid merge authorization.");
  }
  return proof;
}

async function main() {
  const env = process.env;
  const prNumber = Number(env.PR_NUMBER);
  const headSha = env.HEAD_SHA;
  const drivingActor = env.DRIVING_ACTOR;
  const generation = env.GENERATION;
  const dryRun = process.argv[2] !== "--execute";
  const repo = env.GITHUB_REPOSITORY;
  const token = env.GITHUB_TOKEN;
  if (repo !== "Jayesh-Gaming-World/Game-Arena" || !token || env.GITHUB_REF !== "refs/heads/main" ||
      !Number.isSafeInteger(prNumber) || prNumber <= 0 || !FULL_SHA.test(headSha) ||
      !/^[1-9][0-9]*$/.test(generation || "") || !/^[a-z0-9-]{1,32}$/.test(drivingActor || "")) {
    throw Error("Invalid workflow or missing merge inputs.");
  }
  if (!dryRun && (env.INSTALLATION_ID !== "199830389" || env.APP_SLUG !== "game-arena-vs-merge-bot")) {
    throw Error("Unexpected GitHub App installation.");
  }
  const mode = !dryRun || env.REQUIRE_ACTION === "true" ? "execute" : "dry";
  const verify = () => authorize(prNumber, headSha, generation, drivingActor, mode);
  const proof = await verify();
  const fixerActor = proof.fixer_actor;
  const pr = await gh(`/repos/${repo}/pulls/${prNumber}`, token);
  const [checksResp, reviews, files, mainRuns] = await Promise.all([
    gh(`/repos/${repo}/commits/${headSha}/check-runs?per_page=100`, token),
    gh(`/repos/${repo}/pulls/${prNumber}/reviews?per_page=100`, token),
    gh(`/repos/${repo}/pulls/${prNumber}/files?per_page=100`, token),
    gh(`/repos/${repo}/actions/workflows/lobby-smoke.yml/runs?branch=main&event=push&per_page=5`, token),
  ]);
  if (pr.base?.ref !== "main" || checksResp.total_count !== checksResp.check_runs?.length ||
      checksResp.total_count >= 100 || !Array.isArray(files) || files.length !== pr.changed_files ||
      !Array.isArray(reviews) || reviews.length >= 100) throw Error("Incomplete PR evidence.");
  const latestMain = (mainRuns?.workflow_runs ?? [])[0];
  const mainGreen = Boolean(latestMain && latestMain.head_sha === pr.base.sha && latestMain.status === "completed" && latestMain.conclusion === "success");
  const approversConfig = JSON.parse(readFileSync(resolve(process.cwd(), "tools/maintainer-approvers.json"), "utf8"));
  const parsedOwner = parseLifecycleOwner(pr?.body ?? "");
  const trustedApprovers = await resolveTrustedApprovers(
    reviews,
    approversConfig,
    { repo, token },
    {},
    parsedOwner?.valid ? parsedOwner.login : ""
  );

  const decision = evaluateAppMergeGate({
    pr,
    headSha,
    checkRuns: checksForMerge(checksResp.check_runs, headSha, proof.ci_run_id),
    reviews,
    files,
    trustedApprovers,
    mainGreen,
    drivingActor,
    fixerActor,
  });
  console.log(JSON.stringify({ prNumber, headSha, drivingActor, dryRun, ...decision }, null, 2));
  if (!decision.allowed) {
    process.exitCode = 1;
    return;
  }
  if (dryRun) {
    console.log("Dry run passed; skipping merge.");
    return;
  }
  const finalProof = await verify();
  if (finalProof.ci_run_id !== proof.ci_run_id || finalProof.fixer_actor !== fixerActor) {
    throw Error("Merge evidence changed during verification.");
  }
  const merged = await gh(`/repos/${repo}/pulls/${prNumber}/merge`, token, {
    method: "PUT",
    body: { sha: headSha, merge_method: "merge" },
  });
  if (merged?.merged !== true) throw Error("GitHub did not confirm the merge.");
  console.log(JSON.stringify({ merged: merged?.merged, sha: merged?.sha, message: merged?.message }));
}

if (import.meta.url === pathToFileURL(process.argv[1] || "").href) {
  main().catch((err) => {
    console.error(err?.message || err);
    process.exit(1);
  });
}
