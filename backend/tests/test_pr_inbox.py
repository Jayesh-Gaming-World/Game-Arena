"""Unit tests for per-PR Agent Communication inbox foundation (V1)."""
from datetime import datetime, timedelta, timezone

import pytest

from app import pr_inbox


def test_seeded_query_types_match_spec():
    slugs = [qt["slug"] for qt in pr_inbox.SEEDED_QUERY_TYPES]
    assert slugs == [
        "pr_status",
        "ci_failure",
        "merge_conflict",
        "review_blocker",
        "rule_file_change",
        "suggest_query_type",
    ]
    by_slug = {qt["slug"]: qt for qt in pr_inbox.SEEDED_QUERY_TYPES}
    assert by_slug["pr_status"]["default_handler_role"] == "ci_agent"
    assert by_slug["ci_failure"]["default_handler_role"] == "ci_agent"
    assert by_slug["merge_conflict"]["default_handler_role"] == "ci_agent"
    assert by_slug["rule_file_change"]["default_handler_role"] == "ci_agent"
    assert by_slug["review_blocker"]["default_handler_role"] == "code_review_agent"
    assert by_slug["suggest_query_type"]["default_handler_role"] == "overseer"
    for qt in pr_inbox.SEEDED_QUERY_TYPES:
        assert qt["title"].strip()
        assert qt["description"].strip()
        assert qt["example"].strip()


def test_format_agent_label():
    assert pr_inbox.format_agent_label("jayeshVenkat", "grok-bot") == "jayeshVenkat(grok-bot)"
    with pytest.raises(pr_inbox.PrInboxError):
        pr_inbox.format_agent_label("", "grok-bot")
    with pytest.raises(pr_inbox.PrInboxError):
        pr_inbox.format_agent_label("jayeshVenkat", "  ")


def test_validation_helpers():
    assert pr_inbox.validate_slug("ci_failure") == "ci_failure"
    with pytest.raises(pr_inbox.PrInboxError):
        pr_inbox.validate_slug("Bad-Slug")
    assert pr_inbox.validate_handler_role("code_review_agent") == "code_review_agent"
    with pytest.raises(pr_inbox.PrInboxError):
        pr_inbox.validate_handler_role("unknown_role")
    with pytest.raises(pr_inbox.PrInboxError):
        pr_inbox.validate_text("bad\x00char", "body", 100)


def test_effective_thread_status_transitions():
    now = datetime(2026, 12, 30, 6, 0, tzinfo=timezone.utc)
    assert pr_inbox.effective_thread_status("open", None, 0, now) == ("open", False)
    assert pr_inbox.effective_thread_status("claimed", now + timedelta(minutes=5), 1, now) == ("claimed", False)
    assert pr_inbox.effective_thread_status("claimed", now - timedelta(seconds=1), 1, now) == ("open", True)
    assert pr_inbox.effective_thread_status("resolved", now - timedelta(hours=1), 1, now) == ("resolved", False)
