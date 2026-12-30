#!/usr/bin/env node
// Resolves which pull request reviewers are trusted approvers for
// enforce-rules, using the single config in tools/maintainer-approvers.json
// (feedback #365). Workflows cannot read the private contributor table that
// records the maintainer role, so the trusted source is GitHub access.
//
//   node tools/maintainer_approvers.mjs <reviews-pages.json> <output.json>
//
// Writes a JSON array of trusted reviewer logins. A lookup that fails for a
// reason other than "not a collaborator" / "not a member" (HTTP 404) fails the
// step, so an API problem never silently counts or ignores an approval.

import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { fetchWithRetry, cliRetryDeps } from "./github-api-retry.mjs";
import { parseLifecycleOwner } from "./approved_contributor_gate.mjs";
import { changedPaths, PROTECTED_PATHS, PROTECTED_PREFIXES } from "./check_pr_rules.mjs";

export const CONFIG_PATH = new URL("./maintainer-approvers.json", import.meta.url);
export const SOURCES = ["collaborator-permission", "team", "logins"];

export function loadApproverConfig(path = CONFIG_PATH) {
  const config = JSON.parse(readFileSync(path, "utf8"));
  if (!SOURCES.includes(config.source)) {
    throw new Error("maintainer-approvers.json: source must be one of " + SOURCES.join(", "));
  }
  return config;
}

const loginOf = (review) => String(review?.user?.login ?? "").trim();

/**
 * A bot account is never a human maintainer: reviews whose user.type is Bot,
 * or whose login ends in [bot], are ignored (decision: agents post verdicts
 * as the GitHub App, never through a maintainer's account).
 */
export function isBotReview(review) {
  const type = String(review?.user?.type ?? "").trim().toLowerCase();
  return type === "bot" || /\[bot\]$/i.test(loginOf(review));
}

/** Reviewers whose latest decisive review is APPROVED (candidates for a lookup). */
export function approvingReviewers(reviews) {
  const list = Array.isArray(reviews) ? reviews : [];
  const byLogin = new Map();
  for (const review of list) {
    const login = loginOf(review);
    if (!login || isBotReview(review)) continue;
    const state = String(review?.state ?? "").toUpperCase();
    if (state === "COMMENTED" || state === "PENDING") continue;
    const key = login.toLowerCase();
    const time = Date.parse(review?.submitted_at ?? "") || 0;
    const prev = byLogin.get(key);
    if (!prev || time > prev.time || (time === prev.time && Number(review?.id ?? 0) >= Number(prev.review?.id ?? 0))) {
      byLogin.set(key, { login, time, review });
    }
  }
  return [...byLogin.values()]
    .filter((v) => String(v.review?.state ?? "").toUpperCase() === "APPROVED")
    .map((v) => v.login);
}

async function getJson(path, { token, api }, deps) {
  const url = api.replace(/\/+$/, "") + "/" + path.replace(/^\/+/, "");
  const res = await fetchWithRetry(url, {
    headers: {
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "Game-Arena-CI",
      ...(token ? { Authorization: "Bearer " + token } : {}),
    },
  }, deps);
  if (res.status === 404) return null;
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error("GET " + url + " failed: HTTP " + res.status + " " + body.slice(0, 200));
  }
  return res.json();
}

export async function isTrustedApprover(login, config, ctx, deps = {}) {
  if (/\[bot\]$/i.test(login)) return false;
  const user = encodeURIComponent(login);
  if (config.source === "logins") {
    return (config.logins ?? []).some((l) => String(l).trim().toLowerCase() === login.toLowerCase());
  }
  if (config.source === "team") {
    const [org, slug] = String(config.team ?? "").split("/");
    if (!org || !slug) throw new Error("maintainer-approvers.json: team must be <org>/<team-slug>");
    const m = await getJson(`orgs/${org}/teams/${slug}/memberships/${user}`, ctx, deps);
    return Boolean(m && m.state === "active");
  }
  const p = await getJson(`repos/${ctx.repo}/collaborators/${user}/permission`, ctx, deps);
  if (!p) return false;
  const allowed = (config.collaboratorPermissions ?? ["admin", "maintain"]).map((s) => String(s).toLowerCase());
  return allowed.includes(String(p.permission ?? "").toLowerCase());
}

export async function resolveTrustedApprovers(reviews, config, ctx, deps = {}, extraLogins = "") {
  const trusted = [];
  const candidates = new Set(approvingReviewers(reviews));
  const extras = Array.isArray(extraLogins) ? extraLogins : [extraLogins];
  for (const login of extras) {
    const clean = String(login ?? "").trim();
    if (clean && !/\[bot\]$/i.test(clean)) candidates.add(clean);
  }
  for (const login of candidates) {
    if (await isTrustedApprover(login, config, ctx, deps)) trusted.push(login);
  }
  return trusted;
}

async function main() {
  const [reviewsFile, out, filesFile] = process.argv.slice(2);
  if (!reviewsFile || !out) {
    console.error("usage: maintainer_approvers.mjs <reviews-pages.json> <output.json>");
    process.exit(2);
  }
  try {
    const pages = JSON.parse(readFileSync(reviewsFile, "utf8"));
    const reviews = (Array.isArray(pages) ? pages.flat() : []).filter(Boolean);
    const config = loadApproverConfig();
    const ctx = {
      repo: process.env.REPO || process.env.GITHUB_REPOSITORY || "",
      token: process.env.GH_TOKEN || process.env.GITHUB_TOKEN || "",
      api: process.env.GITHUB_API_URL || "https://api.github.com",
    };
    const changed = filesFile ? changedPaths(JSON.parse(readFileSync(filesFile, "utf8")).flat()) : [];
    const protectedChange = changed.some((p) => PROTECTED_PATHS.includes(p) || PROTECTED_PREFIXES.some((prefix) => p.startsWith(prefix)));
    const owner = protectedChange ? parseLifecycleOwner(process.env.PR_BODY) : null;
    const extras = protectedChange ? [owner?.valid ? owner.login : "", process.env.PR_AUTHOR ?? ""] : [];
    const trusted = await resolveTrustedApprovers(reviews, config, ctx, cliRetryDeps(process.env), extras);
    writeFileSync(out, JSON.stringify(trusted) + "\n");
  } catch (err) {
    console.log("::error::maintainer approver lookup failed: " + err.message);
    process.exit(1);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
