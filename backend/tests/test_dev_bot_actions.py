"""Developer read API for the bot action catalog (Feedback #299)."""
import pytest

from app.db import get_connection
from test_dev_mode import client, dev, _bearer, _sign_in  # noqa: F401 - shared real login fixtures

BASE = "/api/dev/agent-communication/actions"


def test_catalog_requires_developer(client, dev, monkeypatch):
    assert client.get(BASE).status_code == 401
    player = _bearer(_sign_in(client, monkeypatch, email="player@example.com"))
    assert client.get(BASE, headers=player).status_code == 403


def test_catalog_lists_seeded_actions_requests_and_audit(client, dev):
    with get_connection() as connection:
        connection.execute("TRUNCATE bot_action_request_events, bot_action_requests RESTART IDENTITY CASCADE")
        request_id = connection.execute("""
            INSERT INTO bot_action_requests (action_id, requester_id, requester_login, requester_actor,
                requester_bot_type, pr_number, reason, idempotency_key, details)
            VALUES ('vercel_deploy', '202', 'second-writer', 'chatgpt', 'contributor', 12, 'Blocks queue', 'k1', 'Exact change')
            RETURNING request_id
        """).fetchone()["request_id"]
        connection.execute("""
            INSERT INTO bot_action_request_events (request_id, from_status, to_status, actor_login, actor_bot_type, note)
            VALUES (%s, NULL, 'pending', 'second-writer', 'contributor', 'Blocks queue')
        """, (request_id,))
    response = client.get(BASE, headers=dev)
    assert response.status_code == 200, response.text
    assert response.headers["cache-control"] == "private, no-store"
    body = response.json()
    assert {c["category_id"] for c in body["categories"]} >= {"ci_queue_priority", "vercel_deploys"}
    assert any(a["action_id"] == "vercel_deploy" for a in body["actions"])
    assert not any(a["action_id"] == "ci_rerun_infra" for a in body["actions"])
    assert body["requests"][0]["audit"][0]["to_status"] == "pending"
    assert body["requests"][0]["details"] == "Exact change"
    assert body["request_counts"]["pending"] == 1
    assert client.get(BASE + "?limit=0", headers=dev).status_code == 422


def test_reads_never_run_ddl(client, dev, monkeypatch):
    statements = []
    original = get_connection

    class Spy:
        def __init__(self, connection):
            self._connection = connection

        def execute(self, query, *args, **kwargs):
            statements.append(str(query))
            return self._connection.execute(query, *args, **kwargs)

        def __getattr__(self, name):
            return getattr(self._connection, name)

    from contextlib import contextmanager
    import app.bot_actions as bot_actions

    @contextmanager
    def spy():
        with original() as connection:
            yield Spy(connection)

    monkeypatch.setattr(bot_actions, "get_connection", spy)
    assert client.get(BASE, headers=dev).status_code == 200
    assert statements and not any(s.lstrip().upper().startswith(("CREATE", "ALTER", "DROP")) for s in statements)


def test_catalog_counts_all_requests_and_filters_before_limiting(client, dev):
    with get_connection() as connection:
        connection.execute("TRUNCATE bot_action_request_events, bot_action_requests RESTART IDENTITY CASCADE")
        old = connection.execute("""
            INSERT INTO bot_action_requests (action_id, requester_id, requester_login, requester_actor,
                requester_bot_type, reason, status, idempotency_key, created_at)
            VALUES ('vercel_deploy', '202', 'second-writer', 'chatgpt', 'contributor',
                    'Older pending request', 'pending', 'old', clock_timestamp() - interval '1 day')
            RETURNING request_id
        """).fetchone()["request_id"]
        connection.execute("""
            INSERT INTO bot_action_requests (action_id, requester_id, requester_login, requester_actor,
                requester_bot_type, reason, status, idempotency_key)
            SELECT 'vercel_deploy', '202', 'second-writer', 'chatgpt', 'contributor',
                   'Completed request', 'done', 'done-' || n
            FROM generate_series(1, 101) AS n
        """)
    recent = client.get(BASE, headers=dev)
    assert recent.status_code == 200, recent.text
    body = recent.json()
    assert len(body["requests"]) == 100
    assert body["request_counts"] == {"pending": 1, "accepted": 0, "done": 101, "declined": 0}
    pending = client.get(BASE + "?status=pending", headers=dev)
    assert pending.status_code == 200, pending.text
    assert [r["request_id"] for r in pending.json()["requests"]] == [old]
    assert pending.json()["request_counts"] == body["request_counts"]
    assert client.get(BASE + "?status=unknown", headers=dev).status_code == 422
