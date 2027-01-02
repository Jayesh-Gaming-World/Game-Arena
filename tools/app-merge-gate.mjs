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
//      agent that drove the review is not the PR's fixer/owner actor for that
//      head). Maintainers may merge their own PRs (feedback #485), so the merge
//      driver does not have to be independent; the reviewer does.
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
  trailingTitleFeedbackId,
} from "./check_pr_rules.mjs";
import { resolveTrustedApprovers } from "./maintainer_approvers.mjs";
import { shadowReviewVerdict, isMergeAppDrivingAgentIndependent, MERGE_APP_LOGIN } from "./review_verdict.mjs";

// The push workflow has the commit message but no pull_request context.
export function mergeSubject(pr) {
  const feedback = trailingTitleFeedbackId(pr.title);
  const label = `PR #${pr.number}`;
  return Number.isSafeInteger(feedback) && feedback > 0
    ? `(${label}) (Feedback #${feedback})` : label;
}

export const MANDATORY_CHECKS = ["enforce-rules", "security", "game-performance", "watchdog"];
export const REQUIRED_CHECKS = [...MANDATORY_CHECKS, "plan", "ci-admission"];
export const OPTIONAL_SKIPPED = new Set([
  "production-alias",
  "notify-green",
  "check-pr-conflicts",
  "contributor-approval-label",
  "security-backend",
]);
export const HOLD_LABELS = new Set(["hold", "do-not-merge", "wip", "conflict:main"]);

const FULL_SHA = /^[0-9a-f]{40}$/i;
const REVIEW_DRIVER = /\bdriven by [\w-]+\(([\w-]+)\)/i;

/**
 * App approvals that do not name the agent that drove them cannot prove
 * independence, so they are dropped. Change requests always stay.
 */
export function independentAppReviews(reviews = [], context = {}) {
  return (Array.isArray(reviews) ? reviews : []).filter((review) => {
    if (String(review?.user?.login ?? "").toLowerCase() !== MERGE_APP_LOGIN) return true;
    if (String(review?.state ?? "").toUpperCase() !== "APPROVED") return true;
    const drivingActor = REVIEW_DRIVER.exec(review?.body ?? "")?.[1];
    return Boolean(drivingActor) && isMergeAppDrivingAgentIndependent({ ...context, drivingActor });
  });
}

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

  const context = { trustedApprovers, authorLogin, ownerLogin, ownerActor, fixerActor, builderActors };
  const verdict = shadowReviewVerdict(independentAppReviews(reviews, context), wantHead, authorLogin, context);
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

async function main() {
  const args = process.argv.slice(2);
  const get = (flag) => {
    const i = args.indexOf(flag);
    return i >= 0 ? args[i + 1] : "";
  };
  const prNumber = Number(get("--pr"));
  const headSha = get("--head");
  const drivingActor = get("--driving-actor");
  const fixerActor = get("--fixer-actor");
  const fixesMain = get("--fixes-main") === "true";
  const dryRun = args.includes("--dry-run");
  const repo = process.env.GITHUB_REPOSITORY || "Jayesh-Gaming-World/Game-Arena";
  const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN || "";
  if (!Number.isInteger(prNumber) || prNumber <= 0) throw new Error("--pr must be a positive integer.");
  if (!FULL_SHA.test(headSha)) throw new Error("--head must be a 40-character SHA.");
  if (!token) throw new Error("GITHUB_TOKEN (minted from GAME_ARENA_MERGE_APP_ID / GAME_ARENA_MERGE_APP_PRIVATE_KEY) is required.");

  const [owner, name] = repo.split("/");
  const pr = await gh(`/repos/${repo}/pulls/${prNumber}`, token);
  const [checksResp, reviews, files, mainRuns] = await Promise.all([
    gh(`/repos/${repo}/commits/${headSha}/check-runs?per_page=100`, token),
    gh(`/repos/${repo}/pulls/${prNumber}/reviews?per_page=100`, token),
    gh(`/repos/${repo}/pulls/${prNumber}/files?per_page=100`, token),
    gh(`/repos/${repo}/actions/workflows/lobby-smoke.yml/runs?branch=main&event=push&per_page=5`, token),
  ]);
  const latestMain = (mainRuns?.workflow_runs ?? [])[0];
  const mainGreen = Boolean(latestMain && latestMain.status === "completed" && latestMain.conclusion === "success");
  const approversConfig = JSON.parse(readFileSync(resolve(process.cwd(), "tools/maintainer-approvers.json"), "utf8"));
  const parsedOwner = parseLifecycleOwner(pr?.body ?? "");
  const trustedApprovers = await resolveTrustedApprovers(
    reviews,
    approversConfig,
    { owner, repo: name, token },
    {},
    parsedOwner?.valid ? parsedOwner.login : ""
  );

  const decision = evaluateAppMergeGate({
    pr,
    headSha,
    checkRuns: checksResp?.check_runs ?? [],
    reviews,
    files,
    trustedApprovers,
    mainGreen,
    fixesMain,
    fixerActor,
  });
  console.log(JSON.stringify({ prNumber, headSha, drivingActor, fixesMain, ...decision }, null, 2));
  if (!decision.allowed) {
    process.exitCode = 1;
    return;
  }
  if (dryRun) {
    console.log("Dry run passed; skipping merge.");
    return;
  }
  const merged = await gh(`/repos/${repo}/pulls/${prNumber}/merge`, token, {
    method: "PUT",
    body: { sha: headSha, merge_method: "merge", commit_title: mergeSubject(pr) },
  });
  console.log(JSON.stringify({ merged: merged?.merged, sha: merged?.sha, message: merged?.message }));
}

if (import.meta.url === pathToFileURL(process.argv[1] || "").href) {
  main().catch((err) => {
    console.error(err?.message || err);
    process.exit(1);
  });
}
