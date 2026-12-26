import { apiRequest, isApiError } from "../api";
import { authHeaders } from "../auth";
import type { DevFeedback, FeedbackPatch } from "./feedbackModel";

/** The server's maximum page. Filtering happens in the browser so the summary counts stay whole. */
export const DEV_FEEDBACK_LIMIT = 500;

export function listDevFeedback(apiBase: string, token: string): Promise<{ feedback: DevFeedback[]; total: number }> {
  return apiRequest(apiBase, `/api/dev/feedback?limit=${DEV_FEEDBACK_LIMIT}`, {
    headers: authHeaders(token),
    cache: "no-store",
  });
}

export function updateDevFeedback(
  apiBase: string,
  token: string,
  id: number,
  patch: FeedbackPatch,
): Promise<{ feedback: DevFeedback }> {
  return apiRequest(apiBase, `/api/dev/feedback/${id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json", ...authHeaders(token) },
    body: JSON.stringify(patch),
  });
}

export function devFeedbackErrorMessage(error: unknown, action: "load" | "save"): string {
  const what = action === "load" ? "load feedback" : "save your changes";
  if (!isApiError(error)) return `Could not ${what}. Check your connection and try again.`;
  if (error.status === 401) return "Your session has expired. Sign in with Google again.";
  if (error.status === 403) return "This account does not have developer access.";
  if (error.status === 404) {
    return action === "load" ? "The developer feedback API is not available on this server yet." : "This report no longer exists.";
  }
  return `Could not ${what} (error ${error.status}). ${error.status < 500 ? error.detail : "Try again shortly."}`;
}
