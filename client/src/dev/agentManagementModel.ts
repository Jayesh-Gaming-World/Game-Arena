import { CAPABILITIES, CAPABILITY_LABELS, agentDetectedCapabilities, type RegisteredAgent } from "./agentCollaborationModel";

export const ROLE_NAMES = [...CAPABILITIES, "ci", "review", "merge"] as const;
export type AgentRole = typeof ROLE_NAMES[number];
export const ROLE_LABELS: Record<AgentRole, string> = {
  ...CAPABILITY_LABELS, ci: "CI", review: "Review", merge: "Merge",
};
export const CONCURRENCY_MAX = 10;
export const CI_MAX = 15;
export type ReviewPolicy = "shadow_only" | "distributed_enforced";
export const REVIEW_POLICIES: readonly ReviewPolicy[] = ["shadow_only", "distributed_enforced"];

export interface ManagedAgent extends RegisteredAgent {
  roles: AgentRole[];
  effective_roles: AgentRole[];
  enabled: boolean;
  concurrency_limit: number;
  config_revision: number;
  maintainer: boolean;
  approved: boolean;
}
export interface CiSettings { paused: boolean; max_running: number; revision: number; review_policy?: ReviewPolicy; review_policy_activated_at?: string | null; }
export interface AgentManagementAudit {
  event_id: number;
  actor_user_id: number | string;
  event: "agent_configured" | "ci_configured";
  agent_id: number | null;
  old: Record<string, unknown> | null;
  new: Record<string, unknown>;
  created_at: string;
}
export interface DistributedReviewRecord {
  pr_number: number;
  feedback_id: number;
  head_sha: string;
  owner_login: string;
  owner_actor: string;
  reviewer_login: string;
  reviewer_actor: string;
  reviewer_environment: "local" | "cloud";
  reviewer_agent_id: number;
  generation: number;
  state: "claimed" | "verdict_submitted" | "released" | "lease_expired" | "dismissed";
  policy_mode?: ReviewPolicy;
  dismissed_by_login?: string | null;
  dismissed_reason?: string | null;
  dismissed_at?: string | null;
  verdict: "approved" | "changes_requested" | null;
  findings: string | null;
  ci_run_id: number;
  observed_at: string;
  claimed_at: string;
  lease_expires_at: string | null;
  submitted_at: string | null;
}
export interface ReviewHistory {
  mode: ReviewPolicy;
  review_currency: "historical_only";
  reviews: DistributedReviewRecord[];
  notice: string;
}
export interface AgentManagementSnapshot {
  agents: ManagedAgent[];
  ci: CiSettings;
  roles: AgentRole[];
  audit: AgentManagementAudit[];
  server_time: string;
  can_edit: boolean;
  review_history?: ReviewHistory;
}
export interface AgentSettings { roles: AgentRole[]; enabled: boolean; concurrency_limit: number; revision: number; }
export interface AgentDraft { roles: AgentRole[]; enabled: boolean; concurrency: string; revision: number; }
export interface CiDraft { paused: boolean; maxRunning: string; revision: number; reviewPolicy: ReviewPolicy; }
export function agentDraft(agent: ManagedAgent): AgentDraft {
  return { roles: ROLE_NAMES.filter(role => agent.roles.includes(role)), enabled: agent.enabled, concurrency: String(agent.concurrency_limit), revision: agent.config_revision };
}
export function ciDraft(ci: CiSettings): CiDraft {
  return { paused: ci.paused, maxRunning: String(ci.max_running), revision: ci.revision, reviewPolicy: ci.review_policy ?? "shadow_only" };
}
export function parseLimit(value: string, max: number): number | null {
  if (!/^\d+$/.test(value)) return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed >= 1 && parsed <= max ? parsed : null;
}
export function roleAssignable(agent: ManagedAgent, role: AgentRole): boolean {
  if (!agent.approved) return false;
  if (role === "ci" || role === "review" || role === "merge") return agent.maintainer && agent.repo_access;
  return agentDetectedCapabilities(agent).includes(role);
}
/** Previously assigned roles can always be removed after a qualification has been lost. */
export function toggleRole(draft: AgentDraft, agent: ManagedAgent, role: AgentRole, checked: boolean): AgentDraft {
  if (checked && !roleAssignable(agent, role)) return draft;
  return { ...draft, roles: ROLE_NAMES.filter(r => r === role ? checked : draft.roles.includes(r)) };
}
export function buildAgentSettings(draft: AgentDraft, agent: ManagedAgent): AgentSettings | null {
  const limit = parseLimit(draft.concurrency, CONCURRENCY_MAX);
  if (!agent.approved || limit === null || draft.revision !== agent.config_revision) return null;
  // Stale qualification is not permission to assign a newly unavailable role.
  if (draft.roles.some(role => !agent.roles.includes(role) && !roleAssignable(agent, role))) return null;
  return { roles: ROLE_NAMES.filter(role => draft.roles.includes(role)), enabled: draft.enabled, concurrency_limit: limit, revision: draft.revision };
}
export function buildCiSettings(draft: CiDraft, ci: CiSettings): CiSettings | null {
  const limit = parseLimit(draft.maxRunning, CI_MAX);
  if (limit === null || draft.revision !== ci.revision || !REVIEW_POLICIES.includes(draft.reviewPolicy)) return null;
  return { paused: draft.paused, max_running: limit, revision: draft.revision, review_policy: draft.reviewPolicy };
}
export function agentChanged(draft: AgentDraft, agent: ManagedAgent): boolean {
  return draft.enabled !== agent.enabled || draft.concurrency !== String(agent.concurrency_limit)
    || ROLE_NAMES.some(role => draft.roles.includes(role) !== agent.roles.includes(role));
}
export function ciChanged(draft: CiDraft, ci: CiSettings): boolean {
  return draft.paused !== ci.paused || draft.maxRunning !== String(ci.max_running) || draft.reviewPolicy !== (ci.review_policy ?? "shadow_only");
}
