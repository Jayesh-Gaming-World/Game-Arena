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
import { fetchMaintainerApps, registeredAppFor } from "./maintainer_apps.mjs";
import { codeReviewVerdict } from "./review_verdict.mjs";

export { parseLifecycleOwner, normalizeActorSlug } from "./approved_contributor_gate.mjs";


export const PROTECTED_PATHS = [
  "AGENTS.md",
  "docs/feedback-mcp.md",
  ".github/CODEOWNERS",
  ".github/workflows/enforce-rules.yml",
  ".github/PULL_REQUEST_TEMPLATE.md",
  "tools/check_pr_rules.mjs",
  "tools/maintainer_approvers.mjs",
  "tools/maintainer-approvers.json",
  "tools/review_verdict.mjs",
  "tools/maintainer_apps.mjs",
  ".github/workflows/lobby-smoke.yml",
  ".github/workflows/enforce-rules-review.yml",
  "docs/ci.md",
];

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
 * request author never counts. A later COMMENTED review does not cancel an
 * approval; a later DISMISSED or CHANGES_REQUESTED review does.
 */
export function maintainerApprovedCurrentHead(reviews, headSha, trustedApprovers = [], author = "") {
  const head = String(headSha ?? "").trim().toLowerCase();
  if (!/^[0-9a-f]{40}$/.test(head)) return false;
  const authorLogin = String(author ?? "").trim().toLowerCase();
  const trusted = [...new Set((Array.isArray(trustedApprovers) ? trustedApprovers : [])
    .map((l) => String(l ?? "").trim().toLowerCase())
    .filter((l) => l && l !== authorLogin && !/\[bot\]$/i.test(l)))];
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
  const protectedChanges = paths.filter((p) => PROTECTED_PATHS.includes(p));
  const approvedOnHead = maintainerApprovedCurrentHead(reviews, headSha, trustedApprovers, who);
  const approvalMissing = protectedChanges.length > 0 && !approvedOnHead;
  if (approvalMissing) {
    errors.push(
      "Protected rule files need an APPROVED review from a human maintainer on the current head SHA. " +
        "An approval on an older head does not count, and neither does an approval from an account that is not a maintainer. " +
        'Changed by "' + (who || "unknown") + '": ' + protectedChanges.join(", ") + ".",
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

/**
 * Read the registered maintainer Apps from the backend and report the Code
 * Review Agent's verdict. The verdict never replaces a human maintainer's
 * approval. An unavailable registry trusts no App and leaves any human
 * maintainer approval unchanged.
 */
export async function evaluateCiPrRules(input, options = {}) {
  const apps = await fetchMaintainerApps(options);
  const reviews = Array.isArray(input?.reviews) ? input.reviews : [];
  // A registered App's account is never a human maintainer.
  const registeredIds = new Set(apps.map((a) => String(a.bot_user_id)));
  const humanReviews = reviews.filter((r) => !(r?.user && registeredIds.has(String(r.user.id))));
  const result = { ...evaluatePrRules({ ...input, reviews: humanReviews }) };
  let verdict = null;
  try {
    verdict = codeReviewVerdict(reviews, input?.headSha, input?.authorUser ?? null, apps);
  } catch (err) {
    result.errors = [...result.errors, String(err?.message ?? err)];
    result.ok = false;
    result.approvalPending = false;
  }
  const appAuthor = Boolean(input?.authorUser && registeredAppFor(input.authorUser, apps));
  return { ...result, codeReview: { registryAvailable: apps.length > 0, verdict, registeredAppAuthor: appAuthor } };
}

async function main() {
  let input;
  try {
    input = loadInput();
  } catch (err) {
    console.error(`enforce-rules: could not read PR input: ${err.message}`);
    process.exit(2);
  }
  const result = process.env.PR_RULES_CHECK_MAINTAINER_APPS === "1"
    ? await evaluateCiPrRules(input)
    : evaluatePrRules(input);
  let summary = formatSummary(result, input);
  if (result.codeReview) {
    const c = result.codeReview;
    if (!summary.endsWith("\n")) summary += "\n";
    summary += [
      "- Maintainer Apps registry: " + (c.registryAvailable ? "loaded" : "unavailable; no App is trusted"),
      "- Author is a registered maintainer App: " + (c.registeredAppAuthor ? "yes" : "no"),
      "- Code Review Agent verdict on the current head: " + (c.verdict ?? "none") + " (not a human maintainer approval)",
      "",
    ].join("\n");
  }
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


if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
