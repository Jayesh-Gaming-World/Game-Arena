import { useCallback, useEffect, useMemo, useState } from "react";
import { Modal } from "react-native";
import "./feedbacks.css";
import "./testSuites.css";
import type { TestSuitesPageProps } from "./TestSuitesPage";
import { getTestSuiteDetail, listTestSuites, syncGithubTestRuns } from "./testSuitesApi";
import {
  filterAndSortTests,
  formatDuration,
  formatPassRate,
  formatShortTime,
  passRateTone,
  type SuiteTypeFilter,
  type TestSortKey,
  type TestSuiteDetailResponse,
  type TestSuitesOverviewResponse,
} from "./testSuitesModel";

const WINDOWS = [7, 14, 30] as const;
const INITIAL_VISIBLE_TESTS = 100;

export function TestSuitesPage({ apiBase, token, onBack, onClose }: TestSuitesPageProps) {
  const [windowDays, setWindowDays] = useState<number>(14);
  const [typeFilter, setTypeFilter] = useState<SuiteTypeFilter>("all");
  const [overview, setOverview] = useState<TestSuitesOverviewResponse | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [syncing, setSyncing] = useState<boolean>(false);

  // Drill-down state
  const [selectedSuite, setSelectedSuite] = useState<string | null>(null);
  const [detail, setDetail] = useState<TestSuiteDetailResponse | null>(null);
  const [detailLoading, setDetailLoading] = useState<boolean>(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [testSearch, setTestSearch] = useState<string>("");
  const [testSort, setTestSort] = useState<TestSortKey>("slowest");
  const [visibleLimit, setVisibleLimit] = useState<number>(INITIAL_VISIBLE_TESTS);

  const loadOverview = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await listTestSuites(apiBase, token, { type: typeFilter, windowDays });
      setOverview(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load test suites.");
    } finally {
      setLoading(false);
    }
  }, [apiBase, token, typeFilter, windowDays]);

  const loadDetail = useCallback(async (suiteName: string) => {
    setDetailLoading(true);
    setDetailError(null);
    try {
      const data = await getTestSuiteDetail(apiBase, token, suiteName, windowDays);
      setDetail(data);
    } catch (err) {
      setDetailError(err instanceof Error ? err.message : "Failed to load suite details.");
    } finally {
      setDetailLoading(false);
    }
  }, [apiBase, token, windowDays]);

  useEffect(() => {
    void loadOverview();
  }, [loadOverview]);

  useEffect(() => {
    if (selectedSuite) {
      void loadDetail(selectedSuite);
    }
  }, [selectedSuite, loadDetail]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (selectedSuite) {
        setSelectedSuite(null);
        setDetail(null);
      } else {
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [selectedSuite, onClose]);

  const handleOpenSuite = (suiteName: string) => {
    setSelectedSuite(suiteName);
    setDetail(null);
    setTestSearch("");
    setTestSort("slowest");
    setVisibleLimit(INITIAL_VISIBLE_TESTS);
  };

  const handleSyncGithub = async () => {
    setSyncing(true);
    setNotice(null);
    setError(null);
    try {
      const res = await syncGithubTestRuns(apiBase, token);
      setNotice(res.message);
      await loadOverview();
      if (selectedSuite) {
        await loadDetail(selectedSuite);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "GitHub Actions sync failed.");
    } finally {
      setSyncing(false);
    }
  };

  const visibleTests = useMemo(() => {
    if (!detail) return [];
    return filterAndSortTests(detail.tests, testSearch, testSort);
  }, [detail, testSearch, testSort]);

  const shownTests = visibleTests.slice(0, visibleLimit);

  const summary = overview?.summary;
  const totalSuitesLabel = summary
    ? `${summary.total_suites} suites · ${summary.total_tests} tests`
    : "Loading…";

  const content = (
    <div className="devfb devts" role="dialog" aria-modal="true" aria-label="Developer Test Suites">
      <div className="devfb-bar">
        <div className="devfb-heading">
          {selectedSuite ? (
            <button type="button" className="devfb-btn" onClick={() => { setSelectedSuite(null); setDetail(null); }}>
              ← All Suites
            </button>
          ) : (
            <button type="button" className="devfb-btn" onClick={onBack}>
              ← Developer
            </button>
          )}
          <h1>{selectedSuite ? selectedSuite : "Test Suites"}</h1>
          <span className="devfb-count">{selectedSuite && detail ? `${detail.tests.length} tests` : totalSuitesLabel}</span>

          <div className="devts-controls">
            <div className="devts-window" role="group" aria-label="Time window">
              {WINDOWS.map((days) => (
                <button
                  key={days}
                  type="button"
                  aria-pressed={windowDays === days}
                  onClick={() => setWindowDays(days)}
                >
                  {days}d
                </button>
              ))}
            </div>
            <button
              type="button"
              className="devfb-btn"
              disabled={syncing}
              onClick={() => void handleSyncGithub()}
            >
              {syncing ? "Syncing…" : "Sync GitHub"}
            </button>
            <button
              type="button"
              className="devfb-btn"
              disabled={loading || detailLoading}
              onClick={() => {
                void loadOverview();
                if (selectedSuite) void loadDetail(selectedSuite);
              }}
            >
              Refresh
            </button>
            <button type="button" className="devfb-btn" aria-label="Close test suites" onClick={onClose}>
              ✕
            </button>
          </div>
        </div>
      </div>

      {notice ? <div className="devts-notice" role="status">{notice}</div> : null}
      {error ? <div className="devts-notice devts-error" role="alert">{error}</div> : null}
      {detailError ? <div className="devts-notice devts-error" role="alert">{detailError}</div> : null}

      {!selectedSuite ? (
        <>
          <div className="devts-summary" aria-label="Test suites summary">
            <div className="devts-kpi">
              <span className="devts-kpi-label">Suites</span>
              <span className="devts-kpi-val">{summary ? summary.total_suites : "—"}</span>
              <span className="devts-kpi-sub">{summary ? `${summary.total_runs} runs (${windowDays}d)` : "—"}</span>
            </div>
            <div className="devts-kpi">
              <span className="devts-kpi-label">Total Tests</span>
              <span className="devts-kpi-val">{summary ? summary.total_tests.toLocaleString() : "—"}</span>
              <span className="devts-kpi-sub">Catalog + CI telemetry</span>
            </div>
            <div className="devts-kpi">
              <span className="devts-kpi-label">Pass Rate</span>
              <span className="devts-kpi-val">{formatPassRate(summary?.overall_pass_rate)}</span>
              <span className="devts-kpi-sub">Across completed runs</span>
            </div>
            <div className="devts-kpi">
              <span className="devts-kpi-label">Avg Suite Time</span>
              <span className="devts-kpi-val">{formatDuration(summary?.avg_total_duration_ms)}</span>
              <span className="devts-kpi-sub">Queue: {formatDuration(summary?.avg_queue_ms)}</span>
            </div>
            <button
              type="button"
              className="devts-kpi devts-kpi-btn"
              disabled={!summary?.slowest_suite}
              onClick={() => summary?.slowest_suite && handleOpenSuite(summary.slowest_suite.suite_name)}
            >
              <span className="devts-kpi-label">Slowest Suite</span>
              <span className="devts-kpi-val">{summary?.slowest_suite ? formatDuration(summary.slowest_suite.avg_duration_ms) : "—"}</span>
              <span className="devts-kpi-sub">{summary?.slowest_suite?.suite_name || "No timed runs yet"}</span>
            </button>
            <button
              type="button"
              className="devts-kpi devts-kpi-btn"
              disabled={!summary?.flakiest_test}
              onClick={() => summary?.flakiest_test && handleOpenSuite(summary.flakiest_test.suite_name)}
            >
              <span className="devts-kpi-label">Flakiest Test</span>
              <span className="devts-kpi-val">
                {summary?.flakiest_test ? formatPassRate(summary.flakiest_test.pass_rate) : "100%"}
              </span>
              <span className="devts-kpi-sub">
                {summary?.flakiest_test
                  ? `${summary.flakiest_test.test_name} (${summary.flakiest_test.fail_count} fails)`
                  : "No test failures in window"}
              </span>
            </button>
          </div>

          <div className="devts-pills" role="group" aria-label="Filter by test type">
            <button
              type="button"
              className="devts-pill"
              aria-pressed={typeFilter === "all"}
              onClick={() => setTypeFilter("all")}
            >
              All
              <span className="devts-pill-meta">
                {overview ? overview.categories.reduce((acc, c) => acc + c.suite_count, 0) : 0}
              </span>
            </button>
            {(overview?.categories || []).map((cat) => (
              <button
                key={cat.type}
                type="button"
                className="devts-pill"
                aria-pressed={typeFilter === cat.type}
                onClick={() => setTypeFilter(cat.type)}
              >
                {cat.label}
                <span className="devts-pill-meta">
                  {cat.suite_count}
                  {cat.avg_duration_ms > 0 ? ` · ${formatDuration(cat.avg_duration_ms)}` : ""}
                </span>
              </button>
            ))}
          </div>

          <div className="devts-scroll" aria-label="Test suites list">
            <div className="devts-tablehead" aria-hidden="true">
              <span>Suite</span>
              <span>Type</span>
              <span>Pass Rate</span>
              <span>Runs</span>
              <span>Avg / p95</span>
              <span>Queue</span>
              <span>Tests</span>
              <span>Latest Run</span>
            </div>
            {loading && !overview ? (
              <div className="devts-empty">Loading test suites…</div>
            ) : !overview || overview.suites.length === 0 ? (
              <div className="devts-empty">No test suites match this filter.</div>
            ) : (
              overview.suites.map((suite) => (
                <button
                  key={suite.suite_name}
                  type="button"
                  className="devts-suite-row"
                  data-suite-name={suite.suite_name}
                  onClick={() => handleOpenSuite(suite.suite_name)}
                >
                  <div>
                    <div className="devts-suite-name">{suite.suite_name}</div>
                    {suite.description ? <span className="devts-suite-desc">{suite.description}</span> : null}
                  </div>
                  <div>
                    <span className="devts-mobile-label">Type</span>
                    <span className="devts-badge" data-type={suite.suite_type}>{suite.type_label}</span>
                  </div>
                  <div>
                    <span className="devts-mobile-label">Pass Rate</span>
                    <span className="devts-rate" data-tone={passRateTone(suite.pass_rate)}>
                      {formatPassRate(suite.pass_rate)}
                    </span>
                  </div>
                  <div className="devts-num">
                    <span className="devts-mobile-label">Runs</span>
                    {suite.run_count > 0 ? (
                      <>
                        {suite.pass_count}✓ / {suite.fail_count}✕
                        <span className="devts-sub">{suite.run_count} total</span>
                      </>
                    ) : (
                      <span className="devts-sub">0 runs</span>
                    )}
                  </div>
                  <div className="devts-num">
                    <span className="devts-mobile-label">Avg / p95</span>
                    {formatDuration(suite.avg_duration_ms)}
                    <span className="devts-sub">p95 {formatDuration(suite.p95_duration_ms)}</span>
                  </div>
                  <div className="devts-num">
                    <span className="devts-mobile-label">Queue</span>
                    {formatDuration(suite.avg_queue_ms)}
                  </div>
                  <div className="devts-num">
                    <span className="devts-mobile-label">Tests</span>
                    {suite.test_count}
                  </div>
                  <div>
                    <span className="devts-mobile-label">Latest Run</span>
                    <span className="devts-sub">{suite.last_status ? `${suite.last_status} · ${formatShortTime(suite.last_run_at)}` : "Not run yet"}</span>
                    {suite.last_failure_url ? (
                      <a
                        className="devts-link"
                        href={suite.last_failure_url}
                        target="_blank"
                        rel="noopener noreferrer"
                        onClick={(e) => e.stopPropagation()}
                      >
                        Last failure ↗
                      </a>
                    ) : suite.last_run_url ? (
                      <a
                        className="devts-link"
                        href={suite.last_run_url}
                        target="_blank"
                        rel="noopener noreferrer"
                        onClick={(e) => e.stopPropagation()}
                      >
                        GitHub run ↗
                      </a>
                    ) : null}
                  </div>
                </button>
              ))
            )}
          </div>
        </>
      ) : (
        <>
          <div className="devts-detail-head">
            <div className="devts-detail-title-row">
              {detail ? (
                <span className="devts-badge" data-type={detail.suite.suite_type}>
                  {detail.suite.type_label}
                </span>
              ) : null}
              {detail?.suite.workflow_name ? (
                <span className="devts-sub">Workflow: {detail.suite.workflow_name}</span>
              ) : null}
              {detail?.suite.description ? (
                <span className="devts-test-desc" style={{ marginTop: 0 }}>{detail.suite.description}</span>
              ) : null}
            </div>

            <div className="devts-detail-kpis">
              <div className="devts-kpi">
                <span className="devts-kpi-label">Suite Pass Rate</span>
                <span className="devts-kpi-val">{formatPassRate(detail?.suite.pass_rate)}</span>
                <span className="devts-kpi-sub">
                  {detail ? `${detail.suite.pass_count} passed · ${detail.suite.fail_count} failed` : "—"}
                </span>
              </div>
              <div className="devts-kpi">
                <span className="devts-kpi-label">Avg / p95 Duration</span>
                <span className="devts-kpi-val">{formatDuration(detail?.suite.avg_duration_ms)}</span>
                <span className="devts-kpi-sub">p95 {formatDuration(detail?.suite.p95_duration_ms)}</span>
              </div>
              <div className="devts-kpi">
                <span className="devts-kpi-label">Avg Queue Wait</span>
                <span className="devts-kpi-val">{formatDuration(detail?.suite.avg_queue_ms)}</span>
                <span className="devts-kpi-sub">{detail ? `${detail.suite.run_count} runs in ${windowDays}d` : "—"}</span>
              </div>
              <div className="devts-kpi">
                <span className="devts-kpi-label">Indexed Tests</span>
                <span className="devts-kpi-val">{detail ? detail.tests.length : "—"}</span>
                <span className="devts-kpi-sub">With descriptions &amp; GitHub links</span>
              </div>
            </div>

            {detail && detail.recent_runs.length > 0 ? (
              <div className="devts-runs-strip" aria-label="Recent suite runs">
                <span className="devts-kpi-label" style={{ marginRight: 4 }}>Recent runs:</span>
                {detail.recent_runs.slice(0, 12).map((run) => (
                  <a
                    key={run.id}
                    className="devts-run-chip"
                    data-status={run.status}
                    href={run.run_url || undefined}
                    target="_blank"
                    rel="noopener noreferrer"
                    title={`${run.status} · ${formatDuration(run.duration_ms)} · ${run.branch || "main"}`}
                  >
                    {run.status === "passed" ? "✓" : run.status === "failed" ? "✕" : "•"}
                    {" "}
                    {run.pr_number ? `#${run.pr_number}` : run.commit_sha || run.branch || "run"}
                    {" · "}
                    {formatDuration(run.duration_ms)}
                  </a>
                ))}
              </div>
            ) : null}
          </div>

          <div className="devts-toolbar">
            <input
              type="search"
              className="devts-search"
              aria-label="Search tests in suite"
              placeholder="Search tests by name, description, or file path…"
              value={testSearch}
              onChange={(e) => {
                setTestSearch(e.target.value);
                setVisibleLimit(INITIAL_VISIBLE_TESTS);
              }}
            />
            <select
              className="devts-select"
              aria-label="Sort tests"
              value={testSort}
              onChange={(e) => setTestSort(e.target.value as TestSortKey)}
            >
              <option value="slowest">Sort: Slowest</option>
              <option value="flakiest">Sort: Most flaky</option>
              <option value="failed_first">Sort: Failed first</option>
              <option value="name">Sort: Name (A–Z)</option>
              <option value="file">Sort: File &amp; line</option>
            </select>
            <span className="devts-sub">
              Showing {shownTests.length} of {visibleTests.length}
            </span>
          </div>

          <div className="devts-scroll" aria-label="Individual tests">
            {detailLoading && !detail ? (
              <div className="devts-empty">Loading individual tests…</div>
            ) : visibleTests.length === 0 ? (
              <div className="devts-empty">No individual tests match your search.</div>
            ) : (
              <>
                {shownTests.map((t) => (
                  <div key={t.test_id} className="devts-test-row" data-test-name={t.test_name}>
                    <div>
                      <div className="devts-test-name">{t.test_name}</div>
                      <div className="devts-test-desc">{t.description}</div>
                      {t.last_error_summary ? (
                        <div className="devts-test-err">{t.last_error_summary}</div>
                      ) : null}
                    </div>
                    <div>
                      <span className="devts-mobile-label">Pass Rate</span>
                      <span className="devts-rate" data-tone={passRateTone(t.pass_rate)}>
                        {formatPassRate(t.pass_rate)}
                      </span>
                      <span className="devts-sub">
                        {t.run_count > 0 ? `${t.pass_count}✓ / ${t.fail_count}✕` : "No CI telemetry yet"}
                      </span>
                    </div>
                    <div className="devts-num">
                      <span className="devts-mobile-label">Avg / p95</span>
                      {formatDuration(t.avg_duration_ms)}
                      <span className="devts-sub">p95 {formatDuration(t.p95_duration_ms)}</span>
                    </div>
                    <div>
                      <span className="devts-mobile-label">Source &amp; Failures</span>
                      {t.github_url ? (
                        <a
                          className="devts-link"
                          href={t.github_url}
                          target="_blank"
                          rel="noopener noreferrer"
                        >
                          {t.file_path}{t.line_number ? `:${t.line_number}` : ""} ↗
                        </a>
                      ) : (
                        <span className="devts-sub">{t.file_path || "—"}</span>
                      )}
                      {t.last_failure_at ? (
                        <span className="devts-sub">
                          Failed {formatShortTime(t.last_failure_at)}
                          {t.last_failure_url ? (
                            <>
                              {" · "}
                              <a
                                className="devts-link"
                                href={t.last_failure_url}
                                target="_blank"
                                rel="noopener noreferrer"
                              >
                                Failing run ↗
                              </a>
                            </>
                          ) : null}
                        </span>
                      ) : null}
                    </div>
                  </div>
                ))}
                {visibleTests.length > shownTests.length ? (
                  <div className="devts-empty">
                    <button
                      type="button"
                      className="devfb-btn"
                      onClick={() => setVisibleLimit((prev) => prev + 200)}
                    >
                      Show more tests ({visibleTests.length - shownTests.length} remaining)
                    </button>
                  </div>
                ) : null}
              </>
            )}
          </div>
        </>
      )}
    </div>
  );

  return (
    <Modal visible transparent animationType="none" onRequestClose={onClose}>
      {content}
    </Modal>
  );
}
