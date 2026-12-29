// Read-only Developer workflow monitor; never derive a GitHub PR state from a lease.
export const WORKFLOW_STAGES = [
  ["open", "Open"], ["in_progress", "In progress"], ["pr_draft", "PR draft"],
  ["pr_ready", "PR ready"], ["merged", "Merged"], ["post_merge", "Post merge"],
  ["closed", "Closed"], ["unknown", "Unknown"],
] as const;

export type WorkflowStage = typeof WORKFLOW_STAGES[number][0];
export type WorkflowFilterStage = WorkflowStage | "active" | "fixed" | "";

// Active and the two feedback-status filters intentionally overlap the PR stages.
export const WORKFLOW_FILTER_TILES = [
  ["active", "Active Work"], ["pr_draft", "PR draft"], ["pr_ready", "PR ready"],
  ["merged", "Merged"], ["post_merge", "Post merge"], ["in_progress", "In progress"],
  ["fixed", "Fixed"], ["open", "Open"], ["closed", "Closed"], ["", "All"],
] as const;
export const WORKFLOW_POLL_MS = 5000;
export const WORKFLOW_STALE_MS = 15000;
export const WORKFLOW_HIGHLIGHT_MS = 3000;

export const ACTIVE_WORK_TOOLTIP = "Includes in-progress and fixed feedback";
export type ClaimState = "active" | "recovery_needed" | "expired" | "unclaimed" | "completed" | "unknown";

export interface WorkflowClaim {
  pr_number?: number;
  actor?: string | null;
  owner_login?: string | null;
  job_type: string;
  worker_id: string | null;
  generation: number;
  head_sha: string;
  eligible_at: string;
  claimed_at: string | null;
  last_renewed_at: string | null;
  lease_expires_at: string | null;
  active_action: string | null;
  action_started_at: string | null;
  action_started_generation?: number | null;
  action_retry_granted?: boolean | null;
  recovery_eligible_at?: string | null;
  cloud_eligible_at?: string | null;
  completed_at: string | null;
  updated_at: string;
  checkpoint: string | null;
  last_verified_action: string | null;
  status: ClaimState;
  review_outcome?: "changes_requested" | "approved_merged" | null;
  review_url?: string | null;
  review_send_backs?: number | null;
}

export type PreReadyStepStatus = "completed" | "active" | "failed" | "optional" | "pending";

export interface PreReadyStep {
  key: "feedback" | "build_verify" | "draft_pr" | "draft_ci" | "ready";
  label: string;
  status: PreReadyStepStatus;
  detail?: string | null;
  badge?: string | null;
}

export interface PreReadyCiSummary {
  total: number;
  passed: number;
  failed: number;
  pending: number;
}

export interface PreReadySummary {
  summary_key: string;
  summary_label: string;
  summary_tone: string;
  created_at?: string | null;
  in_progress_at?: string | null;
  author_phase?: "implementing" | "local_verification" | null;
  author_branch?: string | null;
  author_note?: string | null;
  author_phase_at?: string | null;
  draft_created_at?: string | null;
  head_ref?: string | null;
  head_sha?: string | null;
  ci?: PreReadyCiSummary | null;
  fix_iterations: number;
  pass_count: number;
  send_backs: number;
  steps: PreReadyStep[];
}

export interface PostReadyStep {
  key: "review" | "merge" | "verify" | "closed";
  label: string;
  status: PreReadyStepStatus;
  detail?: string | null;
}

export interface WorkflowRow {
  feedback_id: number;
  message: string;
  feedback_status: string;
  stage: WorkflowStage;
  pr_number: number | null;
  pr_state: string | null;
  pr_url: string | null;
  owner_login: string | null;
  actor: string | null;
  labels?: string[];
  priority_tier?: PriorityTier | string | null;
  pr_updated_at?: string | null;
  running_checks?: number;
  queued_checks?: number;
  passed_checks?: number;
  failed_checks?: number;
  total_checks?: number;
  claims: WorkflowClaim[];
  pre_ready?: PreReadySummary | null;
}

export type PriorityTier = "critical" | "high" | "standard";
export type WorkflowSort = "priority_moving" | "moving" | "updated";
export const DEFAULT_WORKFLOW_SORT: WorkflowSort = "priority_moving";
export const WORKFLOW_SORT_OPTIONS: { value: WorkflowSort; label: string }[] = [
  ["priority_moving", "Priority & Moving"],
  ["moving", "Moving now (Active CI)"],
  ["updated", "Newest / Updated"],
].map(([value, label]) => ({ value: value as WorkflowSort, label }));

export interface WorkflowSnapshot {
  server_time: string;
  github_status: "ok" | "stale" | "unavailable";
  github_observed_at: string | null;
  github_complete?: boolean;
  rows: WorkflowRow[];
  total: number;
  all_total?: number;
  active_total?: number;
  in_progress_total?: number;
  fixed_total?: number;
  stage_counts?: Partial<Record<WorkflowStage, number>>;
  summary_counts?: { active_claims: number; needs_attention: number; awaiting_verification: number; closed_feedback: number };
}

export interface WorkflowFilters {
  stage: WorkflowFilterStage;
  actor: string;
  worker: string;
  claim: ClaimState | "";
}

export const EMPTY_WORKFLOW_FILTERS: WorkflowFilters = { stage: "active", actor: "", worker: "", claim: "" };

export const CLAIM_LABELS: Record<ClaimState, string> = {
  active: "In progress", recovery_needed: "Recovery needed", expired: "Claim expired",
  unclaimed: "Waiting for a worker", completed: "Completed", unknown: "Unknown",
};


/** Keep a fixed or post-merge row from rendering a cached PR draft/ready stage.
 * The observed GitHub PR state is left unchanged so a stale draft is not rewritten as merged. */
export function consistentWorkflowStage(row: WorkflowRow): WorkflowStage {
  if (row.feedback_status === "closed" || row.stage === "closed") return row.stage;
  const postMergeClaim = row.claims.some(claim => claim.job_type === "post_merge_verification");
  if (row.feedback_status !== "fixed" && !postMergeClaim) return row.stage;
  const contradictory = row.stage === "pr_draft" || row.stage === "pr_ready"
    || (row.stage === "unknown" && (row.pr_state === "draft" || row.pr_state === "ready"));
  if (!contradictory) return row.stage;
  const unfinished = row.claims.some(claim =>
    claim.job_type === "post_merge_verification"
    && claim.status !== "completed"
    && !claim.completed_at
    && (row.pr_number == null || claim.pr_number == null || claim.pr_number === row.pr_number));
  return unfinished ? "post_merge" : "merged";
}

export function githubObservationLagsLifecycle(row: WorkflowRow): boolean {
  const stage = consistentWorkflowStage(row);
  return (stage === "merged" || stage === "post_merge")
    && (row.pr_state === "draft" || row.pr_state === "ready");
}

export function reconcileWorkflowSnapshot(snapshot: WorkflowSnapshot): WorkflowSnapshot {
  let changed = false;
  const counts = snapshot.stage_counts ? { ...snapshot.stage_counts } : undefined;
  const rows = snapshot.rows.map(row => {
    const stage = consistentWorkflowStage(row);
    if (stage === row.stage) return row;
    changed = true;
    if (counts) {
      counts[row.stage] = Math.max(0, (counts[row.stage] ?? 0) - 1);
      counts[stage] = (counts[stage] ?? 0) + 1;
    }
    return { ...row, stage };
  });
  return changed ? { ...snapshot, rows, stage_counts: counts ?? snapshot.stage_counts } : snapshot;
}

export function workflowStageLabel(stage: string) {
  return WORKFLOW_STAGES.find(([key]) => key === stage)?.[1] ?? "Unknown";
}

export function workerLabel(worker: string | null) {
  if (worker === "local-primary") return "Local primary";
  if (worker === "cloud-standby") return "Cloud standby";
  if (!worker || worker === "unclaimed") return "No worker";
  return worker;
}

/** Owner and bot actor shown inline as login(actor), e.g. vsundramurthy(claude).
 *  When only one side is known, show that value alone; never empty parentheses. */
export function ownerActorLabel(login: string | null | undefined, actor: string | null | undefined) {
  const owner = (login ?? "").trim();
  const bot = (actor ?? "").trim();
  if (owner && bot) return `${owner}(${bot})`;
  return owner || bot || "Unassigned";
}

export function workflowActionLabel(value: string | null) {
  if (!value) return "—";
  return value.split("_").map((word, i) => i === 0 ? word.slice(0, 1).toUpperCase() + word.slice(1) : word).join(" ");
}

const JOB_LABELS: Record<string, string> = {
  address_ci_failures: "Address CI failures", ready_for_review: "Address CI failures", pr_review: "PR review", post_merge_verification: "Post-merge check",
};

const JOB_ORDER: Record<string, number> = { address_ci_failures: 0, ready_for_review: 0, pr_review: 1, post_merge_verification: 2 };

export function workflowJobLabel(jobType: string) {
  return JOB_LABELS[jobType] ?? workflowActionLabel(jobType);
}

export function parsedTime(value: string | null | undefined): number | null {
  if (!value) return null;
  const time = Date.parse(value);
  return Number.isFinite(time) ? time : null;
}

// Never call an expired lease active, even between refreshes. A remaining action lock
// persists and is not permission for a second write. A malformed clock fails closed.
export function effectiveClaimState(claim: WorkflowClaim, now: number | null): ClaimState {
  if (claim.completed_at || claim.status === "completed") return "completed";
  if (claim.status === "recovery_needed" || claim.status === "expired") return claim.status;
  if (!claim.worker_id) return claim.active_action ? "recovery_needed" : "unclaimed";
  const expiry = parsedTime(claim.lease_expires_at);
  if (now === null || expiry === null) return "unknown";
  if (expiry <= now) return claim.active_action ? "recovery_needed" : "expired";
  return claim.status === "active" ? "active" : "unknown";
}

function roundSuffix(claim: WorkflowClaim) {
  const parts: string[] = [];
  // Post-merge generations also count recovery takeovers, so only ready and review rounds are shown.
  if (claim.generation > 1 && claim.job_type !== "post_merge_verification") parts.push(`Round ${claim.generation}`);
  const sendBacks = claim.job_type === "pr_review" ? claim.review_send_backs ?? 0 : 0;
  if (sendBacks > 0) parts.push(`${sendBacks} send-back${sendBacks === 1 ? "" : "s"}`);
  return parts.length ? ` · ${parts.join(" · ")}` : "";
}

/** A finished step shows a tick and its time instead of the word "Completed". */
export function claimShowsTick(claim: WorkflowClaim, now: number | null) {
  if (effectiveClaimState(claim, now) !== "completed") return false;
  return claim.job_type !== "pr_review" || claim.review_outcome !== "changes_requested";
}

/** What happened to a job. Completing one clears its worker, so a result never relies on the worker alone.
 *  Completed steps return only the timestamp; the UI prefixes the step with an accessible tick. */
export function claimResultLabel(claim: WorkflowClaim, now: number | null, formatTime: (value: string) => string) {
  const state = effectiveClaimState(claim, now);
  const rounds = roundSuffix(claim);
  if (claim.job_type === "pr_review" && state === "completed") {
    const outcome = claim.review_outcome === "changes_requested" ? "Changes requested"
      : claim.review_outcome === "approved_merged" ? "Approved & merged" : CLAIM_LABELS.completed;
    const time = claim.completed_at ? ` · ${formatTime(claim.completed_at)}` : "";
    return `${outcome}${time}${rounds}`;
  }
  if (state === "completed") return `${claim.completed_at ? formatTime(claim.completed_at) : CLAIM_LABELS.completed}${rounds}`;
  const base = claim.worker_id ? `${CLAIM_LABELS[state]} (${workerLabel(claim.worker_id)})` : CLAIM_LABELS[state];
  return `${base}${rounds}`;
}

/** Lifecycle order: Mark ready for review, PR review, Post-merge check. Unknown job
 *  types follow, unfinished first and then most recently completed. */
export function orderedClaims(claims: readonly WorkflowClaim[], now: number | null): WorkflowClaim[] {
  const done = (claim: WorkflowClaim) => effectiveClaimState(claim, now) === "completed";
  const rank = (claim: WorkflowClaim) => JOB_ORDER[claim.job_type] ?? 3;
  const legacy = [...claims.filter(claim => !done(claim)),
    ...claims.filter(done).sort((a, b) => (parsedTime(b.completed_at) ?? 0) - (parsedTime(a.completed_at) ?? 0))];
  return legacy.map((claim, index) => ({ claim, index }))
    .sort((a, b) => rank(a.claim) - rank(b.claim) || a.index - b.index)
    .map(item => item.claim);
}

export function durationLabel(seconds: number) {
  const n = Math.max(0, Math.floor(seconds));
  if (!Number.isFinite(n)) return "Unknown";
  const days = Math.floor(n / 86400);
  const hours = Math.floor((n % 86400) / 3600);
  const minutes = Math.floor((n % 3600) / 60);
  const secs = n % 60;
  if (days) return `${days}d ${hours}h`;
  if (hours) return `${hours}h ${minutes}m`;
  if (minutes) return `${minutes}m ${secs}s`;
  return `${secs}s`;
}

export function elapsedLabel(since: string | null | undefined, now: number | null) {
  const start = parsedTime(since);
  if (start === null || now === null || start > now) return "Unknown";
  return durationLabel((now - start) / 1000);
}

export function leaseLabel(claim: WorkflowClaim, now: number | null) {
  if (!claim.worker_id) return "—";
  const expiry = parsedTime(claim.lease_expires_at);
  if (expiry === null || now === null) return "Unknown";
  if (expiry <= now) return "Expired";
  return durationLabel(Math.ceil((expiry - now) / 1000));
}

export function safePrUrl(row: WorkflowRow): string | null {
  if (!(row.pr_number && Number.isSafeInteger(row.pr_number) && row.pr_number > 0)) return null;
  const expected = `https://github.com/Jayesh-Gaming-World/Game-Arena/pull/${row.pr_number}`;
  return row.pr_url === expected ? expected : null;
}

const REVIEW_URL = /^https:\/\/github\.com\/Jayesh-Gaming-World\/Game-Arena\/pull\/([1-9][0-9]{0,9})(?:\/(?:files|commits|checks))?(?:\?[A-Za-z0-9_=&%.-]{0,200})?(?:#[A-Za-z0-9_:.-]{1,120})?$/;

/** Link for the PR review step's "PR comments" button: the stored review URL when it
 *  is a safe URL for this PR, otherwise the PR's discussion on GitHub. */
export function reviewCommentsUrl(claim: WorkflowClaim, row: WorkflowRow): string | null {
  const pr = claim.pr_number ?? row.pr_number;
  if (!(pr && Number.isSafeInteger(pr) && pr > 0)) return null;
  const stored = claim.review_url;
  if (typeof stored === "string") {
    const match = REVIEW_URL.exec(stored);
    if (match && Number(match[1]) === pr) return stored;
  }
  return `https://github.com/Jayesh-Gaming-World/Game-Arena/pull/${pr}#discussion`;
}

export function workflowRowKey(row: WorkflowRow) {
  // Feedback is the stable identity: a draft can be linked while the row is expanded.
  return String(row.feedback_id);
}

// Only semantic transitions highlight a row. Lease renewal times, countdowns,
// checkpoints and server observation timestamps change routinely, and claim order
// may change when a worker renews; none is itself a lifecycle transition.
function workflowRowSignature(row: WorkflowRow) {
  const claims = row.claims.map(claim => JSON.stringify([
    claim.pr_number ?? row.pr_number, claim.job_type, claim.actor ?? row.actor,
    claim.owner_login ?? row.owner_login, claim.worker_id, claim.generation,
    claim.head_sha, claim.status, claim.active_action,
    claim.action_started_generation, claim.action_retry_granted,
    claim.last_verified_action, Boolean(claim.completed_at),
    claim.review_outcome ?? null, claim.review_send_backs ?? null,
  ])).sort();
  const pre = row.pre_ready;
  const preSig = pre ? [pre.summary_key, pre.summary_label, pre.author_phase ?? null, pre.pass_count,
    pre.ci?.passed ?? null, pre.ci?.failed ?? null, pre.ci?.total ?? null] : null;
  return JSON.stringify([row.feedback_status, row.stage, row.pr_number, row.pr_state,
    row.owner_login, row.actor, claims, preSig]);
}

export function workflowRowChanged(previous: WorkflowRow, next: WorkflowRow) {
  return workflowRowSignature(previous) !== workflowRowSignature(next);
}

/** A first snapshot is the baseline, not a change. Newly arriving rows or real
 * stage/claim transitions in later snapshots get a brief non-animated marker. */
export function updatedWorkflowRows(
  previous: readonly WorkflowRow[] | null, next: readonly WorkflowRow[],
  observedAt: number, previousChanges: ReadonlyMap<number, number>,
): Map<number, number> {
  const result = new Map<number, number>();
  if (!previous) return result;
  const known = new Map(previous.map(row => [row.feedback_id, row]));
  for (const row of next) {
    const prior = known.get(row.feedback_id);
    if (!prior || workflowRowChanged(prior, row)) {
      result.set(row.feedback_id, observedAt + WORKFLOW_HIGHLIGHT_MS);
    } else {
      const until = previousChanges.get(row.feedback_id);
      if (until !== undefined && until > observedAt) result.set(row.feedback_id, until);
    }
  }
  return result;
}

/**
 * Which row's details are expanded. Rows start collapsed (no selection) and stay
 * collapsed after filters, searches or paging reset the selection; only a row the
 * developer clicked open is expanded, and only while it is still visible.
 */
export function workflowExpandedKey(selected: string | null, visibleKeys: readonly string[]): string {
  return selected && visibleKeys.includes(selected) ? selected : "";
}

export function filterWorkflowRows(rows: readonly WorkflowRow[], filters: WorkflowFilters, now: number | null) {
  return rows.filter((row) => {
    if (filters.stage === "active") {
      if (row.feedback_status !== "in_progress" && row.feedback_status !== "fixed") return false;
    } else if (filters.stage === "in_progress" || filters.stage === "fixed") {
      if (row.feedback_status !== filters.stage) return false;
    } else if (filters.stage && row.stage !== filters.stage) return false;
    if (!row.claims.length) {
      return (!filters.actor || row.actor === filters.actor) &&
        (!filters.worker || filters.worker === "unclaimed") &&
        (!filters.claim || filters.claim === "unclaimed");
    }
    // All claim-level filters must match the SAME claim, not different jobs.
    return row.claims.some((claim) =>
      (!filters.actor || (claim.actor ?? row.actor) === filters.actor) &&
      // A completed job has no worker because it is finished, not because it needs one.
      (!filters.worker || (claim.worker_id ?? (effectiveClaimState(claim, now) === "completed" ? "" : "unclaimed")) === filters.worker) &&
      (!filters.claim || effectiveClaimState(claim, now) === filters.claim));
  });
}

export function derivePreReady(row: WorkflowRow): PreReadySummary {
  if (row.pre_ready && Array.isArray(row.pre_ready.steps) && row.pre_ready.steps.length) {
    return row.pre_ready;
  }
  const stage = consistentWorkflowStage(row);
  const status = row.feedback_status || "unknown";
  const postReady = stage === "pr_ready" || stage === "merged" || stage === "post_merge" || stage === "closed";
  const isDraft = stage === "pr_draft" || (!postReady && row.pr_state === "draft");
  const sendBacks = row.claims.reduce((max, c) => c.job_type === "pr_review" ? Math.max(max, c.review_send_backs ?? 0) : max, 0);
  const readyClaim = row.claims.find(c => c.job_type === "address_ci_failures")
    ?? row.claims.find(c => c.job_type === "ready_for_review") ?? null;
  const readyGen = readyClaim?.generation ?? 0;
  const fixIterations = Math.max(sendBacks, Math.max(0, readyGen - 1));
  const passCount = 1 + fixIterations;

  let summary_key = "unknown";
  let summary_label = "Unknown";
  let summary_tone = "closed";
  if (postReady) {
    summary_key = "ready"; summary_label = "Ready"; summary_tone = "fixed";
  } else if (isDraft) {
    if (fixIterations > 0) {
      summary_key = "fixing"; summary_label = `Fixing · pass ${passCount}`; summary_tone = "in_progress";
    } else {
      summary_key = "draft_opened"; summary_label = "Draft PR"; summary_tone = "in_progress";
    }
  } else if (status === "in_progress") {
    summary_key = "claimed"; summary_label = "Claimed"; summary_tone = "in_progress";
  } else if (status === "open") {
    summary_key = "open"; summary_label = "Open"; summary_tone = "open";
  }

  const readyStatus: PreReadyStepStatus = postReady || readyClaim?.status === "completed" ? "completed"
    : readyClaim && (readyClaim.status === "active" || readyClaim.status === "recovery_needed" || readyClaim.status === "expired") ? "active"
    : "pending";

  return {
    summary_key,
    summary_label,
    summary_tone,
    fix_iterations: fixIterations,
    pass_count: passCount,
    send_backs: sendBacks,
    steps: [
      { key: "feedback", label: "Feedback", status: status !== "open" ? "completed" : "active", detail: status !== "open" ? "Claimed" : "Open", badge: null },
      { key: "build_verify", label: "Build & Verify", status: "optional", detail: "Optional", badge: null },
      { key: "draft_pr", label: "Draft PR", status: postReady ? "completed" : isDraft ? "active" : "pending", detail: row.pr_number ? `PR #${row.pr_number}` : null, badge: null },
      { key: "draft_ci", label: "Draft CI", status: postReady ? "completed" : isDraft ? "active" : "pending", detail: postReady ? "Passed" : isDraft ? "Waiting for CI" : null, badge: passCount > 1 ? `×${passCount}` : null },
      { key: "ready", label: "Ready", status: readyStatus, detail: postReady ? "Promoted" : null, badge: null },
    ],
  };
}

/** Collapsed rows show ONE compact pre-ready summary pill only for pre-ready / ready rows,
 *  keeping merged, post-merge, closed and open rows uncluttered. */
export function showPreReadyRowPill(row: WorkflowRow, preReady: PreReadySummary): boolean {
  const stage = consistentWorkflowStage(row);
  if (stage === "merged" || stage === "post_merge" || stage === "closed" || stage === "open") return false;
  if (stage === "unknown" && (preReady.summary_key === "unknown" || preReady.summary_key === "open")) return false;
  return Boolean(preReady.summary_label);
}

export function derivePostReadySteps(row: WorkflowRow, now: number | null): PostReadyStep[] {
  const stage = consistentWorkflowStage(row);
  const reviewClaim = row.claims.find(c => c.job_type === "pr_review") ?? null;
  const verifyClaim = row.claims.find(c => c.job_type === "post_merge_verification") ?? null;
  const reviewState = reviewClaim ? effectiveClaimState(reviewClaim, now) : null;
  const verifyState = verifyClaim ? effectiveClaimState(verifyClaim, now) : null;

  const isClosed = stage === "closed" || row.feedback_status === "closed";
  const isMergedOrLater = isClosed || stage === "merged" || stage === "post_merge";
  const isReady = stage === "pr_ready";

  const reviewStatus: PreReadyStepStatus = isMergedOrLater || (reviewState === "completed" && reviewClaim?.review_outcome === "approved_merged")
    ? "completed"
    : reviewState === "completed" && reviewClaim?.review_outcome === "changes_requested"
    ? "failed"
    : isReady || (reviewState !== null && reviewState !== "unclaimed")
    ? "active"
    : "pending";
  const reviewDetail = reviewClaim?.review_outcome === "changes_requested" ? "Changes requested"
    : isMergedOrLater ? "Approved"
    : isReady ? "Awaiting review" : null;

  const mergeStatus: PreReadyStepStatus = isMergedOrLater ? "completed" : "pending";
  const verifyStatus: PreReadyStepStatus = isClosed || verifyState === "completed" ? "completed"
    : stage === "post_merge" || (isMergedOrLater && verifyState !== null && verifyState !== "unclaimed") ? "active"
    : isMergedOrLater ? "active" : "pending";
  const verifyDetail = isClosed || verifyState === "completed" ? "Verified"
    : stage === "post_merge" ? "Verifying"
    : stage === "merged" ? "Awaiting check" : null;

  return [
    { key: "review", label: "Review", status: reviewStatus, detail: reviewDetail },
    { key: "merge", label: "Merge", status: mergeStatus, detail: isMergedOrLater ? "Merged" : null },
    { key: "verify", label: "Verify", status: verifyStatus, detail: verifyDetail },
    { key: "closed", label: "Closed", status: isClosed ? "completed" : "pending", detail: isClosed ? "Closed" : null },
  ];
}


const PRIORITY_RANK: Record<PriorityTier, number> = { critical: 0, high: 1, standard: 2 };

function checkCount(value: number | undefined): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;
}

/** GitHub priority labels, with priority:critical winning if both labels are present. */
export function workflowPriorityTier(row: WorkflowRow): PriorityTier {
  const stored = row.priority_tier;
  if (stored === "critical" || stored === "high" || stored === "standard") return stored;
  const labels = (row.labels ?? []).map(label => label.trim().toLowerCase());
  if (labels.includes("priority:critical")) return "critical";
  if (labels.includes("priority:high")) return "high";
  return "standard";
}

export function workflowPriorityLabel(tier: PriorityTier): string | null {
  if (tier === "critical") return "Critical";
  if (tier === "high") return "High";
  return null;
}

function workflowUpdatedMs(row: WorkflowRow): number {
  return parsedTime(row.pr_updated_at) ?? 0;
}

/** Sort the loaded workflow rows. Default Priority & Moving ranks
 * priority:critical, then priority:high, then standard, then running checks,
 * then queued checks, then the most recently updated pull request. */
export function sortWorkflowRows(rows: readonly WorkflowRow[], sort: WorkflowSort = DEFAULT_WORKFLOW_SORT): WorkflowRow[] {
  return rows.map((row, index) => ({ row, index })).sort((a, b) => {
    const tier = PRIORITY_RANK[workflowPriorityTier(a.row)] - PRIORITY_RANK[workflowPriorityTier(b.row)];
    const running = checkCount(b.row.running_checks) - checkCount(a.row.running_checks);
    const queued = checkCount(b.row.queued_checks) - checkCount(a.row.queued_checks);
    const recent = workflowUpdatedMs(b.row) - workflowUpdatedMs(a.row) || b.row.feedback_id - a.row.feedback_id;
    const stable = a.index - b.index;
    if (sort === "updated") return recent || stable;
    if (sort === "moving") return running || queued || tier || recent || stable;
    return tier || running || queued || recent || stable;
  }).map(item => item.row);
}
