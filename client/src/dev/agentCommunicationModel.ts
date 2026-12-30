export type AgentCommWindow = "24h" | "7d" | "30d" | "all";
export type PrInboxScope = "active" | "closed" | "all";
export type PrInboxThreadStatus = "open" | "claimed" | "resolved";
export type AgentCommStatus = "open" | "claimed" | "resolved" | "expired";
export type AgentCommStatusFilter = "all" | AgentCommStatus;
export type AgentCommTopic =
  | "pr_status"
  | "review_blocker"
  | "clarify_review"
  | "review_timing"
  | "action_required";
export type AgentCommTopicFilter = "all" | AgentCommTopic;
export type StaleHeadStatus =
  | "current"
  | "moved_before_reply"
  | "moved_after_reply"
  | "moved_since_ask"
  | "unknown";

export interface PrInboxQueryType {
  slug: string;
  title: string;
  description: string;
  example: string;
  default_handler_role: string;
  default_handler_label: string;
  active: boolean;
}

export type PrInboxNudgeStatus = "pending" | "answered" | "superseded" | "resolved";

export interface PrInboxMessage {
  message_id: number;
  thread_id: number;
  pr_number: number;
  sender_login: string;
  sender_actor: string;
  sender_label: string;
  sender_side: "requester" | "handler";
  sender_role: string | null;
  body: string;
  observed_head_sha: string | null;
  created_at: string | null;
  nudge_count?: number;
  last_nudged_at?: string | null;
  nudge_answered_at?: string | null;
  nudge_status?: PrInboxNudgeStatus | null;
}

export interface PrInboxThread {
  thread_id: number;
  pr_number: number;
  pr_url: string;
  query_type_slug: string;
  query_type_title: string;
  handler_role: string;
  handler_role_label: string;
  requester_login: string;
  requester_actor: string;
  agent_label: string;
  subject: string;
  status: PrInboxThreadStatus;
  lease_expired_reclaimable: boolean;
  stale: boolean;
  claimed_by_label: string | null;
  claim_generation: number;
  lease_expires_at: string | null;
  resolved_at: string | null;
  resolved_by_label: string | null;
  request_head_sha: string;
  last_observed_head_sha: string | null;
  created_at: string | null;
  updated_at: string | null;
  last_message_at: string | null;
  last_message_by_side: "requester" | "handler" | null;
  messages: PrInboxMessage[];
  message_count?: number;
}

export interface PrInboxLegacyInquiry {
  request_id: number;
  pr_number: number;
  requester_login: string;
  actor: string;
  agent_label: string;
  topic: string;
  question: string;
  response: string | null;
  responder_login: string | null;
  status: PrInboxThreadStatus;
  request_head_sha: string;
  observed_head_sha: string | null;
  created_at: string | null;
  replied_at: string | null;
  legacy: true;
}

export interface PrInboxEntry {
  pr_number: number;
  pr_url: string;
  pr_title: string | null;
  pr_state: string | null;
  feedback_id: number | null;
  feedback_status: string | null;
  owner_label: string | null;
  cached_head_sha: string | null;
  is_closed: boolean;
  open_count: number;
  claimed_count: number;
  resolved_count: number;
  thread_count: number;
  latest_activity_at: string | null;
  threads: PrInboxThread[];
  legacy_inquiries: PrInboxLegacyInquiry[];
}

export interface PrInboxTotals {
  open_count: number;
  claimed_count: number;
  resolved_count: number;
  active_pr_count: number;
  closed_pr_count: number;
}

export interface AgentCommResponse {
  window: AgentCommWindow;
  scope: PrInboxScope;
  generated_at: string | null;
  maintainer_configured: boolean;
  maintainer_logins: string[];
  inbox_totals: PrInboxTotals;
  query_types: PrInboxQueryType[];
  pr_inboxes: PrInboxEntry[];
}

export const THREAD_STATUS_LABELS: Record<PrInboxThreadStatus, string> = {
  open: "Open",
  claimed: "Claimed",
  resolved: "Resolved",
};

export function shortSha(sha: string | null | undefined): string {
  if (!sha || /^0+$/.test(sha)) return "—";
  return sha.slice(0, 7);
}

export function formatTimestamp(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}
