/** Read-only Developer projection of MCP work claims and presence. */
export type AgentCapability = "build" | "test" | "fix";
export type AgentAvailability = "available" | "busy" | "inactive";
export type AgentRequestStatus = "pending" | "in_progress" | "result_submitted" | "closed";
export type WorkResult = "passed" | "failed" | "blocked";

export interface RegisteredAgent {
  agent_id: number;
  login: string;
  actor: string;
  environment: "local" | "cloud";
  repo_access: boolean;
  workspace_write: boolean;
  docker_access: boolean;
  capabilities: AgentCapability[];
  availability: AgentAvailability;
  last_active_at: string;
}

export interface AgentWorkRequest {
  request_id: number;
  capability: AgentCapability;
  title: string;
  instructions: string;
  requester_agent_id: number;
  target_agent_id: number | null;
  executor_agent_id: number | null;
  status: AgentRequestStatus;
  generation: number;
  lease_expires_at: string | null;
  lease_expired: boolean;
  progress: string | null;
  result: string | null;
  outcome: WorkResult | null;
  created_at: string;
  updated_at: string;
  feedback_id: number | null;
  pr_number: number | null;
  head_sha: string | null;
}

export interface AgentCollaborationSnapshot {
  agents: RegisteredAgent[];
  requests: AgentWorkRequest[];
  server_time: string;
  untrusted_data_notice: string;
}

export const CAPABILITY_LABELS: Record<AgentCapability, string> = { build: "Build", test: "Test", fix: "Fix" };
export const AVAILABILITY_LABELS: Record<AgentAvailability, string> = { available: "Available", busy: "Busy", inactive: "Inactive" };
export const REQUEST_STATUS_LABELS: Record<AgentRequestStatus, string> = {
  pending: "Pending", in_progress: "In progress", result_submitted: "Result submitted", closed: "Closed",
};
export const RESULT_LABELS: Record<WorkResult, string> = { passed: "Passed", failed: "Failed", blocked: "Blocked" };
export const ENVIRONMENT_LABELS = { local: "Local", cloud: "Cloud" } as const;
export const PREFLIGHT_CHECKS = [
  ["repo_access", "Repository access"],
  ["workspace_write", "Workspace write access"],
  ["docker_access", "Docker access"],
] as const;

export type RequestFilter = "all" | "pending" | "in_progress" | "results";
export const REQUEST_FILTERS = [
  ["pending", "Pending"], ["in_progress", "In progress"], ["results", "Results"],
] as const;

export function matchesRequestFilter(work: AgentWorkRequest, filter: RequestFilter): boolean {
  return filter === "all" || (filter === "results"
    ? work.status === "result_submitted" || work.status === "closed"
    : work.status === filter);
}

export function formatAgentAge(timestamp: string, serverTime: string): string {
  const milliseconds = Date.parse(serverTime) - Date.parse(timestamp);
  if (!Number.isFinite(milliseconds)) return "Unknown";
  const seconds = Math.max(0, Math.floor(milliseconds / 1000));
  if (seconds < 10) return "Just now";
  if (seconds < 60) return `${seconds}s ago`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

export function formatAgentTime(timestamp: string): string {
  const value = new Date(timestamp);
  return Number.isNaN(value.valueOf()) ? "Unknown" : value.toISOString().replace("T", " ").replace(/\.\d{3}Z$/, " UTC");
}

export function agentLabel(agent: RegisteredAgent | undefined, id: number): string {
  return agent ? `${agent.login}(${agent.actor}) · ${ENVIRONMENT_LABELS[agent.environment]}` : `Agent #${id}`;
}

export function hasExpiredLease(work: AgentWorkRequest, serverTime: string): boolean {
  return work.lease_expired || (work.status === "in_progress" && work.lease_expires_at !== null
    && Date.parse(work.lease_expires_at) <= Date.parse(serverTime));
}
