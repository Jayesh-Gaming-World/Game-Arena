"""Data-driven maintainer_actor enforcement and multi-maintainer MCP authorization."""
import pytest

from app import db
from test_feedback_mcp import call, client, github, sign_in  # noqa: F401 - shared fixtures


def _seed_row(login: str, role: str, maintainer_actor: str | None = None, status: str = "active") -> None:
    with db.get_connection() as connection:
        connection.execute(
            """
            INSERT INTO approved_contributors (
                github_login, github_login_lower, role, status, added_by, maintainer_actor
            )
            VALUES (%s, %s, %s, %s, 'test', %s)
            ON CONFLICT (github_login_lower) DO UPDATE
            SET role = EXCLUDED.role,
                status = EXCLUDED.status,
                maintainer_actor = EXCLUDED.maintainer_actor,
                revoked_at = NULL
            """,
            (login, login.lower(), role, status, maintainer_actor),
        )
        connection.commit()


def _err(client, token, name, **arguments) -> str:
    res = call(client, token, name, **arguments)
    assert res["isError"] is True, res
    return res["content"][0]["text"]


def _ok(client, token, name, **arguments):
    res = call(client, token, name, **arguments)
    assert res.get("isError") is not True, res
    return res["structuredContent"]


def test_maintainer_actor_enforced_from_neon_table_for_multiple_maintainers(client, github, monkeypatch):
    monkeypatch.setenv("FEEDBACK_MCP_WRITERS", "alice-maint, bob-maint, carol-maint, dave-contrib")
    _seed_row("alice-maint", "owner", "grok-bot")
    _seed_row("bob-maint", "owner", "claude")
    _seed_row("carol-maint", "owner", None)
    _seed_row("dave-contrib", "contributor", None)

    github["id"] = 1001
    alice = sign_in(client, github, "alice-maint")[1]["access_token"]
    github["id"] = 1002
    bob = sign_in(client, github, "bob-maint")[1]["access_token"]
    github["id"] = 1003
    carol = sign_in(client, github, "carol-maint")[1]["access_token"]
    github["id"] = 1004
    dave = sign_in(client, github, "dave-contrib")[1]["access_token"]

    # alice-maint must use grok-bot
    msg = _err(client, alice, "create_feedback", message="Wrong actor", reporter_actor="claude")
    assert "must be grok-bot" in msg
    fb = _ok(client, alice, "create_feedback", message="Right actor", reporter_actor="grok-bot")
    fb_id = fb["id"]

    # triage_feedback enforces fixer_actor when supplied, allows omission, allows clearing fixer_actor
    assert "must be grok-bot" in _err(client, alice, "triage_feedback", id=fb_id, status="in_progress", fixer_actor="build")
    _ok(client, alice, "triage_feedback", id=fb_id, status="in_progress", fixer_actor="grok-bot")
    _ok(client, alice, "triage_feedback", id=fb_id, priority="P1")
    _ok(client, alice, "triage_feedback", id=fb_id, fixer_actor="")

    # bob-maint has a different configured actor ('claude')
    assert "must be claude" in _err(client, bob, "create_feedback", message="Bob wrong", reporter_actor="grok-bot")
    bob_fb = _ok(client, bob, "create_feedback", message="Bob right", reporter_actor="claude")
    assert bob_fb["reporter_actor"] == "claude"

    # PR lifecycle tools enforce each maintainer's configured actor too
    assert "must be claude" in _err(client, bob, "list_pr_jobs", actor="grok-bot")
    _ok(client, bob, "list_pr_jobs", actor="claude")

    # carol-maint (no configured maintainer_actor) and dave-contrib keep free-form actors
    assert _ok(client, carol, "create_feedback", message="Carol free", reporter_actor="gemini")["reporter_actor"] == "gemini"
    assert _ok(client, dave, "create_feedback", message="Dave free", reporter_actor="chatgpt")["reporter_actor"] == "chatgpt"


def test_multiple_maintainers_authorize_maintainer_only_mcp_tools(client, github, monkeypatch):
    monkeypatch.setenv("FEEDBACK_MCP_WRITERS", "alice-maint, bob-maint, dave-contrib")
    _seed_row("alice-maint", "owner", "grok-bot")
    _seed_row("bob-maint", "owner", "claude")
    _seed_row("dave-contrib", "contributor", None)

    github["id"] = 2001
    alice = sign_in(client, github, "alice-maint")[1]["access_token"]
    github["id"] = 2002
    bob = sign_in(client, github, "bob-maint")[1]["access_token"]
    github["id"] = 2003
    dave = sign_in(client, github, "dave-contrib")[1]["access_token"]

    assert _ok(client, alice, "who_am_i")["maintainer_authorized"] is True
    assert _ok(client, bob, "who_am_i")["maintainer_authorized"] is True
    assert _ok(client, dave, "who_am_i")["maintainer_authorized"] is False

    # Both maintainers can call maintainer-only tools; contributor is denied
    _ok(client, alice, "list_maintainer_inbox")
    _ok(client, bob, "list_maintainer_inbox")
    assert "authenticated maintainer" in _err(client, dave, "list_maintainer_inbox")


def test_record_review_learning_and_ask_maintainer_enforce_configured_actor(client, github, monkeypatch):
    """Blocker #6: record_review_learning (reviewer_actor) and ask_maintainer (actor) enforce maintainer_actor."""
    monkeypatch.setenv("FEEDBACK_MCP_WRITERS", "alice-maint, dave-contrib")
    _seed_row("alice-maint", "owner", "grok-bot")
    _seed_row("dave-contrib", "contributor", None)

    github["id"] = 3001
    alice = sign_in(client, github, "alice-maint")[1]["access_token"]
    github["id"] = 3002
    dave = sign_in(client, github, "dave-contrib")[1]["access_token"]

    # Maintainer must use configured actor for record_review_learning (rejected before GitHub lookup)
    assert "must be grok-bot" in _err(
        client, alice, "record_review_learning",
        pr_number=387,
        review_id=999,
        reviewed_sha="a" * 40,
        reviewer_actor="claude",
        rules=[],
    )
    # Matching actor passes actor enforcement (any later error is from unmocked GitHub, not actor check)
    res_rl = call(
        client, alice, "record_review_learning",
        pr_number=387,
        review_id=999,
        reviewed_sha="a" * 40,
        reviewer_actor="grok-bot",
        rules=[],
    )
    assert "must be grok-bot" not in str(res_rl)

    # Maintainer must use configured actor for ask_maintainer
    assert "must be grok-bot" in _err(
        client, alice, "ask_maintainer",
        pr_number=387,
        actor="claude",
        topic="review_question",
        question="Should this endpoint fail closed?",
        idempotency_key="req-actor-test-1",
    )
    res_ask = call(
        client, alice, "ask_maintainer",
        pr_number=387,
        actor="grok-bot",
        topic="review_question",
        question="Should this endpoint fail closed?",
        idempotency_key="req-actor-test-2",
    )
    assert "must be grok-bot" not in str(res_ask)

    # Contributor is not bound to a maintainer actor on ask_maintainer
    res_contrib = call(
        client, dave, "ask_maintainer",
        pr_number=387,
        actor="gemini",
        topic="review_question",
        question="Is this layout intentional?",
        idempotency_key="req-actor-test-3",
    )
    assert "must be" not in str(res_contrib)
