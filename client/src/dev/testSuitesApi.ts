import type {
  SuiteTypeFilter,
  TestSuiteDetailResponse,
  TestSuitesOverviewResponse,
} from "./testSuitesModel";

function headers(token: string): Record<string, string> {
  return token ? { Authorization: `Bearer ${token}` } : {};
}

async function readJson<T>(response: Response): Promise<T> {
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    const detail = data && typeof data.detail === "string" ? data.detail : `Request failed (${response.status})`;
    throw new Error(detail);
  }
  return data as T;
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
  const response = await fetch(`${apiBase}/api/dev/test-suites${qs ? "?" + qs : ""}`, {
    headers: headers(token),
    credentials: "include",
  });
  return readJson<TestSuitesOverviewResponse>(response);
}

export async function getTestSuiteDetail(
  apiBase: string,
  token: string,
  suiteName: string,
  windowDays = 14,
): Promise<TestSuiteDetailResponse> {
  const encoded = encodeURIComponent(suiteName);
  const response = await fetch(
    `${apiBase}/api/dev/test-suites/${encoded}?window_days=${encodeURIComponent(String(windowDays))}`,
    {
      headers: headers(token),
      credentials: "include",
    },
  );
  return readJson<TestSuiteDetailResponse>(response);
}

export async function syncGithubTestRuns(
  apiBase: string,
  token: string,
): Promise<{ ok: boolean; runs_checked: number; jobs_synced: number; message: string }> {
  const response = await fetch(`${apiBase}/api/dev/test-suites/sync-github`, {
    method: "POST",
    headers: headers(token),
    credentials: "include",
  });
  return readJson(response);
}
