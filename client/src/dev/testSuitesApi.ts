import { authHeaders } from "../auth";
import { apiRequest, isApiError } from "../api";
import type {
  SuiteTypeFilter,
  TestSuiteDetailResponse,
  TestSuitesOverviewResponse,
} from "./testSuitesModel";

async function request<T>(apiBase: string, path: string, init: RequestInit): Promise<T> {
  try {
    return await apiRequest<T>(apiBase, path, init);
  } catch (error) {
    // Preserve the dashboard's plain-English API errors.
    if (isApiError(error)) throw new Error(error.detail || `Request failed (${error.status})`);
    throw error;
  }
}

export async function listTestSuites(
  apiBase: string,
  token: string,
  options: { type?: SuiteTypeFilter; windowDays?: number } = {},
): Promise<TestSuitesOverviewResponse> {
  const params = new URLSearchParams();
  if (options.type && options.type !== "all") params.set("type", options.type);
  if (options.windowDays) params.set("window_days", String(options.windowDays));
  const qs = params.toString();
  return request<TestSuitesOverviewResponse>(apiBase, `/api/dev/test-suites${qs ? "?" + qs : ""}`, {
    headers: authHeaders(token), cache: "no-store",
  });
}

export async function getTestSuiteDetail(
  apiBase: string,
  token: string,
  suiteName: string,
  windowDays = 14,
): Promise<TestSuiteDetailResponse> {
  const encoded = encodeURIComponent(suiteName);
  return request<TestSuiteDetailResponse>(apiBase,
    `/api/dev/test-suites/${encoded}?window_days=${encodeURIComponent(String(windowDays))}`,
    { headers: authHeaders(token), cache: "no-store" },
  );
}

export async function syncGithubTestRuns(
  apiBase: string,
  token: string,
): Promise<{ ok: boolean; runs_checked: number; jobs_synced: number; message: string }> {
  return request(apiBase, "/api/dev/test-suites/sync-github", {
    method: "POST", headers: authHeaders(token),
  });
}
