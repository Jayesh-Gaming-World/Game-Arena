"""Tests for Developer > Test Suites API, schema, telemetry ingest, and catalog merge."""
from datetime import datetime, timedelta, timezone

import pytest

from app import dev_test_suites as suites
from app.db import get_connection
from test_dev_mode import client, dev, _bearer, _sign_in  # noqa: F401 - shared real login fixtures

BASE = "/api/dev/test-suites"
INGEST_SECRET = "test-ci-metrics-secret-value"


@pytest.fixture
def suites_db(client, monkeypatch):
    """Ensure clean test suite telemetry tables for each test."""
    with get_connection() as conn:
        suites.init_test_suites_schema(conn)
        conn.execute("TRUNCATE ci_test_case_runs, ci_suite_runs RESTART IDENTITY CASCADE")
    monkeypatch.setenv("CI_TEST_METRICS_SECRET", INGEST_SECRET)
    yield
    with get_connection() as conn:
        conn.execute("TRUNCATE ci_test_case_runs, ci_suite_runs RESTART IDENTITY CASCADE")


def test_dev_auth_enforced_on_all_read_and_sync_routes(client, dev, monkeypatch, suites_db):
    """Only allowlisted developers may read test suites, drill into a suite, or trigger GitHub sync."""
    assert client.get(BASE).status_code == 401
    assert client.get(f"{BASE}/security").status_code == 401
    assert client.post(f"{BASE}/sync-github").status_code == 401

    player = _bearer(_sign_in(client, monkeypatch, email="player@example.com"))
    assert client.get(BASE, headers=player).status_code == 403
    assert client.get(f"{BASE}/security", headers=player).status_code == 403
    assert client.post(f"{BASE}/sync-github", headers=player).status_code == 403

    monkeypatch.setenv("DEV_MODE_EMAILS", "someone-else@example.test")
    assert client.get(BASE, headers=dev).status_code == 403


def test_ingest_auth_requires_configured_secret(client, monkeypatch, suites_db):
    """Ingest returns 503 when unconfigured, 401 on bad secret, and 200 on valid header or Bearer token."""
    payload = {
        "suite_name": "security",
        "suite_type": "backend",
        "github_run_id": 1001,
        "github_job_id": 5001,
        "status": "passed",
        "duration_ms": 12000,
    }

    monkeypatch.delenv("CI_TEST_METRICS_SECRET", raising=False)
    assert client.post(f"{BASE}/ingest", json=payload).status_code == 503

    monkeypatch.setenv("CI_TEST_METRICS_SECRET", INGEST_SECRET)
    assert client.post(f"{BASE}/ingest", json=payload).status_code == 401
    assert client.post(f"{BASE}/ingest", json=payload, headers={"X-CI-Metrics-Secret": "wrong"}).status_code == 401

    ok_header = client.post(f"{BASE}/ingest", json=payload, headers={"X-CI-Metrics-Secret": INGEST_SECRET})
    assert ok_header.status_code == 200, ok_header.text
    assert ok_header.json()["ok"] is True

    ok_bearer = client.post(
        f"{BASE}/ingest",
        json={**payload, "github_run_id": 1002},
        headers={"Authorization": f"Bearer {INGEST_SECRET}"},
    )
    assert ok_bearer.status_code == 200, ok_bearer.text


def test_ingest_idempotent_upsert_and_aggregation(client, dev, suites_db):
    """Repeated ingests for the same run+job upsert cleanly and overview/detail compute pass rates and timings."""
    now = datetime.now(timezone.utc)
    run1 = {
        "suite_name": "security",
        "suite_type": "backend",
        "workflow_name": "Lobby startup",
        "github_run_id": 2001,
        "github_job_id": 6001,
        "run_url": "https://github.com/Jayesh-Gaming-World/Game-Arena/actions/runs/2001",
        "branch": "main",
        "commit_sha": "abc1234",
        "status": "passed",
        "queue_ms": 3000,
        "duration_ms": 40000,
        "completed_at": (now - timedelta(hours=2)).isoformat(),
        "tests": [
            {
                "test_id": "backend/tests/test_dev_mode.py::test_fast",
                "test_name": "test_fast",
                "description": "Fast auth check.",
                "file_path": "backend/tests/test_dev_mode.py",
                "line_number": 10,
                "status": "passed",
                "duration_ms": 120,
            },
            {
                "test_id": "backend/tests/test_dev_mode.py::test_flaky",
                "test_name": "test_flaky",
                "description": "Flaky check.",
                "file_path": "backend/tests/test_dev_mode.py",
                "line_number": 25,
                "status": "passed",
                "duration_ms": 800,
            },
        ],
    }
    run2 = {
        **run1,
        "github_run_id": 2002,
        "github_job_id": 6002,
        "run_url": "https://github.com/Jayesh-Gaming-World/Game-Arena/actions/runs/2002",
        "status": "failed",
        "queue_ms": 5000,
        "duration_ms": 60000,
        "completed_at": (now - timedelta(hours=1)).isoformat(),
        "tests": [
            {
                "test_id": "backend/tests/test_dev_mode.py::test_fast",
                "test_name": "test_fast",
                "description": "Fast auth check.",
                "file_path": "backend/tests/test_dev_mode.py",
                "line_number": 10,
                "status": "passed",
                "duration_ms": 140,
            },
            {
                "test_id": "backend/tests/test_dev_mode.py::test_flaky",
                "test_name": "test_flaky",
                "description": "Flaky check.",
                "file_path": "backend/tests/test_dev_mode.py",
                "line_number": 25,
                "status": "failed",
                "duration_ms": 1200,
                "error_summary": "AssertionError: expected 200 got 500",
            },
        ],
    }

    headers = {"X-CI-Metrics-Secret": INGEST_SECRET}
    r1 = client.post(f"{BASE}/ingest", json=run1, headers=headers)
    assert r1.status_code == 200
    # Re-ingest same run1 to verify idempotency (run_count stays 1 for run1).
    r1_dup = client.post(f"{BASE}/ingest", json=run1, headers=headers)
    assert r1_dup.status_code == 200
    assert r1_dup.json()["suite_run_id"] == r1.json()["suite_run_id"]

    r2 = client.post(f"{BASE}/ingest", json=run2, headers=headers)
    assert r2.status_code == 200

    overview = client.get(BASE, headers=dev, params={"type": "backend", "window_days": 14})
    assert overview.status_code == 200, overview.text
    assert overview.headers["cache-control"] == "private, no-store"
    data = overview.json()

    assert data["summary"]["total_suites"] == 1
    assert data["summary"]["total_runs"] == 2
    assert data["summary"]["overall_pass_rate"] == 50.0
    assert data["summary"]["avg_total_duration_ms"] == 50000
    assert data["summary"]["avg_queue_ms"] == 4000
    assert data["summary"]["slowest_suite"]["suite_name"] == "security"
    assert data["summary"]["flakiest_test"]["test_name"] == "test_flaky"
    assert data["summary"]["flakiest_test"]["fail_count"] == 1
    assert len(data["categories"]) == 6

    detail = client.get(f"{BASE}/security", headers=dev, params={"window_days": 14})
    assert detail.status_code == 200, detail.text
    d = detail.json()
    assert d["suite"]["pass_rate"] == 50.0
    assert len(d["recent_runs"]) == 2
    # Static catalog tests + observed tests are merged cleanly.
    assert len(d["tests"]) >= 2
    flaky = next(t for t in d["tests"] if t["test_name"] == "test_flaky")
    assert flaky["pass_rate"] == 50.0
    assert flaky["fail_count"] == 1
    assert flaky["avg_duration_ms"] == 1000
    assert flaky["last_error_summary"] == "AssertionError: expected 200 got 500"
    assert flaky["last_failure_url"].endswith("/2002")
    assert "#L25" in flaky["github_url"]


def test_unknown_suite_returns_404_and_invalid_type_returns_400(client, dev, suites_db):
    """Unknown suite names return 404 and invalid category filters return 400."""
    assert client.get(f"{BASE}/does-not-exist", headers=dev).status_code == 404
    assert client.get(BASE, headers=dev, params={"type": "bogus"}).status_code == 400


def test_sync_github_upserts_fetched_jobs(client, dev, monkeypatch, suites_db):
    """POST /sync-github ingests suite runs returned by the GitHub Actions fetcher."""
    now = datetime.now(timezone.utc).isoformat()
    sample = [
        suites.SuiteRunIngest(
            suite_name="watchdog",
            suite_type="rules_infra",
            workflow_name="Lobby startup",
            github_run_id=9001,
            github_job_id=9101,
            run_url="https://github.com/Jayesh-Gaming-World/Game-Arena/actions/runs/9001",
            branch="main",
            status="passed",
            queue_ms=1500,
            duration_ms=9500,
            completed_at=now,
        )
    ]
    monkeypatch.setattr(suites, "_fetch_github_actions_runs_and_jobs", lambda max_runs=12: (1, sample))
    res = client.post(f"{BASE}/sync-github", headers=dev)
    assert res.status_code == 200, res.text
    assert res.json()["jobs_synced"] == 1

    detail = client.get(f"{BASE}/watchdog", headers=dev)
    assert detail.status_code == 200
    assert detail.json()["suite"]["run_count"] == 1
    assert detail.json()["suite"]["avg_duration_ms"] == 9500


def _reporter_payload(run_id, status, completed_at, tests):
    """Payload shaped like tools/report-ci-test-suite.mjs: no numeric job id, duration = sum of tests."""
    return {
        "suite_name": "security",
        "suite_type": "backend",
        "workflow_name": "Lobby startup",
        "github_run_id": run_id,
        "github_job_id": 0,
        "run_url": f"https://github.com/Jayesh-Gaming-World/Game-Arena/actions/runs/{run_id}",
        "branch": "feat/example",
        "commit_sha": "abc1234",
        "status": status,
        "duration_ms": sum(t["duration_ms"] for t in tests),
        "completed_at": completed_at,
        "tests": tests,
    }


def _sync_job(run_id, job_id, status, completed_at, duration_ms):
    """Payload shaped like Sync GitHub: real numeric job id and job wall-clock duration."""
    return suites.SuiteRunIngest(
        suite_name="security",
        suite_type="backend",
        workflow_name="Lobby startup",
        github_run_id=run_id,
        github_job_id=job_id,
        run_url=f"https://github.com/Jayesh-Gaming-World/Game-Arena/actions/runs/{run_id}/job/{job_id}",
        branch="feat/example",
        commit_sha="abc1234",
        status=status,
        queue_ms=2000,
        duration_ms=duration_ms,
        completed_at=completed_at,
    )


def _case(name, status, duration_ms):
    return {
        "test_id": f"backend/tests/test_dev_mode.py::{name}",
        "test_name": name,
        "description": name,
        "file_path": "backend/tests/test_dev_mode.py",
        "line_number": 10,
        "status": status,
        "duration_ms": duration_ms,
    }


def _suite_rows(suite_name="security"):
    with get_connection() as conn:
        return conn.execute(
            "SELECT id, github_run_id, github_job_id, duration_ms, tests_total FROM ci_suite_runs "
            "WHERE suite_name = %s ORDER BY github_run_id",
            (suite_name,),
        ).fetchall()


def _sync(client, dev, monkeypatch, jobs):
    monkeypatch.setattr(suites, "_fetch_github_actions_runs_and_jobs", lambda max_runs=12: (len(jobs), jobs))
    res = client.post(f"{BASE}/sync-github", headers=dev)
    assert res.status_code == 200, res.text


def test_reporter_then_sync_deduplicates_same_run(client, dev, monkeypatch, suites_db):
    """Telemetry (github_job_id = 0) followed by Sync GitHub (real job id) keeps one row per run."""
    now = datetime.now(timezone.utc)
    headers = {"X-CI-Metrics-Secret": INGEST_SECRET}
    # Run 3001 passed, run 3002 failed.
    for run_id, status, hours in ((3001, "passed", 3), (3002, "failed", 2)):
        case_status = "failed" if status == "failed" else "passed"
        payload = _reporter_payload(
            run_id, status, (now - timedelta(hours=hours)).isoformat(),
            [_case("test_fast", "passed", 100), _case("test_slow", case_status, 900)],
        )
        assert client.post(f"{BASE}/ingest", json=payload, headers=headers).status_code == 200

    _sync(client, dev, monkeypatch, [
        _sync_job(3001, 7001, "passed", (now - timedelta(hours=3)).isoformat(), 330000),
        _sync_job(3002, 7002, "failed", (now - timedelta(hours=2)).isoformat(), 350000),
    ])
    # Syncing again stays idempotent.
    _sync(client, dev, monkeypatch, [
        _sync_job(3001, 7001, "passed", (now - timedelta(hours=3)).isoformat(), 330000),
    ])

    rows = _suite_rows()
    assert [(r["github_run_id"], r["github_job_id"]) for r in rows] == [(3001, 7001), (3002, 7002)]
    assert all(r["tests_total"] == 2 for r in rows), "reporter test counts survive the sync"

    detail = client.get(f"{BASE}/security", headers=dev).json()
    assert detail["suite"]["run_count"] == 2
    assert detail["suite"]["pass_count"] == 1
    assert detail["suite"]["fail_count"] == 1
    assert detail["suite"]["pass_rate"] == 50.0
    # GitHub wall-clock durations win over the reporter's sum of test durations.
    assert detail["suite"]["avg_duration_ms"] == 340000
    slow = next(t for t in detail["tests"] if t["test_name"] == "test_slow")
    assert slow["run_count"] == 2
    assert slow["pass_rate"] == 50.0


def test_sync_then_reporter_deduplicates_same_run(client, dev, monkeypatch, suites_db):
    """Sync GitHub (real job id) followed by telemetry (github_job_id = 0) keeps one row per run."""
    now = datetime.now(timezone.utc)
    headers = {"X-CI-Metrics-Secret": INGEST_SECRET}
    _sync(client, dev, monkeypatch, [
        _sync_job(4001, 8001, "passed", (now - timedelta(hours=3)).isoformat(), 300000),
        _sync_job(4002, 8002, "passed", (now - timedelta(hours=2)).isoformat(), 320000),
    ])
    for run_id, status, hours in ((4001, "passed", 3), (4002, "failed", 2)):
        payload = _reporter_payload(
            run_id, status, (now - timedelta(hours=hours)).isoformat(),
            [_case("test_fast", "passed", 100), _case("test_slow", "failed" if status == "failed" else "passed", 900)],
        )
        res = client.post(f"{BASE}/ingest", json=payload, headers=headers)
        assert res.status_code == 200, res.text
        # Re-reporting the same run is idempotent too.
        assert client.post(f"{BASE}/ingest", json=payload, headers=headers).json()["suite_run_id"] == res.json()["suite_run_id"]

    rows = _suite_rows()
    assert [(r["github_run_id"], r["github_job_id"]) for r in rows] == [(4001, 8001), (4002, 8002)]

    detail = client.get(f"{BASE}/security", headers=dev).json()
    assert detail["suite"]["run_count"] == 2
    assert detail["suite"]["pass_count"] == 1
    assert detail["suite"]["fail_count"] == 1
    assert detail["suite"]["pass_rate"] == 50.0
    assert detail["suite"]["avg_duration_ms"] == 310000
    fast = next(t for t in detail["tests"] if t["test_name"] == "test_fast")
    assert fast["run_count"] == 2
    assert fast["pass_rate"] == 100.0

    overview = client.get(BASE, headers=dev, params={"type": "backend"}).json()
    assert overview["summary"]["total_runs"] == 2


def test_reads_merge_legacy_duplicate_placeholder_rows(client, dev, suites_db):
    """Rows stored before reconciliation (job id 0 next to the real job id) are merged on read."""
    now = datetime.now(timezone.utc)
    with get_connection() as conn:
        conn.execute(
            """
            INSERT INTO ci_suite_runs (suite_name, suite_type, github_run_id, github_job_id, status,
                                       duration_ms, tests_total, tests_passed, completed_at)
            VALUES ('security', 'backend', 5001, 0, 'passed', 1000, 1, 1, %s),
                   ('security', 'backend', 5001, 9001, 'passed', 300000, 0, 0, %s)
            """,
            (now - timedelta(hours=1), now - timedelta(hours=1)),
        )
        placeholder = conn.execute(
            "SELECT id FROM ci_suite_runs WHERE github_run_id = 5001 AND github_job_id = 0"
        ).fetchone()["id"]
        conn.execute(
            """
            INSERT INTO ci_test_case_runs (suite_run_id, suite_name, test_id, test_name, status, duration_ms)
            VALUES (%s, 'security', 'backend/tests/test_dev_mode.py::test_fast', 'test_fast', 'passed', 100)
            """,
            (placeholder,),
        )

    detail = client.get(f"{BASE}/security", headers=dev).json()
    assert detail["suite"]["run_count"] == 1
    assert detail["suite"]["pass_rate"] == 100.0
    assert detail["suite"]["avg_duration_ms"] == 300000
    rows = _suite_rows()
    assert [(r["github_job_id"], r["tests_total"]) for r in rows] == [(9001, 1)]
    fast = next(t for t in detail["tests"] if t["test_name"] == "test_fast")
    assert fast["run_count"] == 1
