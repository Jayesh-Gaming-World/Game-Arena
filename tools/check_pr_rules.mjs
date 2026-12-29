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

import { readFileSync, appendFileSync, existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { parseLifecycleOwner, LIFECYCLE_OWNER_FORMAT } from "./approved_contributor_gate.mjs";
import {
  LOBBY_WORKFLOW,
  RETIRED_ENFORCE_RULES_WORKFLOWS,
  compareEnforceRulesGuard,
  guardErrorMessage,
} from "./enforce_rules_job_guard.mjs";

export { parseLifecycleOwner, normalizeActorSlug } from "./approved_contributor_gate.mjs";

export const OWNER = "jayeshvenkat";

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
 * Rule 5 (feedback #249): non-owner collaborators may edit other jobs in
 * lobby-smoke.yml but not the enforce-rules job or the pull_request trigger
 * that runs it, and may not bring back a separate enforce-rules workflow.
 * workflowGuard is { checked, baseText, headText, error } loaded by the CLI,
 * or omitted when the workflow was not touched.
 */
export function enforceRulesJobGuardErrors({ author = "", files = [], workflowGuard = null } = {}) {
  const who = String(author ?? "").trim();
  if (who.toLowerCase() === OWNER) return [];
  const paths = changedPaths(files);
  const errors = [];
  const revived = paths.filter((p) => RETIRED_ENFORCE_RULES_WORKFLOWS.includes(p));
  if (revived.length) {
    errors.push(
      `A separate enforce-rules workflow must not be added or changed by collaborators; enforce-rules runs as a protected job in ${LOBBY_WORKFLOW}. ` +
        `Changed by "${who || "unknown"}": ${revived.join(", ")}. Remove it and propose the change to @jayeshVenkat instead.`,
    );
  }
  if (!paths.includes(LOBBY_WORKFLOW)) return errors;
  if (!workflowGuard || !workflowGuard.checked) {
    errors.push(
      `${LOBBY_WORKFLOW} changed, but enforce-rules could not compare its base and head versions` +
        (workflowGuard?.error ? ` (${workflowGuard.error})` : "") +
        ". The protected enforce-rules job cannot be verified, so this check fails closed. Re-run after the base commit is available, or ask @jayeshVenkat.",
    );
    return errors;
  }
  const problems = compareEnforceRulesGuard({ baseText: workflowGuard.baseText, headText: workflowGuard.headText });
  if (problems.length) errors.push(guardErrorMessage(problems, who));
  return errors;
}

function git(args) {
  return execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 64 * 1024 * 1024 });
}

function gitShow(rev, path) {
  try {
    return git(["show", `${rev}:${path}`]);
  } catch {
    return null;
  }
}

/**
 * Load the base (merge-base with the PR base) and head versions of lobby-smoke.yml.
 * Uses PR_BASE_SHA, or the pull_request event in GITHUB_EVENT_PATH.
 */
export function loadWorkflowGuard(env = process.env) {
  try {
    let baseSha = String(env.PR_BASE_SHA ?? "").trim();
    let headSha = String(env.PR_HEAD_SHA ?? "").trim();
    let number = String(env.PR_NUMBER ?? "").trim();
    if ((!baseSha || !headSha) && env.GITHUB_EVENT_PATH && existsSync(env.GITHUB_EVENT_PATH)) {
      const event = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, "utf8"));
      baseSha ||= String(event?.pull_request?.base?.sha ?? "");
      headSha ||= String(event?.pull_request?.head?.sha ?? "");
      number ||= String(event?.pull_request?.number ?? event?.number ?? "");
    }
    if (!baseSha) return { checked: false, error: "base commit unknown" };
    const have = (rev) => {
      try {
        git(["cat-file", "-e", `${rev}^{commit}`]);
        return true;
      } catch {
        return false;
      }
    };
    if (!have(baseSha)) {
      try {
        git(["fetch", "--no-tags", "--quiet", "origin", baseSha]);
      } catch {
        // fall through to the availability check
      }
    }
    if (!have(baseSha)) return { checked: false, error: `base commit ${baseSha.slice(0, 12)} is not available` };
    let headRev = "HEAD";
    if (headSha && !have(headSha) && number) {
      try {
        git(["fetch", "--no-tags", "--quiet", "origin", `refs/pull/${number}/head`]);
      } catch {
        // fall through
      }
    }
    if (headSha && have(headSha)) headRev = headSha;
    let mergeBase = baseSha;
    try {
      mergeBase = git(["merge-base", baseSha, headRev]).trim() || baseSha;
    } catch {
      mergeBase = baseSha;
    }
    return {
      checked: true,
      baseText: gitShow(mergeBase, LOBBY_WORKFLOW),
      headText: gitShow(headRev, LOBBY_WORKFLOW),
    };
  } catch (err) {
    return { checked: false, error: err.message };
  }
}

/**
 * Evaluate all rules. Returns { ok, errors, warnings, feedbackIds, protectedChanges }.
 */
export function evaluatePrRules({ author = "", title = "", body = "", files = [], workflowGuard = null } = {}) {
  const errors = [];
  const warnings = [];
  const paths = changedPaths(files);
  const who = String(author ?? "").trim();

  // Rule 1: protected rule files may only be changed by jayeshVenkat.
  const protectedChanges = paths.filter((p) => PROTECTED_PATHS.includes(p));
  if (protectedChanges.length && who.toLowerCase() !== OWNER) {
    errors.push(
      `Protected rule files are read-only for collaborators; only @jayeshVenkat may modify them. ` +
        `Changed by "${who || "unknown"}": ${protectedChanges.join(", ")}. ` +
        `Remove these files from the PR and propose the rule change to @jayeshVenkat instead.`,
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
        'for example "Lifecycle-Owner: jayeshVenkat (grok-bot)". <github_login> is the GitHub login that owns the PR lifecycle, ' +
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

  // Rule 5: narrow guard for the enforce-rules job inside lobby-smoke.yml.
  const guardErrors = enforceRulesJobGuardErrors({ author, files, workflowGuard });
  errors.push(...guardErrors);

  return { ok: errors.length === 0, errors, warnings, feedbackIds, protectedChanges, codeChanges, testChanges, lifecycleOwner, guardErrors };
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

function main() {
  let input;
  try {
    input = loadInput();
  } catch (err) {
    console.error(`enforce-rules: could not read PR input: ${err.message}`);
    process.exit(2);
  }
  const who = String(input?.author ?? "").trim().toLowerCase();
  if (
    input && typeof input === "object" && input.workflowGuard === undefined &&
    who !== OWNER && changedPaths(input.files).includes(LOBBY_WORKFLOW)
  ) {
    input.workflowGuard = loadWorkflowGuard();
  }
  const result = evaluatePrRules(input);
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
