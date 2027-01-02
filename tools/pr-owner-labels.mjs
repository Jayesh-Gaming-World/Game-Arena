#!/usr/bin/env node
// PR owner labeler (feedback #350).
//
// Reads docs/agents/owners.yml from the default branch, reads each open pull
// request's Lifecycle-Owner line, applies the actor:<name> label exactly as the
// line names it (contributors choose their own actor name; GitHub creates the
// label when it does not exist yet), and
// keeps one owner-tagged note per head for pull requests that are drafts,
// conflict with main, or whose current head has a ci-needs-main or ci-stopped
// note. It also removes a stale conflict:main label once GitHub reports the pull
// request mergeable (feedback #484). It fails when the line is missing or malformed. It pushes nothing and dispatches no workflow, so it starts no CI run.
//
// Only Node built-ins are used.

import { appendFileSync, readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { parseLifecycleOwner } from "./approved_contributor_gate.mjs";
import { LABEL as CONFLICT_LABEL } from "./check-pr-conflicts.mjs";
import { bodyFeedbackIds, changedPaths, PROTECTED_PATHS, PROTECTED_PREFIXES, trailingTitleFeedbackId } from "./check_pr_rules.mjs";
import { remoteRulesSha, RULE_FILES } from "./rules-sha.mjs";

export const REGISTRY_PATH = "docs/agents/owners.yml";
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
 * Parse the restricted YAML subset used by docs/agents/owners.yml:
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
      if (!["login", "actor", "build_agent", "label", "identities", "roles"].includes(key)) errors.push(`${where}: unknown key ${key}`);
    }
    if (!LOGIN.test(String(o.login ?? ""))) errors.push(`${where}: invalid login "${o.login ?? ""}"`);
    if (!ACTOR.test(String(o.actor ?? ""))) errors.push(`${where}: invalid actor "${o.actor ?? ""}"`);
    // build_agent is optional: only the jayeshVenkat account's entry names Build Agent.
    if (o.build_agent !== undefined && !String(o.build_agent ?? "").trim()) errors.push(`${where}: build_agent must not be empty`);
    if (o.roles !== undefined && (!Array.isArray(o.roles) || !o.roles.length || o.roles.some((r) => typeof r !== "string" || !r.trim()))) {
      errors.push(`${where}: roles must be a non-empty list`);
    }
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
    // Maintainer agents share the jayeshVenkat (grok-bot) owner, so they carry a
    // role instead of their own login, actor or label.
    for (const key of Object.keys(m)) {
      if (!["agent", "role", "stages"].includes(key)) errors.push(where + ": unknown key " + key + " (maintainer agents use the jayeshVenkat (grok-bot) owner)");
    }
    if (!String(m.role ?? "").trim()) errors.push(where + ": role is required");
    if (!Array.isArray(m.stages) || !m.stages.length || m.stages.some((s) => typeof s !== "string" || !s.trim())) {
      errors.push(`${where}: stages must be a non-empty list`);
    }
  }
  for (const agent of ["CI Agent", "Code Review Agent"]) {
    if (!seen.has(agent)) errors.push(`maintainers must list ${agent}`);
  }
  const humans = Array.isArray(doc.humans) ? doc.humans : [];
  for (const [i, h] of humans.entries()) {
    const key = pairKey(h?.login, h?.actor);
    if (!h || !LOGIN.test(String(h.login ?? "")) || h.actor !== "human" || h.label !== "actor:human") {
      errors.push("humans[" + i + "]: expected a login and actor human");
    } else if (owners.has(key)) errors.push("humans[" + i + "]: duplicate owner pair");
    else owners.set(key, { ...h, role: "human" });
  }
  for (const [key, o] of owners) {
    if (!Array.isArray(o.identities) || !o.identities.length ||
        o.identities.some((id) => typeof id !== "string" || !/^[A-Za-z0-9-]+(\[bot\])?$/.test(id))) {
      errors.push(key + ": identities must list real GitHub logins or apps");
    }
  }
  return { ok: errors.length === 0, errors, owners, maintainers, humans };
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

export const REPAIR_PROVENANCE_REPOSITORY = "Jayesh-Gaming-World/Game-Arena";
export const REPAIR_PROVENANCE_URL = "https://game-arena-live.vercel.app/api/pr-repair-provenance";
const ID_SHA = /^[0-9a-f]{40}$/;
const GITHUB_ID = /^[1-9][0-9]{0,15}$/;

function repairScope(pr) {
  return lower(pr?.base?.repo?.full_name) === lower(REPAIR_PROVENANCE_REPOSITORY) &&
    pr?.base?.ref === "main" && lower(pr?.head?.repo?.full_name) === lower(REPAIR_PROVENANCE_REPOSITORY) &&
    Boolean(pr?.head?.ref) && pr.head.ref !== "main";
}

function completeFileList(pr, files) {
  return Array.isArray(files) && Number.isInteger(pr?.changed_files) && pr.changed_files === files.length &&
    files.every((f) => typeof f?.filename === "string" && f.filename.trim());
}

function protectedChanges(files) {
  const protectedPaths = [...PROTECTED_PATHS, ...RULE_FILES, "tools/pr-owner-labels.mjs"];
  return changedPaths(files).filter((p) => protectedPaths.some((rule) =>
    lower(p) === lower(rule) || lower(p).startsWith(lower(rule) + "/")) ||
    PROTECTED_PREFIXES.some((prefix) => lower(p).startsWith(lower(prefix))));
}

/** Delegating a CI repair does not confer rule-file or protected-file authority. */
function repairFilesAllowed(pr, files) {
  return completeFileList(pr, files) && !protectedChanges(files).length;
}

function githubUserID(value) {
  const id = typeof value === "number" && Number.isSafeInteger(value) ? String(value) :
    typeof value === "string" ? value : "";
  return GITHUB_ID.test(id) && Number.isSafeInteger(Number(id)) ? id : "";
}

/** Fetch a minimal exact-head delegation attestation from the trusted service.
 * Never follow a redirect or take a URL from a PR body. Existing owner commits
 * do not call this endpoint. Missing, malformed or unavailable evidence is a
 * denial, not a reason to relax the original identity checks.
 */
export async function lookupDelegatedRepair({ pr, owner, fetchImpl = globalThis.fetch, timeoutMs = 10000 }) {
  const number = pr?.number;
  const head = pr?.head?.sha;
  if (!owner?.ok || !Number.isInteger(number) || number < 1 || number > 2147483647 ||
      !ID_SHA.test(String(head ?? "")) || !repairScope(pr)) return null;
  try {
    const response = await fetchImpl(`${REPAIR_PROVENANCE_URL}/${number}/${head}`, {
      headers: { accept: "application/json", "cache-control": "no-cache" },
      cache: "no-store", redirect: "error", signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response?.ok) return null;
    return await response.json();
  } catch {
    return null;
  }
}

/** The server attestations only cover the delegated candidate head. Independently
 * require the real linked GitHub author and committer to be the attested
 * delegate (GitHub web-flow uses its linked author, as in the owner path).
 * Authorization for the original PR author remains a separate check.
 */
export function matchesDelegatedRepair({ pr, owner, commit, delegatedRepair }) {
  const evidence = delegatedRepair;
  if (!owner?.ok || !evidence || typeof evidence !== "object" || Array.isArray(evidence) ||
      !repairScope(pr) ||
      lower(evidence.repository) !== lower(REPAIR_PROVENANCE_REPOSITORY) ||
      !Number.isInteger(pr?.number) || pr.number < 1 || evidence.pr_number !== pr.number ||
      !ID_SHA.test(String(pr?.head?.sha ?? "")) || evidence.head_sha !== pr.head.sha ||
      commit?.sha !== pr.head.sha || lower(evidence.owner_login) !== lower(owner.login) ||
      evidence.owner_actor !== owner.actor || !LOGIN.test(String(evidence.delegate_login ?? "")) ||
      lower(evidence.delegate_login) === lower(owner.login)) return false;
  const delegateID = githubUserID(evidence.delegate_github_user_id);
  if (!delegateID) return false;
  const linkedToDelegate = (account) => githubUserID(account?.id) === delegateID &&
    lower(account?.login) === lower(evidence.delegate_login);
  return linkedToDelegate(commit.author) && (lower(commit.committer?.login) === "web-flow" ||
    linkedToDelegate(commit.committer));
}

// Every agent on the jayeshVenkat account (CI Agent, Code Review Agent and
// Build Agent) uses Lifecycle-Owner: jayeshVenkat (grok-bot).
export const MAINTAINER_LOGIN = "jayeshvenkat";
export const MAINTAINER_ACTOR = "grok-bot";
const MAINTAINER_AUTHORS = new Set(["jayeshvenkat", "game-arena-grok-bot[bot]"]);

/**
 * A pull request from the jayeshVenkat account, or one whose Lifecycle-Owner
 * names jayeshVenkat, must use actor grok-bot. Contributor actor names stay free-form.
 */
export function checkMaintainerActor({ pr, owner }) {
  if (!owner?.ok) return [];
  const author = lower(pr?.user?.login);
  const fromAccount = MAINTAINER_AUTHORS.has(author);
  const claimsAccount = lower(owner.login) === MAINTAINER_LOGIN;
  if (!fromAccount && !claimsAccount) return [];
  if (claimsAccount && lower(owner.actor) === MAINTAINER_ACTOR) return [];
  return ["every agent on the jayeshVenkat account uses Lifecycle-Owner: jayeshVenkat (grok-bot), but this pull request says " + owner.login + " (" + owner.actor + ")"];
}

/**
 * Match the claimed owner against GitHub's own account data: the pull request
 * author and the account linked to the head commit.
 */
export function checkIdentity({ pr, owner, commit, delegatedRepair = null }) {
  if (!owner.ok) return ["the pull request author cannot be matched to a Lifecycle-Owner because the line is missing or malformed"];
  const allowed = new Set((owner.entry.identities ?? []).map(lower));
  const problems = [];
  const who = owner.login + " (" + owner.actor + ")";
  const author = pr?.user?.login ?? "";
  if (!author || !allowed.has(lower(author))) {
    problems.push("pull request author " + (author || "(unknown)") + " is not a registered identity for " + who);
  }
  if (!commit) {
    problems.push("the head commit could not be read");
    return problems;
  }
  if (commit.sha && pr?.head?.sha && commit.sha !== pr.head.sha) problems.push("the head commit changed during the check");
  const committer = commit.committer?.login ?? "";
  const commitAuthor = commit.author?.login ?? "";
  // GitHub (web-flow) commits edits made in the web interface or through the API.
  const pusher = lower(committer) === "web-flow" ? commitAuthor : committer;
  const delegated = matchesDelegatedRepair({ pr, owner, commit, delegatedRepair });
  if ((!pusher || !allowed.has(lower(pusher))) && !delegated) {
    problems.push("head committer " + (pusher || "(unknown)") + " is not a registered identity for " + who);
  }
  if (commitAuthor && commitAuthor !== pusher && !allowed.has(lower(commitAuthor)) && !delegated) {
    problems.push("head commit author " + commitAuthor + " is not a registered identity for " + who);
  }
  return problems;
}

/** The existing registered App author path remains valid. Direct authors must
 * match their authenticated owner login and have live GitHub maintainer access.
 * The independent human approval and Feedback owner checks remain separate.
 */
function registeredMaintainerApp(pr, owner) {
  return owner?.ok && owner.registered && lower(owner.login) === MAINTAINER_LOGIN &&
    lower(owner.actor) === MAINTAINER_ACTOR && lower(pr?.user?.login) === "game-arena-grok-bot[bot]" &&
    pr?.user?.type === "Bot" && owner.entry.identities.some((id) => lower(id) === lower(pr.user.login));
}

function directOwnerAuthor(pr, owner) {
  return owner?.ok && pr?.user?.type === "User" && lower(pr.user.login) === lower(owner.login) &&
    !checkMaintainerActor({ pr, owner }).length;
}

export function checkAgentsChange({ files = [], pr, owner, identityProblems = [], maintainerPermission = "" }) {
  if (!completeFileList(pr, files)) return ["could not read every changed file to check for protected rule-file changes"];
  const touched = protectedChanges(files);
  if (!touched.length) return [];
  if (!identityProblems.length && (registeredMaintainerApp(pr, owner) ||
      (directOwnerAuthor(pr, owner) && ["admin", "maintain"].includes(maintainerPermission)))) return [];
  return ["this pull request changes " + touched.join(", ") +
    "; protected files require an authenticated maintainer author with live admin or maintain permission, or the registered maintainer App"];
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

/** Classify a pull request body. The actor name is the contributor's choice and is not checked against the registry. */
export function resolveOwnerPair(body, owners) {
  const parsed = parseLifecycleOwner(body);
  if (!parsed.valid) {
    return { ok: false, reason: parsed.present ? `malformed Lifecycle-Owner line "${parsed.raw}"` : "missing Lifecycle-Owner line" };
  }
  // Contributors choose their own actor name. Any well-formed Lifecycle-Owner
  // line is accepted, whether or not the pair is listed in the registry, and
  // the actor:* label is actor:<name> from the line itself. Ownership identity
  // is the GitHub login: the identities of every registry entry with that login.
  const registered = owners.get(pairKey(parsed.login, parsed.actor));
  const identities = new Set();
  for (const o of owners.values()) {
    if (lower(o.login) === lower(parsed.login)) for (const id of o.identities ?? []) identities.add(id);
  }
  if (!identities.size) identities.add(parsed.login);
  const entry = {
    ...(registered ?? { login: parsed.login, actor: parsed.actor, build_agent: 'Build Agent', label: `${ACTOR_LABEL_PREFIX}${parsed.actor}` }),
    identities: [...identities],
  };
  return { ok: true, login: parsed.login, actor: parsed.actor, entry, registered: Boolean(registered) };
}

/** Label changes that leave exactly the actor label from the Lifecycle-Owner line (plus any non-actor labels). */
export function planLabels(currentLabels, entry) {
  const labels = currentLabels ?? [];
  const add = labels.includes(entry.label) ? [] : [entry.label];
  // Every other actor:* label is removed, so a pull request keeps exactly one.
  const remove = labels.filter((l) => l !== entry.label && String(l).toLowerCase().startsWith(ACTOR_LABEL_PREFIX));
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
  "agents": "it makes an unauthorized change to protected rule files",
  "account": "it is from the jayeshVenkat account but does not use Lifecycle-Owner: jayeshVenkat (grok-bot)",
  "header": "its description does not start with the two required lines in the correct form",
};

export function buildOwnerNote({ headSha, owner, reasons, headerProblems = [], rulesProblems = [], rulesSha = "", securityProblems = [], prBody = "", title = "" }) {
  const who = owner.ok
    ? `${owner.login} (${owner.actor})` + (owner.entry.build_agent ? `, ${owner.entry.build_agent}` : "")
    : "unassigned (missing or malformed Lifecycle-Owner)";
  const otherReasons = reasons.filter((r) => !["header", "rules", "identity", "agents", "account"].includes(r));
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
      "Fetch the latest main and re-read AGENTS.md, CONTRIBUTING.md, docs/agents/**, docs/review-knowledge.md and .github/PULL_REQUEST_TEMPLATE.md. Then edit this pull request's description and set line 3, right after the Feedback and Lifecycle-Owner lines, to:", "",
      "```text", "Rules: " + rulesSha, "```", "",
      "Replace any older Rules line instead of adding a second one. Print the current value with `node tools/rules-sha.mjs`. Editing the description is enough; no commit is needed.", "",
    );
  }
  if (reasons.includes("account")) {
    extra.push(
      "**Fix the Lifecycle-Owner line:**", "",
      "Every maintainer agent on the jayeshVenkat account (CI Agent, Code Review Agent and Build Agent) uses Lifecycle-Owner: jayeshVenkat (grok-bot), with the label actor:grok-bot. Edit this pull request's description so line 2 is:", "",
      "```text", "Lifecycle-Owner: jayeshVenkat (grok-bot)", "```", "",
    );
  }
  if (securityProblems.length) {
    extra.push(
      "**Fix the pull request ownership or protected files:**", "",
      ...securityProblems.map((p) => "- " + p), "",
      "The Lifecycle-Owner must match the real GitHub account or app that opened the pull request, as listed in docs/agents/owners.yml on main. Remove unauthorized protected-file changes or ask an authorized maintainer agent to make them.", "",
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
    getCollaboratorPermission: (login) => call("GET", base + "/collaborators/" + encodeURIComponent(login) + "/permission"),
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

const labelNames = (pr) => (pr?.labels ?? []).map((l) => (typeof l === "string" ? l : l.name));

/**
 * Remove a stale conflict:main label. Only the main-push conflict check adds it,
 * so without this a resolved pull request stays on merge hold until main moves.
 * Decide from a fresh read of GitHub's mergeable boolean: mergeable_state values
 * such as blocked, behind or unstable do not mean conflicting, and null means
 * GitHub has not decided yet, so the label stays.
 */
async function clearStaleConflictLabel(client, pr) {
  const fresh = await client.getPullRequest(pr.number);
  if (fresh?.state !== "open" || fresh.base?.ref !== "main" || fresh.mergeable !== true ||
      !fresh.head?.sha || fresh.head.sha !== pr.head.sha || !labelNames(fresh).includes(CONFLICT_LABEL)) return false;
  return client.removeLabel(pr.number, CONFLICT_LABEL);
}

/**
 * options: { client, registry, prNumber?: number|null, canWrite: boolean, log }
 * prNumber set: handle only that pull request (pull_request events).
 * canWrite false: read and check only (fork pull requests get a read-only token).
 */
export async function runOwnerLabels({ client, registry, prNumber = null, canWrite = true, log = console.log, wait, rulesSha = null, verifyIdentity = false, delegationLookup = null }) {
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
      const rulesProblems = rulesSha ? checkRulesLine(detail.body, rulesSha) : [];
      let identityProblems = [];
      let files = [];
      if (verifyIdentity) {
        const commit = await client.getCommit(detail.head.sha);
        files = await client.listFiles(n);
        identityProblems = checkIdentity({ pr: detail, owner, commit });
        // Never use delegation to excuse a malformed owner, unregistered PR
        // author, missing commit or head mismatch. Only look up the exact head
        // when the commit identities are the sole remaining problem.
        if (delegationLookup && repairFilesAllowed(detail, files) && identityProblems.length && identityProblems.every((p) =>
          p.startsWith("head committer ") || p.startsWith("head commit author "))) {
          const delegatedRepair = await delegationLookup({ pr: detail, owner });
          identityProblems = checkIdentity({ pr: detail, owner, commit, delegatedRepair });
        }
      }
      let maintainerPermission = "";
      if (verifyIdentity && completeFileList(detail, files) && protectedChanges(files).length &&
          !identityProblems.length && directOwnerAuthor(detail, owner)) {
        // The login comes from the PR's GitHub user object, never just its body.
        // An unavailable or malformed lookup must not silently authorize edits.
        const access = await client.getCollaboratorPermission(detail.user.login);
        if (!access || typeof access.permission !== "string") throw new Error("protected-file author permission lookup returned malformed data");
        maintainerPermission = access.permission.toLowerCase();
      }
      const agentProblems = verifyIdentity
        ? checkAgentsChange({ files, pr: detail, owner, identityProblems, maintainerPermission })
        : [];
      const accountProblems = checkMaintainerActor({ pr: detail, owner });
      // A missing or malformed owner already fails on its own.
      const shownIdentity = owner.ok ? identityProblems : [];
      for (const problem of [...rulesProblems, ...shownIdentity, ...agentProblems, ...accountProblems]) {
        result.problems.push("#" + n + ": " + problem);
        log("#" + n + ": " + problem);
      }
      const labels = (detail.labels ?? pr.labels ?? []).map((l) => (typeof l === "string" ? l : l.name));
      if (owner.ok && canWrite && !identityProblems.length && !accountProblems.length && !agentProblems.length) {
        const plan = planLabels(labels, owner.entry);
        if (plan.add.length) { await client.addLabels(n, plan.add); result.labeled.push(n); }
        for (const l of plan.remove) await client.removeLabel(n, l);
        if (plan.add.length || plan.remove.length) log(`#${n}: labels +${plan.add.join(",")} -${plan.remove.join(",")}`);
      }

      const comments = await client.listComments(n);
      const state = await mergeableState(client, detail, wait ? { wait } : {});
      if (canWrite && state !== "dirty" && detail.base?.ref === "main" && labelNames(detail).includes(CONFLICT_LABEL)) {
        try {
          if (await clearStaleConflictLabel(client, detail)) log(`#${n}: removed stale ${CONFLICT_LABEL}`);
        } catch (err) {
          // Report it, but still write this pull request's note and check the rest.
          result.writeErrors.push(`#${n}: ${CONFLICT_LABEL} removal failed: ${err?.message ?? err}`);
          log(`#${n}: ${CONFLICT_LABEL} removal failed: ${err?.message ?? err}`);
        }
      }
      const reasons = attentionReasons({
        isDraft: Boolean(detail.draft ?? pr.draft),
        mergeable: state === "dirty" ? "CONFLICTING" : state,
        comments,
        headSha: detail.head.sha,
      });
      const headerProblems = checkHeaderLines(detail.body);
      if (headerProblems.length) reasons.push("header");
      if (rulesProblems.length) reasons.push("rules");
      if (shownIdentity.length) reasons.push("identity");
      if (agentProblems.length) reasons.push("agents");
      if (accountProblems.length) reasons.push("account");
      const existing = findOwnerNote(comments, detail.head.sha);
      // Update an earlier note once its header problem has been fixed.
      const headerFixed = !reasons.length && existing && ["**Fix the pull request description:**", "**Fix the Rules line:**", "**Fix the pull request ownership or protected files:**", "**Fix the Lifecycle-Owner line:**"].some((m) => String(existing.body).includes(m));
      if (reasons.length || headerFixed) {
        const body = buildOwnerNote({ headSha: detail.head.sha, owner, reasons, headerProblems, rulesProblems, rulesSha: rulesSha ?? "", securityProblems: [...shownIdentity, ...agentProblems], prBody: detail.body ?? "", title: detail.title ?? "" });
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
  const result = await runOwnerLabels({ client, registry, prNumber, canWrite, rulesSha, verifyIdentity: true, delegationLookup: lookupDelegatedRepair });
  process.exitCode = reportOwnerLabels(result, {
    eventName: process.env.EVENT_NAME ?? "",
    summaryPath: process.env.GITHUB_STEP_SUMMARY ?? "",
  });
}
