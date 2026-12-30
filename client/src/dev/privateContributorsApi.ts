import { apiRequest, isApiError } from "../api";
import { authHeaders } from "../auth";
import type {
  ContributorRecord,
  ContributorRole,
  ContributorStatus,
  ContributorsListResponse,
} from "./privateContributorsModel";

export type CreateContributorInput = {
  github_login: string;
  display_name?: string;
  role?: ContributorRole;
  auto_merge_enabled?: boolean;
  note?: string;
};

export type UpdateContributorInput = {
  role?: ContributorRole;
  status?: ContributorStatus;
  auto_merge_enabled?: boolean;
  display_name?: string | null;
  note?: string | null;
};

export function listContributors(apiBase: string, token: string): Promise<ContributorsListResponse> {
  return apiRequest(apiBase, "/api/dev/contributors", {
    headers: authHeaders(token),
    cache: "no-store",
  });
}

export function addContributor(
  apiBase: string,
  token: string,
  input: CreateContributorInput,
): Promise<{ contributor: ContributorRecord; reactivated: boolean }> {
  return apiRequest(apiBase, "/api/dev/contributors", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...authHeaders(token) },
    body: JSON.stringify(input),
  });
}

export function updateContributor(
  apiBase: string,
  token: string,
  githubLogin: string,
  patch: UpdateContributorInput,
): Promise<{ contributor: ContributorRecord }> {
  return apiRequest(apiBase, "/api/dev/contributors/" + encodeURIComponent(githubLogin), {
    method: "PATCH",
    headers: { "Content-Type": "application/json", ...authHeaders(token) },
    body: JSON.stringify(patch),
  });
}

export function contributorsErrorMessage(error: unknown, action: "load" | "add" | "update"): string {
  const verb = action === "load" ? "load contributors" : action === "add" ? "add contributor" : "update contributor";
  if (!isApiError(error)) return "Could not " + verb + ". Check your connection and try again.";
  if (error.status === 401) return "Your session has expired. Sign in with Google again.";
  if (error.status === 403) return "Only trusted team members on the Developer list can manage Private Contributors.";
  if (error.status === 400 || error.status === 404 || error.status === 409 || error.status === 422) {
    return error.detail || "Could not " + verb + ".";
  }
  return "Could not " + verb + " (error " + error.status + ").";
}
