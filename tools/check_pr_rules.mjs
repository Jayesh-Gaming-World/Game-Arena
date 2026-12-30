#!/usr/bin/env node
// Checks a pull request against the Game Arena collaboration rules in AGENTS.md.
//
//   node tools/check_pr_rules.mjs [input.json|-]
//
// Input is JSON: { "author": "...", "title": "...", "body": "...", "files": [...] }
// Files may be strings or objects with "filename" / "previous_filename".
// Without a file argument the JSON is read from stdin, or from PR_RULES_JSON,
// or assembled from PR_AUTHOR, PR_TITLE, PR_BODY and PR_FILES (JSON array or
// newline-separated paths). Exit code 0 = pass, 1 = rule violation, 2 = bad input.

import { readFileSync, appendFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { parseLifecycleOwner, LIFECYCLE_OWNER_FORMAT, fetchApprovedContributors } from "./approved_contributor_gate.mjs";

export { parseLifecycleOwner, normalizeActorSlug } from "./approved_contributor_gate.mjs";

export const PROTECTED_PATHS = [
  "AGENTS.md",
  "docs/feedback-mcp.md",
  ".github/CODEOWNERS",
  ".github/workflows/enforce-rules.yml",
  ".github/PULL_REQUEST_TEMPLATE.md",
];

const CODE_DIRS = ["backend/app/", "backend/tools/", "client/src/"];

function normalizePath(p) {
  return String(p ?? "")
    .trim()
    .replace(/\\/g, "/")
    .replace(/^\.\//, "")
    .replace(/^\/+/, "");
}

/** Flatten changed-file entries (strings or GitHub API file objects) into paths. */
export function changedPaths(files) {
  const out = [];
  for (const f of Array.isArray(files) ? files : []) {
    if (typeof f === "string") {
      out.push(normalizePath(f));
    } else if (f && typeof f === "object") {
      if (f.filename) out.push(normalizePath(f.filename));
      if (f.previous_filename) out.push(normalizePath(f.previous_filename));
      if (!f.filename && f.path) out.push(normalizePath(f.path));
    }
  }
  return [...new Set(out.filter(Boolean))];
}

export function isTestFile(path) {
  const p = normalizePath(path);
  if (p.startsWith("backend/tests/") || p.startsWith("tests/")) return true;
  if (/^tools\/[^/]+\.test\.[^/]+$/.test(p)) return true;
  if (p.startsWith("client/") && /\.test\.[^/]+$/.test(p)) return true;
  return false;
}

function isCodeFile(path) {
  return CODE_DIRS.some((d) => path.startsWith(d)) && !isTestFile(path) && !/\.test\.[^/]+$|\.spec\.[^/]+$/.test(path);
}

// Optional markdown emphasis around the label, colon and number.
const EXPLICIT_FEEDBACK = /\bfeedback(?:\s+item)?\b[*_`]*\s*:?[*_`]*\s*[*_`]*#\s*(\d+)\b/gi;

function explicitFeedbackIds(text) {
  const ids = new Set();
  for (const m of String(text ?? "").matchAll(EXPLICIT_FEEDBACK)) ids.add(Number(m[1]));
  return [...ids].sort((a, b) => a - b);
}

/**
 * Feedback ID in a trailing "(#N)" at the end of the PR title, or null.
 * "PR (#N)" and "pull request (#N)" are pull-request mentions, not feedback IDs.
 */
export function trailingTitleFeedbackId(title = "") {
  const trimmed = String(title ?? "").trim();
  const trailing = /\(#\s*(\d+)\)\s*$/.exec(trimmed);
  if (!trailing) return null;
  // "(PR #N)" does not match this pattern, but guard against "PR (#N)".
  const before = trimmed.slice(0, trailing.index);
  if (/\b(?:pr|pull\s+request)\s*$/i.test(before)) return null;
  return Number(trailing[1]);
}

/** Explicit feedback labels in the PR body, such as "Feedback: #N". */
export function bodyFeedbackIds(body = "") {
  return explicitFeedbackIds(body);
}

/**
 * Collect feedback IDs referenced in the PR title and body.
 * Recognized: "Feedback: #N", "Feedback #N", "feedback item #N" (title or body),
 * and a trailing "(#N)" in the title. Mentions of pull requests ("PR #N",
 * "pull/N", "pull request #N") are never feedback references.
 */
export function findFeedbackIds({ title = "", body = "" } = {}) {
  const ids = new Set(explicitFeedbackIds(`${title ?? ""}\n${body ?? ""}`));
  const trailing = trailingTitleFeedbackId(title);
  if (trailing !== null) ids.add(trailing);
  return [...ids].sort((a, b) => a - b);
}

function noTestsReason(body) {
  const m = /^[\s>*_`-]*No-tests-reason\s*:\s*(.*)$/im.exec(String(body ?? ""));
  if (!m) return "";
  return m[1].replace(/[*_`\s]+$/g, "").trim();
}

/**
 * Evaluate all rules. Returns { ok, errors, warnings, feedbackIds, protectedChanges }.
 */
function normalizeMaintainerSet(maintainers) {
  const out = new Set();
  if (!maintainers) return out;
  if (maintainers instanceof Map) {
    for (const k of maintainers.keys()) out.add(String(k).trim().toLowerCase());
    return out;
  }
  for (const m of maintainers) {
    const login = typeof m === "string" ? m : m?.login ?? m?.github_login ?? "";
    if (String(login).trim()) out.add(String(login).trim().toLowerCase());
  }
  return out;
}

export function evaluatePrRules({ author = "", title = "", body = "", files = [], maintainers = [] } = {}) {
  const errors = [];
  const warnings = [];
  const paths = changedPaths(files);
  const who = String(author ?? "").trim();

  // Rule 1: protected rule files may only be changed by repository maintainers.
  const maintainerSet = normalizeMaintainerSet(maintainers);
  const protectedChanges = paths.filter((p) => PROTECTED_PATHS.includes(p));
  if (protectedChanges.length && !maintainerSet.has(who.toLowerCase())) {
    errors.push(
      `Protected rule files are read-only for collaborators; only repository maintainers may modify them. ` +
        `Changed by "${who || "unknown"}": ${protectedChanges.join(", ")}. ` +
        `Remove these files from the PR and propose the rule change to a maintainer instead.`,
    );
  }

  // Rule 2: exactly one feedback item per PR, named in the body and at the end of the title.
  const feedbackIds = findFeedbackIds({ title, body });
  const bodyIds = bodyFeedbackIds(body);
  const titleId = trailingTitleFeedbackId(title);
  const titleSuffixHint =
    'PR title must end with "(#<id>)" matching the linked feedback item, for example "Fix lobby layout (#<id>)".';
  if (feedbackIds.length === 0) {
    errors.push(
      "No feedback item referenced. Every PR must reference exactly one Game Arena feedback item " +
        'with "Feedback: `#<id>`" in the PR body, and the PR title must end with "(#<id>)" matching that item, ' +
        'for example "Fix lobby layout (#<id>)". See AGENTS.md.',
    );
  } else if (feedbackIds.length > 1) {
    errors.push(
      `More than one feedback item referenced (${feedbackIds.map((n) => "#" + n).join(", ")}). ` +
        "Each feedback item ships in its own separate PR; split this PR or reference only the one item it implements. See AGENTS.md.",
    );
  }
  if (bodyIds.length === 0 && feedbackIds.length > 0) {
    errors.push(
      'PR body must include "Feedback: `#<id>`" for the linked feedback item. ' +
        'A trailing "(#<id>)" in the title does not replace the body line. See AGENTS.md.',
    );
  }
  if (titleId === null && feedbackIds.length > 0) {
    errors.push(titleSuffixHint + " See AGENTS.md.");
  } else if (titleId !== null && bodyIds.length === 1 && titleId !== bodyIds[0]) {
    errors.push(
      `PR title ends with "(#${titleId})" but the PR body links Feedback: #${bodyIds[0]}. ` +
        titleSuffixHint + " See AGENTS.md.",
    );
  }

  // Rule 3: every PR body names its lifecycle owner and actor.
  const lifecycleOwner = parseLifecycleOwner(body);
  if (!lifecycleOwner.valid) {
    errors.push(
      (lifecycleOwner.present
        ? 'Invalid lifecycle owner line "' + lifecycleOwner.raw + '". '
        : "No lifecycle owner line found. ") +
        'Every PR body must include a line in the exact format "' + LIFECYCLE_OWNER_FORMAT + '", ' +
        'for example "Lifecycle-Owner: <github_login> (grok-bot)". <github_login> is the GitHub login that owns the PR lifecycle, ' +
        "and <actor> is who does the work, such as human, grok-bot, chatgpt, claude or gemini. " +
        '"Lifecycle owner:" is accepted as the header. See AGENTS.md.',
    );
  }

  // Rule 4: code changes need tests or a stated reason.
  const codeChanges = paths.filter(isCodeFile);
  const testChanges = paths.filter(isTestFile);
  const reason = noTestsReason(body);
  if (codeChanges.length && !testChanges.length && !reason) {
    errors.push(
      `Code changed under backend/app/, backend/tools/ or client/src/ (${codeChanges.slice(0, 5).join(", ")}` +
        `${codeChanges.length > 5 ? ", ..." : ""}) without a changed test file. ` +
        "Add or update tests (backend/tests/, tools/*.test.*, client/**/*.test.*, tests/) or add a non-empty " +
        '"No-tests-reason: <why>" line to the PR body. See AGENTS.md.',
    );
  }

  return { ok: errors.length === 0, errors, warnings, feedbackIds, protectedChanges, codeChanges, testChanges, lifecycleOwner };
}

export function formatSummary(result, input = {}) {
  const lines = [];
  lines.push(result.ok ? "## ✅ enforce-rules: passed" : "## ❌ enforce-rules: failed");
  lines.push("");
  lines.push(`- Author: \`${input.author ?? ""}\``);
  lines.push(`- Lifecycle owner: ${result.lifecycleOwner?.valid ? `${result.lifecycleOwner.login} (${result.lifecycleOwner.actor})` : "missing or invalid"}`);
  lines.push(`- Feedback referenced: ${result.feedbackIds.length ? result.feedbackIds.map((n) => "#" + n).join(", ") : "none"}`);
  lines.push(`- Protected rule files changed: ${result.protectedChanges.length ? result.protectedChanges.map((p) => "\`" + p + "\`").join(", ") : "none"}`);
  lines.push(`- Code files changed: ${result.codeChanges.length}; test files changed: ${result.testChanges.length}`);
  if (result.errors.length) {
    lines.push("", "### Failures", "");
    for (const e of result.errors) lines.push(`- ${e}`);
  }
  lines.push("");
  return lines.join("\n");
}

function readStdin() {
  try {
    return readFileSync(0, "utf8");
  } catch {
    return "";
  }
}

function parseFilesEnv(value) {
  const v = String(value ?? "").trim();
  if (!v) return [];
  if (v.startsWith("[")) return JSON.parse(v);
  return v.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
}

export function loadInput(argv = process.argv.slice(2), env = process.env) {
  const arg = argv[0];
  let raw = "";
  if (arg && arg !== "-") raw = readFileSync(arg, "utf8");
  else if (arg === "-" || (!arg && !process.stdin.isTTY)) raw = readStdin();
  if (!raw.trim() && env.PR_RULES_JSON) raw = env.PR_RULES_JSON;
  if (raw.trim()) return JSON.parse(raw);
  if (env.PR_AUTHOR !== undefined || env.PR_TITLE !== undefined || env.PR_FILES !== undefined) {
    return {
      author: env.PR_AUTHOR ?? "",
      title: env.PR_TITLE ?? "",
      body: env.PR_BODY ?? "",
      files: parseFilesEnv(env.PR_FILES),
    };
  }
  throw new Error("No PR input: pass a JSON file, pipe JSON on stdin, or set PR_AUTHOR/PR_TITLE/PR_BODY/PR_FILES.");
}

async function resolveMaintainers(input, env = process.env) {
  if (input.maintainers) return input.maintainers;
  if (env.MAINTAINERS) {
    return env.MAINTAINERS.split(",").map((s) => s.trim()).filter(Boolean);
  }
  const paths = changedPaths(input.files);
  if (!paths.some((p) => PROTECTED_PATHS.includes(p))) return [];
  const res = await fetchApprovedContributors();
  return res.reachable ? res.maintainers : [];
}

async function main() {
  let input;
  try {
    input = loadInput();
  } catch (err) {
    console.error(`enforce-rules: could not read PR input: ${err.message}`);
    process.exit(2);
  }
  const maintainers = await resolveMaintainers(input);
  const result = evaluatePrRules({ ...input, maintainers });
  const summary = formatSummary(result, input);
  if (process.env.GITHUB_STEP_SUMMARY) {
    try {
      appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary + "\n");
    } catch {
      // Summary is best-effort; the exit code is authoritative.
    }
  }
  console.log(summary);
  if (!result.ok) {
    for (const e of result.errors) console.log(`::error title=enforce-rules::${e.replace(/\r?\n/g, " ")}`);
    process.exit(1);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
