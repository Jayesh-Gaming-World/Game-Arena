"""Comprehensive tests for per-PR Agent Communication inboxes (V1) and MCP tools."""
from __future__ import annotations

import asyncio
from dataclasses import replace
from datetime import datetime, timedelta, timezone

import pytest

from app import bot_collaboration, feedback_mcp, pr_inbox
from app.contributors import init_contributors
from app.db import get_connection
from app.mcp_oauth import Identity, READ, WRITE
from test_dev_mode import client, dev  # noqa: F401 - shared real login fixtures

SHA_1 = "1" * 40
SHA_2 = "2" * 40
PR_OWNER_PR = 9403
OTHER_PR = 9404


def _id(login: str, user_id: str, scopes=(READ, WRITE)) -> Identity:
    return Identity(login=login, user_id=user_id, scopes=frozenset(scopes))


def test_seeded_query_types_cover_v1_spec():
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
    assert by_slug["review_blocker"]["default_handler_role"] == "code_review_agent"
    assert by_slug["rule_file_change"]["default_handler_role"] == "ci_agent"
    assert by_slug["suggest_query_type"]["default_handler_role"] == "overseer"
    for qt in pr_inbox.SEEDED_QUERY_TYPES:
        assert qt["title"] and qt["description"] and qt["example"]


def test_format_agent_label_and_validators():
    assert pr_inbox.format_agent_label("vsundramurthy", "chatgpt") == "vsundramurthy(chatgpt)"
    assert pr_inbox.format_agent_label("vsundramurthy", "claude") == "vsundramurthy(claude)"
    assert pr_inbox.format_agent_label("jayeshVenkat", "grok-bot") == "jayeshVenkat(grok-bot)"
    with pytest.raises(pr_inbox.PrInboxError):
        pr_inbox.format_agent_label("", "grok-bot")
    with pytest.raises(pr_inbox.PrInboxError):
        pr_inbox.validate_slug("Bad-Slug")
    with pytest.raises(pr_inbox.PrInboxError):
        pr_inbox.validate_handler_role("build_agent")


def test_effective_thread_status_transitions():
    now = datetime(2026, 12, 29, 23, 0, tzinfo=timezone.utc)
    assert pr_inbox.effective_thread_status("open", None, 0, now) == ("open", False)
    assert pr_inbox.effective_thread_status("claimed", now + timedelta(minutes=5), 1, now) == ("claimed", False)
    assert pr_inbox.effective_thread_status("claimed", now - timedelta(seconds=1), 1, now) == ("open", True)
    assert pr_inbox.effective_thread_status("resolved", now - timedelta(minutes=5), 1, now) == ("resolved", False)


@pytest.fixture
def inbox_db(client):
    # These tests call inbox handlers directly, bypassing the HTTP readiness gate.
    async def wait_for_startup():
        await asyncio.wait_for(client.app.state.services_ready.wait(), timeout=10)

    client.portal.call(wait_for_startup)

    init_contributors()
    bot_collaboration.init_bot_collaboration()
    pr_inbox.init_pr_inbox()
    with get_connection() as conn:
        orig_contributors = conn.execute(
            "SELECT id, github_login_lower, role, status, mcp_github_user_id FROM approved_contributors"
        ).fetchall()
        conn.execute("TRUNCATE pr_inbox_messages, pr_inbox_threads, pr_inbox_pr_cache RESTART IDENTITY CASCADE")
        conn.execute("TRUNCATE bot_collaboration_requests, bot_collaboration_github_attempts RESTART IDENTITY CASCADE")
        conn.execute("DELETE FROM pr_inbox_query_types WHERE NOT (slug = ANY(%s))", ([q["slug"] for q in pr_inbox.SEEDED_QUERY_TYPES],))
        conn.execute("DELETE FROM approved_contributors WHERE github_login_lower IN ('vsundramurthy', 'contrib-alice', 'contrib-bob')")
        conn.execute(
            """
            INSERT INTO approved_contributors (github_login, github_login_lower, role, status, added_by)
            VALUES
              ('vsundramurthy', 'vsundramurthy', 'owner', 'active', 'test'),
              ('contrib-alice', 'contrib-alice', 'contributor', 'active', 'test'),
              ('contrib-bob', 'contrib-bob', 'contributor', 'active', 'test')
            """
        )
    try:
        yield
    finally:
        with get_connection() as conn:
            conn.execute("TRUNCATE pr_inbox_messages, pr_inbox_threads, pr_inbox_pr_cache RESTART IDENTITY CASCADE")
            conn.execute("TRUNCATE bot_collaboration_requests, bot_collaboration_github_attempts RESTART IDENTITY CASCADE")
            conn.execute("DELETE FROM pr_inbox_query_types WHERE NOT (slug = ANY(%s))", ([q["slug"] for q in pr_inbox.SEEDED_QUERY_TYPES],))
            conn.execute("DELETE FROM approved_contributors WHERE github_login_lower IN ('vsundramurthy', 'contrib-alice', 'contrib-bob')")
            for row in orig_contributors:
                conn.execute(
                    "UPDATE approved_contributors SET role = %s, status = %s, mcp_github_user_id = %s WHERE id = %s",
                    (row["role"], row["status"], row["mcp_github_user_id"], row["id"]),
                )


def test_second_maintainer_multiple_actors_full_lifecycle(inbox_db):
    """Any active maintainer (e.g. vsundramurthy) and ANY of their actors (chatgpt, claude)
    can open, claim, answer, and resolve inbox threads with no hardcoded login or single-actor cap."""
    vs_id = _id("vsundramurthy", "55001")

    # 1. vsundramurthy(chatgpt) opens a query on PR #9403 (no GitHub lookup needed for active maintainer)
    opened = pr_inbox.dispatch(
        "open_pr_inbox_query",
        {
            "pr_number": PR_OWNER_PR,
            "actor": "chatgpt",
            "query_type": "review_blocker",
            "subject": "Clarify auth helper",
            "message": "Should this use apiRequest with cookie-session?",
            "idempotency_key": "vs-open-1",
        },
        vs_id,
    )
    thread = opened["thread"]
    tid = thread["thread_id"]
    assert thread["agent_label"] == "vsundramurthy(chatgpt)"
    assert thread["handler_role"] == "code_review_agent"
    assert thread["status"] == "open"
    assert len(thread["messages"]) == 1

    # 2. vsundramurthy(claude) lists code_review_agent threads and claims it
    listed = pr_inbox.dispatch(
        "list_handler_pr_inbox_threads",
        {"handler_role": "code_review_agent", "status": "open"},
        vs_id,
    )
    assert any(t["thread_id"] == tid for t in listed["threads"])

    claimed = pr_inbox.dispatch(
        "claim_pr_inbox_thread",
        {
            "pr_number": PR_OWNER_PR,
            "thread_id": tid,
            "actor": "claude",
            "invocation_id": "vs-claude-run-1",
            "handler_role": "code_review_agent",
        },
        vs_id,
    )
    gen = claimed["generation"]
    assert gen == 1
    assert claimed["thread"]["status"] == "claimed"
    assert claimed["thread"]["claimed_by_label"] == "vsundramurthy(claude)"

    # 3. Concurrent claim while lease is active fails
    with pytest.raises(pr_inbox.PrInboxError, match="currently claimed"):
        pr_inbox.dispatch(
            "claim_pr_inbox_thread",
            {
                "pr_number": PR_OWNER_PR,
                "thread_id": tid,
                "actor": "chatgpt",
                "invocation_id": "vs-chatgpt-run-2",
            },
            vs_id,
        )

    # 4. Wrong generation on reply is rejected (fencing)
    with pytest.raises(pr_inbox.PrInboxError, match="matching invocation_id and generation"):
        pr_inbox.dispatch(
            "reply_pr_inbox_thread",
            {
                "pr_number": PR_OWNER_PR,
                "thread_id": tid,
                "actor": "claude",
                "message": "Stale attempt",
                "idempotency_key": "vs-reply-stale",
                "invocation_id": "vs-claude-run-1",
                "generation": 99,
            },
            vs_id,
        )

    # 5. vsundramurthy(claude) answers with valid claim proof
    replied = pr_inbox.dispatch(
        "reply_pr_inbox_thread",
        {
            "pr_number": PR_OWNER_PR,
            "thread_id": tid,
            "actor": "claude",
            "message": "Yes, use authHeaders + apiRequest from #402.",
            "idempotency_key": "vs-reply-1",
            "observed_head_sha": SHA_1,
            "invocation_id": "vs-claude-run-1",
            "generation": gen,
        },
        vs_id,
    )
    assert replied["message"]["sender_label"] == "vsundramurthy(claude)"
    assert replied["message"]["sender_side"] == "handler"
    assert len(replied["thread"]["messages"]) == 2

    # 6. vsundramurthy(chatgpt) posts a follow-up as requester
    followup = pr_inbox.dispatch(
        "reply_pr_inbox_thread",
        {
            "pr_number": PR_OWNER_PR,
            "thread_id": tid,
            "actor": "chatgpt",
            "message": "Updated and verified locally!",
            "idempotency_key": "vs-reply-2",
        },
        vs_id,
    )
    assert followup["message"]["sender_label"] == "vsundramurthy(chatgpt)"
    assert followup["message"]["sender_side"] == "requester"
    assert len(followup["thread"]["messages"]) == 3

    # 7. vsundramurthy(claude) resolves with valid claim proof
    resolved = pr_inbox.dispatch(
        "resolve_pr_inbox_thread",
        {
            "pr_number": PR_OWNER_PR,
            "thread_id": tid,
            "actor": "claude",
            "resolution_note": "Looks great, unblocked.",
            "observed_head_sha": SHA_2,
            "invocation_id": "vs-claude-run-1",
            "generation": gen,
        },
        vs_id,
    )
    assert resolved["thread"]["status"] == "resolved"
    assert resolved["thread"]["resolved_by_label"] == "vsundramurthy(claude)"
    assert len(resolved["thread"]["messages"]) == 4

    # 8. vsundramurthy can publish a new query type without code changes
    published = pr_inbox.dispatch(
        "publish_pr_inbox_query_type",
        {
            "slug": "post_merge_blocker",
            "title": "Post-merge blocker",
            "description": "Report a blocker found during post-merge verification.",
            "example": "Desktop screenshot shows overlap after merge.",
            "default_handler_role": "overseer",
        },
        vs_id,
    )
    assert published["query_type"]["slug"] == "post_merge_blocker"
    assert published["query_type"]["created_by_login"] == "vsundramurthy"

    # 9. Revoking vsundramurthy immediately blocks maintainer tools
    with get_connection() as conn:
        conn.execute("UPDATE approved_contributors SET status = 'revoked' WHERE github_login_lower = 'vsundramurthy'")
    with pytest.raises(pr_inbox.PrInboxError, match="active maintainer"):
        pr_inbox.dispatch("list_handler_pr_inbox_threads", {}, vs_id)


def test_pr_owner_cached_access_and_isolation_and_legacy_read(inbox_db, monkeypatch):
    """PR owner uses cached PR metadata (1 GitHub fetch, 0 on subsequent ops);
    other contributors are denied; existing legacy inquiries stay readable."""
    alice = _id("contrib-alice", "66001")
    bob = _id("contrib-bob", "66002")
    vs = _id("vsundramurthy", "55001")
    fetch_calls = []

    def fake_fetch_pr(pr_number: int) -> dict:
        fetch_calls.append(pr_number)
        return {
            "number": pr_number,
            "state": "open",
            "user": {"id": 66001, "login": "contrib-alice"},
            "base": {"ref": "main", "repo": {"full_name": pr_inbox.REPOSITORY}},
            "head": {"sha": SHA_1},
            "body": "Feedback: #390\nLifecycle-Owner: contrib-alice (claude)\n",
        }

    monkeypatch.setattr(bot_collaboration, "fetch_pr", fake_fetch_pr)

    # Seed a legacy inquiry on OTHER_PR for Alice
    with get_connection() as conn:
        conn.execute(
            """
            INSERT INTO bot_collaboration_requests (
                requester_id, requester_login, actor, pr_number, request_head_sha,
                topic, question, idempotency_key, generation, invocation_id, claimed_at,
                response, observed_head_sha, responder_id, responder_login, replied_at
            )
            VALUES ('66001', 'contrib-alice', 'claude', %s, %s, 'pr_status', 'Old question?', 'leg-1',
                    1, 'inv-leg-1', clock_timestamp(),
                    'Old answer.', %s, '55001', 'vsundramurthy', clock_timestamp())
            """,
            (OTHER_PR, SHA_1, SHA_1),
        )

    # Alice opens a query -> 1 GitHub fetch, cached in pr_inbox_pr_cache
    opened = pr_inbox.dispatch(
        "open_pr_inbox_query",
        {
            "pr_number": OTHER_PR,
            "actor": "claude",
            "query_type": "ci_failure",
            "subject": "Why did pytest fail?",
            "message": "Security test failed on head 1111111.",
            "idempotency_key": "alice-q1",
        },
        alice,
    )
    assert len(fetch_calls) == 1
    tid = opened["thread"]["thread_id"]

    # Subsequent read & reply by Alice hit the cache -> still 1 GitHub fetch!
    inbox = pr_inbox.dispatch("read_pr_inbox", {"pr_number": OTHER_PR}, alice)
    assert len(fetch_calls) == 1
    assert len(inbox["threads"]) == 1
    assert len(inbox["legacy_inquiries"]) == 1
    assert inbox["legacy_inquiries"][0]["agent_label"] == "contrib-alice(claude)"

    # Bob (different contributor) is denied immediately from cache without burning a GitHub fetch
    with pytest.raises(pr_inbox.PrInboxError, match="Access denied"):
        pr_inbox.dispatch("read_pr_inbox", {"pr_number": OTHER_PR}, bob)
    assert len(fetch_calls) == 1

    # Maintainer replies -> Alice sees has_new_replies=True in list_my_pr_inboxes
    pr_inbox.dispatch(
        "reply_pr_inbox_thread",
        {
            "pr_number": OTHER_PR,
            "thread_id": tid,
            "actor": "chatgpt",
            "message": "Missing fixture in test_pr_inbox.py.",
            "idempotency_key": "vs-a1",
        },
        vs,
    )
    summary = pr_inbox.dispatch("list_my_pr_inboxes", {}, alice)
    assert summary["inboxes_with_new_replies"] == 1
    assert summary["inboxes"][0]["pr_number"] == OTHER_PR
    assert summary["inboxes"][0]["has_new_replies"] is True


def test_expired_lease_reclaim_and_mcp_registration(inbox_db):
    """Expired claim reverts to open and can be reclaimed; inbox tools are registered in Feedback MCP."""
    expected_tools = {
        "list_pr_inbox_query_types",
        "open_pr_inbox_query",
        "reply_pr_inbox_thread",
        "ping_pr_inbox_thread",
        "read_pr_inbox",
        "claim_pr_inbox_thread",
        "resolve_pr_inbox_thread",
        "list_handler_pr_inbox_threads",
        "list_my_pr_inboxes",
        "publish_pr_inbox_query_type",
    }
    assert expected_tools.issubset(feedback_mcp.TOOLS_BY_NAME.keys())

    vs = _id("vsundramurthy", "55001")
    opened = pr_inbox.dispatch(
        "open_pr_inbox_query",
        {
            "pr_number": PR_OWNER_PR,
            "actor": "chatgpt",
            "query_type": "pr_status",
            "subject": "Queue check",
            "message": "Where is this in the queue?",
            "idempotency_key": "exp-1",
        },
        vs,
    )
    tid = opened["thread"]["thread_id"]
    pr_inbox.dispatch(
        "claim_pr_inbox_thread",
        {"pr_number": PR_OWNER_PR, "thread_id": tid, "actor": "chatgpt", "invocation_id": "inv-1"},
        vs,
    )
    with get_connection() as conn:
        conn.execute(
            "UPDATE pr_inbox_threads SET lease_expires_at = clock_timestamp() - INTERVAL '1 minute' WHERE thread_id = %s",
            (tid,),
        )
    reclaimed = pr_inbox.dispatch(
        "claim_pr_inbox_thread",
        {"pr_number": PR_OWNER_PR, "thread_id": tid, "actor": "claude", "invocation_id": "inv-2"},
        vs,
    )
    assert reclaimed["generation"] == 2
    assert reclaimed["thread"]["claimed_by_label"] == "vsundramurthy(claude)"

    # Verify MCP tool_result works end-to-end
    mcp_res = feedback_mcp._tool_result("list_pr_inbox_query_types", {}, vs, "https://arena.test")
    assert mcp_res["isError"] is False
    assert len(mcp_res["structuredContent"]["query_types"]) == 6


def test_dev_api_per_pr_inboxes_active_empty_and_closed(client, dev, inbox_db):
    """Developer API lists active PRs (including empty inboxes), closed lookup, and global totals."""
    vs = _id("vsundramurthy", "55001")
    pr_inbox.dispatch(
        "open_pr_inbox_query",
        {
            "pr_number": 9501,
            "actor": "chatgpt",
            "query_type": "pr_status",
            "subject": "Active PR query",
            "message": "Is #9501 ready?",
            "idempotency_key": "api-1",
        },
        vs,
    )
    with get_connection() as conn:
        if conn.execute("SELECT to_regclass('feedback') AS t").fetchone()["t"]:
            conn.execute("DELETE FROM feedback WHERE pr_details LIKE '%9502%' OR pr_details LIKE '%9503%'")
            conn.execute(
                """
                INSERT INTO feedback (kind, priority, platform, client_key, reporter, message, status, pr_details, fixer, fixer_actor)
                VALUES
                  ('feature', 'P1', 'web', 'test-pr-inbox-9502', 'vsundramurthy (GitHub)', 'Empty active PR inbox test', 'in_progress', 'PR #9502', 'vsundramurthy', 'claude'),
                  ('bug', 'P2', 'web', 'test-pr-inbox-9503', 'jayeshVenkat (GitHub)', 'Closed PR inbox test', 'closed', 'PR #9503', 'jayeshVenkat', 'grok-bot')
                """
            )

    res_active = client.get("/api/dev/agent-communication?scope=active", headers=dev)
    assert res_active.status_code == 200, res_active.text
    body = res_active.json()
    assert body["maintainer_configured"] is True
    assert body["inbox_totals"]["open_count"] >= 1
    assert len(body["query_types"]) >= 6
    active_prs = {item["pr_number"]: item for item in body["pr_inboxes"]}
    assert 9501 in active_prs
    assert 9502 in active_prs
    assert active_prs[9502]["thread_count"] == 0  # empty inbox included by default!
    assert 9503 not in active_prs  # closed PR excluded from default active scope

    res_closed = client.get("/api/dev/agent-communication?scope=closed", headers=dev)
    assert res_closed.status_code == 200
    closed_prs = {item["pr_number"]: item for item in res_closed.json()["pr_inboxes"]}
    assert 9503 in closed_prs

    # Direct PR number lookup finds a closed PR even when scope=active
    res_lookup = client.get("/api/dev/agent-communication?scope=active&pr_number=9503", headers=dev)
    assert res_lookup.status_code == 200
    assert [item["pr_number"] for item in res_lookup.json()["pr_inboxes"]] == [9503]

    with get_connection() as conn:
        if conn.execute("SELECT to_regclass('feedback') AS t").fetchone()["t"]:
            conn.execute("DELETE FROM feedback WHERE pr_details LIKE '%9502%' OR pr_details LIKE '%9503%'")


def _open_nudge_test_thread(*, actor="chatgpt", key="nudge-thread"):
    identity = _id("vsundramurthy", "55001")
    thread = pr_inbox.dispatch("open_pr_inbox_query", {
        "pr_number": PR_OWNER_PR, "actor": actor, "query_type": "pr_status",
        "subject": "Synthetic nudge test", "message": "Waiting for the answer.",
        "idempotency_key": key,
    }, identity)["thread"]
    return identity, thread, {
        "pr_number": PR_OWNER_PR, "thread_id": thread["thread_id"],
        "message_id": thread["messages"][0]["message_id"], "actor": actor,
        "idempotency_key": f"{key}-ping",
    }


def _age_nudge_message(message_id, *, age_minutes=11, age_last_ping=False):
    with get_connection() as conn:
        conn.execute("""
            UPDATE pr_inbox_messages
            SET created_at = clock_timestamp() - (%s * interval '1 minute')
            WHERE message_id = %s
        """, (age_minutes, message_id))
        if age_last_ping:
            conn.execute("""
                UPDATE pr_inbox_messages
                SET last_nudged_at = clock_timestamp() - (%s * interval '1 minute')
                WHERE message_id = %s
            """, (age_minutes, message_id))


def test_pr_inbox_nudge_cooldown_idempotency_and_no_new_message(inbox_db):
    identity, original_thread, ping_args = _open_nudge_test_thread()
    tool_name = "ping_pr_inbox_thread"
    assert tool_name in feedback_mcp.TOOLS_BY_NAME
    with pytest.raises(pr_inbox.PrInboxError, match="cooldown"):
        pr_inbox.dispatch(tool_name, ping_args, identity)
    _age_nudge_message(ping_args["message_id"], age_minutes=9)
    with pytest.raises(pr_inbox.PrInboxError, match="cooldown"):
        pr_inbox.dispatch(tool_name, ping_args, identity)

    _age_nudge_message(ping_args["message_id"])
    read_only = _id("vsundramurthy", "55001", scopes=(READ,))
    denied = feedback_mcp._tool_result(tool_name, ping_args, read_only, "https://arena.test")
    assert denied["isError"] is True
    assert "scope" in denied["content"][0]["text"].lower()

    # Go through the MCP dispatcher to test tool discovery, scope, validation,
    # persistence and serialization together, not only the Python helper.
    confirmed = replace(identity, actor=ping_args["actor"])
    result = feedback_mcp._tool_result(tool_name, ping_args, confirmed, "https://arena.test")
    assert result["isError"] is False, result
    thread = result["structuredContent"]["thread"]
    assert thread["message_count"] == 1
    assert thread["last_message_at"] == original_thread["last_message_at"]
    assert thread["last_message_by_side"] == "requester"
    assert thread["claim_generation"] == original_thread["claim_generation"]
    assert thread["status"] == original_thread["status"]
    assert thread["messages"][0]["nudge_count"] == 1
    assert thread["messages"][0]["nudge_status"] == "pending"
    assert thread["pending_nudge"]["message_id"] == ping_args["message_id"]
    assert thread["pending_nudge"]["recipient_side"] == "handler"
    assert thread["pending_nudge"]["recipient_role"] == "ci_agent"

    replay = pr_inbox.dispatch(tool_name, ping_args, identity)["thread"]
    assert replay["messages"][0]["nudge_count"] == 1
    assert replay["messages"][0]["last_nudged_at"] == thread["messages"][0]["last_nudged_at"]
    with pytest.raises(pr_inbox.PrInboxError, match="cooldown"):
        pr_inbox.dispatch(tool_name, {**ping_args, "idempotency_key": "too-soon"}, identity)

    _age_nudge_message(ping_args["message_id"], age_last_ping=True)
    second = pr_inbox.dispatch(tool_name, {**ping_args, "idempotency_key": "second-ping"}, identity)["thread"]
    assert second["messages"][0]["nudge_count"] == 2
    assert second["message_count"] == 1
    with get_connection() as conn:
        events = conn.execute("SELECT * FROM pr_inbox_nudges ORDER BY nudge_id").fetchall()
        assert len(events) == 2
        assert all(event["message_id"] == ping_args["message_id"] for event in events)
        assert all(event["sender_actor"] == "chatgpt" for event in events)


def test_pr_inbox_nudge_recipient_summary_and_historical_badge(inbox_db):
    identity, _, args = _open_nudge_test_thread(key="nudge-discovery")
    _age_nudge_message(args["message_id"])
    pr_inbox.dispatch("ping_pr_inbox_thread", args, identity)
    # A newer non-nudged thread cannot conceal a pending reminder in a bounded list.
    _open_nudge_test_thread(key="nudge-newer")
    listed = pr_inbox.dispatch("list_handler_pr_inbox_threads", {
        "handler_role": "ci_agent", "limit": 1,
    }, identity)
    item = listed["threads"][0]
    assert item["thread_id"] == args["thread_id"]
    assert item["pending_nudge"]["recipient_side"] == "handler"
    assert item["pending_nudge"]["count"] == 1

    # Sending a new same-side message must not turn the old nudge green;
    # a stale-message ping must not target the new message.
    same_side = pr_inbox.dispatch("reply_pr_inbox_thread", {
        "pr_number": PR_OWNER_PR, "thread_id": args["thread_id"], "actor": "chatgpt",
        "message": "One more detail.", "idempotency_key": "nudge-same-side",
    }, identity)["thread"]
    assert same_side["messages"][0]["nudge_status"] == "superseded"
    assert same_side["pending_nudge"] is None
    with pytest.raises(pr_inbox.PrInboxError, match="latest unanswered"):
        pr_inbox.dispatch("ping_pr_inbox_thread", {**args, "idempotency_key": "stale-ping"}, identity)
    with pytest.raises(pr_inbox.PrInboxError, match="idempotency"):
        pr_inbox.dispatch("ping_pr_inbox_thread", {
            **args, "message_id": same_side["messages"][-1]["message_id"],
        }, identity)

    # Another actor under an active maintainer account can be the handler,
    # but can only nudge their own message and cannot impersonate the requester.
    claimed = pr_inbox.dispatch("claim_pr_inbox_thread", {
        "pr_number": PR_OWNER_PR, "thread_id": args["thread_id"], "actor": "claude",
        "invocation_id": "nudge-handler",
    }, identity)
    handler_reply = pr_inbox.dispatch("reply_pr_inbox_thread", {
        "pr_number": PR_OWNER_PR, "thread_id": args["thread_id"], "actor": "claude",
        "message": "Handled; can you confirm?", "idempotency_key": "nudge-handler-reply",
        "invocation_id": "nudge-handler", "generation": claimed["generation"],
    }, identity)["thread"]
    assert handler_reply["messages"][0]["nudge_status"] == "answered"
    assert handler_reply["messages"][0]["nudge_answered_at"] is not None

    handler_args = {
        **args, "actor": "claude", "message_id": handler_reply["messages"][-1]["message_id"],
        "idempotency_key": "nudge-handler-ping",
        "invocation_id": "nudge-handler", "generation": claimed["generation"],
    }
    _age_nudge_message(handler_args["message_id"])
    # Backdate all earlier messages more, preserving latest chronological order.
    with get_connection() as conn:
        conn.execute("""
            UPDATE pr_inbox_messages SET created_at = clock_timestamp() - interval '30 minutes'
            WHERE thread_id = %s AND message_id <> %s
        """, (args["thread_id"], handler_args["message_id"]))
        # Simulate a still-live claim over an older handler message.
        conn.execute("""
            UPDATE pr_inbox_threads SET lease_expires_at = clock_timestamp() + interval '5 minutes'
            WHERE thread_id = %s
        """, (args["thread_id"],))
    with pytest.raises(pr_inbox.PrInboxError, match="matching"):
        pr_inbox.dispatch("ping_pr_inbox_thread", {**handler_args, "generation": claimed["generation"] + 1}, identity)
    with pytest.raises(pr_inbox.PrInboxError, match="sender"):
        pr_inbox.dispatch("ping_pr_inbox_thread", {**handler_args, "actor": "chatgpt"}, identity)
    handler_ping = pr_inbox.dispatch("ping_pr_inbox_thread", handler_args, identity)["thread"]
    assert handler_ping["pending_nudge"]["recipient_side"] == "requester"
    assert handler_ping["pending_nudge"]["recipient_actor"] == "chatgpt"
    requester_list = pr_inbox.dispatch("list_my_pr_inboxes", {}, identity)
    assert requester_list["inboxes_with_pending_nudges"] == 1
    bucket = requester_list["inboxes"][0]
    assert bucket["pending_nudge_count"] == 1
    assert bucket["has_pending_nudges"] is True

    # An actual reply in the opposite direction clears the reminder, even
    # while the handler's existing claim stays live.
    completed = pr_inbox.dispatch("reply_pr_inbox_thread", {
        "pr_number": PR_OWNER_PR, "thread_id": args["thread_id"], "actor": "chatgpt",
        "message": "Confirmed.", "idempotency_key": "nudge-requester-reply",
    }, identity)["thread"]
    assert completed["pending_nudge"] is None
    assert completed["messages"][-2]["nudge_status"] == "answered"
    replay = pr_inbox.dispatch("ping_pr_inbox_thread", handler_args, identity)["thread"]
    assert replay["pending_nudge"] is None
    assert replay["messages"][-2]["nudge_count"] == 1


def test_pr_inbox_nudge_resolution_note_and_resolution_without_reply(inbox_db):
    identity, _, args = _open_nudge_test_thread(key="nudge-resolve")
    _age_nudge_message(args["message_id"])
    pr_inbox.dispatch("ping_pr_inbox_thread", args, identity)
    neutral = pr_inbox.dispatch("resolve_pr_inbox_thread", {
        "pr_number": PR_OWNER_PR, "thread_id": args["thread_id"], "actor": "chatgpt",
    }, identity)["thread"]
    assert neutral["pending_nudge"] is None
    assert neutral["messages"][0]["nudge_status"] == "resolved"
    assert neutral["messages"][0]["nudge_answered_at"] is None
    with pytest.raises(pr_inbox.PrInboxError, match="resolved"):
        pr_inbox.dispatch("ping_pr_inbox_thread", {**args, "idempotency_key": "closed-ping"}, identity)

    identity, _, args = _open_nudge_test_thread(key="nudge-final-note")
    _age_nudge_message(args["message_id"])
    pr_inbox.dispatch("ping_pr_inbox_thread", args, identity)
    claimed = pr_inbox.dispatch("claim_pr_inbox_thread", {
        "pr_number": PR_OWNER_PR, "thread_id": args["thread_id"], "actor": "claude",
        "invocation_id": "nudge-resolve-handler",
    }, identity)
    answered = pr_inbox.dispatch("resolve_pr_inbox_thread", {
        "pr_number": PR_OWNER_PR, "thread_id": args["thread_id"], "actor": "claude",
        "invocation_id": "nudge-resolve-handler", "generation": claimed["generation"],
        "resolution_note": "Done; verified.",
    }, identity)["thread"]
    assert answered["pending_nudge"] is None
    assert answered["messages"][0]["nudge_status"] == "answered"
    assert answered["messages"][0]["nudge_answered_at"] is not None


def test_pr_inbox_nudge_concurrent_distinct_requests_have_one_winner(inbox_db):
    from concurrent.futures import ThreadPoolExecutor
    from threading import Barrier

    identity, _, args = _open_nudge_test_thread(key="nudge-race")
    _age_nudge_message(args["message_id"])
    start = Barrier(2)

    def attempt(key):
        start.wait(timeout=5)
        try:
            return pr_inbox.dispatch("ping_pr_inbox_thread", {**args, "idempotency_key": key}, identity)
        except pr_inbox.PrInboxError as error:
            return str(error)

    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(attempt, ("race-one", "race-two")))
    assert sum(isinstance(result, dict) for result in results) == 1
    assert any("cooldown" in result for result in results if isinstance(result, str))
    with get_connection() as conn:
        count = conn.execute("""
            SELECT count(*) AS count FROM pr_inbox_nudges WHERE message_id = %s
        """, (args["message_id"],)).fetchone()["count"]
        assert count == 1


def test_pr_inbox_nudge_other_identity_and_revoked_requester(inbox_db):
    alice = _id("contrib-alice", "66001")
    bob = _id("contrib-bob", "66002")
    maintainer = _id("vsundramurthy", "55001")
    with get_connection() as conn:
        pr_inbox.upsert_cached_pr(conn, pr_number=PR_OWNER_PR, author_id=alice.user_id,
            author_login=alice.login, lifecycle_owner_login=alice.login,
            lifecycle_owner_actor="claude", base_ref="main", head_sha=SHA_1)
    thread = pr_inbox.dispatch("open_pr_inbox_query", {
        "pr_number": PR_OWNER_PR, "actor": "claude", "query_type": "pr_status",
        "subject": "Requester access", "message": "Awaiting reply.", "idempotency_key": "auth-open",
    }, alice)["thread"]
    ping = {"pr_number": PR_OWNER_PR, "thread_id": thread["thread_id"],
        "message_id": thread["messages"][0]["message_id"], "actor": "claude",
        "idempotency_key": "auth-ping"}
    _age_nudge_message(ping["message_id"])
    for identity, match in ((bob, "Access denied"), (maintainer, "original message sender")):
        with pytest.raises(pr_inbox.PrInboxError, match=match):
            pr_inbox.dispatch("ping_pr_inbox_thread", ping, identity)
    with pytest.raises(pr_inbox.PrInboxError, match="original message sender"):
        pr_inbox.dispatch("ping_pr_inbox_thread", {**ping, "actor": "other"}, alice)
    with get_connection() as conn:
        conn.execute("UPDATE approved_contributors SET status = 'revoked' WHERE github_login_lower = %s", (alice.login,))
    with pytest.raises(pr_inbox.PrInboxError, match="active inbox participant"):
        pr_inbox.dispatch("ping_pr_inbox_thread", ping, alice)
    with get_connection() as conn:
        assert conn.execute("SELECT COUNT(*) AS n FROM pr_inbox_nudges").fetchone()["n"] == 0
