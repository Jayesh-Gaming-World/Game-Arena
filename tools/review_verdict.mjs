// Reads the Code Review Agent's verdict from pull request reviews
// (feedback #365, decision of Dec 29, 2026), and, in shadow_only mode, an
// eligible human maintainer's GitHub review verdict (feedback #407).
//
// The Code Review Agent posts verdicts only as the GitHub App
// game-arena-grok-bot[bot]:
//   - APPROVED or CHANGES_REQUESTED reviews from the App, or
//   - on a pull request the App itself authored (GitHub blocks self-review),
//     a COMMENTED review from the App (only when the PR author is the App) whose body carries
//     <!-- review-approved:<full head sha> --> or
//     <!-- review-changes:<full head sha> -->.
// In shadow_only mode, an APPROVED or CHANGES_REQUESTED review on the exact
// current head from an eligible human maintainer is also an accepted code
// review verdict. Eligibility uses the same trusted-approver source as
// tools/maintainer_approvers.mjs, and the reviewer must be independent of the
// verified author, the Lifecycle-Owner and any repair delegates. If either
// source requests changes on that head, changes win. Dismissed and stale
// reviews and plain comments do not count. distributed_enforced mode is
// unchanged: only the independent exact-head MCP verdict is authoritative.
// Reviews from any other account are never read as a verdict. A verdict
// counts only for the pull request's current head SHA.

export const REVIEW_APP_LOGIN = "game-arena-grok-bot[bot]";

const MARKER = /<!--\s*review-(approved|changes):([0-9a-fA-F]{40})\s*-->/g;

const loginOf = (review) => String(review?.user?.login ?? "").trim().toLowerCase();
const sha = (v) => String(v ?? "").trim().toLowerCase();
const time = (review) => Date.parse(review?.submitted_at ?? "") || 0;
const logins = (values) => new Set((Array.isArray(values) ? values : [])
  .map((v) => String(v ?? "").trim().toLowerCase()).filter(Boolean));

export function isReviewApp(review) {
  return loginOf(review) === REVIEW_APP_LOGIN;
}

/** A bot account is never a human maintainer. */
export function isBotReview(review) {
  const type = String(review?.user?.type ?? "").trim().toLowerCase();
  return type === "bot" || /\[bot\]$/i.test(loginOf(review));
}

/**
 * Verdict carried by one review: "approved", "changes", or null.
 * headSha is the pull request's current head.
 */
export function verdictOfReview(review, headSha, prAuthor = "") {
  if (!isReviewApp(review)) return null;
  const head = sha(headSha);
  if (!/^[0-9a-f]{40}$/.test(head)) return null;
  const state = String(review?.state ?? "").toUpperCase();
  if (state === "APPROVED" || state === "CHANGES_REQUESTED") {
    if (sha(review?.commit_id) !== head) return null;
    return state === "APPROVED" ? "approved" : "changes";
  }
  if (state === "COMMENTED") {
    const found = [...String(review?.body ?? "").matchAll(MARKER)];
    // A marker COMMENT is the verdict only on a pull request the App authored,
    // where GitHub blocks the App's own APPROVE / REQUEST_CHANGES review.
    if (String(prAuthor ?? "").trim().toLowerCase() !== REVIEW_APP_LOGIN) return null;
    const onHead = found.filter((m) => m[2].toLowerCase() === head);
    const kinds = new Set(onHead.map((m) => m[1]));
    if (kinds.size !== 1) return null;
    return [...kinds][0] === "approved" ? "approved" : "changes";
  }
  return null;
}

/**
 * Latest Code Review Agent verdict on the current head, or null.
 * A DISMISSED review from the App clears its earlier verdicts.
 */
export function codeReviewVerdict(reviews, headSha, prAuthor = "") {
  const list = (Array.isArray(reviews) ? reviews : [])
    .filter(isReviewApp)
    .sort((a, b) => time(a) - time(b) || Number(a?.id ?? 0) - Number(b?.id ?? 0));
  let verdict = null;
  for (const review of list) {
    const state = String(review?.state ?? "").toUpperCase();
    if (state === "DISMISSED") { verdict = null; continue; }
    if (state === "PENDING") continue;
    const v = verdictOfReview(review, headSha, prAuthor);
    if (v) verdict = v;
    else if ((state === "APPROVED" || state === "CHANGES_REQUESTED") && sha(review?.commit_id) !== sha(headSha)) verdict = null;
  }
  return verdict;
}

/**
 * Human maintainer verdict on the current head in shadow_only mode, or null.
 *
 * context:
 *   trustedApprovers: logins resolved as trusted by tools/maintainer_approvers.mjs
 *     (tools/maintainer-approvers.json). Missing or empty means no human verdict.
 *   authorLogin: the verified pull request author login.
 *   ownerLogin: the Lifecycle-Owner login.
 *   delegateLogins: logins of repair delegates on this pull request.
 *
 * Only each reviewer's latest decisive review (APPROVED, CHANGES_REQUESTED or
 * DISMISSED) counts. It counts only when it is APPROVED or CHANGES_REQUESTED
 * on the exact current head. Plain comments never count or cancel a verdict.
 * If any eligible independent reviewer requests changes, the result is
 * "changes"; otherwise "approved" if any approves.
 */
export function humanMaintainerVerdict(reviews, headSha, context = {}) {
  const head = sha(headSha);
  if (!/^[0-9a-f]{40}$/.test(head)) return null;
  const trusted = logins(context?.trustedApprovers);
  if (!trusted.size) return null;
  // Under shared maintainer ownership (feedback #411), a maintainer delegate
  // may review on GitHub; GitHub itself prevents the PR author from self-approving.
  const excluded = logins([context?.authorLogin]);
  const latest = new Map();
  for (const review of Array.isArray(reviews) ? reviews : []) {
    const login = loginOf(review);
    if (!login || isBotReview(review) || isReviewApp(review)) continue;
    if (!trusted.has(login) || excluded.has(login)) continue;
    const state = String(review?.state ?? "").toUpperCase();
    if (!["APPROVED", "CHANGES_REQUESTED", "DISMISSED"].includes(state)) continue;
    const key = [time(review), Number(review?.id ?? 0)];
    const prev = latest.get(login);
    if (!prev || key[0] > prev.key[0] || (key[0] === prev.key[0] && key[1] >= prev.key[1])) {
      latest.set(login, { key, state, commit: sha(review?.commit_id) });
    }
  }
  let approved = false;
  for (const { state, commit } of latest.values()) {
    if (commit !== head) continue;
    if (state === "CHANGES_REQUESTED") return "changes";
    if (state === "APPROVED") approved = true;
  }
  return approved ? "approved" : null;
}

/**
 * Exact-head Feedback MCP review verdict from an active trusted maintainer, or null.
 * Used in both shadow_only (including self-authored PRs where GitHub blocks
 * self-approval, feedback #411) and distributed_enforced modes.
 *
 * mcpReview: { state, verdict, head_sha, reviewer_login }
 */
export function mcpReviewVerdict(mcpReview, headSha, context = {}) {
  const head = sha(headSha);
  if (!/^[0-9a-f]{40}$/.test(head)) return null;
  if (!mcpReview || typeof mcpReview !== "object" || Array.isArray(mcpReview)) return null;
  if (String(mcpReview.state ?? "").toLowerCase() !== "verdict_submitted") return null;
  if (sha(mcpReview.head_sha) !== head) return null;
  const trusted = logins(context?.trustedApprovers);
  if (!trusted.size) return null;
  const reviewer = String(mcpReview.reviewer_login ?? "").trim().toLowerCase();
  if (!reviewer || !trusted.has(reviewer)) return null;
  const verdict = String(mcpReview.verdict ?? "").toLowerCase();
  if (verdict === "changes_requested") return "changes";
  if (verdict === "approved") return "approved";
  return null;
}

/**
 * Authoritative code review verdict for CI in shadow_only mode, or null.
 * Combines the registered App verdict, eligible human maintainer GitHub
 * verdict, and exact-head Feedback MCP verdict (including maintainer self-review
 * when GitHub blocks self-approval, feedback #411). Changes requested by any
 * source on the current head wins.
 */
export function shadowReviewVerdict(reviews, headSha, prAuthor = "", context = {}) {
  const app = codeReviewVerdict(reviews, headSha, prAuthor);
  const human = humanMaintainerVerdict(reviews, headSha, { ...context, authorLogin: context?.authorLogin ?? prAuthor });
  const mcp = mcpReviewVerdict(context?.mcpReview, headSha, context);
  if (app === "changes" || human === "changes" || mcp === "changes") return "changes";
  if (app === "approved" || human === "approved" || mcp === "approved") return "approved";
  return null;
}
