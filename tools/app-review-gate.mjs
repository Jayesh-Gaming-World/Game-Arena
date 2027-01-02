#!/usr/bin/env node
// Gated review executor for GitHub App game-arena-vs-merge-bot[bot] (feedback #482).
//
// Posts one APPROVED or CHANGES_REQUESTED review on one exact head, so an
// independent agent can review without holding the App's private key. Both
// verdicts need an open, ready PR at that head, a named driver dispatched from
// its own GitHub account, and a driver that is neither the PR's Lifecycle-Owner
// actor nor its fixer. Approval also needs a mergeable, unheld PR with green CI.
// The default is a dry run. Only --execute writes, and it never retries.

import { pathToFileURL } from "node:url";
import { parseLifecycleOwner } from "./check_pr_rules.mjs";
import { HOLD_LABELS, REQUIRED_CHECKS } from "./app-merge-gate.mjs";
import { isMergeAppDrivingAgentIndependent, MERGE_APP_LOGIN, MERGE_APP_OWNER_LOGIN } from "./review_verdict.mjs";

// Keep in step with "Dedicated review and merge GitHub App" in AGENTS.md.
export const APP_REVIEW_DRIVERS = {
  vsundramurthy: ["grok-bot", "chatgpt", "claude"],
  jayeshvenkat: ["grok-bot"],
};
export const EVENTS = { approved: "APPROVE", changes_requested: "REQUEST_CHANGES" };
const STATES = { approved: "APPROVED", changes_requested: "CHANGES_REQUESTED" };
export const MAX_BODY = 20000;
const FULL_SHA = /^[0-9a-f]{40}$/;
const MAX_PAGES = 10;
const lower = (v) => String(v ?? "").trim().toLowerCase();

/**
 * Problems with exact-head CI. Draft and description-only runs add "skipped"
 * entries beside the real result, so a skip never hides or replaces a result.
 * A required check that only ever skipped is still missing.
 */
export function ciProblems(checkRuns) {
  const problems = [];
  const latest = new Map();
  for (const run of checkRuns) {
    const name = String(run?.name ?? "").trim();
    if (run?.status !== "completed") {
      problems.push(`Check ${name} is still ${run?.status || "pending"}.`);
      continue;
    }
    if (run.conclusion === "skipped") continue;
    const time = Date.parse(run.completed_at ?? "") || 0;
    const previous = latest.get(name);
    // On a tie, keep the worse result.
    if (!previous || time > previous.time || (time === previous.time && run.conclusion !== "success")) {
      latest.set(name, { time, conclusion: run.conclusion });
    }
  }
  for (const name of REQUIRED_CHECKS) {
    if (!latest.has(name)) problems.push(`Missing required check: ${name}.`);
  }
  for (const [name, { conclusion }] of latest) {
    if (conclusion !== "success") problems.push(`Check ${name} did not succeed (${conclusion || "none"}).`);
  }
  return problems;
}

export function evaluateAppReviewGate({
  pr, headSha, verdict, body, checkRuns = [], reviews = [],
  dispatcher = "", drivingActor = "", fixerActor = "",
} = {}) {
  const reasons = [];
  const head = lower(headSha);
  const login = lower(dispatcher);
  const driver = lower(drivingActor);
  const fixer = lower(fixerActor);
  if (!FULL_SHA.test(head)) reasons.push("head_sha must be a 40-character commit SHA.");
  if (!Object.hasOwn(EVENTS, verdict ?? "")) reasons.push("verdict must be approved or changes_requested.");
  const text = String(body ?? "").trim();
  if (!text) reasons.push("A review needs written findings.");
  if (text.length > MAX_BODY) reasons.push(`Review text is over ${MAX_BODY} characters.`);

  const drivers = Object.hasOwn(APP_REVIEW_DRIVERS, login) ? APP_REVIEW_DRIVERS[login] : [];
  if (!drivers.includes(driver)) {
    reasons.push(`${login || "unknown"} (${driver || "no actor"}) is not an eligible App review driver.`);
  }
  if (!fixer) reasons.push("fixer_actor is required.");

  if (pr?.state !== "open") reasons.push("PR is not open.");
  if (pr?.draft !== false) reasons.push("PR is a draft.");
  if (lower(pr?.head?.sha) !== head) reasons.push("PR head moved. Review the new head.");
  const author = lower(pr?.user?.login);
  const owner = parseLifecycleOwner(pr?.body ?? "");
  const ownerLogin = owner?.valid ? lower(owner.login) : "";
  const ownerActor = owner?.valid ? lower(owner.actor) : "";
  if (author !== MERGE_APP_OWNER_LOGIN || ownerLogin !== MERGE_APP_OWNER_LOGIN) {
    reasons.push(`This App reviews only pull requests authored and owned by ${MERGE_APP_OWNER_LOGIN}.`);
  }
  if (!isMergeAppDrivingAgentIndependent({
    drivingActor: driver, fixerActor: fixer, ownerActor, authorLogin: author, ownerLogin,
  })) {
    reasons.push("The driving agent cannot review its own work.");
  }

  const decisive = reviews
    .filter((r) => lower(r?.user?.login) === MERGE_APP_LOGIN && lower(r?.commit_id) === head &&
      ["APPROVED", "CHANGES_REQUESTED", "DISMISSED"].includes(r?.state))
    .sort((a, b) => String(a.submitted_at).localeCompare(String(b.submitted_at)) || a.id - b.id);
  if (decisive.length && decisive.at(-1).state === STATES[verdict]) {
    reasons.push("The App already gave this verdict on this head.");
  }

  if (verdict === "approved") {
    if (pr?.mergeable !== true) reasons.push("PR is not confirmed mergeable.");
    const held = (pr?.labels ?? []).map((l) => lower(l?.name)).filter((l) => HOLD_LABELS.has(l));
    if (held.length) reasons.push(`PR is held by label: ${held.join(", ")}.`);
    reasons.push(...ciProblems(checkRuns));
  }
  return { allowed: reasons.length === 0, reasons };
}

export function reviewBody({ dispatcher, drivingActor, headSha, body }) {
  return `Review by ${MERGE_APP_LOGIN}, driven by ${lower(dispatcher)}(${lower(drivingActor)}). ` +
    `Head: ${lower(headSha)}\n\n${String(body).trim()}`;
}

async function request(url, token, options = {}) {
  const res = await fetch(url, {
    ...options,
    redirect: "error",
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${token}`,
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "game-arena-app-review-gate",
    },
  });
  if (!res.ok) throw new Error(`GitHub ${options.method ?? "GET"} failed (${res.status}).`);
  return res.json();
}

/** Read every page, and fail rather than judge a partial list. */
export async function readAll(get, path, pick = (page) => page) {
  const rows = [];
  for (let page = 1; page <= MAX_PAGES; page++) {
    const batch = pick(await get(`${path}?per_page=100&page=${page}`));
    if (!Array.isArray(batch)) throw new Error("GitHub returned incomplete evidence.");
    rows.push(...batch);
    if (batch.length < 100) return rows;
  }
  throw new Error("Too much evidence to verify safely.");
}

export async function run(env, { execute = false, fetchJson = request } = {}) {
  const prNumber = Number(env.PR_NUMBER);
  if (!Number.isInteger(prNumber) || prNumber <= 0) throw new Error("PR_NUMBER must be a positive integer.");
  if (!env.GITHUB_TOKEN) throw new Error("GITHUB_TOKEN is required.");
  const base = `https://api.github.com/repos/${env.GITHUB_REPOSITORY}`;
  const get = (path) => fetchJson(base + path, env.GITHUB_TOKEN);
  const input = {
    headSha: lower(env.HEAD_SHA), verdict: env.VERDICT, body: env.REVIEW_BODY,
    dispatcher: env.GITHUB_TRIGGERING_ACTOR, drivingActor: env.DRIVING_ACTOR, fixerActor: env.FIXER_ACTOR,
  };
  if (!FULL_SHA.test(input.headSha)) throw new Error("HEAD_SHA must be a 40-character commit SHA.");
  const [checkRuns, reviews] = await Promise.all([
    readAll(get, `/commits/${input.headSha}/check-runs`, (page) => page?.check_runs),
    readAll(get, `/pulls/${prNumber}/reviews`),
  ]);
  // Read the PR last so a head that moved meanwhile is caught.
  const pr = await get(`/pulls/${prNumber}`);
  const decision = evaluateAppReviewGate({ ...input, pr, checkRuns, reviews });
  if (!decision.allowed || !execute) return { ...decision, posted: false };
  const review = await fetchJson(`${base}/pulls/${prNumber}/reviews`, env.GITHUB_TOKEN, {
    method: "POST",
    body: JSON.stringify({ commit_id: input.headSha, event: EVENTS[input.verdict], body: reviewBody(input) }),
  });
  if (review?.state !== STATES[input.verdict] || lower(review?.commit_id) !== input.headSha ||
      lower(review?.user?.login) !== MERGE_APP_LOGIN) {
    throw new Error("The posted review does not match the request. Check the PR before trying again.");
  }
  return { ...decision, posted: true, url: review.html_url };
}

if (import.meta.url === pathToFileURL(process.argv[1] || "").href) {
  run(process.env, { execute: process.argv.includes("--execute") })
    .then((result) => {
      console.log(JSON.stringify(result, null, 2));
      if (!result.allowed) process.exitCode = 1;
    })
    .catch((error) => { console.error(error.message); process.exitCode = 1; });
}
