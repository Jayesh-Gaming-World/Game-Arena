export type SuiteType = "backend" | "unit" | "ui" | "multiplayer" | "performance" | "rules_infra";
export type SuiteTypeFilter = "all" | SuiteType;
export type TestSortKey = "slowest" | "flakiest" | "failed_first" | "name" | "file";

export interface SuiteCategorySummary {
  type: SuiteType;
  label: string;
  suite_count: number;
  test_count: number;
  run_count: number;
  pass_count: number;
  fail_count: number;
  pass_rate: number | null;
  avg_duration_ms: number;
}

export interface SuiteSummaryItem {
  suite_name: string;
  suite_type: SuiteType;
  type_label: string;
  workflow_name: string;
  description: string;
  test_count: number;
  run_count: number;
  pass_count: number;
  fail_count: number;
  skip_count: number;
  pass_rate: number | null;
  avg_duration_ms: number;
  p95_duration_ms: number;
  avg_queue_ms: number;
  last_status: "passed" | "failed" | "skipped" | "cancelled" | null;
  last_run_at: string | null;
  last_run_url: string;
  last_failure_at: string | null;
  last_failure_url: string;
}

export interface TestSuitesOverviewSummary {
  total_suites: number;
  total_tests: number;
  total_runs: number;
  overall_pass_rate: number | null;
  avg_total_duration_ms: number;
  avg_queue_ms: number;
  slowest_suite: { suite_name: string; avg_duration_ms: number } | null;
  flakiest_test: { suite_name: string; test_name: string; pass_rate: number | null; fail_count: number } | null;
  window_days: number;
}

export interface TestSuitesOverviewResponse {
  summary: TestSuitesOverviewSummary;
  categories: SuiteCategorySummary[];
  suites: SuiteSummaryItem[];
  repository: string;
}

export interface RecentSuiteRun {
  id: number;
  github_run_id: number;
  status: "passed" | "failed" | "skipped" | "cancelled";
  duration_ms: number;
  queue_ms: number;
  tests_total: number;
  tests_passed: number;
  tests_failed: number;
  branch: string;
  pr_number: number | null;
  commit_sha: string;
  run_url: string;
  completed_at: string | null;
}

export interface SuiteTestCase {
  test_id: string;
  test_name: string;
  description: string;
  file_path: string;
  line_number: number | null;
  github_url: string;
  run_count: number;
  pass_count: number;
  fail_count: number;
  skip_count: number;
  pass_rate: number | null;
  avg_duration_ms: number;
  p95_duration_ms: number;
  last_status: "passed" | "failed" | "skipped" | null;
  last_run_at: string | null;
  last_failure_at: string | null;
  last_failure_url: string;
  last_error_summary: string | null;
}

export interface TestSuiteDetailResponse {
  suite: SuiteSummaryItem;
  recent_runs: RecentSuiteRun[];
  tests: SuiteTestCase[];
  window_days: number;
  repository: string;
}

export function formatDuration(ms: number | null | undefined): string {
  const n = Number(ms || 0);
  if (!Number.isFinite(n) || n <= 0) return "—";
  if (n < 1000) return `${Math.round(n)}ms`;
  const sec = n / 1000;
  if (sec < 60) return `${sec >= 10 ? sec.toFixed(0) : sec.toFixed(1)}s`;
  const mins = Math.floor(sec / 60);
  const remSec = Math.round(sec % 60);
  return remSec > 0 ? `${mins}m ${remSec}s` : `${mins}m`;
}

export function formatPassRate(rate: number | null | undefined): string {
  if (rate === null || rate === undefined || !Number.isFinite(rate)) return "—";
  return `${rate % 1 === 0 ? rate.toFixed(0) : rate.toFixed(1)}%`;
}

export function passRateTone(rate: number | null | undefined): "good" | "warn" | "bad" | "muted" {
  if (rate === null || rate === undefined || !Number.isFinite(rate)) return "muted";
  if (rate >= 95) return "good";
  if (rate >= 80) return "warn";
  return "bad";
}

export function formatShortTime(iso: string | null | undefined): string {
  if (!iso) return "No runs yet";
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return "—";
  const diffSec = Math.max(0, Math.floor((Date.now() - ms) / 1000));
  if (diffSec < 60) return "Just now";
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
  return `${Math.floor(diffSec / 86400)}d ago`;
}

export function filterAndSortTests(
  tests: SuiteTestCase[],
  query: string,
  sortBy: TestSortKey,
): SuiteTestCase[] {
  const q = query.trim().toLowerCase();
  const filtered = q
    ? tests.filter(
        (t) =>
          t.test_name.toLowerCase().includes(q) ||
          t.description.toLowerCase().includes(q) ||
          t.file_path.toLowerCase().includes(q),
      )
    : [...tests];

  filtered.sort((a, b) => {
    if (sortBy === "slowest") {
      return b.avg_duration_ms - a.avg_duration_ms || b.p95_duration_ms - a.p95_duration_ms || a.test_name.localeCompare(b.test_name);
    }
    if (sortBy === "flakiest") {
      const aRate = a.pass_rate ?? 101;
      const bRate = b.pass_rate ?? 101;
      return aRate - bRate || b.fail_count - a.fail_count || b.avg_duration_ms - a.avg_duration_ms || a.test_name.localeCompare(b.test_name);
    }
    if (sortBy === "failed_first") {
      const aFail = a.last_status === "failed" ? 0 : a.fail_count > 0 ? 1 : 2;
      const bFail = b.last_status === "failed" ? 0 : b.fail_count > 0 ? 1 : 2;
      return aFail - bFail || b.fail_count - a.fail_count || a.test_name.localeCompare(b.test_name);
    }
    if (sortBy === "file") {
      return a.file_path.localeCompare(b.file_path) || (a.line_number || 0) - (b.line_number || 0);
    }
    return a.test_name.localeCompare(b.test_name);
  });

  return filtered;
}
