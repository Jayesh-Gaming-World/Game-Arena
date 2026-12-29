export const CI_QUEUE_POLL_MS = 5000;
export const CI_QUEUE_TIERS = ["main", "critical", "high", "standard", "paused"] as const;
export type QueueTier = typeof CI_QUEUE_TIERS[number];
export type EditableQueueTier = Exclude<QueueTier, "main">;
export type BotHeartbeat = {
  bot_slug: string; owner_login: string; role: string; is_queue_owner: boolean; accepting_tasks: boolean;
  current_focus: string | null; last_heartbeat_at: string | null; status: "live" | "idle" | "offline";
};
export type QueueEntry = {
  pr_number: number | null; title: string; owner_login: string | null; actor: string | null; tier: QueueTier;
  position: number; depends_on: number[]; head_sha: string | null; expected_checks: number | null;
  completed_checks: number | null; active_checks: number | null; source: string;
};
export type WorkOrder = { id: number | string; pr_number: number; status: string; target_bot_slug: string | null;
  required_role: string; action: string; reason?: string; payload?: unknown; updated_at: string | null;
  claimed_owner_login?: string | null; claimed_bot_slug?: string | null; lease_expires_at?: string | null; result_reason?: string | null };
export type QueueDecision = { id: number | string; pr_number: number | null; action: string; reason: string; actor: string; created_at: string };
export type CiQueueSnapshot = {
  server_time: string; github_status: string; github_observed_at: string | null; github_complete?: boolean;
  observed_at?: string | null; observation_stale?: boolean; runner_active: number | null;
  runner_capacity: number; bots: BotHeartbeat[]; entries: QueueEntry[]; work_orders: WorkOrder[]; decisions: QueueDecision[];
};
export type QueueOverride = { tier?: EditableQueueTier; move?: "up" | "down"; reset?: boolean; reason: string; target_bot_slug?: string };
export const queueTierLabel = (tier: QueueTier) => tier === "main" ? "Main" : tier[0].toUpperCase() + tier.slice(1);
export const validMetric = (value: number | null): value is number => typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
export const queueEntries = (entries: QueueEntry[], tier: QueueTier) =>
  entries.filter(entry => entry.tier === tier).sort((a, b) => a.position - b.position || (a.pr_number ?? 0) - (b.pr_number ?? 0));
export function checkProgress(entry: QueueEntry): { label: string; value: number | null; max: number | null } {
  const max = entry.expected_checks;
  const value = entry.completed_checks;
  if (!validMetric(max)) return { label: "Expected checks unknown", value: null, max: null };
  if (!validMetric(value) || value > max) return { label: `Completed checks unknown · ${max} expected`, value: null, max };
  return { label: max === 0 ? "0 checks expected" : `${value} / ${max} checks completed`, value: max > 0 ? value : null, max };
}
export function overrideValid(input: QueueOverride) {
  return input.reason.trim().length > 0 && Number(Boolean(input.tier)) + Number(Boolean(input.move)) + Number(input.reset === true) === 1;
}
