// Reads the Code Review Agent's verdict from pull request reviews
// (feedback #365, decision of Dec 29, 2026), an eligible human maintainer's
// GitHub review verdict in shadow_only mode (feedback #407), and the dedicated
// review/merge GitHub App game-arena-vs-merge-bot[bot] (feedback #440).
//
// Registered review Apps:
//   - game-arena-grok-bot[bot] (Jayesh's review App)
//   - game-arena-vs-merge-bot[bot] (App ID 6481788, installation 199830389,
//     owned by vsundramurthy, installed on Jayesh-Gaming-World/Game-Arena only).
//     Treated as a separate review/merge principal for vsundramurthy-authored
//     PRs as long as the driving agent is not the PR's fixer/claim holder for
//     that head.
//
// A COMMENTED marker never authorizes a merge. Bot/App reviews never satisfy
// required human protected-file approval. If any eligible source requests
// changes on the current head, changes win. Dismissed and stale reviews and
// plain comments do not count. distributed_enforced mode uses the exact-head
// MCP verdict.

export const REVIEW_APP_LOGIN = "game-arena-grok-bot[bot]";
export const MERGE_APP_LOGIN = "game-arena-vs-merge-bot[bot]";
export const MERGE_APP_ID = 6481788;
export const MERGE_APP_INSTALLATION_ID = 199830389;
export const MERGE_APP_OWNER_LOGIN = "vsundramurthy";
export const REVIEW_APP_LOGINS = [REVIEW_APP_LOGIN, MERGE_APP_LOGIN];

const REVIEW_APP_SET = new Set(REVIEW_APP_LOGINS);

const loginOf = (review) => String(review?.user?.login ?? "").trim().toLowerCase();
const sha = (v) => String(v ?? "").trim().toLowerCase();
const actorOf = (v) => String(v ?? "").trim().toLowerCase();
const time = (review) => Date.parse(review?.submitted_at ?? "") || 0;
const logins = (values) => new Set((Array.isArray(values) ? values : [])
  .map((v) => String(v ?? "").trim().toLowerCase()).filter(Boolean));

export function isMergeApp(review) {
  return loginOf(review) === MERGE_APP_LOGIN;
}

export function isReviewApp(review) {
  return REVIEW_APP_SET.has(loginOf(review));
}

/** A bot account is never a human maintainer. */
export function isBotReview(review) {
  const type = String(review?.user?.type ?? "").trim().toLowerCase();
  return type === "bot" || /\[bot\]$/i.test(loginOf(review));
}

/**
 * True when game-arena-vs-merge-bot[bot] is allowed to count as an independent
 * review/merge principal for this PR context.
 *
 * When a drivingActor is provided alongside fixerActor or ownerActor (for a
 * vsundramurthy-authored PR), the driving agent must not be the PR's fixer or
 * Lifecycle-Owner actor for that head (nobody reviews their own fix through
 * the App).
 */
export function isMergeAppDrivingAgentIndependent(context = {}) {
  const driving = actorOf(context?.drivingActor);
  if (!driving) return true;
  const fixer = actorOf(context?.fixerActor);
  if (fixer && driving === fixer) return false;
  const ownerActor = actorOf(context?.ownerActor);
  const authorLogin = actorOf(context?.authorLogin);
  const ownerLogin = actorOf(context?.ownerLogin);
  if (ownerActor && driving === ownerActor &&
      (!authorLogin || authorLogin === MERGE_APP_OWNER_LOGIN) &&
      (!ownerLogin || ownerLogin === MERGE_APP_OWNER_LOGIN)) {
    return false;
  }
  const builderActors = Array.isArray(context?.builderActors)
    ? context.builderActors.map(actorOf).filter(Boolean)
    : [];
  if (builderActors.includes(driving)) return false;
  return true;
}

/**
 * Verdict carried by one review: "approved", "changes", or null.
 * headSha is the pull request's current head.
 */
export function verdictOfReview(review, headSha, prAuthor = "") {
  const author = String(prAuthor ?? "").trim().toLowerCase();
  const reviewer = loginOf(review);
  if (!isReviewApp(review) || !author || author === reviewer) return null;
  const head = sha(headSha);
  if (!/^[0-9a-f]{40}$/.test(head)) return null;
  const state = String(review?.state ?? "").toUpperCase();
  if (state === "APPROVED" || state === "CHANGES_REQUESTED") {
    if (sha(review?.commit_id) !== head) return null;
    return state === "APPROVED" ? "approved" : "changes";
  }
  return null;
}

/**
 * Latest Code Review Agent verdict on the current head across registered
 * review Apps, or null. A DISMISSED review from an App clears that App's
 * earlier verdicts. If any eligible App requests changes on the current head,
 * changes win.
 */
export function codeReviewVerdict(reviews, headSha, prAuthor = "", options = {}) {
  const excludedApps = logins(options?.excludedApps);
  const head = sha(headSha);
  const latestByApp = new Map();
  const list = (Array.isArray(reviews) ? reviews : [])
    .filter((review) => isReviewApp(review) && !excludedApps.has(loginOf(review)))
    .sort((a, b) => time(a) - time(b) || Number(a?.id ?? 0) - Number(b?.id ?? 0));
  for (const review of list) {
    const app = loginOf(review);
    const state = String(review?.state ?? "").toUpperCase();
    if (state === "DISMISSED") { latestByApp.set(app, null); continue; }
    if (state === "PENDING") continue;
    const v = verdictOfReview(review, headSha, prAuthor);
    if (v) latestByApp.set(app, v);
    else if ((state === "APPROVED" || state === "CHANGES_REQUESTED") && sha(review?.commit_id) !== head) {
      latestByApp.set(app, null);
    }
  }
  let approved = false;
  for (const verdict of latestByApp.values()) {
    if (verdict === "changes") return "changes";
    if (verdict === "approved") approved = true;
  }
  return approved ? "approved" : null;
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
  if (!trusted.size || !context?.authorLogin || !context?.ownerLogin) return null;
  const excluded = logins([context?.authorLogin, context?.ownerLogin, ...(Array.isArray(context?.delegateLogins) ? context.delegateLogins : [])]);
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
 * Authoritative code review verdict for CI in shadow_only mode, or null.
 * Combines the registered App verdicts (including game-arena-vs-merge-bot[bot]
 * as a separate principal when the driving agent is independent of the PR's
 * fixer/claim holder) with the eligible human maintainer verdict. Changes
 * requested by any source on the current head wins.
 * Do not use this in distributed_enforced mode, where only the independent
 * exact-head MCP verdict is authoritative.
 */
export function shadowReviewVerdict(reviews, headSha, prAuthor = "", context = {}) {
  const authorLogin = String(prAuthor || context?.authorLogin || "").trim().toLowerCase();
  if (!authorLogin || (context?.authorLogin && context.authorLogin.trim().toLowerCase() !== authorLogin)) return null;
  const excluded = logins([context?.ownerLogin, ...(Array.isArray(context?.delegateLogins) ? context.delegateLogins : [])]);
  const excludedApps = [...excluded].filter((l) => REVIEW_APP_SET.has(l));
  if (!isMergeAppDrivingAgentIndependent({ ...context, authorLogin })) {
    excludedApps.push(MERGE_APP_LOGIN);
  }
  const app = codeReviewVerdict(reviews, headSha, authorLogin, { excludedApps });
  const human = humanMaintainerVerdict(reviews, headSha, { ...context, authorLogin });
  if (app === "changes" || human === "changes") return "changes";
  if (app === "approved" || human === "approved") return "approved";
  return null;
}
