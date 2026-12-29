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

import { appendFileSync, readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { parseLifecycleOwner } from "./approved_contributor_gate.mjs";
import { bodyFeedbackIds, trailingTitleFeedbackId } from "./check_pr_rules.mjs";
import { remoteRulesSha } from "./rules-sha.mjs";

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

/** Validate a parsed registry. Returns { ok, errors, owners: Map, maintainers }.
 * The registry lists only maintainer agents. Contributor identities live in the
 * private contributor database, so any contributor list here is an error.
 */
export function validateRegistry(doc, { rawText = "" } = {}) {
  const errors = [];
  const owners = new Map();
  if (!doc || typeof doc !== "object") return { ok: false, errors: ["registry is not a mapping"], owners, maintainers: [] };
  if (doc.version !== 1) errors.push("version must be 1");
  if (rawText && !/future dashboard will edit this file/i.test(rawText)) {
    errors.push("header comment must say Jayesh's future dashboard will edit this file");
  }
  for (const key of Object.keys(doc)) {
    if (!["version", "maintainers"].includes(key)) {
      errors.push(`registry must not list contributors: unexpected key ${key}`);
    }
  }
  const maintainers = Array.isArray(doc.maintainers) ? doc.maintainers : [];
  if (!maintainers.length) errors.push("maintainers must be a non-empty list");
  const seen = new Set();
  for (const [i, m] of maintainers.entries()) {
    const where = `maintainers[${i}]`;
    if (!m || typeof m !== "object" || !String(m.agent ?? "").trim()) { errors.push(`${where}: agent is required`); continue; }
    if (seen.has(m.agent)) errors.push(`${where}: duplicate agent ${m.agent}`);
    seen.add(m.agent);
    for (const key of Object.keys(m)) {
      if (!["agent", "login", "actor", "label", "stages"].includes(key)) errors.push(`${where}: unknown key ${key}`);
    }
    if (!LOGIN.test(String(m.login ?? "")) || !ACTOR.test(String(m.actor ?? ""))) {
      errors.push(where + ": maintainer login and actor are required");
    }
    if (m.label !== ACTOR_LABEL_PREFIX + m.actor) errors.push(where + ": label must be actor:" + m.actor);
    if (!Array.isArray(m.stages) || !m.stages.length || m.stages.some((s) => typeof s !== "string" || !s.trim())) {
      errors.push(`${where}: stages must be a non-empty list`);
    }
    const key = pairKey(m.login, m.actor);
    if (owners.has(key)) errors.push(where + ": duplicate owner pair");
    else owners.set(key, { ...m, build_agent: m.agent, role: "maintainer" });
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

// Line 1 must be exactly the standard backticked form (Jayesh, Dec 29, 2026,
// 11:33 AM PT): the Feedback line is just the feedback id, with no link.
const FEEDBACK_LINE = /^Feedback: `#\d+`[ \t]*$/;
// Any line that declares a Feedback header, used to find links in other forms.
const ANY_FEEDBACK_HEADER = /^[\s>*_\`-]*feedback(?:\s+item)?[*_\`]*\s*:/i;
const FEEDBACK_LINK = /\[[^\]]*\](?:\([^)]*\)|\[[^\]]*\])|<\/?[a-z][^>]*>|(?:https?:\/\/|ftp:\/\/|www\.)\S+|github\.com\/\S*|\/(?:pull|issues)\/\d+|\bGH-\d+\b/i;
const LIFECYCLE_LINE = /^[\s>*_`-]*lifecycle(?:-|\s+)owner[*_`]*\s*:[*_`]*\s*@?[^\s()]+\s*\(\s*[^()]+?\s*\)\s*[*_`]*\s*$/i;
/**
 * Check that line 1 is the standard backticked Feedback line and line 2 is the
 * Lifecycle-Owner line, and that no Feedback line contains a link.
 * Returns a list of problems (empty when the header is correct).
 */
export function checkHeaderLines(body) {
  const lines = String(body ?? "").replace(/^\uFEFF/, "").split(/\r?\n/);
  const problems = [];
  const first = lines[0] ?? "";
  const second = lines[1] ?? "";
  if (!FEEDBACK_LINE.test(first)) problems.push('line 1 must be "Feedback: `#<id>`"');
  if (!LIFECYCLE_LINE.test(second)) problems.push('line 2 must be "Lifecycle-Owner: <github-login> (<actor>)"');
  const feedbackLines = lines.filter((l, i) => i === 0 || ANY_FEEDBACK_HEADER.test(l));
  for (const l of feedbackLines) {
    // The one backticked id is code, so GitHub does not turn it into a link.
    const outside = l.replace(/`#\d+`/g, "");
    if (FEEDBACK_LINK.test(l) || /#\s*\d+/.test(outside)) {
      problems.push("the Feedback line must not contain any link (markdown link, URL, or an id without backticks), because a feedback id is not a pull request or issue number");
      break;
    }
  }
  return problems;
}

/**
 * Line 3 proves which version of the rules the agent read. It must be exactly
 * "Rules: <full sha>" and equal the current rules commit on main. An older,
 * newer, unknown or differently formatted commit fails.
 */
export function checkRulesLine(body, rulesSha) {
  if (!/^[0-9a-f]{40}$/.test(String(rulesSha ?? ""))) throw new Error("current rules commit is unknown");
  const third = String(body ?? "").replace(/^\uFEFF/, "").split(/\r?\n/)[2] ?? "";
  if (!third.trim()) return ['line 3 must be "Rules: ' + rulesSha + '" (the Rules line is missing)'];
  const m = /^Rules: ([0-9a-f]{40})[ \t]*$/.exec(third);
  if (!m) return ['line 3 must be "Rules: <sha>" with the full 40-character rules commit'];
  if (m[1] !== rulesSha) return ["the Rules line is stale or does not match the current rules commit on main " + rulesSha];
  return [];
}

const lower = (v) => String(v ?? "").toLowerCase();

const isApp = (login) => /\[bot\]$/i.test(String(login ?? ""));

/**
 * Work out the verified GitHub identity of a pull request from GitHub's own
 * data, never from the Lifecycle-Owner text alone:
 * - the pull request author login, or the pushing app when the author is an app;
 * - the head commit's committer (its author when GitHub's web-flow committed it).
 * The claimed login must equal the verified login, unless the verified identity
 * is an app, which acts for the account that owns it. The head commit must be
 * linked to the same login or written by an app.
 * Returns { login, app, problems }.
 */
export function verifiedIdentity({ pr, commit }) {
  const problems = [];
  const author = pr?.user?.login ?? "";
  if (!author) problems.push("the pull request author could not be read");
  if (!commit) {
    problems.push("the head commit could not be read");
    return { login: author, app: isApp(author), problems };
  }
  if (commit.sha && pr?.head?.sha && commit.sha !== pr.head.sha) problems.push("the head commit changed during the check");
  const committer = commit.committer?.login ?? "";
  const commitAuthor = commit.author?.login ?? "";
  const pusher = lower(committer) === "web-flow" ? commitAuthor : committer;
  if (!pusher) problems.push("the head commit is not linked to a GitHub account");
  return { login: author, app: isApp(author), pusher, problems };
}

export function checkIdentity({ pr, owner, commit }) {
  const v = verifiedIdentity({ pr, commit });
  const problems = [...v.problems];
  if (!owner.ok) return problems;
  const claimed = lower(owner.login);
  const who = owner.login + " (" + owner.actor + ")";
  if (v.login && !v.app && lower(v.login) !== claimed) {
    problems.push("pull request author " + v.login + " does not match the claimed Lifecycle-Owner " + who);
  }
  if (v.pusher && !isApp(v.pusher) && lower(v.pusher) !== claimed && !(v.login && lower(v.pusher) === lower(v.login))) {
    problems.push("head committer " + v.pusher + " does not match the claimed Lifecycle-Owner " + who);
  }
  return problems;
}

/** The login sent to the owner check: the verified author, unless it is an app. */
export function ownerCheckLogin({ pr, owner }) {
  const author = pr?.user?.login ?? "";
  return author && !isApp(author) ? author : owner.login;
}

export const DEFAULT_OWNER_CHECK_URL = "https://game-arena-live.vercel.app";

/**
 * Ask the private contributor database, through the authenticated backend
 * endpoint, whether a login plus actor is approved and a maintainer.
 * Throws when the secret is missing, the endpoint is unreachable, or the
 * answer is not { approved: boolean, maintainer: boolean }.
 */
export function createOwnerChecker({ token, baseUrl, fetchImpl = fetch, timeoutMs = 15000 } = {}) {
  const secret = String(token ?? "").trim();
  const base = String(baseUrl ?? "").trim() || DEFAULT_OWNER_CHECK_URL;
  const cache = new Map();
  return async function checkOwner(login, actor) {
    if (!secret) throw new Error("OWNER_CHECK_TOKEN is not set; the owner check fails closed");
    const key = lower(login) + "/" + lower(actor);
    if (cache.has(key)) return cache.get(key);
    const url = new URL("/api/contributors/owner-check", base);
    url.searchParams.set("login", String(login ?? ""));
    url.searchParams.set("actor", String(actor ?? ""));
    let res;
    try {
      res = await fetchImpl(url, {
        headers: { authorization: "Bearer " + secret, accept: "application/json" },
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      throw new Error("owner check endpoint unreachable (" + String(err?.message ?? err) + "); the owner check fails closed");
    }
    if (!res.ok) throw new Error("owner check endpoint answered HTTP " + res.status + "; the owner check fails closed");
    let body;
    try { body = await res.json(); } catch { throw new Error("owner check endpoint returned invalid JSON; the owner check fails closed"); }
    if (!body || typeof body.approved !== "boolean" || typeof body.maintainer !== "boolean") {
      throw new Error("owner check endpoint returned an unexpected answer; the owner check fails closed");
    }
    const answer = { approved: body.approved, maintainer: body.maintainer };
    cache.set(key, answer);
    return answer;
  };
}

const RULE_FILE = (p) => {
  const f = lower(p);
  return f === "agents.md" || f.startsWith("docs/bots/") || f.startsWith(".github/");
};

/**
 * Only maintainer agents may change AGENTS.md, docs/bots/** or .github/**.
 * The human repository owner (approved, actor human, maintainer login) may
 * change AGENTS.md, but not docs/bots/** or .github/**.
 */
export function checkProtectedChanges({ files = [], pr, owner, status = null, identityProblems = [], humanOwnerLogins = new Set(), verifiedLogin = "" }) {
  const paths = files.flatMap((f) => [f?.filename, f?.previous_filename]).filter(Boolean);
  const touched = paths.filter(RULE_FILE);
  const truncated = Number(pr?.changed_files ?? 0) > files.length;
  if (!touched.length && !truncated) return [];
  if (!touched.length && truncated) return ["could not read every changed file to check for changes to rule files"];
  const verified = owner?.ok && !identityProblems.length && status?.approved;
  if (verified && status.maintainer) return [];
  const onlyAgents = touched.every((p) => lower(p) === "agents.md");
  const humanOwner = verified && onlyAgents && lower(owner.actor) === "human" && humanOwnerLogins.has(lower(verifiedLogin || owner.login));
  if (humanOwner) return [];
  const names = [...new Set(touched)].slice(0, 5).join(", ") || "rule files";
  return ["this pull request changes " + names + "; only CI Agent and Code Review Agent may change AGENTS.md, docs/bots/** or .github/**"
    + (onlyAgents ? " (the human repository owner may also change AGENTS.md)" : "")];
}

/** Two correct first lines for the owner to copy into the pull request body. */
export function headerExample({ title = "", body = "", rulesSha = "" } = {}) {
  const ids = new Set(bodyFeedbackIds(body ?? ""));
  const parsed = parseLifecycleOwner(body);
  let id = ids.size === 1 ? [...ids][0] : null;
  if (id === null) {
    const lines = String(body ?? "").split(/\r?\n/).filter((l) => ANY_FEEDBACK_HEADER.test(l));
    const found = new Set();
    for (const l of lines) {
      const m = /#\s*(\d+)\b/.exec(l);
      if (m) found.add(Number(m[1]));
    }
    if (found.size === 1) id = [...found][0];
  }
  if (id === null) id = trailingTitleFeedbackId(title);
  // Only echo a well-formed owner; never copy arbitrary body text into a note.
  const ownerValue = parsed.valid ? parsed.login + " (" + parsed.actor + ")" : "<github-login> (<actor>)";
  return "Feedback: "+String.fromCharCode(96)+"#"+ (id ?? "<id>") +String.fromCharCode(96)+ String.fromCharCode(10)+"Lifecycle-Owner: "+ownerValue+(rulesSha ? String.fromCharCode(10)+"Rules: "+rulesSha : "");
}

// ---------------------------------------------------------------------------
// Decisions
// ---------------------------------------------------------------------------

/** Classify a pull request body. Approval comes from the private contributor database. */
export function resolveOwnerPair(body, owners) {
  const parsed = parseLifecycleOwner(body);
  if (!parsed.valid) {
    return { ok: false, reason: parsed.present ? `malformed Lifecycle-Owner line "${parsed.raw}"` : "missing Lifecycle-Owner line" };
  }
  const entry = owners.get(pairKey(parsed.login, parsed.actor)) ?? {
    label: ACTOR_LABEL_PREFIX + String(parsed.actor).toLowerCase(),
    build_agent: "Build Agent",
    role: "contributor",
  };
  return { ok: true, login: parsed.login, actor: parsed.actor, entry };
}

/** Label changes that leave exactly the actor label for the claimed actor. */
export function planLabels(currentLabels, entry) {
  const labels = currentLabels ?? [];
  const add = labels.includes(entry.label) ? [] : [entry.label];
  const remove = labels.filter((l) => l !== entry.label && String(l).startsWith(ACTOR_LABEL_PREFIX));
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
  "rules": "its Rules line is missing or out of date",
  "identity": "its Lifecycle-Owner does not match the real GitHub author or committer",
  "agents": "it makes an unauthorized change to AGENTS.md",
  "header": "its description does not start with the two required lines in the correct form",
};

export function buildOwnerNote({ headSha, owner, reasons, headerProblems = [], rulesProblems = [], rulesSha = "", securityProblems = [], prBody = "", title = "" }) {
  const who = owner.ok
    ? `${owner.login} (${owner.actor}), ${owner.entry.build_agent}`
    : "unassigned (no registered Lifecycle-Owner)";
  const otherReasons = reasons.filter((r) => !["header", "rules", "identity", "agents"].includes(r));
  const headerInstructions = reasons.includes("header")
    ? [
        "**Fix the pull request description:**",
        "",
        ...headerProblems.map((p) => "- " + p),
        "",
        "Edit this pull request's description so that its first lines are exactly the following, and remove any duplicate copies of these lines further down:",
        "",
        "```text",
        headerExample({ title, body: prBody, rulesSha }),
        "```",
        "",
        "Keep the backticks around the feedback id. Line 1 must contain only the feedback id: no markdown link, no URL, and no id without backticks. Put the rest of the description after these lines. Editing the description is enough; no commit is needed.",
        "",
      ]
    : [];
  const extra = [];
  if (reasons.includes("rules")) {
    extra.push(
      "**Fix the Rules line:**", "",
      ...rulesProblems.map((p) => "- " + p), "",
      "Fetch the latest main and re-read AGENTS.md, CONTRIBUTING.md, docs/bots/**, docs/review-knowledge.md and .github/PULL_REQUEST_TEMPLATE.md. Then edit this pull request's description and set line 3, right after the Feedback and Lifecycle-Owner lines, to:", "",
      "```text", "Rules: " + rulesSha, "```", "",
      "Replace any older Rules line instead of adding a second one. Print the current value with `node tools/rules-sha.mjs`. Editing the description is enough; no commit is needed.", "",
    );
  }
  if (securityProblems.length) {
    extra.push(
      "**Fix the pull request ownership or protected files:**", "",
      ...securityProblems.map((p) => "- " + p), "",
      "The Lifecycle-Owner must match the real GitHub account or app that opened the pull request, and that owner must be an approved Private Contributor in the private contributor database. Remove changes to AGENTS.md, docs/bots/** or .github/**, or ask CI Agent or Code Review Agent to make them.", "",
    );
  }
  return [
    noteMarker(headSha),
    `To the Lifecycle-Owner ${who}: this pull request needs its owner's attention at ${headSha.slice(0, 7)} because:`,
    "",
    ...reasons.map((r) => `- ${REASON_TEXT[r] ?? r}`),
    "",
    ...headerInstructions,
    ...extra,
    ...(rulesSha ? ["Rules: " + rulesSha, ""] : []),
    ...(otherReasons.length ? ["The Build Agent registered for this owner takes care of it: merge current main if needed (normal merge, no rebase, no force-push), fix what CI or review sent back, push, and mark it ready. You can mark it ready as soon as the fix is pushed; there is no need to wait for CI.", ""] : []),
    ...(!reasons.length ? ["The header lines are now correct.", ""] : []),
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
    listFiles: (n) => pages(base + "/pulls/" + n + "/files"),
    getCommit: (sha) => call("GET", base + "/commits/" + encodeURIComponent(sha)),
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
export async function runOwnerLabels({ client, registry, prNumber = null, canWrite = true, log = console.log, wait, rulesSha = null, verifyIdentity = false, checkOwner = null }) {
  const result = { checked: 0, labeled: [], notes: [], problems: [], writeErrors: [] };
  if (!registry.ok) {
    result.problems.push(...registry.errors.map((e) => `registry: ${e}`));
    return result;
  }
  const owners = registry.owners;
  const humanOwnerLogins = new Set([...owners.values()].map((o) => lower(o.login)));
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
      const rulesProblems = rulesSha ? checkRulesLine(detail.body, rulesSha) : [];
      const identityProblems = [];
      const approvalProblems = [];
      const protectedProblems = [];
      let status = null;
      let verifiedLogin = "";
      if (verifyIdentity) {
        const commit = await client.getCommit(detail.head.sha);
        identityProblems.push(...checkIdentity({ pr: detail, owner, commit }));
        if (owner.ok) {
          if (!checkOwner) throw new Error("owner check is not configured; the owner check fails closed");
          verifiedLogin = ownerCheckLogin({ pr: detail, owner });
          // Ask about the verified identity plus the claimed actor, never the
          // Lifecycle-Owner text alone.
          status = await checkOwner(verifiedLogin, owner.actor);
          if (!status.approved) {
            approvalProblems.push("the verified owner " + verifiedLogin + " (" + owner.actor + ") is not an approved Private Contributor");
          }
          // A claimed maintainer actor must really be a maintainer.
          const claimedMaintainer = [...owners.values()].some((o) => lower(o.actor) === lower(owner.actor));
          if (claimedMaintainer && status.approved && !status.maintainer) {
            approvalProblems.push("Lifecycle-Owner claims maintainer actor " + owner.actor + ", but the verified owner is not a maintainer");
          }
          protectedProblems.push(...checkProtectedChanges({
            files: await client.listFiles(n), pr: detail, owner, status, identityProblems, humanOwnerLogins, verifiedLogin,
          }));
        }
      }
      const shownIdentity = owner.ok ? identityProblems : [];
      for (const problem of [...rulesProblems, ...shownIdentity, ...approvalProblems, ...protectedProblems]) {
        result.problems.push("#" + n + ": " + problem);
        log("#" + n + ": " + problem);
      }
      const labels = (detail.labels ?? pr.labels ?? []).map((l) => (typeof l === "string" ? l : l.name));
      const trusted = owner.ok && !identityProblems.length && !approvalProblems.length && (!verifyIdentity || status?.approved);
      if (trusted && canWrite) {
        const plan = planLabels(labels, owner.entry);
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
      const headerProblems = checkHeaderLines(detail.body);
      if (headerProblems.length) reasons.push("header");
      if (rulesProblems.length) reasons.push("rules");
      if (shownIdentity.length || approvalProblems.length) reasons.push("identity");
      if (protectedProblems.length) reasons.push("agents");
      const existing = findOwnerNote(comments, detail.head.sha);
      const headerFixed = !reasons.length && existing && ["**Fix the pull request description:**", "**Fix the Rules line:**", "**Fix the pull request ownership or protected files:**"].some((m) => String(existing.body).includes(m));
      if (reasons.length || headerFixed) {
        const body = buildOwnerNote({ headSha: detail.head.sha, owner, reasons, headerProblems, rulesProblems, rulesSha: rulesSha ?? "", securityProblems: [...shownIdentity, ...approvalProblems, ...protectedProblems], prBody: detail.body ?? "", title: detail.title ?? "" });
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

/**
 * Pull request runs fail on problems with that pull request. Sweeps (push to
 * main, schedule, manual dispatch) report them as warnings and in the job
 * summary, while still writing owner notes. Infrastructure errors fail in
 * either case.
 */
export function reportOwnerLabels(result, { eventName = "", summaryPath = "", log = console.log } = {}) {
  const reportOnly = ["push", "schedule", "workflow_dispatch"].includes(eventName);
  const level = reportOnly ? "warning" : "error";
  const clean = (s) => String(s).replace(/\r/g, "%0D").replace(/\n/g, "%0A");
  log("Checked " + result.checked + "; labeled " + result.labeled.length + "; notes written " + result.notes.length + "; problems " + result.problems.length + "; errors " + result.writeErrors.length);
  for (const p of result.problems) log("::" + level + " title=PR owner labeler::" + clean(p));
  for (const e of result.writeErrors) log("::error title=PR owner labeler::" + clean(e));
  if (summaryPath) {
    const lines = ["## PR owner labels", "", "Checked " + result.checked + " pull request(s); " + result.problems.length + " problem(s).", ""];
    const plain = (s) => String(s).replace(/[^A-Za-z0-9 #:,.()/_-]/g, (ch) => "&#" + ch.codePointAt(0) + ";");
    for (const p of result.problems) lines.push("- " + plain(p));
    for (const e of result.writeErrors) lines.push("- Error: " + plain(e));
    try {
      appendFileSync(summaryPath, lines.join("\n") + "\n");
    } catch (err) {
      log("Could not write the job summary: " + String(err?.message ?? err));
    }
  }
  if (result.writeErrors.length) return 1;
  return result.problems.length && !reportOnly ? 1 : 0;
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
  let rulesSha;
  try {
    rulesSha = await remoteRulesSha({ token: process.env.GITHUB_TOKEN, repository: process.env.GITHUB_REPOSITORY });
  } catch (err) {
    console.log("::error title=PR owner labeler::" + String(err?.message ?? err).replace(/\r?\n/g, " "));
    process.exit(1);
  }
  const checkOwner = createOwnerChecker({ token: process.env.OWNER_CHECK_TOKEN, baseUrl: process.env.OWNER_CHECK_URL });
  const result = await runOwnerLabels({ client, registry, prNumber, canWrite, rulesSha, verifyIdentity: true, checkOwner });
  process.exitCode = reportOwnerLabels(result, {
    eventName: process.env.EVENT_NAME ?? "",
    summaryPath: process.env.GITHUB_STEP_SUMMARY ?? "",
  });
}
