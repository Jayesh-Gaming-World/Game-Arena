import { apiRequest, isApiError } from "../api";
import { authHeaders } from "../auth";
import type { CiQueueSnapshot, QueueOverride } from "./ciQueueModel";
export function getCiQueue(apiBase: string, token: string, signal: AbortSignal): Promise<CiQueueSnapshot> {
  return apiRequest(apiBase, "/api/dev/ci-queue", { headers: authHeaders(token), cache: "no-store", signal });
}
export function updateCiQueue(apiBase: string, token: string, number: number, input: QueueOverride, signal: AbortSignal) {
  return apiRequest(apiBase, `/api/dev/ci-queue/overrides/${number}`, {
    method: "PUT", headers: { ...authHeaders(token), "Content-Type": "application/json" }, body: JSON.stringify(input), signal,
  });
}
export function ciQueueError(error: unknown, action = false) {
  if (isApiError(error)) {
    if (error.status === 401) return "Your session has expired. Sign in again.";
    if (error.status === 403) return "This account does not have developer access.";
    if (error.status === 404) return "The Live CI Queue API is not available yet.";
    return action ? `Override not confirmed (error ${error.status}). Refresh before retrying.` : `Could not load CI queue (error ${error.status}).`;
  }
  return action ? "Override not confirmed. Refresh before retrying." : "Could not load CI queue. Check your connection.";
}
