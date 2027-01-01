"""Only server integrations consume managed settings, with no process mutation."""
import os

from fastapi import HTTPException
import httpx
import pytest

from app import dev_code_review, dev_git_workflow, dev_secrets, dev_test_suites
from app import distributed_review, lesson_catalog, runtime_config as config, workflow_evidence


def test_catalog_masking_and_reserved_names(monkeypatch):
    monkeypatch.delenv("VERCEL_ENV", raising=False)
    monkeypatch.delenv("VERCEL", raising=False)
    assert config.DYNAMIC <= config.NAMES
    assert all(config.is_editable(name) for name in config.DYNAMIC)
    assert config.is_sensitive("CRON_SECRET") and config.is_sensitive("FEEDBACK_MCP_WRITERS")
    assert not config.is_sensitive("GOOGLE_CLIENT_ID")
    for name in ("CUSTOM_LABEL", "API_KEY", "A" * 96):
        assert config.is_sensitive(name) and config.is_editable(name)
    for name in ("", "a", "A" * 97, "PATH", "PYTHONPATH", "LD_PRELOAD", "DATABASE_URL",
                 "PGHOST", "POSTGRES_URL", "AWS_SECRET_ACCESS_KEY", "VERCEL_ENV",
                 "DEV_SECRETS_MASTER_KEY", "DEV_SECRETS_NEXT_KEY", "DEV_MASTER_EMAILS",
                 "ARENA_LOCAL_DEV", "DEV_SECRETS_ENV"):
        assert not config.is_editable(name)
    monkeypatch.setattr(dev_secrets, "read_override", lambda name: pytest.fail("unexpected secret read"))
    monkeypatch.setenv("DEV_MASTER_EMAILS", "external@example.org")
    assert config.getenv("DEV_MASTER_EMAILS") == "external@example.org"


def test_dynamic_resolution_is_fresh_and_local_to_the_reader(monkeypatch):
    settings = {}
    monkeypatch.setattr(dev_secrets, "read_override", settings.get)
    monkeypatch.setenv("GITHUB_TOKEN", "external-token")
    custom = "CUSTOM_SETTING"
    monkeypatch.delenv(custom, raising=False)
    assert config.getenv("GITHUB_TOKEN") == "external-token"
    assert config.getenv(custom, "default") == "default"
    settings.update(GITHUB_TOKEN="managed", CUSTOM_SETTING="internal")
    assert config.getenv("GITHUB_TOKEN") == "managed"
    assert config.getenv(custom) == "internal"
    settings["GITHUB_TOKEN"] = "rotated"
    assert config.getenv("GITHUB_TOKEN") == "rotated"
    assert os.environ["GITHUB_TOKEN"] == "external-token"
    assert custom not in os.environ

    def unavailable(name):
        raise HTTPException(503, "Unavailable")

    monkeypatch.setattr(dev_secrets, "read_override", unavailable)
    with pytest.raises(HTTPException) as failure:
        config.getenv("GITHUB_TOKEN")
    assert failure.value.status_code == 503


def test_managed_webhook_metrics_and_review_credentials(monkeypatch):
    settings = {"GIT_WORKFLOW_WEBHOOK_SECRET": "managed-hook", "CI_TEST_METRICS_SECRET": "managed-metrics",
                "CODE_REVIEW_GITHUB_TOKEN": "managed-review", "GITHUB_TOKEN": "managed-github"}
    for name in settings:
        monkeypatch.setenv(name, "old")
    monkeypatch.setattr(dev_secrets, "read_override", settings.get)
    assert dev_git_workflow._webhook_secret() == "managed-hook"
    dev_test_suites._verify_ingest_secret("managed-metrics", None)
    with pytest.raises(HTTPException) as rejection:
        dev_test_suites._verify_ingest_secret("old", None)
    assert rejection.value.status_code == 401
    assert dev_code_review._review_token() == "managed-review"
    del settings["CODE_REVIEW_GITHUB_TOKEN"]
    monkeypatch.delenv("CODE_REVIEW_GITHUB_TOKEN")
    assert dev_code_review._review_token() == "managed-github"


def test_managed_github_token_used_only_with_fixed_github_host(monkeypatch):
    monkeypatch.delenv("GITHUB_TOKEN", raising=False)
    monkeypatch.setattr(dev_secrets, "read_override", {"GITHUB_TOKEN": "managed-github"}.get)
    paths = []

    def handle(request):
        assert request.url.host == "api.github.com"
        assert request.headers["authorization"] == "Bearer managed-github"
        assert "managed-github" not in str(request.url)
        paths.append(request.url.path)
        return httpx.Response(200, json=[] if request.url.path.endswith("/files") else {})

    client = httpx.Client
    monkeypatch.setattr(httpx, "Client", lambda **kwargs: client(transport=httpx.MockTransport(handle), **kwargs))
    assert distributed_review._fetch_pr(42) == {}
    with client(transport=httpx.MockTransport(handle)) as stream_client:
        monkeypatch.setattr(httpx, "stream", stream_client.stream)
        assert workflow_evidence._metadata("repos/test/foo") == {}
    assert dev_test_suites._fetch_github_actions_runs_and_jobs() == (0, [])
    assert lesson_catalog._github_files(42) == []
    assert len(paths) == 4
