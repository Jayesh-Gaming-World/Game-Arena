import { authHeaders } from "../auth";
import { apiRequest, isApiError } from "../api";
import type {
  AgentCommResponse,
  AgentCommStatusFilter,
  AgentCommTopicFilter,
  AgentCommWindow,
  PrInboxScope,
} from "./agentCommunicationModel";

export interface AgentCommQuery {
  scope?: PrInboxScope;
  window?: AgentCommWindow;
  status?: AgentCommStatusFilter;
  topic?: AgentCommTopicFilter;
  actor?: string;
  prNumber?: number | null;
  limit?: number;
}

async function request<T>(apiBase: string, path: string, init: RequestInit): Promise<T> {
  try {
    return await apiRequest<T>(apiBase, path, init);
  } catch (error) {
    // Preserve the dashboard's plain-English API errors.
    if (isApiError(error)) throw new Error(error.detail || "Request failed (" + error.status + ")");
    throw error;
  }
}

export async function getAgentCommunication(
  apiBase: string,
  token: string,
  query: AgentCommQuery = {},
  signal?: AbortSignal,
): Promise<AgentCommResponse> {
  const params = new URLSearchParams();
  if (query.scope) params.set("scope", query.scope);
  if (query.window) params.set("window", query.window);
  if (query.status && query.status !== "all") params.set("status", query.status);
  if (query.topic && query.topic !== "all") params.set("topic", query.topic);
  if (query.actor && query.actor !== "all") params.set("actor", query.actor);
  if (query.prNumber && query.prNumber > 0) params.set("pr_number", String(query.prNumber));
  if (query.limit) params.set("limit", String(query.limit));
  const qs = params.toString();
  return request<AgentCommResponse>(apiBase, "/api/dev/agent-communication" + (qs ? "?" + qs : ""), {
    headers: authHeaders(token),
    cache: "no-store",
    signal,
  });
}
