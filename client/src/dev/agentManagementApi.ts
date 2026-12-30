import { apiRequest } from "../api";
import { authHeaders } from "../auth";
import type { AgentManagementSnapshot, AgentSettings, CiSettings } from "./agentManagementModel";

const BASE = "/api/dev/agent-management";
export function getAgentManagement(apiBase: string, token: string, signal?: AbortSignal): Promise<AgentManagementSnapshot> {
  return apiRequest(apiBase, BASE, { headers: authHeaders(token), cache: "no-store", signal });
}
export function saveAgentSettings(apiBase: string, token: string, agentId: number, settings: AgentSettings, signal?: AbortSignal): Promise<AgentManagementSnapshot> {
  return apiRequest(apiBase, `${BASE}/agents/${encodeURIComponent(String(agentId))}`, {
    method: "PUT", headers: { ...authHeaders(token), "Content-Type": "application/json" }, cache: "no-store", body: JSON.stringify(settings), signal,
  });
}
export function saveCiSettings(apiBase: string, token: string, settings: CiSettings, signal?: AbortSignal): Promise<AgentManagementSnapshot> {
  return apiRequest(apiBase, `${BASE}/ci-settings`, {
    method: "PUT", headers: { ...authHeaders(token), "Content-Type": "application/json" }, cache: "no-store", body: JSON.stringify(settings), signal,
  });
}
