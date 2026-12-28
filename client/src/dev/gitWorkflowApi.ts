import { apiRequest, isApiError } from "../api";
import { authHeaders } from "../auth";
import type { WorkflowSnapshot } from "./gitWorkflowModel";

export const WORKFLOW_PAGE_LIMIT = 200;

export function listGitWorkflow(
  apiBase: string, token: string, feedbackId: number | null, offset: number, signal: AbortSignal,
): Promise<WorkflowSnapshot> {
  const query = new URLSearchParams({ limit: String(WORKFLOW_PAGE_LIMIT), offset: String(offset) });
  if (feedbackId !== null) query.set("feedback_id", String(feedbackId));
  return apiRequest(apiBase, `/api/dev/git-workflow?${query}`, {
    headers: authHeaders(token), cache: "no-store", signal,
  });
}

export function gitWorkflowErrorMessage(error: unknown): string {
  if (isApiError(error)) {
    if (error.status === 401) return "Your session has expired. Sign in again.";
    if (error.status === 403) return "This account does not have developer access.";
    if (error.status === 404) return "The Git Workflow API is not available on this server yet.";
    return `Could not load workflow (error ${error.status}). Try again shortly.`;
  }
  return "Could not load workflow. Check your connection and try again.";
}
