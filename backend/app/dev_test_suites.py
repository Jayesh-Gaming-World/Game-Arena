"""Developer > Test Suites: CI suite and per-test telemetry, catalog, and GitHub sync.

Read/sync routes require require_developer; CI ingest requires a shared secret
(CI_TEST_METRICS_SECRET) verified with constant-time comparison.
"""
from __future__ import annotations

from datetime import datetime, timedelta, timezone
from functools import lru_cache
import hmac
import shutil
import subprocess
import tempfile
import json
import logging
import math
import os
from pathlib import Path
from typing import Any, Literal

from fastapi import APIRouter, Header, HTTPException, Query
import httpx
from pydantic import BaseModel, ConfigDict, Field

from app.auth import require_developer
from app.db import get_connection
from app.pr_lifecycle import REPOSITORY

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/dev/test-suites", tags=["dev-test-suites"])

CATALOG_PATH = Path(__file__).resolve().parent / "test_suites_catalog.json"
SCHEMA_ADVISORY_LOCK_KEY = 7251251

SuiteType = Literal["backend", "unit", "ui", "multiplayer", "performance", "rules_infra"]
SuiteStatus = Literal["passed", "failed", "skipped", "cancelled"]
TestCaseStatus = Literal["passed", "failed", "skipped"]

SUITE_TYPES: tuple[tuple[SuiteType, str], ...] = (
    ("backend", "Backend"),
    ("unit", "Unit"),
    ("ui", "UI"),
    ("multiplayer", "Multiplayer"),
    ("performance", "Performance"),
    ("rules_infra", "Rules / Infra"),
)
SUITE_TYPE_LABELS: dict[str, str] = dict(SUITE_TYPES)
VALID_SUITE_TYPES: frozenset[str] = frozenset(SUITE_TYPE_LABELS.keys())

_schema_ready = False


def init_test_suites_schema(connection: Any) -> None:
    """Create CI test suite tables idempotently without taking locks when already present."""
    global _schema_ready
    row = connection.execute(
        "SELECT to_regclass('public.ci_suite_runs') AS r1, "
        "to_regclass('public.ci_test_case_runs') AS r2"
    ).fetchone()
    if row and row["r1"] is not None and row["r2"] is not None:
        _schema_ready = True
        return

    connection.execute("SELECT pg_advisory_xact_lock(%s)", (SCHEMA_ADVISORY_LOCK_KEY,))
    connection.execute(
        """
        CREATE TABLE IF NOT EXISTS ci_suite_runs (
            id BIGSERIAL PRIMARY KEY,
            suite_name TEXT NOT NULL,
            suite_type TEXT NOT NULL,
            workflow_name TEXT NOT NULL DEFAULT '',
            github_run_id BIGINT NOT NULL,
            github_job_id BIGINT NOT NULL DEFAULT 0,
            run_url TEXT NOT NULL DEFAULT '',
            branch TEXT NOT NULL DEFAULT '',
            pr_number INTEGER,
            commit_sha TEXT NOT NULL DEFAULT '',
            status TEXT NOT NULL,
            queue_ms INTEGER NOT NULL DEFAULT 0,
            duration_ms INTEGER NOT NULL DEFAULT 0,
            tests_total INTEGER NOT NULL DEFAULT 0,
            tests_passed INTEGER NOT NULL DEFAULT 0,
            tests_failed INTEGER NOT NULL DEFAULT 0,
            tests_skipped INTEGER NOT NULL DEFAULT 0,
            started_at TIMESTAMPTZ,
            completed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            UNIQUE (github_run_id, suite_name, github_job_id)
        )
        """
    )
    connection.execute(
        "CREATE INDEX IF NOT EXISTS idx_ci_suite_runs_suite_completed "
        "ON ci_suite_runs (suite_name, completed_at DESC)"
    )
    connection.execute(
        "CREATE INDEX IF NOT EXISTS idx_ci_suite_runs_completed "
        "ON ci_suite_runs (completed_at DESC)"
    )
    connection.execute(
        """
        CREATE TABLE IF NOT EXISTS ci_test_case_runs (
            id BIGSERIAL PRIMARY KEY,
            suite_run_id BIGINT NOT NULL REFERENCES ci_suite_runs (id) ON DELETE CASCADE,
            suite_name TEXT NOT NULL,
            test_id TEXT NOT NULL,
            test_name TEXT NOT NULL,
            description TEXT NOT NULL DEFAULT '',
            file_path TEXT NOT NULL DEFAULT '',
            line_number INTEGER,
            status TEXT NOT NULL,
            duration_ms INTEGER NOT NULL DEFAULT 0,
            error_summary TEXT,
            completed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            UNIQUE (suite_run_id, test_id)
        )
        """
    )
    connection.execute(
        "CREATE INDEX IF NOT EXISTS idx_ci_test_case_runs_suite_completed "
        "ON ci_test_case_runs (suite_name, completed_at DESC)"
    )
    connection.execute(
        "CREATE INDEX IF NOT EXISTS idx_ci_test_case_runs_suite_test "
        "ON ci_test_case_runs (suite_name, test_id, completed_at DESC)"
    )
    _schema_ready = True


def _ensure_schema(connection: Any) -> None:
    if not _schema_ready:
        init_test_suites_schema(connection)


REPO_ROOT = Path(__file__).resolve().parents[2]
CATALOG_GENERATOR = REPO_ROOT / "tools" / "generate-test-catalog.mjs"
CATALOG_GENERATE_TIMEOUT_SECONDS = 120

_EMPTY_CATALOG: dict[str, Any] = {
    "repository": REPOSITORY,
    "ref": "main",
    "suite_types": [{"id": k, "label": v} for k, v in SUITE_TYPES],
    "total_suites": 0,
    "total_tests": 0,
    "suites": [],
}

# Feedback #381: the catalog is generated at build time and is not stored in git.
# Builds write CATALOG_PATH (npm run build on Vercel, the Docker web stage). When a
# checkout has no generated file yet, for example local uvicorn started without a
# build, generate it once into a temporary directory. None means "not generated".
_generated_catalog: dict[str, Any] | None = None
_generation_attempted = False


def _read_catalog(path: Path) -> dict[str, Any] | None:
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        logger.warning("Test catalog at %s is unreadable: %s", path, exc)
        return None
    return data if isinstance(data, dict) else None


def generate_static_catalog() -> dict[str, Any] | None:
    """Run tools/generate-test-catalog.mjs into a temp dir; None when unavailable."""
    node = shutil.which("node")
    if not node or not CATALOG_GENERATOR.is_file():
        return None
    try:
        with tempfile.TemporaryDirectory(prefix="test-catalog-") as tmp:
            out = Path(tmp) / "test_suites_catalog.json"
            run = subprocess.run(
                [node, str(CATALOG_GENERATOR), str(out)],
                cwd=REPO_ROOT,
                capture_output=True,
                text=True,
                timeout=CATALOG_GENERATE_TIMEOUT_SECONDS,
                check=False,
            )
            if run.returncode != 0:
                logger.warning("Test catalog generator exited with %s: %s", run.returncode, run.stderr.strip()[-500:])
                return None
            return _read_catalog(out)
    except (OSError, subprocess.SubprocessError) as exc:
        logger.warning("Could not generate the test catalog: %s", exc)
        return None


@lru_cache(maxsize=1)
def load_static_catalog() -> dict[str, Any]:
    global _generated_catalog, _generation_attempted
    if CATALOG_PATH.exists():
        data = _read_catalog(CATALOG_PATH)
        if data is not None:
            return data
    if not _generation_attempted:
        _generation_attempted = True
        _generated_catalog = generate_static_catalog()
    if _generated_catalog is not None:
        return _generated_catalog
    return dict(_EMPTY_CATALOG)


def _github_blob_url(file_path: str, line_number: int | None, ref: str = "main") -> str:
    clean = (file_path or "").lstrip("/")
    if not clean:
        return ""
    suffix = f"#L{line_number}" if line_number and line_number > 0 else ""
    return f"https://github.com/{REPOSITORY}/blob/{ref}/{clean}{suffix}"


def infer_suite_type(suite_name: str) -> SuiteType:
    """Map a GitHub Actions job name to a canonical test type."""
    catalog = load_static_catalog()
    for suite in catalog.get("suites", []):
        if suite["suite_name"] == suite_name and suite["suite_type"] in VALID_SUITE_TYPES:
            return suite["suite_type"]
    lower = suite_name.lower()
    if lower == "security" or "backend" in lower or "pytest" in lower:
        return "backend"
    if "unit" in lower or "node" in lower:
        return "unit"
    if "two-players" in lower or "multiplayer" in lower:
        return "multiplayer"
    if "performance" in lower or "perf" in lower:
        return "performance"
    if lower in {"enforce-rules", "watchdog", "plan", "preview"} or "rule" in lower:
        return "rules_infra"
    return "ui"


def _percentile(values: list[int], pct: float) -> int:
    if not values:
        return 0
    ordered = sorted(values)
    idx = max(0, min(len(ordered) - 1, math.ceil((pct / 100.0) * len(ordered)) - 1))
    return int(ordered[idx])


def _pass_rate(passed: int, failed: int) -> float | None:
    total = passed + failed
    if total <= 0:
        return None
    return round((passed / total) * 100.0, 1)


def _iso(value: datetime | None) -> str | None:
    if value is None:
        return None
    if value.tzinfo is None:
        value = value.replace(tzinfo=timezone.utc)
    return value.astimezone(timezone.utc).isoformat()


def _parse_iso(value: str | None) -> datetime | None:
    if not value:
        return None
    try:
        cleaned = value.strip()
        if cleaned.endswith("Z"):
            cleaned = cleaned[:-1] + "+00:00"
        dt = datetime.fromisoformat(cleaned)
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return dt.astimezone(timezone.utc)
    except ValueError:
        return None


def _verify_ingest_secret(
    x_ci_metrics_secret: str | None,
    authorization: str | None,
) -> None:
    configured = os.environ.get("CI_TEST_METRICS_SECRET", "").strip()
    if not configured:
        raise HTTPException(
            status_code=503,
            detail="CI test metrics ingestion is not configured on this server.",
        )
    candidate = (x_ci_metrics_secret or "").strip()
    if not candidate and authorization:
        parts = authorization.strip().split(None, 1)
        if len(parts) == 2 and parts[0].lower() == "bearer":
            candidate = parts[1].strip()
    if not candidate or not hmac.compare_digest(candidate, configured):
        raise HTTPException(status_code=401, detail="Invalid CI metrics secret.")


class TestCaseIngest(BaseModel):
    model_config = ConfigDict(extra="ignore")

    test_id: str = Field(..., min_length=1, max_length=500)
    test_name: str = Field(..., min_length=1, max_length=400)
    description: str = Field(default="", max_length=600)
    file_path: str = Field(default="", max_length=300)
    line_number: int | None = Field(default=None, ge=1, le=200000)
    status: TestCaseStatus
    duration_ms: int = Field(default=0, ge=0, le=3_600_000)
    error_summary: str | None = Field(default=None, max_length=1000)


class SuiteRunIngest(BaseModel):
    model_config = ConfigDict(extra="ignore")

    suite_name: str = Field(..., min_length=1, max_length=160)
    suite_type: SuiteType | None = None
    workflow_name: str = Field(default="", max_length=160)
    github_run_id: int = Field(..., ge=1)
    github_job_id: int = Field(default=0, ge=0)
    run_url: str = Field(default="", max_length=500)
    branch: str = Field(default="", max_length=200)
    pr_number: int | None = Field(default=None, ge=1)
    commit_sha: str = Field(default="", max_length=64)
    status: SuiteStatus
    queue_ms: int = Field(default=0, ge=0, le=86_400_000)
    duration_ms: int = Field(default=0, ge=0, le=86_400_000)
    tests_total: int = Field(default=0, ge=0, le=50_000)
    tests_passed: int = Field(default=0, ge=0, le=50_000)
    tests_failed: int = Field(default=0, ge=0, le=50_000)
    tests_skipped: int = Field(default=0, ge=0, le=50_000)
    started_at: str | None = None
    completed_at: str | None = None
    tests: list[TestCaseIngest] = Field(default_factory=list, max_length=5000)


def _lock_suite_run_identity(connection: Any, github_run_id: int, suite_name: str) -> None:
    """Serialize writers for one (github_run_id, suite_name) so telemetry and sync cannot race."""
    connection.execute(
        "SELECT pg_advisory_xact_lock(%s, hashtext(%s))",
        (SCHEMA_ADVISORY_LOCK_KEY, f"{github_run_id}:{suite_name}"),
    )


def _absorb_placeholder_row(connection: Any, placeholder_id: int, survivor_id: int) -> None:
    """Fold a reporter row (github_job_id = 0) into the synced row with the real job id.

    Per-test results recorded by the reporter move to the survivor, test counts are
    kept when the survivor has none, and the survivor keeps its GitHub wall-clock
    duration and queue wait when it has them.
    """
    if placeholder_id == survivor_id:
        return
    connection.execute(
        """
        INSERT INTO ci_test_case_runs (
            suite_run_id, suite_name, test_id, test_name, description,
            file_path, line_number, status, duration_ms, error_summary, completed_at
        )
        SELECT %s, suite_name, test_id, test_name, description,
               file_path, line_number, status, duration_ms, error_summary, completed_at
        FROM ci_test_case_runs
        WHERE suite_run_id = %s
        ON CONFLICT (suite_run_id, test_id) DO NOTHING
        """,
        (survivor_id, placeholder_id),
    )
    connection.execute(
        """
        UPDATE ci_suite_runs AS survivor
        SET tests_total = CASE WHEN survivor.tests_total = 0 THEN placeholder.tests_total ELSE survivor.tests_total END,
            tests_passed = CASE WHEN survivor.tests_total = 0 THEN placeholder.tests_passed ELSE survivor.tests_passed END,
            tests_failed = CASE WHEN survivor.tests_total = 0 THEN placeholder.tests_failed ELSE survivor.tests_failed END,
            tests_skipped = CASE WHEN survivor.tests_total = 0 THEN placeholder.tests_skipped ELSE survivor.tests_skipped END,
            duration_ms = CASE WHEN survivor.duration_ms > 0 THEN survivor.duration_ms ELSE placeholder.duration_ms END,
            queue_ms = CASE WHEN survivor.queue_ms > 0 THEN survivor.queue_ms ELSE placeholder.queue_ms END,
            branch = CASE WHEN survivor.branch <> '' THEN survivor.branch ELSE placeholder.branch END,
            pr_number = COALESCE(survivor.pr_number, placeholder.pr_number),
            commit_sha = CASE WHEN survivor.commit_sha <> '' THEN survivor.commit_sha ELSE placeholder.commit_sha END
        FROM ci_suite_runs AS placeholder
        WHERE survivor.id = %s AND placeholder.id = %s
        """,
        (survivor_id, placeholder_id),
    )
    connection.execute("DELETE FROM ci_suite_runs WHERE id = %s", (placeholder_id,))


def reconcile_placeholder_suite_runs(connection: Any) -> int:
    """Merge any stored reporter rows (github_job_id = 0) that duplicate a synced row.

    Rows written before this reconciliation existed can hold both a job id 0 row
    and a real-job-id row for the same GitHub run and suite. Fold each such
    placeholder into the newest real-job-id row so reads never double-count.
    """
    _ensure_schema(connection)
    pairs = connection.execute(
        """
        SELECT p.id AS placeholder_id, r.id AS real_id
        FROM ci_suite_runs p
        JOIN LATERAL (
            SELECT id
            FROM ci_suite_runs r
            WHERE r.github_run_id = p.github_run_id
              AND r.suite_name = p.suite_name
              AND r.github_job_id <> 0
            ORDER BY r.completed_at DESC, r.id DESC
            LIMIT 1
        ) r ON TRUE
        WHERE p.github_job_id = 0
        """
    ).fetchall()
    for pair in pairs:
        _absorb_placeholder_row(connection, int(pair["placeholder_id"]), int(pair["real_id"]))
    return len(pairs)


def _resolve_suite_run_target(connection: Any, payload: SuiteRunIngest) -> int | None:
    """Return the id of the existing row this payload must update, or None to insert.

    The CI reporter cannot know the numeric Actions job id (GitHub does not set
    GITHUB_JOB_ID), so it stores github_job_id = 0, while Sync GitHub stores the
    real job id. Both describe the same run of the same suite, so:
    - a reporter payload (job id 0) updates an existing real-job-id row for the
      same (github_run_id, suite_name) when one exists;
    - a sync payload (real job id) adopts an existing job id 0 row for the same
      (github_run_id, suite_name) when no real-job-id row exists yet, giving it
      the real job id;
    - a sync payload whose exact real job id already exists merges any leftover
      job id 0 row into it.
    A rerun attempt (a new real job id while an older real job id exists) stays a
    separate row.
    """
    rows = connection.execute(
        """
        SELECT id, github_job_id
        FROM ci_suite_runs
        WHERE github_run_id = %s AND suite_name = %s
        ORDER BY completed_at DESC, id DESC
        FOR UPDATE
        """,
        (payload.github_run_id, payload.suite_name),
    ).fetchall()
    placeholder = next((int(r["id"]) for r in rows if int(r["github_job_id"]) == 0), None)
    reals = [int(r["id"]) for r in rows if int(r["github_job_id"]) != 0]

    if payload.github_job_id == 0:
        if reals:
            target = reals[0]
            if placeholder is not None:
                _absorb_placeholder_row(connection, placeholder, target)
            return target
        return placeholder

    exact = next(
        (int(r["id"]) for r in rows if int(r["github_job_id"]) == payload.github_job_id),
        None,
    )
    if exact is not None:
        if placeholder is not None:
            _absorb_placeholder_row(connection, placeholder, exact)
        return exact
    if placeholder is not None and not reals:
        connection.execute(
            "UPDATE ci_suite_runs SET github_job_id = %s WHERE id = %s",
            (payload.github_job_id, placeholder),
        )
        return placeholder
    return None



def _upsert_suite_run(connection: Any, payload: SuiteRunIngest) -> tuple[int, int]:
    _ensure_schema(connection)
    _lock_suite_run_identity(connection, payload.github_run_id, payload.suite_name)
    target_id = _resolve_suite_run_target(connection, payload)
    if target_id is not None:
        return _update_suite_run(connection, target_id, payload)
    suite_type = payload.suite_type or infer_suite_type(payload.suite_name)
    started_at = _parse_iso(payload.started_at)
    completed_at = _parse_iso(payload.completed_at) or datetime.now(timezone.utc)

    tests_total = payload.tests_total or len(payload.tests)
    tests_passed = payload.tests_passed
    tests_failed = payload.tests_failed
    tests_skipped = payload.tests_skipped
    if payload.tests and (tests_passed + tests_failed + tests_skipped) == 0:
        tests_passed = sum(1 for t in payload.tests if t.status == "passed")
        tests_failed = sum(1 for t in payload.tests if t.status == "failed")
        tests_skipped = sum(1 for t in payload.tests if t.status == "skipped")

    row = connection.execute(
        """
        INSERT INTO ci_suite_runs (
            suite_name, suite_type, workflow_name, github_run_id, github_job_id,
            run_url, branch, pr_number, commit_sha, status,
            queue_ms, duration_ms, tests_total, tests_passed, tests_failed, tests_skipped,
            started_at, completed_at
        )
        VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
        ON CONFLICT (github_run_id, suite_name, github_job_id) DO UPDATE SET
            suite_type = EXCLUDED.suite_type,
            workflow_name = CASE WHEN EXCLUDED.workflow_name <> '' THEN EXCLUDED.workflow_name ELSE ci_suite_runs.workflow_name END,
            run_url = CASE WHEN EXCLUDED.run_url <> '' THEN EXCLUDED.run_url ELSE ci_suite_runs.run_url END,
            branch = CASE WHEN EXCLUDED.branch <> '' THEN EXCLUDED.branch ELSE ci_suite_runs.branch END,
            pr_number = COALESCE(EXCLUDED.pr_number, ci_suite_runs.pr_number),
            commit_sha = CASE WHEN EXCLUDED.commit_sha <> '' THEN EXCLUDED.commit_sha ELSE ci_suite_runs.commit_sha END,
            status = EXCLUDED.status,
            queue_ms = CASE WHEN EXCLUDED.queue_ms > 0 THEN EXCLUDED.queue_ms ELSE ci_suite_runs.queue_ms END,
            duration_ms = CASE WHEN EXCLUDED.duration_ms > 0 THEN EXCLUDED.duration_ms ELSE ci_suite_runs.duration_ms END,
            tests_total = CASE WHEN EXCLUDED.tests_total > 0 THEN EXCLUDED.tests_total ELSE ci_suite_runs.tests_total END,
            tests_passed = CASE WHEN EXCLUDED.tests_total > 0 THEN EXCLUDED.tests_passed ELSE ci_suite_runs.tests_passed END,
            tests_failed = CASE WHEN EXCLUDED.tests_total > 0 THEN EXCLUDED.tests_failed ELSE ci_suite_runs.tests_failed END,
            tests_skipped = CASE WHEN EXCLUDED.tests_total > 0 THEN EXCLUDED.tests_skipped ELSE ci_suite_runs.tests_skipped END,
            started_at = COALESCE(EXCLUDED.started_at, ci_suite_runs.started_at),
            completed_at = EXCLUDED.completed_at
        RETURNING id
        """,
        (
            payload.suite_name,
            suite_type,
            payload.workflow_name,
            payload.github_run_id,
            payload.github_job_id,
            payload.run_url,
            payload.branch,
            payload.pr_number,
            payload.commit_sha,
            payload.status,
            payload.queue_ms,
            payload.duration_ms,
            tests_total,
            tests_passed,
            tests_failed,
            tests_skipped,
            started_at,
            completed_at,
        ),
    ).fetchone()
    suite_run_id = int(row["id"])

    ingested = _replace_test_cases(connection, suite_run_id, payload, completed_at)
    return suite_run_id, ingested


def _update_suite_run(connection: Any, suite_run_id: int, payload: SuiteRunIngest) -> tuple[int, int]:
    """Update an existing suite-run row chosen by identity reconciliation."""
    suite_type = payload.suite_type or infer_suite_type(payload.suite_name)
    started_at = _parse_iso(payload.started_at)
    completed_at = _parse_iso(payload.completed_at) or datetime.now(timezone.utc)

    tests_total = payload.tests_total or len(payload.tests)
    tests_passed = payload.tests_passed
    tests_failed = payload.tests_failed
    tests_skipped = payload.tests_skipped
    if payload.tests and (tests_passed + tests_failed + tests_skipped) == 0:
        tests_passed = sum(1 for t in payload.tests if t.status == "passed")
        tests_failed = sum(1 for t in payload.tests if t.status == "failed")
        tests_skipped = sum(1 for t in payload.tests if t.status == "skipped")

    existing = connection.execute(
        "SELECT github_job_id FROM ci_suite_runs WHERE id = %s",
        (suite_run_id,),
    ).fetchone()
    existing_job_id = int(existing["github_job_id"]) if existing else 0
    # A reporter payload (job id 0) landing on a synced row must not replace the
    # GitHub wall-clock duration / queue wait with the sum of test durations.
    reporter_on_synced = payload.github_job_id == 0 and existing_job_id != 0
    if reporter_on_synced:
        timing_sql = (
            "queue_ms = CASE WHEN queue_ms > 0 THEN queue_ms ELSE %s END, "
            "duration_ms = CASE WHEN duration_ms > 0 THEN duration_ms ELSE %s END, "
        )
    else:
        timing_sql = (
            "queue_ms = CASE WHEN %s > 0 THEN %s ELSE queue_ms END, "
            "duration_ms = CASE WHEN %s > 0 THEN %s ELSE duration_ms END, "
        )
    timing_params = (
        (payload.queue_ms, payload.duration_ms)
        if reporter_on_synced
        else (payload.queue_ms, payload.queue_ms, payload.duration_ms, payload.duration_ms)
    )

    connection.execute(
        """
        UPDATE ci_suite_runs SET
            suite_type = %s,
            workflow_name = CASE WHEN %s <> '' THEN %s ELSE workflow_name END,
            run_url = CASE WHEN %s <> '' THEN %s ELSE run_url END,
            branch = CASE WHEN %s <> '' THEN %s ELSE branch END,
            pr_number = COALESCE(%s, pr_number),
            commit_sha = CASE WHEN %s <> '' THEN %s ELSE commit_sha END,
            status = %s,
            """
        + timing_sql
        + """
            tests_total = CASE WHEN %s > 0 THEN %s ELSE tests_total END,
            tests_passed = CASE WHEN %s > 0 THEN %s ELSE tests_passed END,
            tests_failed = CASE WHEN %s > 0 THEN %s ELSE tests_failed END,
            tests_skipped = CASE WHEN %s > 0 THEN %s ELSE tests_skipped END,
            started_at = COALESCE(%s, started_at),
            completed_at = %s
        WHERE id = %s
        """,
        (
            suite_type,
            payload.workflow_name, payload.workflow_name,
            payload.run_url, payload.run_url,
            payload.branch, payload.branch,
            payload.pr_number,
            payload.commit_sha, payload.commit_sha,
            payload.status,
            *timing_params,
            tests_total, tests_total,
            tests_total, tests_passed,
            tests_total, tests_failed,
            tests_total, tests_skipped,
            started_at,
            completed_at,
            suite_run_id,
        ),
    )
    ingested = _replace_test_cases(connection, suite_run_id, payload, completed_at)
    return suite_run_id, ingested


def _replace_test_cases(
    connection: Any,
    suite_run_id: int,
    payload: SuiteRunIngest,
    completed_at: datetime,
) -> int:
    if not payload.tests:
        return 0
    connection.execute(
        "DELETE FROM ci_test_case_runs WHERE suite_run_id = %s",
        (suite_run_id,),
    )
    with connection.cursor() as cur:
        cur.executemany(
            """
            INSERT INTO ci_test_case_runs (
                suite_run_id, suite_name, test_id, test_name, description,
                file_path, line_number, status, duration_ms, error_summary, completed_at
            )
            VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
            ON CONFLICT (suite_run_id, test_id) DO UPDATE SET
                test_name = EXCLUDED.test_name,
                description = EXCLUDED.description,
                file_path = EXCLUDED.file_path,
                line_number = EXCLUDED.line_number,
                status = EXCLUDED.status,
                duration_ms = EXCLUDED.duration_ms,
                error_summary = EXCLUDED.error_summary,
                completed_at = EXCLUDED.completed_at
            """,
            [
                (
                    suite_run_id,
                    payload.suite_name,
                    tc.test_id,
                    tc.test_name,
                    tc.description,
                    tc.file_path,
                    tc.line_number,
                    tc.status,
                    tc.duration_ms,
                    tc.error_summary,
                    completed_at,
                )
                for tc in payload.tests
            ],
        )
    return len(payload.tests)



@router.post("/ingest")
def ingest_suite_run(
    payload: SuiteRunIngest,
    x_ci_metrics_secret: str | None = Header(default=None, alias="X-CI-Metrics-Secret"),
    authorization: str | None = Header(default=None),
) -> dict[str, Any]:
    _verify_ingest_secret(x_ci_metrics_secret, authorization)
    with get_connection() as connection:
        suite_run_id, ingested = _upsert_suite_run(connection, payload)
    return {
        "ok": True,
        "suite_run_id": suite_run_id,
        "suite_name": payload.suite_name,
        "tests_ingested": ingested,
    }


def _aggregate_suite(
    suite_name: str,
    suite_type: str,
    catalog_entry: dict[str, Any] | None,
    runs: list[dict[str, Any]],
) -> dict[str, Any]:
    durations = [int(r["duration_ms"]) for r in runs if int(r["duration_ms"] or 0) > 0]
    queues = [int(r["queue_ms"]) for r in runs if int(r["queue_ms"] or 0) >= 0]
    pass_count = sum(1 for r in runs if r["status"] == "passed")
    fail_count = sum(1 for r in runs if r["status"] == "failed")
    skip_count = sum(1 for r in runs if r["status"] == "skipped")
    latest = runs[0] if runs else None
    last_failure = next((r for r in runs if r["status"] == "failed"), None)

    catalog_test_count = int(catalog_entry["test_count"]) if catalog_entry else 0
    observed_max_tests = max((int(r["tests_total"] or 0) for r in runs), default=0)

    return {
        "suite_name": suite_name,
        "suite_type": suite_type,
        "type_label": SUITE_TYPE_LABELS.get(suite_type, suite_type),
        "workflow_name": (
            (catalog_entry or {}).get("workflow_name")
            or (latest["workflow_name"] if latest else "")
        ),
        "description": (catalog_entry or {}).get("description", ""),
        "test_count": max(catalog_test_count, observed_max_tests),
        "run_count": len(runs),
        "pass_count": pass_count,
        "fail_count": fail_count,
        "skip_count": skip_count,
        "pass_rate": _pass_rate(pass_count, fail_count),
        "avg_duration_ms": round(sum(durations) / len(durations)) if durations else 0,
        "p95_duration_ms": _percentile(durations, 95) if durations else 0,
        "avg_queue_ms": round(sum(queues) / len(queues)) if queues else 0,
        "last_status": latest["status"] if latest else None,
        "last_run_at": _iso(latest["completed_at"]) if latest else None,
        "last_run_url": (latest["run_url"] or "") if latest else "",
        "last_failure_at": _iso(last_failure["completed_at"]) if last_failure else None,
        "last_failure_url": (last_failure["run_url"] or "") if last_failure else "",
    }


@router.get("")
def list_test_suites(
    suite_type: str = Query(default="all", alias="type"),
    window_days: int = Query(default=14, ge=1, le=90),
    authorization: str | None = Header(default=None),
) -> dict[str, Any]:
    require_developer(authorization)
    if suite_type != "all" and suite_type not in VALID_SUITE_TYPES:
        raise HTTPException(status_code=400, detail=f"Unknown test suite type: {suite_type}")

    catalog = load_static_catalog()
    catalog_by_name = {s["suite_name"]: s for s in catalog.get("suites", [])}
    since = datetime.now(timezone.utc) - timedelta(days=window_days)

    with get_connection() as connection:
        _ensure_schema(connection)
        reconcile_placeholder_suite_runs(connection)
        run_rows = connection.execute(
            """
            SELECT id, suite_name, suite_type, workflow_name, github_run_id, github_job_id,
                   run_url, branch, pr_number, commit_sha, status,
                   queue_ms, duration_ms, tests_total, tests_passed, tests_failed, tests_skipped,
                   started_at, completed_at
            FROM ci_suite_runs
            WHERE completed_at >= %s
            ORDER BY completed_at DESC
            """,
            (since,),
        ).fetchall()

        flaky_row = connection.execute(
            """
            SELECT suite_name, test_name,
                   COUNT(*) FILTER (WHERE status = 'passed') AS pass_count,
                   COUNT(*) FILTER (WHERE status = 'failed') AS fail_count
            FROM ci_test_case_runs
            WHERE completed_at >= %s AND status IN ('passed', 'failed')
            GROUP BY suite_name, test_name
            HAVING COUNT(*) FILTER (WHERE status = 'failed') > 0
            ORDER BY (COUNT(*) FILTER (WHERE status = 'passed')::float /
                      GREATEST(1, COUNT(*))) ASC,
                     COUNT(*) FILTER (WHERE status = 'failed') DESC
            LIMIT 1
            """,
            (since,),
        ).fetchone()

    runs_by_suite: dict[str, list[dict[str, Any]]] = {}
    for row in run_rows:
        runs_by_suite.setdefault(row["suite_name"], []).append(row)

    all_suite_names: list[str] = [s["suite_name"] for s in catalog.get("suites", [])]
    for observed_name in sorted(runs_by_suite.keys()):
        if observed_name not in catalog_by_name:
            all_suite_names.append(observed_name)

    all_suites: list[dict[str, Any]] = []
    for name in all_suite_names:
        cat_entry = catalog_by_name.get(name)
        runs = runs_by_suite.get(name, [])
        st = (
            cat_entry["suite_type"]
            if cat_entry
            else (runs[0]["suite_type"] if runs and runs[0]["suite_type"] in VALID_SUITE_TYPES else infer_suite_type(name))
        )
        all_suites.append(_aggregate_suite(name, st, cat_entry, runs))

    categories: list[dict[str, Any]] = []
    for type_id, label in SUITE_TYPES:
        members = [s for s in all_suites if s["suite_type"] == type_id]
        cat_runs = sum(s["run_count"] for s in members)
        cat_pass = sum(s["pass_count"] for s in members)
        cat_fail = sum(s["fail_count"] for s in members)
        timed = [s["avg_duration_ms"] for s in members if s["avg_duration_ms"] > 0]
        categories.append(
            {
                "type": type_id,
                "label": label,
                "suite_count": len(members),
                "test_count": sum(s["test_count"] for s in members),
                "run_count": cat_runs,
                "pass_count": cat_pass,
                "fail_count": cat_fail,
                "pass_rate": _pass_rate(cat_pass, cat_fail),
                "avg_duration_ms": round(sum(timed) / len(timed)) if timed else 0,
            }
        )

    filtered = all_suites if suite_type == "all" else [s for s in all_suites if s["suite_type"] == suite_type]

    total_pass = sum(s["pass_count"] for s in filtered)
    total_fail = sum(s["fail_count"] for s in filtered)
    total_runs = sum(s["run_count"] for s in filtered)
    timed_suites = [s for s in filtered if s["avg_duration_ms"] > 0]
    queued_suites = [s for s in filtered if s["run_count"] > 0]
    slowest = max(timed_suites, key=lambda s: s["avg_duration_ms"]) if timed_suites else None

    flakiest_test = None
    if flaky_row:
        f_pass = int(flaky_row["pass_count"] or 0)
        f_fail = int(flaky_row["fail_count"] or 0)
        flakiest_test = {
            "suite_name": flaky_row["suite_name"],
            "test_name": flaky_row["test_name"],
            "pass_rate": _pass_rate(f_pass, f_fail),
            "fail_count": f_fail,
        }

    summary = {
        "total_suites": len(filtered),
        "total_tests": sum(s["test_count"] for s in filtered),
        "total_runs": total_runs,
        "overall_pass_rate": _pass_rate(total_pass, total_fail),
        "avg_total_duration_ms": (
            round(sum(s["avg_duration_ms"] for s in timed_suites) / len(timed_suites))
            if timed_suites
            else 0
        ),
        "avg_queue_ms": (
            round(sum(s["avg_queue_ms"] for s in queued_suites) / len(queued_suites))
            if queued_suites
            else 0
        ),
        "slowest_suite": (
            {"suite_name": slowest["suite_name"], "avg_duration_ms": slowest["avg_duration_ms"]}
            if slowest
            else None
        ),
        "flakiest_test": flakiest_test,
        "window_days": window_days,
    }

    return {
        "summary": summary,
        "categories": categories,
        "suites": filtered,
        "repository": REPOSITORY,
    }


@router.get("/{suite_name:path}")
def get_test_suite_detail(
    suite_name: str,
    window_days: int = Query(default=14, ge=1, le=90),
    authorization: str | None = Header(default=None),
) -> dict[str, Any]:
    require_developer(authorization)
    catalog = load_static_catalog()
    catalog_entry = next((s for s in catalog.get("suites", []) if s["suite_name"] == suite_name), None)
    since = datetime.now(timezone.utc) - timedelta(days=window_days)

    with get_connection() as connection:
        _ensure_schema(connection)
        reconcile_placeholder_suite_runs(connection)
        run_rows = connection.execute(
            """
            SELECT id, suite_name, suite_type, workflow_name, github_run_id, github_job_id,
                   run_url, branch, pr_number, commit_sha, status,
                   queue_ms, duration_ms, tests_total, tests_passed, tests_failed, tests_skipped,
                   started_at, completed_at
            FROM ci_suite_runs
            WHERE suite_name = %s AND completed_at >= %s
            ORDER BY completed_at DESC
            """,
            (suite_name, since),
        ).fetchall()

        if not catalog_entry and not run_rows:
            raise HTTPException(status_code=404, detail=f"Test suite not found: {suite_name}")

        case_rows = connection.execute(
            """
            SELECT tc.test_id, tc.test_name, tc.description, tc.file_path, tc.line_number,
                   tc.status, tc.duration_ms, tc.error_summary, tc.completed_at,
                   sr.run_url
            FROM ci_test_case_runs tc
            JOIN ci_suite_runs sr ON sr.id = tc.suite_run_id
            WHERE tc.suite_name = %s AND tc.completed_at >= %s
            ORDER BY tc.completed_at DESC
            """,
            (suite_name, since),
        ).fetchall()

    suite_type = (
        catalog_entry["suite_type"]
        if catalog_entry
        else (run_rows[0]["suite_type"] if run_rows and run_rows[0]["suite_type"] in VALID_SUITE_TYPES else infer_suite_type(suite_name))
    )
    suite_summary = _aggregate_suite(suite_name, suite_type, catalog_entry, run_rows)

    recent_runs = [
        {
            "id": int(r["id"]),
            "github_run_id": int(r["github_run_id"]),
            "status": r["status"],
            "duration_ms": int(r["duration_ms"] or 0),
            "queue_ms": int(r["queue_ms"] or 0),
            "tests_total": int(r["tests_total"] or 0),
            "tests_passed": int(r["tests_passed"] or 0),
            "tests_failed": int(r["tests_failed"] or 0),
            "branch": r["branch"] or "",
            "pr_number": r["pr_number"],
            "commit_sha": (r["commit_sha"] or "")[:7],
            "run_url": r["run_url"] or "",
            "completed_at": _iso(r["completed_at"]),
        }
        for r in run_rows[:25]
    ]

    observed_by_id: dict[str, list[dict[str, Any]]] = {}
    for row in case_rows:
        observed_by_id.setdefault(row["test_id"], []).append(row)

    catalog_tests = (catalog_entry or {}).get("tests", [])
    catalog_ids = {t["test_id"] for t in catalog_tests}

    merged_tests: list[dict[str, Any]] = []
    for cat_test in catalog_tests:
        tid = cat_test["test_id"]
        obs = observed_by_id.get(tid, [])
        merged_tests.append(_build_test_entry(cat_test, obs))

    for tid, obs in observed_by_id.items():
        if tid in catalog_ids:
            continue
        latest = obs[0]
        synthetic_cat = {
            "test_id": tid,
            "test_name": latest["test_name"],
            "description": latest["description"] or latest["test_name"],
            "file_path": latest["file_path"] or "",
            "line_number": latest["line_number"],
            "github_url": _github_blob_url(latest["file_path"] or "", latest["line_number"]),
        }
        merged_tests.append(_build_test_entry(synthetic_cat, obs))

    return {
        "suite": suite_summary,
        "recent_runs": recent_runs,
        "tests": merged_tests,
        "window_days": window_days,
        "repository": REPOSITORY,
    }


def _build_test_entry(cat_test: dict[str, Any], obs: list[dict[str, Any]]) -> dict[str, Any]:
    pass_count = sum(1 for r in obs if r["status"] == "passed")
    fail_count = sum(1 for r in obs if r["status"] == "failed")
    skip_count = sum(1 for r in obs if r["status"] == "skipped")
    durations = [int(r["duration_ms"] or 0) for r in obs if int(r["duration_ms"] or 0) > 0]
    latest = obs[0] if obs else None
    last_failure = next((r for r in obs if r["status"] == "failed"), None)

    return {
        "test_id": cat_test["test_id"],
        "test_name": cat_test["test_name"],
        "description": cat_test.get("description") or cat_test["test_name"],
        "file_path": cat_test.get("file_path") or "",
        "line_number": cat_test.get("line_number"),
        "github_url": cat_test.get("github_url") or _github_blob_url(
            cat_test.get("file_path") or "", cat_test.get("line_number")
        ),
        "run_count": len(obs),
        "pass_count": pass_count,
        "fail_count": fail_count,
        "skip_count": skip_count,
        "pass_rate": _pass_rate(pass_count, fail_count),
        "avg_duration_ms": round(sum(durations) / len(durations)) if durations else 0,
        "p95_duration_ms": _percentile(durations, 95) if durations else 0,
        "last_status": latest["status"] if latest else None,
        "last_run_at": _iso(latest["completed_at"]) if latest else None,
        "last_failure_at": _iso(last_failure["completed_at"]) if last_failure else None,
        "last_failure_url": (last_failure["run_url"] or "") if last_failure else "",
        "last_error_summary": last_failure["error_summary"] if last_failure else None,
    }


def _map_github_conclusion(conclusion: str | None) -> SuiteStatus:
    c = (conclusion or "").lower()
    if c == "success":
        return "passed"
    if c in {"failure", "timed_out", "action_required", "startup_failure"}:
        return "failed"
    if c == "cancelled":
        return "cancelled"
    return "skipped"


def _fetch_github_actions_runs_and_jobs(max_runs: int = 12) -> tuple[int, list[SuiteRunIngest]]:
    """Fetch recent completed GitHub Actions runs and jobs for this fixed repository."""
    headers = {
        "Accept": "application/vnd.github+json",
        "User-Agent": "Game-Arena-Test-Suites",
    }
    token = os.environ.get("GITHUB_TOKEN", "").strip()
    if token:
        headers["Authorization"] = f"Bearer {token}"

    runs_url = f"https://api.github.com/repos/{REPOSITORY}/actions/runs"
    ingests: list[SuiteRunIngest] = []
    with httpx.Client(timeout=12.0, headers=headers) as client:
        resp = client.get(runs_url, params={"per_page": max_runs, "status": "completed"})
        if resp.status_code != 200:
            raise HTTPException(
                status_code=502,
                detail=f"GitHub Actions API returned HTTP {resp.status_code}.",
            )
        runs = resp.json().get("workflow_runs", [])[:max_runs]

        for run in runs:
            run_id = int(run["id"])
            workflow_name = str(run.get("name") or "")
            branch = str(run.get("head_branch") or "")
            sha = str(run.get("head_sha") or "")
            prs = run.get("pull_requests") or []
            pr_number = int(prs[0]["number"]) if prs and prs[0].get("number") else None

            jobs_url = f"https://api.github.com/repos/{REPOSITORY}/actions/runs/{run_id}/jobs"
            jresp = client.get(jobs_url, params={"per_page": 100})
            if jresp.status_code != 200:
                continue
            for job in jresp.json().get("jobs", []):
                job_name = str(job.get("name") or "").strip()
                if not job_name:
                    continue
                created_at = _parse_iso(job.get("created_at"))
                started_at = _parse_iso(job.get("started_at"))
                completed_at = _parse_iso(job.get("completed_at"))
                queue_ms = (
                    max(0, int((started_at - created_at).total_seconds() * 1000))
                    if created_at and started_at
                    else 0
                )
                duration_ms = (
                    max(0, int((completed_at - started_at).total_seconds() * 1000))
                    if started_at and completed_at
                    else 0
                )
                ingests.append(
                    SuiteRunIngest(
                        suite_name=job_name,
                        suite_type=infer_suite_type(job_name),
                        workflow_name=workflow_name,
                        github_run_id=run_id,
                        github_job_id=int(job.get("id") or 0),
                        run_url=str(job.get("html_url") or run.get("html_url") or ""),
                        branch=branch,
                        pr_number=pr_number,
                        commit_sha=sha,
                        status=_map_github_conclusion(job.get("conclusion")),
                        queue_ms=queue_ms,
                        duration_ms=duration_ms,
                        started_at=_iso(started_at),
                        completed_at=_iso(completed_at),
                    )
                )
    return len(runs), ingests


@router.post("/sync-github")
def sync_github_runs(
    authorization: str | None = Header(default=None),
) -> dict[str, Any]:
    require_developer(authorization)
    runs_checked, ingests = _fetch_github_actions_runs_and_jobs()
    with get_connection() as connection:
        for item in ingests:
            _upsert_suite_run(connection, item)
    return {
        "ok": True,
        "runs_checked": runs_checked,
        "jobs_synced": len(ingests),
        "message": f"Synced {len(ingests)} job timings from {runs_checked} recent GitHub Actions runs.",
    }
