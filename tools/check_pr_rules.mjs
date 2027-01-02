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
import { parseLifecycleOwner, LIFECYCLE_OWNER_FORMAT } from "./approved_contributor_gate.mjs";

export { parseLifecycleOwner, normalizeActorSlug } from "./approved_contributor_gate.mjs";


export const PROTECTED_PATHS = [
  "AGENTS.md",
  "CLAUDE.md",
  "CONTRIBUTING.md",
  "docs/pr-lifecycle-claims.md",
  "docs/review-knowledge.md",
  "docs/feedback-mcp.md",
  ".github/CODEOWNERS",
  ".github/workflows/enforce-rules.yml",
  ".github/PULL_REQUEST_TEMPLATE.md",
  "tools/check_pr_rules.mjs",
  "tools/maintainer_approvers.mjs",
  "tools/maintainer-approvers.json",
  "tools/review_verdict.mjs",
  "tools/app-merge-gate.mjs",
  "tools/app-review-gate.mjs",
  "tools/pr-owner-labels.mjs",
  "tools/maintainer-approval-label.mjs",
  "backend/app/distributed_review.py",
  "backend/app/maintainer_merge.py",
  "backend/app/maintainer_ci.py",
  "backend/app/pr_lifecycle.py",
  "backend/app/pr_workflow.py",
  "backend/app/workflow_backfill.py", "backend/app/workflow_evidence.py",
  ".github/workflows/lobby-smoke.yml",
  ".github/workflows/enforce-rules-review.yml",
  "docs/ci.md",
];

export const PROTECTED_PREFIXES = [".github/", "docs/agents/"];

// These files control who can approve or change the approval policy itself.
const ALWAYS_APPROVE = new Set([
  ".github/CODEOWNERS",
  "CODEOWNERS",
  "docs/CODEOWNERS",
  "tools/check_pr_rules.mjs",
  "tools/maintainer_approvers.mjs",
  "tools/maintainer-approvers.json",
  "tools/review_verdict.mjs",
  "tools/app-merge-gate.mjs",
  "tools/app-review-gate.mjs",
  "tools/pr-owner-labels.mjs",
  "tools/maintainer-approval-label.mjs",
  "backend/app/distributed_review.py",
  "backend/app/maintainer_merge.py",
  "backend/app/maintainer_ci.py",
  "backend/app/pr_lifecycle.py",
  "backend/app/pr_workflow.py",
  "backend/app/workflow_backfill.py", "backend/app/workflow_evidence.py",
  ".github/workflows/enforce-rules.yml",
  ".github/workflows/enforce-rules-review.yml",
  ".github/workflows/lobby-smoke.yml",
]);

export function isAgentInstruction(path) {
  return ["AGENTS.md", "CLAUDE.md", "CONTRIBUTING.md", "docs/ci.md",
    "docs/pr-lifecycle-claims.md", "docs/review-knowledge.md", "docs/feedback-mcp.md"].includes(path)
    || path.startsWith("docs/agents/");
}

// Only exact, conventional misspellings in plain prose can bypass human review.
// Missing, renamed, oversized, code, markup and all other edits fail closed.
const TYPO = new Map([
  ["teh", "the"], ["recieve", "receive"], ["seperate", "separate"],
  ["occured", "occurred"], ["accomodate", "accommodate"], ["documemtation", "documentation"],
]);

export function safeInstructionEdit(file) {
  if (!file || file.status !== "modified" || file.previous_filename ||
      !isAgentInstruction(file.filename ?? "") ||
      typeof file.beforeText !== "string" || typeof file.afterText !== "string") return false;
  const { beforeText: before, afterText: after } = file;
  // Standalone Markdown anchor lines are inert when unchanged.
  const htmlScreen = (before + "\n" + after).replace(/^<a id="[A-Za-z0-9_-]+"><\/a>$/gim, "");
  if (before.length > 262144 || after.length > 262144 || before === after ||
      /[\r\0\uFFFD]/.test(before + after) || /<!--|<\/?(?:a|b|blockquote|code|details|div|em|h[1-6]|i|li|ol|p|pre|script|span|strong|style|summary|table|td|th|tr|ul|textarea|title|template|noscript|iframe|xmp|svg|math|form|section|article|aside|header|footer|main|nav|label|button|select|option|dl|dt|dd|figure|figcaption|address|center|font|small|sub|sup|u|s|mark|q|ruby|rt|rp|kbd|samp|var|pre)(?:\s|>)/i.test(htmlScreen)) return false;
  const a = before.split("\n"), b = after.split("\n");
  if (a.length !== b.length) return false;
  let fence = null, changed = false;
  for (let i = 0; i < a.length; i++) {
    const line = a[i];
    const match = /^\s*(\`{3,}|~{3,})/.exec(line);
    if (match) {
      if (!fence) fence = match[1];
      else if (match[1][0] === fence[0] && match[1].length >= fence.length &&
               line.trim() === match[1]) fence = null;
    }
    if (line === b[i]) continue;
    if (fence || match || !/^[A-Za-z][A-Za-z ,.!?'’-]*$/.test(line) ||
        !/^[A-Za-z][A-Za-z ,.!?'’-]*$/.test(b[i])) return false;
    const oldTokens = line.match(/[A-Za-z]+|[^A-Za-z]+/g) ?? [];
    const newTokens = b[i].match(/[A-Za-z]+|[^A-Za-z]+/g) ?? [];
    if (oldTokens.length !== newTokens.length) return false;
    for (let j = 0; j < oldTokens.length; j++) {
      if (oldTokens[j] !== newTokens[j] && TYPO.get(oldTokens[j]) !== newTokens[j]) return false;
    }
    changed = true;
  }
  return changed;
}

// Keep this policy in sync with the server's distributed_review.py.
const REQUIRE_EXTRA_MAINTAINER_APPROVAL = false;

export function requiresHumanApproval(files, { author = "", owner = "", trustedApprovers = [] } = {}) {
  const trusted = new Set(trustedApprovers.map(v => String(v).toLowerCase()));
  const directMaintainer = author && !/\[bot\]$/i.test(author) &&
    author.toLowerCase() === owner.toLowerCase() && trusted.has(owner.toLowerCase());
  if (directMaintainer && !REQUIRE_EXTRA_MAINTAINER_APPROVAL) return false;
  return changedPaths(files).some(path => {
    if (!(PROTECTED_PATHS.includes(path) || PROTECTED_PREFIXES.some(p => path.startsWith(p)) || ALWAYS_APPROVE.has(path))) return false;
    if (!directMaintainer || ALWAYS_APPROVE.has(path)) return true;
    if (!isAgentInstruction(path)) return false;
    const entry = files.find(f => typeof f === "object" && f?.filename === path);
    return !safeInstructionEdit(entry);
  });
}

/** Attach bounded, exact-revision document contents as data for the conservative classifier. */
export async function loadInstructionContents(files, baseSha, headSha, readContent) {
  if (!/^[0-9a-f]{40}$/i.test(baseSha ?? "") || !/^[0-9a-f]{40}$/i.test(headSha ?? "")) return files;
  if (files.filter(f => f?.status === "modified" && isAgentInstruction(f.filename ?? "")).length > 8) return files;
  return Promise.all(files.map(async file => {
    if (!file || file.status !== "modified" || file.previous_filename ||
        !isAgentInstruction(file.filename ?? "")) return file;
    try {
      const [beforeText, afterText] = await Promise.all([
        readContent(file.filename, baseSha), readContent(file.filename, headSha),
      ]);
      return { ...file, beforeText, afterText };
    } catch {
      return file; // Missing evidence requires human approval.
    }
  }));
}

export function decodeInstructionContent(data) {
  if (!data || data.type !== "file" || data.encoding !== "base64" ||
      !Number.isSafeInteger(data.size) || data.size > 262144 || typeof data.content !== "string") {
    throw new Error("Invalid instruction content");
  }
  const encoded = data.content.replace(/\s/g, "");
  const bytes = Buffer.from(encoded, "base64");
  if (bytes.length !== data.size || bytes.toString("base64") !== encoded) throw new Error("Invalid base64");
  const text = bytes.toString("utf8");
  if (text.includes("\uFFFD")) throw new Error("Invalid UTF-8");
  return text;
}

/** Generated test catalog; written only by the post-merge job on main (feedback #379). */
export const GENERATED_TEST_CATALOG = "backend/app/test_suites_catalog.json";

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

// Ignore only a relationship's own label, never another reference on the same line.
const RELATED_LABEL = /\b(?:related(?:[ \t]+to)?|depends[ \t]+on|dependency|follow[- ]up[ \t]+to)\b[*_: \t]+feedback\b/gi;
const FEEDBACK_HEADER = /^[ \t>*_`-]*feedback(?:[ \t]+item)?[*_`]*[ \t]*:[ \t*_`]*#\s*\d+/gim;
// Optional markdown emphasis around the label, colon and number.
const EXPLICIT_FEEDBACK = /\bfeedback(?:\s+item)?\b[*_`]*\s*:?[*_`]*\s*[*_`]*#\s*(\d+)\b/gi;

function explicitFeedbackIds(text) {
  const ids = new Set();
  for (const m of String(text ?? "").matchAll(EXPLICIT_FEEDBACK)) ids.add(Number(m[1]));
  return [...ids].sort((a, b) => a - b);
}

/**
 * Feedback ID in a trailing "(Feedback #N)" or legacy "(#N)" at the end of the PR title, or null.
 * "PR (#N)" and "pull request (#N)" are pull-request mentions, not feedback IDs.
 */
export function trailingTitleFeedbackId(title = "") {
  const trimmed = String(title ?? "").trim();
  const labeled = /\(Feedback #([0-9]+)\)$/.exec(trimmed);
  if (labeled) return Number(labeled[1]);
  const trailing = /\(#\s*(\d+)\)\s*$/.exec(trimmed);
  if (!trailing) return null;
  // "(PR #N)" does not match this pattern, but guard against "PR (#N)".
  const before = trimmed.slice(0, trailing.index);
  if (/\b(?:pr|pull\s+request)\s*$/i.test(before)) return null;
  return Number(trailing[1]);
}

/**
 * Locate the PR's Lessons content. Supports a "## Lessons" heading (any level)
 * and the single-line form "Lessons: none relevant (list_feedback ...)".
 * A heading section ends at the next heading, a horizontal rule, or an
 * unbulleted PR metadata line, so the PR's own Feedback line still counts.
 */
function parseLessons(body = "") {
  const text = String(body ?? "");
  const lines = text.split("\n");
  // Hidden template guidance neither starts nor fills a Lessons section.
  const visible = text
    .replace(/<!--[\s\S]*?(?:-->|$)/g, (m) => m.replace(/[^\r\n]/g, " "))
    .split("\n")
    .map((l) => l.replace(/\r$/, ""));
  const inLessons = new Array(lines.length).fill(false);
  const content = [];
  let mode = null; // "section" or "list" (a Lessons: label followed by bullets)
  let fence = null;

  for (let i = 0; i < visible.length; i++) {
    const line = visible[i];
    const fenceMatch = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (fence) {
      if (mode === "section") {
        inLessons[i] = true;
      } else {
        mode = null;
      }
      const closes = fenceMatch && fenceMatch[1][0] === fence[0] &&
        fenceMatch[1].length >= fence.length && !fenceMatch[2].trim();
      if (closes) fence = null;
      else if (mode === "section") content.push(line);
      continue;
    }
    if (fenceMatch) {
      fence = fenceMatch[1];
      if (mode === "section") inLessons[i] = true;
      else mode = null;
      continue;
    }

    const heading = /^ {0,3}#{1,6}(?:[ \t]+(.*)|[ \t]*)$/.exec(line);
    if (heading) {
      const name = String(heading[1] ?? "")
        .replace(/[ \t]+#+[ \t]*$/, "")
        .replace(/[*_:`]/g, "")
        .trim();
      mode = /^lessons$/i.test(name) ? "section" : null;
      if (mode) inLessons[i] = true;
      continue;
    }

    if (
      /^ {0,3}(?:-{3,}|\*{3,}|_{3,})[ \t]*$/.test(line) ||
      /^ {0,3}<\/?h[1-6]\b/i.test(line) ||
      /^ {0,3}(?:\*\*|__|`)?(?:Feedback|Lifecycle[- ]Owner|No-tests-reason)(?:\*\*|__|`)?[ \t]*:/i.test(line)
    ) {
      mode = null;
      continue;
    }

    const label = /^ {0,3}(?:[-*+][ \t]+)?(?:\*\*|__)?Lessons(?:\*\*|__)?[ \t]*:(?:\*\*|__)?[ \t]*(.*)$/i.exec(line);
    if (label) {
      inLessons[i] = true;
      content.push(label[1]);
      if (!label[1].trim()) mode = "list";
      else if (mode !== "section") mode = null;
      continue;
    }

    if (mode === "section") {
      inLessons[i] = true;
      content.push(line);
    } else if (mode === "list") {
      if (!line.trim()) continue;
      if (/^[ \t]*(?:[-*+]|\d+[.)])(?:[ \t]+|$)/.test(line)) {
        inLessons[i] = true;
        content.push(line);
      } else {
        mode = null;
      }
    }
  }

  const filled = content.some((line) => /[^\s\-*+.]/.test(line));
  return { lines, inLessons, filled };
}

/** Remove numbered references inside the Lessons section from the one-feedback rule. */
function withoutLessonReferences(body = "") {
  const text = body ?? "";
  if (!/lessons/i.test(String(text))) return text;
  const { lines, inLessons } = parseLessons(text);
  return lines
    .map((line, i) => (inLessons[i] ? line.replace(/#\s*\d+/g, "#lesson") : line))
    .join("\n");
}

/** Explicit feedback labels in the PR body, such as "Feedback: #N". */
export function bodyFeedbackIds(body = "") {
  return explicitFeedbackIds(String(withoutLessonReferences(body)).replace(RELATED_LABEL, ""));
}

/**
 * Collect feedback IDs referenced in the PR title and body.
 * Recognized: "Feedback: #N", "Feedback #N", "feedback item #N" (title or body),
 * and a trailing "(Feedback #N)" or legacy "(#N)" in the title. Mentions of pull requests ("PR #N",
 * "pull/N", "pull request #N") are never feedback references.
 */
export function findFeedbackIds({ title = "", body = "" } = {}) {
  const ids = new Set([...explicitFeedbackIds(title), ...bodyFeedbackIds(body)]);
  const trailing = trailingTitleFeedbackId(title);
  if (trailing !== null) ids.add(trailing);
  return [...ids].sort((a, b) => a - b);
}

function noTestsReason(body) {
  const m = /^[\s>*_`-]*No-tests-reason\s*:\s*(.*)$/im.exec(String(body ?? ""));
  if (!m) return "";
  return m[1].replace(/[*_`\s]+$/g, "").trim();
}


function reviewLogin(review) {
  return String(review?.user?.login ?? "").trim().toLowerCase();
}

/** Bot accounts (user.type Bot, or a login ending in [bot]) are never human maintainers. */
export function isBotReview(review) {
  const type = String(review?.user?.type ?? "").trim().toLowerCase();
  return type === "bot" || /\[bot\]$/i.test(String(review?.user?.login ?? "").trim());
}

function reviewTime(review) {
  const t = Date.parse(review?.submitted_at ?? "");
  return Number.isFinite(t) ? t : 0;
}

/**
 * Latest review state for one reviewer. COMMENTED and PENDING reviews do not
 * change that state, matching GitHub's review decision. A dismissed review
 * has state DISMISSED.
 */
export function latestReviewFor(reviews, login) {
  const want = String(login ?? "").trim().toLowerCase();
  const decisive = (Array.isArray(reviews) ? reviews : [])
    .filter((review) => reviewLogin(review) === want && !isBotReview(review))
    .filter((review) => {
      const state = String(review?.state ?? "").toUpperCase();
      return state !== "COMMENTED" && state !== "PENDING";
    })
    .sort((a, b) => reviewTime(a) - reviewTime(b) || Number(a?.id ?? 0) - Number(b?.id ?? 0));
  return decisive.length ? decisive[decisive.length - 1] : null;
}

/**
 * True when some trusted approver's latest review is APPROVED and was
 * submitted on the pull request's current head SHA. trustedApprovers is the
 * list of reviewer logins that the workflow resolved from the single
 * approver config (tools/maintainer-approvers.json). An approval by the pull
 * request author or its lifecycle owner never counts. A later COMMENTED review does not cancel an
 * approval; a later DISMISSED or CHANGES_REQUESTED review does.
 */
export function maintainerApprovedCurrentHead(reviews, headSha, trustedApprovers = [], author = "", owner = "") {
  const head = String(headSha ?? "").trim().toLowerCase();
  if (!/^[0-9a-f]{40}$/.test(head)) return false;
  const authorLogin = String(author ?? "").trim().toLowerCase();
  const ownerLogin = String(owner ?? "").trim().toLowerCase();
  const trusted = [...new Set((Array.isArray(trustedApprovers) ? trustedApprovers : [])
    .map((l) => String(l ?? "").trim().toLowerCase())
    .filter((l) => l && l !== authorLogin && l !== ownerLogin && !/\[bot\]$/i.test(l)))];
  return trusted.some((login) => {
    const latest = latestReviewFor(reviews, login);
    if (!latest) return false;
    if (String(latest.state ?? "").toUpperCase() !== "APPROVED") return false;
    return String(latest.commit_id ?? "").trim().toLowerCase() === head;
  });
}

/**
 * Evaluate all rules. Returns { ok, errors, warnings, feedbackIds, protectedChanges }.
 */
export function evaluatePrRules({ author = "", title = "", body = "", files = [], reviews = [], headSha = "", trustedApprovers = [] } = {}) {
  const errors = [];
  const warnings = [];
  const paths = changedPaths(files);
  const who = String(author ?? "").trim();

  // Rule 1: protected rule files pass only when a trusted maintainer
  // approver's latest review is APPROVED on the current head SHA. Being the
  // author, maintainer or not, does not pass the check.
  const protectedChanges = paths.filter((p) => ALWAYS_APPROVE.has(p) || PROTECTED_PATHS.includes(p) || PROTECTED_PREFIXES.some((prefix) => p.startsWith(prefix)));
  const lifecycleOwner = parseLifecycleOwner(body);
  const login = who.toLowerCase();
  const ownerLogin = lifecycleOwner.valid ? lifecycleOwner.login.toLowerCase() : "";
  const trusted = new Set((Array.isArray(trustedApprovers) ? trustedApprovers : []).map((value) => String(value).trim().toLowerCase()));
  // Registered App ownership is verified by the independent runtime gate.
  // Direct authoring requires a live trusted maintainer, not a PR-body assertion.
  const appAuthor = /\[bot\]$/i.test(who);
  if (protectedChanges.length && (!ownerLogin || lifecycleOwner.entries.length !== 1 || !trusted.has(ownerLogin) || (!appAuthor && login !== ownerLogin))) {
    errors.push("Protected rule files require an authorized maintainer author and matching Lifecycle-Owner.");
  }
  const approvedOnHead = maintainerApprovedCurrentHead(reviews, headSha, trustedApprovers, who, ownerLogin);
  const approvalMissing = requiresHumanApproval(files, { author: who, owner: ownerLogin, trustedApprovers }) && !approvedOnHead;
  if (approvalMissing) {
    errors.push(
      "Protected rule files need an APPROVED review from a human maintainer on the current head SHA. " +
        "An approval on an older head does not count, and neither does an approval from the author, lifecycle owner, or an account that is not a maintainer. " +
        'Changed by "' + (who || "unknown") + '": ' + protectedChanges.join(", ") + ".",
    );
  }

  // Rule 2: exactly one feedback item per PR, named in the body and at the end of the title.
  const feedbackIds = findFeedbackIds({ title, body });
  const bodyIds = bodyFeedbackIds(body);
  const titleId = trailingTitleFeedbackId(title);
  const titleSuffixHint =
    'PR title must end with "(Feedback #<id>)" matching the linked feedback item, for example "Fix lobby layout (Feedback #<id>)".';
  if ((String(withoutLessonReferences(body)).match(FEEDBACK_HEADER) ?? []).length > 1) {
    errors.push("Keep one Feedback header. Use Related to or Depends on for context.");
  }
  if (feedbackIds.length === 0) {
    errors.push(
      "No feedback item referenced. Every PR must reference exactly one Game Arena feedback item " +
        'with "Feedback: `#<id>`" in the PR body, and the PR title must end with "(Feedback #<id>)" matching that item, ' +
        'for example "Fix lobby layout (Feedback #<id>)". See AGENTS.md.',
    );
  } else if (feedbackIds.length > 1) {
    errors.push(
      `More than one feedback item referenced (${feedbackIds.map((n) => "#" + n).join(", ")}). ` +
        "Keep one primary item per PR. Use Related to or Depends on for contextual references. See AGENTS.md.",
    );
  }
  if (bodyIds.length === 0 && feedbackIds.length > 0) {
    errors.push(
      'PR body must include "Feedback: `#<id>`" for the linked feedback item. ' +
        'A trailing "(Feedback #<id>)" in the title does not replace the body line. See AGENTS.md.',
    );
  }
  if (titleId === null && feedbackIds.length > 0) {
    errors.push(titleSuffixHint + " See AGENTS.md.");
  } else if (titleId !== null && bodyIds.length === 1 && titleId !== bodyIds[0]) {
    errors.push(
      `PR title identifies feedback #${titleId} but the PR body links Feedback: #${bodyIds[0]}. ` +
        titleSuffixHint + " See AGENTS.md.",
    );
  }

  // Rule 3: every PR body names its lifecycle owner and actor.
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

  // Rule 5 (feedback #379): pull requests never commit the generated test
  // catalog. Only the post-merge job on main writes it, so a pull request that
  // edits it would conflict with every other open pull request after a merge.
  if (paths.includes(GENERATED_TEST_CATALOG)) {
    errors.push(
      GENERATED_TEST_CATALOG + " is generated and owned by the post-merge job on main; pull requests must not change it. " +
        "Merge current main into the branch and take main's version: git checkout origin/main -- " + GENERATED_TEST_CATALOG + ". " +
        "CI still checks that the generator runs cleanly on this pull request. See docs/ci.md.",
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

  // Lessons are advisory only. A missing or empty section never fails a PR.
  let hasLessons = false;
  try {
    hasLessons = parseLessons(body).filled;
  } catch {
    hasLessons = false;
  }
  if (!hasLessons) {
    warnings.push(
      "PR body has no Lessons section or it is empty. Call list_feedback with has_learning: true, filtered by scope, game or tag, " +
        'and list the lessons, or write "Lessons: none relevant (list_feedback <how called>)". ' +
        "This warning does not block the PR.",
    );
  }

  // True when the only failure is a missing human maintainer approval. The
  // workflow then fails enforce-rules without the fail-fast cancellation, so
  // the other mandatory checks finish and a later approval can turn the head
  // green by re-running only enforce-rules.
  const approvalPending = approvalMissing && errors.length === 1;
  return { ok: errors.length === 0, errors, warnings, feedbackIds, protectedChanges, codeChanges, testChanges, lifecycleOwner, approvalPending };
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
  if (result.warnings?.length) {
    lines.push("", "### Warnings", "");
    for (const w of result.warnings) lines.push("- " + w);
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
    let reviews = [];
    if (env.PR_REVIEWS) {
      const parsed = JSON.parse(env.PR_REVIEWS);
      reviews = Array.isArray(parsed) ? parsed.flat() : [];
    }
    return {
      author: env.PR_AUTHOR ?? "",
      title: env.PR_TITLE ?? "",
      body: env.PR_BODY ?? "",
      files: parseFilesEnv(env.PR_FILES),
      reviews,
      headSha: env.PR_HEAD_SHA ?? "",
      trustedApprovers: env.PR_TRUSTED_APPROVERS ? JSON.parse(env.PR_TRUSTED_APPROVERS) : [],
    };
  }
  throw new Error("No PR input: pass a JSON file, pipe JSON on stdin, or set PR_AUTHOR/PR_TITLE/PR_BODY/PR_FILES.");
}

/** Exit code when the only failure is a missing human maintainer approval. */
export const EXIT_APPROVAL_PENDING = 3;

function main() {
  let input;
  try {
    input = loadInput();
  } catch (err) {
    console.error(`enforce-rules: could not read PR input: ${err.message}`);
    process.exit(2);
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
  for (const w of result.warnings) {
    const escaped = String(w).replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A");
    console.log("::warning title=enforce-rules::" + escaped);
  }
  if (!result.ok) {
    for (const e of result.errors) console.log(`::error title=enforce-rules::${e.replace(/\r?\n/g, " ")}`);
    if (result.approvalPending && process.env.GITHUB_OUTPUT) {
      try {
        appendFileSync(process.env.GITHUB_OUTPUT, "approval_pending=true\n");
      } catch {
        // Without the output the fail-fast watcher treats this as an ordinary failure.
      }
    }
    process.exit(result.approvalPending ? EXIT_APPROVAL_PENDING : 1);
  }
}


if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
