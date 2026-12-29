#!/usr/bin/env node
// PR owner labeler (feedback #350).
//
// Reads docs/bots/owners.yml from the default branch, reads each open pull
// request's Lifecycle-Owner line, applies the registered actor:* label, and
// keeps one owner-tagged note per head for pull requests that are drafts,
// conflict with main, or whose current head has a ci-needs-main or ci-stopped
// note. It fails when the line is missing, malformed, or names an unregistered
// pair. It pushes nothing and dispatches no workflow, so it starts no CI run.
//
// Only Node built-ins are used.

import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { parseLifecycleOwner } from "./approved_contributor_gate.mjs";

export const REGISTRY_PATH = "docs/bots/owners.yml";
export const ACTOR_LABEL_PREFIX = "actor:";
export const NOTE_MARKER_PREFIX = "<!-- pr-owner-note:";

// ---------------------------------------------------------------------------
// Registry
// ---------------------------------------------------------------------------

function stripComment(line) {
  // Comments start at a # that begins the line or follows whitespace.
  const m = /(^|\s)#/.exec(line);
  return (m ? line.slice(0, m.index) : line).replace(/\s+$/, "");
}

/**
 * Parse the restricted YAML subset used by docs/bots/owners.yml:
 * a top-level "version", and "owners" / "maintainers" lists of mappings whose
 * values are scalars or a nested list of scalars ("- item").
 */
export function parseRegistryYaml(text) {
  const doc = {};
  let list = null; // current top-level list
  let item = null; // current list item
  let nestedKey = null; // key whose nested list is being read
  const lines = String(text ?? "").split(/\r?\n/);
  for (let n = 0; n < lines.length; n++) {
    const raw = lines[n];
    if (/\t/.test(raw)) throw new Error(`line ${n + 1}: tabs are not allowed`);
    const line = stripComment(raw);
    if (!line.trim()) continue;
    const indent = line.length - line.trimStart().length;
    const body = line.trim();
    if (indent === 0) {
      const m = /^([A-Za-z_][\w-]*):\s*(.*)$/.exec(body);
      if (!m) throw new Error(`line ${n + 1}: expected "key:" or "key: value"`);
      list = null; item = null; nestedKey = null;
      if (m[2] === "") {
        list = [];
        doc[m[1]] = list;
      } else {
        doc[m[1]] = scalar(m[2]);
      }
      continue;
    }
    if (!list) throw new Error(`line ${n + 1}: unexpected indentation`);
    if (indent === 2 && body.startsWith("- ")) {
      item = {};
      nestedKey = null;
      list.push(item);
      assign(item, body.slice(2), n);
      continue;
    }
    if (indent === 4 && item && !body.startsWith("- ")) {
      const key = assign(item, body, n);
      nestedKey = item[key] === "" ? key : null;
      if (nestedKey) item[key] = [];
      continue;
    }
    if (indent === 6 && item && nestedKey && body.startsWith("- ")) {
      item[nestedKey].push(scalar(body.slice(2)));
      continue;
    }
    throw new Error(`line ${n + 1}: unsupported structure "${body}"`);
  }
  return doc;
}

function assign(target, text, n) {
  const m = /^([A-Za-z_][\w-]*):\s*(.*)$/.exec(text.trim());
  if (!m) throw new Error(`line ${n + 1}: expected "key: value"`);
  if (Object.prototype.hasOwnProperty.call(target, m[1])) throw new Error(`line ${n + 1}: duplicate key ${m[1]}`);
  target[m[1]] = scalar(m[2]);
  return m[1];
}

function scalar(value) {
  const v = String(value).trim();
  if (/^\d+$/.test(v)) return Number(v);
  return v.replace(/^["'](.*)["']$/, "$1");
}

const LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/;
const ACTOR = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const pairKey = (login, actor) => `${String(login).toLowerCase()}/` + String(actor).toLowerCase();

/** Validate a parsed registry. Returns { ok, errors, owners: Map, maintainers }. */
export function validateRegistry(doc, { rawText = "" } = {}) {
  const errors = [];
  const owners = new Map();
  if (!doc || typeof doc !== "object") return { ok: false, errors: ["registry is not a mapping"], owners, maintainers: [] };
  if (doc.version !== 1) errors.push("version must be 1");
  if (rawText && !/future dashboard will edit this file/i.test(rawText)) {
    errors.push("header comment must say Jayesh's future dashboard will edit this file");
  }
  if (!Array.isArray(doc.owners) || doc.owners.length === 0) errors.push("owners must be a non-empty list");
  for (const [i, o] of (Array.isArray(doc.owners) ? doc.owners : []).entries()) {
    const where = `owners[${i}]`;
    if (!o || typeof o !== "object") { errors.push(`${where} must be a mapping`); continue; }
    for (const key of Object.keys(o)) {
      if (!["login", "actor", "build_agent", "label"].includes(key)) errors.push(`${where}: unknown key ${key}`);
    }
    if (!LOGIN.test(String(o.login ?? ""))) errors.push(`${where}: invalid login "${o.login ?? ""}"`);
    if (!ACTOR.test(String(o.actor ?? ""))) errors.push(`${where}: invalid actor "${o.actor ?? ""}"`);
    if (!String(o.build_agent ?? "").trim()) errors.push(`${where}: build_agent is required`);
    if (o.label !== `${ACTOR_LABEL_PREFIX}${o.actor}`) errors.push(`${where}: label must be actor:${o.actor}`);
    const key = pairKey(o.login, o.actor);
    if (owners.has(key)) errors.push(`${where}: duplicate owner pair ${o.login} (${o.actor})`);
    owners.set(key, o);
  }
  const maintainers = Array.isArray(doc.maintainers) ? doc.maintainers : [];
  if (!maintainers.length) errors.push("maintainers must be a non-empty list");
  const seen = new Set();
  for (const [i, m] of maintainers.entries()) {
    const where = `maintainers[${i}]`;
    if (!m || typeof m !== "object" || !String(m.agent ?? "").trim()) { errors.push(`${where}: agent is required`); continue; }
    if (seen.has(m.agent)) errors.push(`${where}: duplicate agent ${m.agent}`);
    seen.add(m.agent);
    if (!Array.isArray(m.stages) || !m.stages.length || m.stages.some((s) => typeof s !== "string" || !s.trim())) {
      errors.push(`${where}: stages must be a non-empty list`);
    }
  }
  for (const agent of ["CI Agent", "Code Review Agent"]) {
    if (!seen.has(agent)) errors.push(`maintainers must list ${agent}`);
  }
  return { ok: errors.length === 0, errors, owners, maintainers };
}

export function loadRegistry(path = REGISTRY_PATH) {
  const rawText = readFileSync(path, "utf8");
  return validateRegistry(parseRegistryYaml(rawText), { rawText });
}

// ---------------------------------------------------------------------------
// Header lines (Jayesh, Dec 29, 2026, 11:26 AM PT)
// ---------------------------------------------------------------------------

// "Feedback: #<id>" with the same decorations enforce-rules accepts (list
// markers, quotes, emphasis) and an optional code span around the id.
const FEEDBACK_LINE = /^[\s>*_`-]*feedback(?:\s+item)?[*_`]*\s*:[*_`]*\s*[*_`]*`?#\s*\d+`?[*_`]*\s*$/i;
const LIFECYCLE_LINE = /^[\s>*_`-]*lifecycle(?:-|\s+)owner[*_`]*\s*:[*_`]*\s*@?[^\s()]+\s*\(\s*[^()]+?\s*\)\s*[*_`]*\s*$/i;
// Explicit links on the Feedback line: markdown links or raw URLs to a pull
// request or issue. A feedback id is not a pull request number.
const EXPLICIT_PR_LINK = /\]\([^)]*\/(?:pull|issues)\/\d+|https?:\/\/\S*\/(?:pull|issues)\/\d+/i;

/**
 * Check that line 1 is "Feedback: #<id>" and line 2 is the Lifecycle-Owner
 * line, and that the Feedback line has no explicit link to /pull/ or /issues/.
 * Returns a list of problems (empty when the header is correct).
 */
export function checkHeaderLines(body) {
  const lines = String(body ?? "").replace(/^\uFEFF/, "").split(/\r?\n/);
  const problems = [];
  const first = lines[0] ?? "";
  const second = lines[1] ?? "";
  if (!FEEDBACK_LINE.test(first)) problems.push('line 1 must be "Feedback: #<id>"');
  if (!LIFECYCLE_LINE.test(second)) problems.push('line 2 must be "Lifecycle-Owner: <github-login> (<actor>)"');
  const feedbackLines = lines.filter((l) => FEEDBACK_LINE.test(l));
  for (const l of [first, ...feedbackLines]) {
    if (EXPLICIT_PR_LINK.test(l)) {
      problems.push("the Feedback line must not link to /pull/ or /issues/, because a feedback id is not a pull request number");
      break;
    }
  }
  return problems;
}

// ---------------------------------------------------------------------------
// Decisions
// ---------------------------------------------------------------------------

/** Classify a pull request body against the registry. */
export function resolveOwnerPair(body, owners) {
  const parsed = parseLifecycleOwner(body);
  if (!parsed.valid) {
    return { ok: false, reason: parsed.present ? `malformed Lifecycle-Owner line "${parsed.raw}"` : "missing Lifecycle-Owner line" };
  }
  const entry = owners.get(pairKey(parsed.login, parsed.actor));
  if (!entry) return { ok: false, login: parsed.login, actor: parsed.actor, reason: `unregistered owner pair ${parsed.login} (${parsed.actor})` };
  return { ok: true, login: parsed.login, actor: parsed.actor, entry };
}

/** Label changes that leave exactly the registered actor label (plus any non-actor labels). */
export function planLabels(currentLabels, entry, owners) {
  const labels = currentLabels ?? [];
  const registered = new Set([...owners.values()].map((o) => o.label));
  const add = labels.includes(entry.label) ? [] : [entry.label];
  // Only registered actor labels of other owners are removed; unknown actor:*
  // labels are left for the maintainer to look at.
  const remove = labels.filter((l) => l !== entry.label && registered.has(l));
  return { add, remove };
}

const headMarker = (kind, sha) => `<!-- ${kind}:${sha} -->`;

/** Reasons a pull request needs its owner's attention on this head. */
export function attentionReasons({ isDraft, mergeable, comments, headSha }) {
  const reasons = [];
  if (isDraft) reasons.push("draft");
  if (mergeable === "CONFLICTING") reasons.push("conflicting");
  const bodies = (comments ?? []).map((c) => String(c?.body ?? ""));
  if (bodies.some((b) => b.includes(headMarker("ci-needs-main", headSha)))) reasons.push("needs-main");
  if (bodies.some((b) => b.includes(headMarker("ci-stopped", headSha)))) reasons.push("ci-stopped");
  return reasons;
}

export function noteMarker(headSha) {
  return `${NOTE_MARKER_PREFIX}${headSha} -->`;
}

const REASON_TEXT = {
  draft: "it is a draft, so CI does not admit it until it is marked ready",
  conflicting: "it conflicts with main",
  "needs-main": "CI asked for current main to be merged into it (ci-needs-main on this head)",
  "ci-stopped": "CI stopped it on this head (ci-stopped)",
};

export function buildOwnerNote({ headSha, owner, reasons }) {
  const who = owner.ok
    ? `${owner.login} (${owner.actor}), ${owner.entry.build_agent}`
    : "unassigned (no registered Lifecycle-Owner)";
  return [
    noteMarker(headSha),
    `To the Lifecycle-Owner ${who}: this pull request needs its owner's attention at ${headSha.slice(0, 7)} because:`,
    "",
    ...reasons.map((r) => `- ${REASON_TEXT[r] ?? r}`),
    "",
    "The Build Agent registered for this owner takes care of it: merge current main if needed (normal merge, no rebase, no force-push), fix what CI or review sent back, push, and mark it ready. You can mark it ready as soon as the fix is pushed; there is no need to wait for CI.",
    "",
  ].join("\n");
}

/** Find this workflow's note for the head, if any. */
export function findOwnerNote(comments, headSha) {
  const marker = noteMarker(headSha);
  return (comments ?? []).find((c) => String(c?.body ?? "").includes(marker)) ?? null;
}

// ---------------------------------------------------------------------------
// GitHub client
// ---------------------------------------------------------------------------

export function createGitHubClient({ token, repository, fetchImpl = fetch, apiBase = "https://api.github.com" }) {
  const [owner, repo] = String(repository ?? "").split("/");
  if (!token) throw new Error("GITHUB_TOKEN is required");
  if (!owner || !repo) throw new Error("GITHUB_REPOSITORY must be owner/repo");
  const headers = { authorization: `Bearer ${token}`, accept: "application/vnd.github+json", "user-agent": "game-arena-pr-owner-labels" };

  async function call(method, path, body) {
    const res = await fetchImpl(`${apiBase}${path}`, {
      method,
      headers: body === undefined ? headers : { ...headers, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    if (!res.ok) {
      const err = new Error(`${method} ${path} failed: HTTP ${res.status} ${text.slice(0, 200)}`);
      err.status = res.status;
      throw err;
    }
    return text ? JSON.parse(text) : null;
  }

  async function pages(path) {
    const out = [];
    for (let page = 1; ; page += 1) {
      const batch = await call("GET", `${path}${path.includes("?") ? "&" : "?"}per_page=100&page=${page}`);
      out.push(...batch);
      if (batch.length < 100) return out;
    }
  }

  const base = `/repos/${owner}/${repo}`;
  return {
    listOpenPullRequests: () => pages(`${base}/pulls?state=open`),
    getPullRequest: (n) => call("GET", `${base}/pulls/${n}`),
    listComments: (n) => pages(`${base}/issues/${n}/comments`),
    addLabels: (n, labels) => call("POST", `${base}/issues/${n}/labels`, { labels }),
    removeLabel: async (n, label) => {
      try { await call("DELETE", `${base}/issues/${n}/labels/${encodeURIComponent(label)}`); return true; }
      catch (err) { if (err.status === 404) return false; throw err; }
    },
    createComment: (n, body) => call("POST", `${base}/issues/${n}/comments`, { body }),
    updateComment: (id, body) => call("PATCH", `${base}/issues/comments/${id}`, { body }),
  };
}

// ---------------------------------------------------------------------------
// Run
// ---------------------------------------------------------------------------

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function mergeableState(client, pr, { delays = [2000, 4000, 8000], wait = sleep } = {}) {
  let state = pr.mergeable_state ?? (pr.mergeable === false ? "dirty" : pr.mergeable === true ? "clean" : "unknown");
  for (const d of delays) {
    if (state !== "unknown" && state != null) break;
    await wait(d);
    const fresh = await client.getPullRequest(pr.number);
    state = fresh.mergeable_state ?? (fresh.mergeable === false ? "dirty" : fresh.mergeable === true ? "clean" : "unknown");
  }
  return state;
}

/**
 * options: { client, registry, prNumber?: number|null, canWrite: boolean, log }
 * prNumber set: handle only that pull request (pull_request events).
 * canWrite false: read and check only (fork pull requests get a read-only token).
 */
export async function runOwnerLabels({ client, registry, prNumber = null, canWrite = true, log = console.log, wait }) {
  const result = { checked: 0, labeled: [], notes: [], problems: [], writeErrors: [] };
  if (!registry.ok) {
    result.problems.push(...registry.errors.map((e) => `registry: ${e}`));
    return result;
  }
  const owners = registry.owners;
  let prs;
  if (prNumber) {
    prs = [await client.getPullRequest(prNumber)];
  } else {
    prs = await client.listOpenPullRequests();
  }
  for (const pr of prs) {
    if (!pr || pr.state === "closed") continue;
    const n = pr.number;
    result.checked += 1;
    try {
      // The list endpoint omits mergeable_state, so read the pull request itself.
      const detail = await client.getPullRequest(n);
      const owner = resolveOwnerPair(detail.body, owners);
      if (!owner.ok) {
        result.problems.push(`#${n}: ${owner.reason}`);
        log(`#${n}: ${owner.reason}`);
      }
      for (const problem of checkHeaderLines(detail.body)) {
        result.problems.push(`#${n}: ${problem}`);
        log(`#${n}: ${problem}`);
      }
      const labels = (detail.labels ?? pr.labels ?? []).map((l) => (typeof l === "string" ? l : l.name));
      if (owner.ok && canWrite) {
        const plan = planLabels(labels, owner.entry, owners);
        if (plan.add.length) { await client.addLabels(n, plan.add); result.labeled.push(n); }
        for (const l of plan.remove) await client.removeLabel(n, l);
        if (plan.add.length || plan.remove.length) log(`#${n}: labels +${plan.add.join(",")} -${plan.remove.join(",")}`);
      }

      const comments = await client.listComments(n);
      const state = await mergeableState(client, detail, wait ? { wait } : {});
      const reasons = attentionReasons({
        isDraft: Boolean(detail.draft ?? pr.draft),
        mergeable: state === "dirty" ? "CONFLICTING" : state,
        comments,
        headSha: detail.head.sha,
      });
      const existing = findOwnerNote(comments, detail.head.sha);
      if (reasons.length) {
        const body = buildOwnerNote({ headSha: detail.head.sha, owner, reasons });
        if (!canWrite) {
          log(`#${n}: read-only run; note (${reasons.join(", ")}) left to the schedule or main-push run`);
        } else if (!existing) {
          await client.createComment(n, body);
          result.notes.push(n);
          log(`#${n}: posted owner note for ${detail.head.sha.slice(0, 7)} (${reasons.join(", ")})`);
        } else if (String(existing.body).trim() !== body.trim()) {
          await client.updateComment(existing.id, body);
          result.notes.push(n);
          log(`#${n}: updated owner note for ${detail.head.sha.slice(0, 7)} (${reasons.join(", ")})`);
        }
      }
    } catch (err) {
      result.writeErrors.push(`#${n}: ${err?.message ?? err}`);
      log(`#${n}: error: ${err?.message ?? err}`);
    }
  }
  return result;
}

const isMain = process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url;
if (isMain) {
  const registry = (() => {
    try { return loadRegistry(process.env.REGISTRY_PATH || REGISTRY_PATH); }
    catch (err) { return { ok: false, errors: [String(err?.message ?? err)], owners: new Map(), maintainers: [] }; }
  })();
  const prNumber = process.env.PR_NUMBER && /^\d+$/.test(process.env.PR_NUMBER) ? Number(process.env.PR_NUMBER) : null;
  const canWrite = process.env.CAN_WRITE !== "false";
  const client = createGitHubClient({ token: process.env.GITHUB_TOKEN, repository: process.env.GITHUB_REPOSITORY });
  const result = await runOwnerLabels({ client, registry, prNumber, canWrite });
  console.log(`Checked ${result.checked}; labeled ${result.labeled.length}; notes written ${result.notes.length}; problems ${result.problems.length}; errors ${result.writeErrors.length}`);
  for (const p of result.problems) console.log(`::error title=PR owner labeler::${p}`);
  for (const e of result.writeErrors) console.log(`::error title=PR owner labeler::${e}`);
  if (result.problems.length || result.writeErrors.length) process.exitCode = 1;
}
