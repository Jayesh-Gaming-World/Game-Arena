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
  claims: WorkflowClaim[];
}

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
  active: "Active", recovery_needed: "Recovery needed", expired: "Expired",
  unclaimed: "Unclaimed", completed: "Completed", unknown: "Unknown",
};

export function workflowStageLabel(stage: string) {
  return WORKFLOW_STAGES.find(([key]) => key === stage)?.[1] ?? "Unknown";
}

export function workerLabel(worker: string | null) {
  if (worker === "local-primary") return "Local primary";
  if (worker === "cloud-standby") return "Cloud standby";
  if (!worker || worker === "unclaimed") return "Unclaimed";
  return worker;
}

export function workflowActionLabel(value: string | null) {
  if (!value) return "—";
  return value.split("_").map((word, i) => i === 0 ? word.slice(0, 1).toUpperCase() + word.slice(1) : word).join(" ");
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

export function workflowRowKey(row: WorkflowRow) {
  return `${row.feedback_id}:${row.pr_number ?? ""}`;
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
      (!filters.worker || (claim.worker_id ?? "unclaimed") === filters.worker) &&
      (!filters.claim || effectiveClaimState(claim, now) === filters.claim));
  });
}
