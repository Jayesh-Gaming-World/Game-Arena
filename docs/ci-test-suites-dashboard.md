# CI Test Suites Dashboard (Reusable Setup Guide)

Game Arena includes a **Test Suites** dashboard inside Developer tools (**Developer → Test Suites**) that tracks every CI test suite and every individual test inside it—grouped by test type (`Backend`, `Unit`, `UI`, `Multiplayer`, `Performance`, `Rules / Infra`), with pass/fail rates, run and queue durations, plain-English descriptions of what each test checks, and direct GitHub `file:line` links.

This guide documents the architecture so the exact same setup can be reused on other projects.

## 1. Architecture Overview

1. **Static Test Catalog (`tools/generate-test-catalog.mjs` → `backend/app/test_suites_catalog.json`)**
   - Scans backend `pytest` files (`backend/tests/test_*.py`), Node unit tests (`tools/*.test.mjs`), Playwright browser scripts (`tools/*.browser.mjs`), and infra scripts.
   - Extracts each test's name, **plain-English description** (first docstring sentence for `pytest`, exact test title for `node --test`, or top-comment / humanized summary), relative `file_path`, 1-based `line_number`, and direct GitHub blob link.
   - Not stored in git (feedback #381). `npm run build` generates `backend/app/test_suites_catalog.json` at build time, so deployments (such as Vercel) and Docker images show every suite and test description on day 1 before CI runs accumulate. If the file is missing, the backend generates it on first read when Node is available.
   - Nothing commits this file. Pull requests never commit it, and `enforce-rules` fails a pull request that adds or changes it. To preview the catalog locally, generate it to a temporary path:
     ```sh
     node tools/generate-test-catalog.mjs /tmp/test_suites_catalog.json
     ```

2. **Postgres Telemetry Schema (`backend/app/dev_test_suites.py`)**
   - Initialized idempotently via `init_test_suites_schema(connection)` with a `to_regclass` fast-path check and a transaction-scoped `pg_advisory_xact_lock` so hot requests never take table DDL locks.
   - **`ci_suite_runs`**: stores suite-level runs (`suite_name`, `suite_type`, `workflow_name`, `github_run_id`, `github_job_id`, `run_url`, `branch`, `pr_number`, `commit_sha`, `status`, `queue_ms`, `duration_ms`, `tests_total`, `tests_passed`, `tests_failed`, `tests_skipped`, `started_at`, `completed_at`) with `UNIQUE (github_run_id, suite_name, github_job_id)` for idempotent upserts.
   - **`ci_test_case_runs`**: stores per-test results linked via `suite_run_id REFERENCES ci_suite_runs(id) ON DELETE CASCADE` (`test_id`, `test_name`, `description`, `file_path`, `line_number`, `status`, `duration_ms`, `error_summary`, `completed_at`) with `UNIQUE (suite_run_id, test_id)`.

3. **Backend API (`backend/app/dev_test_suites.py`)**
   - `POST /api/dev/test-suites/ingest`: Authenticated with `X-CI-Metrics-Secret` (or `Authorization: Bearer <secret>`) verified via `hmac.compare_digest` against `CI_TEST_METRICS_SECRET`. Returns `503` if unconfigured and `401` on invalid credentials. Upserts the suite run and all individual test results idempotently. GitHub Actions does not set `GITHUB_JOB_ID`, so the reporter resolves the numeric job id from the Actions jobs API (needs `actions: read` and `GITHUB_TOKEN`) and otherwise stores `github_job_id = 0`. The backend reconciles a job id 0 row with the Sync GitHub row that carries the real job id for the same `(github_run_id, suite_name)`, in either arrival order, so one GitHub run of a suite is always counted once; reads also merge any older duplicate pairs.
   - `GET /api/dev/test-suites?type=all&window_days=14`: Dev-authenticated (`require_developer`). Returns overall KPIs (suites, tests, pass rate, avg suite time, slowest suite, flakiest test), per-category rollups, and all suites merged with the static catalog.
   - `GET /api/dev/test-suites/{suite_name}?window_days=14`: Dev-authenticated (`require_developer`). Returns suite KPIs, up to 25 recent GitHub Actions runs, and every individual test merged with its static description, GitHub `file:line` link, pass/fail rate, avg/p95 duration, and last failure link/error.
   - `POST /api/dev/test-suites/sync-github`: Dev-authenticated (`require_developer`). Backfills suite-level queue times, run durations, and pass/fail outcomes directly from recent completed GitHub Actions runs.

4. **Non-Blocking CI Telemetry Reporter (`tools/report-ci-test-suite.mjs`)**
   - Zero-dependency Node script that parses JUnit XML from `pytest --junitxml=...` and `node --test --test-reporter=junit`, enriches each test case from `backend/app/test_suites_catalog.json`, and POSTs to `/api/dev/test-suites/ingest`.
   - **Never fails CI:** if `GAME_ARENA_CI_METRICS_URL` or `CI_TEST_METRICS_SECRET` is unset, or if the upload times out or returns an error, the script logs a single warning line and exits `0`.

5. **Developer UI (`client/src/dev/TestSuitesPage.web.tsx`)**
   - Shares the `.devfb` Developer UI shell and responsive desktop/mobile layout.
   - Supports time-window switching (`7d`, `14d`, `30d`), test-type filter pills, one-click **Sync GitHub**, and clicking any suite to inspect, search, and sort (`Slowest`, `Most flaky`, `Failed first`, `Name`, `File`) every individual test inside it.

## 2. Wiring Secrets for Live CI Telemetry

To enable automatic per-test uploads from GitHub Actions:

1. Generate a random shared secret (e.g., `openssl rand -hex 32`).
2. Add `CI_TEST_METRICS_SECRET` as a **Vercel Production** environment variable on the backend project.
3. Add the same `CI_TEST_METRICS_SECRET` as a **GitHub Actions Repository Secret** (`Settings → Secrets and variables → Actions → Secrets`).
4. Add `GAME_ARENA_CI_METRICS_URL` (e.g., `https://game-arena-live.vercel.app`) as a **GitHub Actions Repository Variable** (`Settings → Secrets and variables → Actions → Variables`).

Even before those secrets are set, **Developer → Test Suites** works immediately: the static catalog shows all suites and individual test descriptions with GitHub line links, and clicking **Sync GitHub** populates suite-level pass rates, queue times, and durations from GitHub Actions.

## 3. Reusing on Another Project

1. Copy `tools/generate-test-catalog.mjs` and update `REPOSITORY` and `SUITE_DEFINITIONS` for your repo's workflows and test globs.
2. Copy `tools/report-ci-test-suite.mjs` and add `--junitxml` / `--test-reporter=junit` + the `if: always()` upload step to your CI jobs.
3. Copy `backend/app/dev_test_suites.py` (wire `router` in `main.py` and `init_test_suites_schema` in `db.py`).
4. Copy `client/src/dev/TestSuitesPage*`, `testSuitesApi.ts`, `testSuitesModel.ts`, and `testSuites.css` into your Developer tools navigation.
