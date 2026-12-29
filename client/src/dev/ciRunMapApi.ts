import { apiRequest, isApiError } from "../api";
import { authHeaders } from "../auth";
import type { CiPipelineQueue, MainRunResponse, PullRunsResponse } from "./ciPipelineModel";

export function getCiPipeline(apiBase: string, token: string, signal: AbortSignal): Promise<CiPipelineQueue> {
  return apiRequest(apiBase, "/api/dev/ci-pipeline", { headers: authHeaders(token), cache: "no-store", signal });
}

export function getCiPipelinePull(apiBase: string, token: string, number: number, signal: AbortSignal): Promise<PullRunsResponse> {
  return apiRequest(apiBase, `/api/dev/ci-pipeline/pulls/${number}`, { headers: authHeaders(token), cache: "no-store", signal });
}

export function getCiPipelineMain(apiBase: string, token: string, signal: AbortSignal): Promise<MainRunResponse> {
  return apiRequest(apiBase, "/api/dev/ci-pipeline/main", { headers: authHeaders(token), cache: "no-store", signal });
}

export function ciPipelineErrorMessage(error: unknown): string {
  if (isApiError(error)) {
    if (error.status === 401) return "Your session has expired. Sign in again.";
    if (error.status === 403) return "This account does not have developer access.";
    if (error.status === 404) return "The CI Pipeline API is not available on this server yet.";
    if (error.status === 502) return "GitHub could not be read right now. Retrying on the next refresh.";
    if (error.status === 429) return "Too many requests. Retrying on the next refresh.";
    return `Could not load the CI pipeline (error ${error.status}). Try again shortly.`;
  }
  return "Could not load the CI pipeline. Check your connection and try again.";
}
