import type {
  AgentCommResponse,
  AgentCommStatusFilter,
  AgentCommTopicFilter,
  AgentCommWindow,
} from "./agentCommunicationModel";

export interface AgentCommQuery {
  window?: AgentCommWindow;
  status?: AgentCommStatusFilter;
  topic?: AgentCommTopicFilter;
  actor?: string;
  prNumber?: number | null;
  limit?: number;
}

function authHeaders(token: string): Record<string, string> {
  return token ? { Authorization: "Bearer " + token } : {};
}

async function readJson<T>(response: Response): Promise<T> {
  const text = await response.text();
  let parsed: unknown = null;
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = null;
    }
  }
  if (!response.ok) {
    const detail =
      parsed && typeof parsed === "object" && "detail" in parsed && typeof (parsed as { detail?: unknown }).detail === "string"
        ? (parsed as { detail: string }).detail
        : "Request failed (" + response.status + ")";
    throw new Error(detail);
  }
  return parsed as T;
}

export async function getAgentCommunication(
  apiBase: string,
  token: string,
  query: AgentCommQuery = {},
  signal?: AbortSignal,
): Promise<AgentCommResponse> {
  const params = new URLSearchParams();
  if (query.window) params.set("window", query.window);
  if (query.status && query.status !== "all") params.set("status", query.status);
  if (query.topic && query.topic !== "all") params.set("topic", query.topic);
  if (query.actor && query.actor !== "all") params.set("actor", query.actor);
  if (query.prNumber && query.prNumber > 0) params.set("pr_number", String(query.prNumber));
  if (query.limit) params.set("limit", String(query.limit));
  const qs = params.toString();
  const response = await fetch(apiBase + "/api/dev/agent-communication" + (qs ? "?" + qs : ""), {
    headers: authHeaders(token),
    credentials: "include",
    signal,
  });
  return readJson<AgentCommResponse>(response);
}
