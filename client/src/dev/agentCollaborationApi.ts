import { authHeaders } from "../auth";
import { apiRequest, isApiError } from "../api";
import type { AgentCollaborationSnapshot } from "./agentCollaborationModel";

export async function getAgentCollaboration(
  apiBase: string,
  token: string,
  signal?: AbortSignal,
): Promise<AgentCollaborationSnapshot> {
  try {
    return await apiRequest<AgentCollaborationSnapshot>(apiBase, "/api/dev/agent-collaboration", {
      headers: authHeaders(token),
      cache: "no-store",
      signal,
    });
  } catch (error) {
    if (isApiError(error)) throw new Error(error.detail || "Request failed (" + error.status + ")");
    throw error;
  }
}
