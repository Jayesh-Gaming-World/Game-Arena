// Reads the Code Review Agent's verdict from pull request reviews
// (feedback #365, decision of Dec 29, 2026).
//
// The Code Review Agent posts verdicts only as a registered maintainer agent
// GitHub App (private maintainer_apps table, read through the backend): the review's user must have type Bot
// and a registered numeric bot user ID; logins and names are never trusted):
//   - APPROVED or CHANGES_REQUESTED reviews from the App, or
//   - on a pull request the App itself authored (GitHub blocks self-review),
//     a COMMENTED review from the App (only when the PR author is the App) whose body carries
//     <!-- review-approved:<full head sha> --> or
//     <!-- review-changes:<full head sha> -->.
// Reviews from any other account, including a maintainer login, are never
// read as the Code Review Agent's verdict. A verdict counts only for the
// pull request's current head SHA.

import { fetchMaintainerApps, loadMaintainerApps, registeredAppFor } from "./maintainer_apps.mjs";

// Kept for callers that display the current App login. Never used for trust.
export const REVIEW_APP_LOGIN = "game-arena-grok-bot[bot]";

const MARKER = /<!--\s*review-(approved|changes):([0-9a-fA-F]{40})\s*-->/g;

const sha = (v) => String(v ?? "").trim().toLowerCase();
const time = (review) => Date.parse(review?.submitted_at ?? "") || 0;

/** True when the review or comment was posted by a registered maintainer agent App. */
export function isReviewApp(review, apps = loadMaintainerApps()) {
  return registeredAppFor(review, apps) !== null;
}

function validId(id) {
  if (typeof id === "number") return Number.isSafeInteger(id) && id > 0;
  return typeof id === "string" && /^[1-9][0-9]{0,19}$/.test(id);
}

/** Throw unless prAuthor is the pull request's user object with a valid id. */
function requirePrAuthor(prAuthor) {
  if (!prAuthor || typeof prAuthor !== "object" || Array.isArray(prAuthor) || "user" in prAuthor || !validId(prAuthor.id)
      || !["User", "Bot", "Organization"].includes(prAuthor.type)) {
    throw new TypeError(
      "review_verdict: prAuthor must be the pull request's user object (pr.user) with a valid numeric id and type; " +
      "a login string, an object without an id, or a missing author is not accepted",
    );
  }
}

/**
 * True when the pull request author is a registered maintainer agent App.
 * prAuthor is the pull request's user object ({ id, login, type }); a bare login
 * string is never trusted, because names are display only.
 */
export function isAppAuthored(prAuthor, apps = loadMaintainerApps()) {
  requirePrAuthor(prAuthor);
  return registeredAppFor(prAuthor, apps) !== null;
}

/**
 * Verdict carried by one review: "approved", "changes", or null.
 * headSha is the pull request's current head.
 */
export function verdictOfReview(review, headSha, prAuthor = null, apps = loadMaintainerApps()) {
  requirePrAuthor(prAuthor);
  if (!isReviewApp(review, apps)) return null;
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
    if (!isAppAuthored(prAuthor, apps)) return null;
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
export function codeReviewVerdict(reviews, headSha, prAuthor = null, apps = loadMaintainerApps()) {
  requirePrAuthor(prAuthor);
  const list = (Array.isArray(reviews) ? reviews : [])
    .filter((review) => isReviewApp(review, apps))
    .sort((a, b) => time(a) - time(b) || Number(a?.id ?? 0) - Number(b?.id ?? 0));
  let verdict = null;
  for (const review of list) {
    const state = String(review?.state ?? "").toUpperCase();
    if (state === "DISMISSED") { verdict = null; continue; }
    if (state === "PENDING") continue;
    const v = verdictOfReview(review, headSha, prAuthor, apps);
    if (v) verdict = v;
    else if ((state === "APPROVED" || state === "CHANGES_REQUESTED") && sha(review?.commit_id) !== sha(headSha)) verdict = null;
  }
  return verdict;
}

/** Fetch the current registry and read the verdict. An unavailable registry gives null. */
export async function fetchCodeReviewVerdict(reviews, headSha, prAuthor = null, options = {}) {
  requirePrAuthor(prAuthor);
  const apps = await fetchMaintainerApps(options);
  return codeReviewVerdict(reviews, headSha, prAuthor, apps);
}
