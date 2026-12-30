"""Tests for Developer > Agent Communication API: auth, KPIs, filters, stale-head, and bot insights."""
from datetime import datetime, timedelta, timezone
import json

import pytest

from app import bot_collaboration as collab, pr_inbox
from app.db import get_connection
from test_dev_mode import client, dev, _bearer, _sign_in  # noqa: F401 - shared real login fixtures
from test_pr_inbox import inbox_db, _id  # noqa: F401 - shared disposable inbox fixture

BASE = "/api/dev/agent-communication"
SHA_A = "a" * 40
SHA_B = "b" * 40
SHA_C = "c" * 40


@pytest.fixture
def collab_db(client, monkeypatch):
    """Ensure clean bot collaboration and PR cache tables for each test."""
    collab.init_bot_collaboration()
    with get_connection() as conn:
        conn.execute("TRUNCATE bot_collaboration_requests RESTART IDENTITY CASCADE")
        if conn.execute("SELECT to_regclass('pr_lifecycle_jobs') AS t").fetchone()["t"]:
            conn.execute("DELETE FROM pr_lifecycle_jobs WHERE pr_number BETWEEN 9001 AND 9099")
        owners = conn.execute("SELECT id, role, status FROM approved_contributors").fetchall()
    monkeypatch.delenv("BOT_COLLAB_MAINTAINER_GITHUB_ID", raising=False)
    try:
        yield
    finally:
        with get_connection() as conn:
            conn.execute("DELETE FROM approved_contributors WHERE github_login_lower = 'dashboard-test-owner'")
            for row in owners:
                conn.execute(
                    "UPDATE approved_contributors SET role = %s, status = %s WHERE id = %s",
                    (row["role"], row["status"], row["id"]),
                )
            conn.execute("TRUNCATE bot_collaboration_requests RESTART IDENTITY CASCADE")
            if conn.execute("SELECT to_regclass('pr_lifecycle_jobs') AS t").fetchone()["t"]:
                conn.execute("DELETE FROM pr_lifecycle_jobs WHERE pr_number BETWEEN 9001 AND 9099")


def _insert_request(
    conn,
    *,
    requester_id="2001",
    requester_login="vsundramurthy",
    actor="chatgpt",
    pr_number=9001,
    request_head_sha=SHA_A,
    topic="review_blocker",
    question="Is this PR blocked on anything?",
    idempotency_key="key-1",
    created_at=None,
    generation=0,
    invocation_id=None,
    claimed_at=None,
    lease_expires_at=None,
    response=None,
    observed_head_sha=None,
    responder_id=None,
    responder_login=None,
    replied_at=None,
):
    now = datetime.now(timezone.utc)
    created_at = created_at or now
    return conn.execute(
        """
        INSERT INTO bot_collaboration_requests (
            requester_id, requester_login, actor, pr_number, request_head_sha,
            topic, question, idempotency_key, created_at, generation,
            invocation_id, claimed_at, lease_expires_at, response,
            observed_head_sha, responder_id, responder_login, replied_at
        )
        VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
        RETURNING request_id
        """,
        (
            requester_id, requester_login, actor, pr_number, request_head_sha,
            topic, question, idempotency_key, created_at, generation,
            invocation_id, claimed_at, lease_expires_at, response,
            observed_head_sha, responder_id, responder_login, replied_at,
        ),
    ).fetchone()["request_id"]


def test_dev_auth_enforced_on_agent_communication(client, dev, monkeypatch, collab_db):
    """Only allowlisted developers may read Agent Communication; guests and players get 401/403."""
    assert client.get(BASE).status_code == 401

    player = _bearer(_sign_in(client, monkeypatch, email="player@example.com"))
    assert client.get(BASE, headers=player).status_code == 403

    monkeypatch.setenv("DEV_MODE_EMAILS", "other-dev@example.test")
    assert client.get(BASE, headers=dev).status_code == 403


def test_empty_and_unconfigured_mailbox_state(client, dev, monkeypatch, collab_db):
    """Empty mailbox returns zeroed KPIs and reflects live active Owner roles."""
    with get_connection() as conn:
        conn.execute("UPDATE approved_contributors SET status = 'revoked' WHERE role = 'owner'")
    # The legacy environment variable must not make an unconfigured mailbox healthy.
    monkeypatch.setenv("BOT_COLLAB_MAINTAINER_GITHUB_ID", "987654")
    res = client.get(BASE, headers=dev)
    assert res.status_code == 200, res.text
    body = res.json()
    assert body["summary"]["total_in_window"] == 0
    assert body["summary"]["open_count"] == 0
    assert body["summary"]["mailbox_health"]["maintainer_configured"] is False
    assert body["summary"]["mailbox_health"]["status"] == "unconfigured"
    assert body["summary"]["mailbox_health"]["maintainer_login"] == "Unassigned"
    assert body["inquiries"] == []
    assert body["insights"]["bots"] == []
    assert len(body["insights"]["topics"]) == 5

    monkeypatch.delenv("BOT_COLLAB_MAINTAINER_GITHUB_ID", raising=False)
    with get_connection() as conn:
        conn.execute(
            """
            INSERT INTO approved_contributors (github_login, github_login_lower, role, status, added_by)
            VALUES ('dashboard-test-owner', 'dashboard-test-owner', 'owner', 'active', 'test')
            """
        )
        _insert_request(conn)
    res2 = client.get(BASE, headers=dev)
    assert res2.status_code == 200
    body2 = res2.json()
    assert body2["summary"]["mailbox_health"]["maintainer_configured"] is True
    assert body2["summary"]["mailbox_health"]["status"] == "healthy"
    assert body2["summary"]["mailbox_health"]["maintainer_login"] == "dashboard-test-owner"
    assert body2["inquiries"][0]["target_label"] == "dashboard-test-owner"

    with get_connection() as conn:
        conn.execute("UPDATE approved_contributors SET role = 'contributor' WHERE github_login_lower = 'dashboard-test-owner'")
    res3 = client.get(BASE, headers=dev)
    assert res3.status_code == 200
    assert res3.json()["summary"]["mailbox_health"]["status"] == "unconfigured"


def test_invalid_query_params_rejected(client, dev, collab_db):
    """Invalid window, status, or topic query parameters return HTTP 400."""
    assert client.get(f"{BASE}?window=99d", headers=dev).status_code == 400
    assert client.get(f"{BASE}?status=bogus", headers=dev).status_code == 400
    assert client.get(f"{BASE}?topic=unknown", headers=dev).status_code == 400


def test_kpi_aggregation_filtering_stale_head_and_insights(client, dev, collab_db):
    """Aggregates open/claimed/resolved/expired KPIs, stale-head status, filters, and bot insights."""
    now = datetime.now(timezone.utc)
    with get_connection() as conn:
        # 1. Open inquiry waiting > 30m
        _insert_request(
            conn,
            actor="chatgpt",
            pr_number=9001,
            request_head_sha=SHA_A,
            topic="review_blocker",
            question="Blocked on security check?",
            idempotency_key="k-open-old",
            created_at=now - timedelta(minutes=45),
        )
        # 2. Open inquiry with expired lease (reclaimable)
        _insert_request(
            conn,
            actor="claude",
            requester_id="2002",
            requester_login="colleague",
            pr_number=9002,
            request_head_sha=SHA_A,
            topic="clarify_review",
            question="Clarify the CSS rule?",
            idempotency_key="k-lease-expired",
            created_at=now - timedelta(minutes=20),
            generation=1,
            invocation_id="inv-stale",
            claimed_at=now - timedelta(minutes=15),
            lease_expires_at=now - timedelta(minutes=5),
        )
        # 3. Actively claimed inquiry
        _insert_request(
            conn,
            actor="chatgpt",
            pr_number=9003,
            request_head_sha=SHA_A,
            topic="pr_status",
            question="Status on PR 9003?",
            idempotency_key="k-claimed",
            created_at=now - timedelta(minutes=8),
            generation=1,
            invocation_id="inv-live",
            claimed_at=now - timedelta(minutes=2),
            lease_expires_at=now + timedelta(minutes=8),
        )
        # 4. Resolved inquiry (response time = 180s, head moved before reply, then moved after reply via cache)
        _insert_request(
            conn,
            actor="chatgpt",
            pr_number=9004,
            request_head_sha=SHA_A,
            topic="review_blocker",
            question="Ready after fix?",
            idempotency_key="k-resolved-1",
            created_at=now - timedelta(hours=2),
            generation=1,
            invocation_id="inv-done-1",
            claimed_at=now - timedelta(hours=2) + timedelta(seconds=30),
            lease_expires_at=None,
            response="Looks good once CI finishes.",
            observed_head_sha=SHA_B,
            responder_id="123456",
            responder_login="jayeshvenkat",
            replied_at=now - timedelta(hours=2) + timedelta(seconds=180),
        )
        # 5. Expired inquiry (8 days old)
        _insert_request(
            conn,
            actor="claude",
            requester_id="2002",
            requester_login="colleague",
            pr_number=9005,
            request_head_sha=SHA_A,
            topic="review_timing",
            question="When is next review window?",
            idempotency_key="k-expired",
            created_at=now - timedelta(days=8),
        )

        # Seed cached PR head in pr_lifecycle_jobs for 9004 (moved after reply) and 9001 (moved since ask)
        if conn.execute("SELECT to_regclass('pr_lifecycle_jobs') AS t").fetchone()["t"]:
            for pr_num, sha in ((9004, SHA_C), (9001, SHA_B)):
                conn.execute(
                    """
                    INSERT INTO pr_lifecycle_jobs (
                        pr_number, job_type, feedback_id, owner_login, actor,
                        head_sha, eligible_at, generation
                    )
                    VALUES (%s, 'ready_for_review', 271, 'vsundramurthy', 'chatgpt', %s, %s, 1)
                    ON CONFLICT (pr_number, job_type) DO UPDATE SET head_sha = EXCLUDED.head_sha
                    """,
                    (pr_num, sha, now),
                )

    # Query window=30d so all 5 rows are included
    res = client.get(f"{BASE}?window=30d", headers=dev)
    assert res.status_code == 200, res.text
    data = res.json()

    summary = data["summary"]
    assert summary["total_in_window"] == 5
    assert summary["open_count"] == 2
    assert summary["open_over_30m_count"] == 1
    assert summary["claimed_count"] == 1
    assert summary["expired_lease_count"] == 1
    assert summary["resolved_count"] == 1
    assert summary["expired_count"] == 1
    assert summary["median_response_seconds"] == 180
    assert summary["mailbox_health"]["status"] == "warning"

    by_pr = {item["pr_number"]: item for item in data["inquiries"]}
    assert by_pr[9001]["waiting_over_30m"] is True
    assert by_pr[9001]["stale_head_status"] == "moved_since_ask"
    assert by_pr[9002]["lease_expired_reclaimable"] is True
    assert by_pr[9003]["status"] == "claimed"
    assert by_pr[9004]["status"] == "resolved"
    assert by_pr[9004]["stale_head_status"] == "moved_after_reply"
    assert by_pr[9004]["audit"]["generation"] == 1
    assert by_pr[9005]["status"] == "expired"

    # Bot insights
    bots = {b["actor"]: b for b in data["insights"]["bots"]}
    assert bots["chatgpt"]["total_asks"] == 3
    assert bots["chatgpt"]["resolved_count"] == 1
    assert bots["chatgpt"]["active_open_count"] == 2  # 9001 (open) + 9003 (claimed)
    assert bots["chatgpt"]["top_topic"] == "review_blocker"
    assert bots["chatgpt"]["median_wait_seconds"] == 180
    assert bots["claude"]["expired_count"] == 1

    # Topic breakdown
    topics = {t["topic"]: t for t in data["insights"]["topics"]}
    assert topics["review_blocker"]["count"] == 2
    assert topics["review_blocker"]["share_pct"] == 40.0

    # Filters
    f_status = client.get(f"{BASE}?window=30d&status=claimed", headers=dev).json()
    assert [i["pr_number"] for i in f_status["inquiries"]] == [9003]
    # Summary still reflects the whole window so filter cards stay informative
    assert f_status["summary"]["open_count"] == 2

    f_pr = client.get(f"{BASE}?window=30d&pr_number=9004", headers=dev).json()
    assert [i["pr_number"] for i in f_pr["inquiries"]] == [9004]

    f_actor = client.get(f"{BASE}?window=30d&actor=claude&topic=clarify_review", headers=dev).json()
    assert [i["pr_number"] for i in f_actor["inquiries"]] == [9002]


def test_near_cap_warning_detected(client, dev, collab_db):
    """Accounts with >= 8 active open/claimed inquiries out of 10 surface in mailbox_health.accounts_near_cap."""
    now = datetime.now(timezone.utc)
    with get_connection() as conn:
        for idx in range(8):
            _insert_request(
                conn,
                requester_id="3001",
                requester_login="busybot",
                actor="chatgpt",
                pr_number=9010 + idx,
                idempotency_key=f"cap-{idx}",
                created_at=now - timedelta(minutes=idx + 1),
            )
    res = client.get(f"{BASE}?window=24h", headers=dev)
    assert res.status_code == 200
    health = res.json()["summary"]["mailbox_health"]
    assert health["status"] == "warning"
    assert len(health["accounts_near_cap"]) == 1
    assert health["accounts_near_cap"][0]["requester_login"] == "busybot"
    assert health["accounts_near_cap"][0]["active_count"] == 8


def test_dev_inbox_nudge_metadata_remains_on_original_message(client, dev, inbox_db, monkeypatch):
    """Developer GET exposes amber/answered/neutral history without extra messages or write access."""
    maintainer = _id("vsundramurthy", "55001")
    pr_number = 9520

    def create_nudged_thread(key):
        thread = pr_inbox.dispatch(
            "open_pr_inbox_query",
            {
                "pr_number": pr_number,
                "actor": "chatgpt",
                "query_type": "pr_status",
                "subject": f"Nudge visual test {key}",
                "message": "Please review this PR.",
                "idempotency_key": f"nudge-dev-open-{key}",
            },
            maintainer,
        )["thread"]
        message_id = thread["messages"][0]["message_id"]
        with get_connection() as conn:
            conn.execute(
                "UPDATE pr_inbox_messages SET created_at = clock_timestamp() - INTERVAL '11 minutes' WHERE message_id = %s",
                (message_id,),
            )
        pr_inbox.dispatch(
            "ping_pr_inbox_thread",
            {
                "pr_number": pr_number,
                "thread_id": thread["thread_id"],
                "message_id": message_id,
                "actor": "chatgpt",
                "idempotency_key": f"nudge-dev-ping-{key}",
            },
            maintainer,
        )
        return thread["thread_id"], message_id

    answered_thread, original_id = create_nudged_thread("answered")
    resolved_thread, resolved_id = create_nudged_thread("resolved")
    url = f"{BASE}?pr_number={pr_number}"

    def read_threads():
        response = client.get(url, headers=dev)
        assert response.status_code == 200, response.text
        return {
            thread["thread_id"]: thread
            for thread in response.json()["pr_inboxes"][0]["threads"]
        }

    before = read_threads()[answered_thread]["messages"]
    assert len(before) == 1
    pending = before[0]
    assert pending["message_id"] == original_id
    assert pending["nudge_count"] == 1
    assert pending["nudge_status"] == "pending"
    assert pending["last_nudged_at"] is not None
    assert pending["nudge_answered_at"] is None

    # A response by the opposite actor turns the original reminder green.
    pr_inbox.dispatch(
        "reply_pr_inbox_thread",
        {
            "pr_number": pr_number,
            "thread_id": answered_thread,
            "actor": "claude",
            "message": "Review confirmed.",
            "idempotency_key": "nudge-dev-answer",
        },
        maintainer,
    )
    # Resolving with no reply is not a green answer.
    pr_inbox.dispatch(
        "resolve_pr_inbox_thread",
        {"pr_number": pr_number, "thread_id": resolved_thread, "actor": "chatgpt"},
        maintainer,
    )

    after = read_threads()
    messages = after[answered_thread]["messages"]
    assert len(messages) == 2
    assert messages[0]["message_id"] == original_id
    assert messages[0]["nudge_count"] == 1
    assert messages[0]["last_nudged_at"] == pending["last_nudged_at"]
    assert messages[0]["nudge_status"] == "answered"
    assert messages[0]["nudge_answered_at"] == messages[1]["created_at"]
    assert not messages[1]["nudge_count"]
    assert messages[1]["nudge_status"] is None
    closed = after[resolved_thread]["messages"]
    assert len(closed) == 1 and closed[0]["message_id"] == resolved_id
    assert closed[0]["nudge_status"] == "resolved"
    assert closed[0]["nudge_answered_at"] is None

    # The Developer viewer remains read-only, and a normal player cannot see the nudges.
    assert client.post(BASE, headers=dev, json={"thread_id": answered_thread}).status_code == 405
    player = _bearer(_sign_in(client, monkeypatch, email="player@example.com"))
    assert client.get(url, headers=player).status_code == 403
