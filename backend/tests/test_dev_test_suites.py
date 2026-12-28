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
