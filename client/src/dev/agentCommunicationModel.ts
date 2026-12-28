export type AgentCommWindow = "24h" | "7d" | "30d" | "all";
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

export interface NearCapAccount {
  requester_login: string;
  actor: string;
  active_count: number;
  cap: number;
}

export interface MailboxHealth {
  status: "healthy" | "warning" | "unconfigured";
  maintainer_configured: boolean;
  maintainer_login: string;
  max_outstanding_cap: number;
  near_cap_threshold: number;
  expired_count: number;
  accounts_near_cap: NearCapAccount[];
}

export interface AgentCommSummary {
  total_in_window: number;
  open_count: number;
  open_over_30m_count: number;
  claimed_count: number;
  expired_lease_count: number;
  resolved_count: number;
  median_response_seconds: number | null;
  expired_count: number;
  mailbox_health: MailboxHealth;
}

export interface InquiryAudit {
  request_id: number;
  idempotency_key: string;
  generation: number;
  invocation_id: string | null;
}

export interface AgentInquiry {
  request_id: number;
  pr_number: number;
  pr_url: string;
  pr_state: string | null;
  feedback_id: number | null;
  requester_login: string;
  actor: string;
  responder_login: string | null;
  target_label: string;
  topic: AgentCommTopic;
  topic_label: string;
  status: AgentCommStatus;
  lease_expired_reclaimable: boolean;
  waiting_over_30m: boolean;
  question: string;
  response: string | null;
  request_head_sha: string;
  observed_head_sha: string | null;
  cached_pr_head_sha: string | null;
  stale_head_status: StaleHeadStatus;
  created_at: string | null;
  claimed_at: string | null;
  lease_expires_at: string | null;
  replied_at: string | null;
  expires_at: string | null;
  age_seconds: number;
  response_seconds: number | null;
  audit: InquiryAudit;
}

export interface BotInsight {
  actor: string;
  requester_login: string;
  active_open_count: number;
  max_outstanding_cap: number;
  total_asks: number;
  resolved_count: number;
  open_count: number;
  claimed_count: number;
  expired_count: number;
  resolution_rate: number | null;
  median_wait_seconds: number | null;
  top_topic: AgentCommTopic | null;
  top_topic_label: string | null;
}

export interface TopicInsight {
  topic: AgentCommTopic;
  label: string;
  count: number;
  resolved_count: number;
  open_count: number;
  expired_count: number;
  share_pct: number;
}

export interface AgentCommResponse {
  window: AgentCommWindow;
  generated_at: string | null;
  summary: AgentCommSummary;
  available_actors: string[];
  inquiries: AgentInquiry[];
  insights: {
    bots: BotInsight[];
    topics: TopicInsight[];
  };
}

export const WINDOWS: readonly { id: AgentCommWindow; label: string }[] = [
  { id: "24h", label: "24h" },
  { id: "7d", label: "7d" },
  { id: "30d", label: "30d" },
  { id: "all", label: "All" },
];

export const STATUS_OPTIONS: readonly { id: AgentCommStatusFilter; label: string }[] = [
  { id: "all", label: "All statuses" },
  { id: "open", label: "Open" },
  { id: "claimed", label: "Claimed" },
  { id: "resolved", label: "Resolved" },
  { id: "expired", label: "Expired" },
];

export const TOPIC_OPTIONS: readonly { id: AgentCommTopicFilter; label: string }[] = [
  { id: "all", label: "All topics" },
  { id: "pr_status", label: "PR Status" },
  { id: "review_blocker", label: "Review Blocker" },
  { id: "clarify_review", label: "Clarify Review" },
  { id: "review_timing", label: "Review Timing" },
  { id: "action_required", label: "Action Required" },
];

export const STATUS_LABELS: Record<AgentCommStatus, string> = {
  open: "Open",
  claimed: "Claimed",
  resolved: "Resolved",
  expired: "Expired",
};

export const STALE_HEAD_META: Record<StaleHeadStatus, { label: string; tone: "good" | "warn" | "muted" }> = {
  current: { label: "Head current", tone: "good" },
  moved_before_reply: { label: "Head moved before reply", tone: "warn" },
  moved_after_reply: { label: "PR moved after reply", tone: "warn" },
  moved_since_ask: { label: "PR moved since ask", tone: "warn" },
  unknown: { label: "Current head not cached", tone: "muted" },
};

export function shortSha(sha: string | null | undefined): string {
  if (!sha) return "—";
  return sha.slice(0, 7);
}

export function formatSeconds(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds)) return "—";
  const s = Math.max(0, Math.round(seconds));
  if (s < 60) return s + "s";
  const m = Math.floor(s / 60);
  if (m < 60) {
    const remS = s % 60;
    return remS > 0 && m < 10 ? m + "m " + remS + "s" : m + "m";
  }
  const h = Math.floor(m / 60);
  const remM = m % 60;
  if (h < 24) return remM > 0 ? h + "h " + remM + "m" : h + "h";
  const d = Math.floor(h / 24);
  const remH = h % 24;
  return remH > 0 ? d + "d " + remH + "h" : d + "d";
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

export function formatRate(rate: number | null | undefined): string {
  if (rate === null || rate === undefined || !Number.isFinite(rate)) return "—";
  return rate.toFixed(rate >= 100 || Number.isInteger(rate) ? 0 : 1) + "%";
}
