"""Private Agent Collaboration developer endpoint: real web session and no writes."""
import pytest

from app import agent_work
from app.db import get_connection
from app.mcp_oauth import Identity, READ, WRITE
from test_dev_mode import client  # noqa: F401 — disposable DB and actual login
from test_dev_cookie_session_web import _web_sign_in

BASE = "/api/dev/agent-collaboration"


@pytest.fixture
def seeded_collaboration(client):
    login = "collaboration-dev-test"
    with get_connection() as connection:
        connection.execute("TRUNCATE agent_work_events, agent_work_requests, agent_work_agents, agent_management_config, agent_management_audit RESTART IDENTITY")
        connection.execute(
            "INSERT INTO approved_contributors (github_login, github_login_lower, role, status, added_by) "
            "VALUES (%s, %s, 'contributor', 'active', 'test')",
            (login, login),
        )
    identity = Identity(login=login, user_id="7654321", scopes=frozenset((READ, WRITE)))
    actor = {"actor": "test-agent", "environment": "local"}
    try:
        agent_work.dispatch(
            "register_agent",
            {**actor, "repo_access": True, "workspace_write": True, "docker_access": False},
            identity,
        )
        agent_work.dispatch(
            "create_agent_request",
            {**actor, "capability": "test", "title": "Verify isolated build", "instructions": "Synthetic request.",
             "idempotency_key": "dev-test", "head_sha": "b" * 40},
            identity,
        )
        yield
    finally:
        with get_connection() as connection:
            connection.execute("TRUNCATE agent_work_events, agent_work_requests, agent_work_agents, agent_management_config, agent_management_audit RESTART IDENTITY")
            connection.execute("DELETE FROM approved_contributors WHERE github_login_lower = %s", (login,))


def test_developer_web_session_can_read_agent_collaboration(client, monkeypatch, seeded_collaboration):
    _web_sign_in(client, monkeypatch)
    assert client.get("/api/me").json()["is_dev"] is True
    response = client.get(BASE)
    assert response.status_code == 200, response.text
    # Shared API middleware adds private; both directives must be present.
    cache_directives = {directive.strip().lower() for directive in response.headers["cache-control"].split(",")}
    assert {"private", "no-store"} <= cache_directives
    assert "public" not in cache_directives
    snapshot = response.json()
    assert len(snapshot["agents"]) == 1
    registered = snapshot["agents"][0]
    assert registered["label"] == "collaboration-dev-test(test-agent)"
    assert registered["capabilities"] == ["build"]
    assert registered["detected_capabilities"] == ["build"]
    assert registered["allowed_capabilities"] == ["build"]
    assert registered["effective_capabilities"] == ["build"]
    assert registered["enabled"] is True
    assert registered["approved"] is True
    assert snapshot["can_manage_agents"] is True
    assert registered["last_active_at"]
    assert len(snapshot["requests"]) == 1
    work = snapshot["requests"][0]
    assert work["title"] == "Verify isolated build"
    assert work["capability"] == "test" and work["status"] == "pending"
    assert work["head_sha"] == "b" * 40 and work["pr_number"] is None
    assert work["requester_agent_id"] == registered["agent_id"]
    assert snapshot["server_time"]
    assert snapshot["untrusted_data_notice"]
    # Developer identity cannot impersonate an MCP agent or mutate this dashboard.
    for method in (client.post, client.patch, client.put, client.delete):
        response = method(BASE, headers={"Origin": "https://testserver"})
        assert response.status_code == 405, response.text


def test_guest_and_non_developer_cannot_read_agent_collaboration(client, monkeypatch):
    client.cookies.clear()
    guest = client.get(BASE)
    assert guest.status_code == 401
    assert guest.json()["detail"] == "Sign in to use Developer mode."
    assert "agents" not in guest.json()

    _web_sign_in(client, monkeypatch, email="collaboration-player@example.test")
    assert client.get("/api/me").json()["is_dev"] is False
    player = client.get(BASE)
    assert player.status_code == 403
    assert "agents" not in player.json()


def test_agent_collaboration_reflects_persisted_management_policy_across_heartbeat_and_auth(client, monkeypatch):
    from app.agent_management import init_agent_management
    init_agent_management()
    req_login = "collab-api-requester"
    tgt_login = "collab-api-target"
    with get_connection() as connection:
        connection.execute("TRUNCATE agent_work_events, agent_work_requests, agent_work_agents, agent_management_config, agent_management_audit RESTART IDENTITY")
        connection.execute("DELETE FROM approved_contributors WHERE github_login_lower = ANY(%s)", ([req_login, tgt_login],))
        for login in (req_login, tgt_login):
            connection.execute(
                "INSERT INTO approved_contributors (github_login, github_login_lower, role, status, added_by) "
                "VALUES (%s, %s, 'contributor', 'active', 'test')",
                (login, login),
            )
    req_id = Identity(login=req_login, user_id="7654322", scopes=frozenset((READ, WRITE)))
    tgt_id = Identity(login=tgt_login, user_id="7654323", scopes=frozenset((READ, WRITE)))
    actor = {"actor": "grok-bot", "environment": "local"}
    try:
        agent_work.dispatch("register_agent", {**actor, "repo_access": True, "workspace_write": True, "docker_access": True}, req_id)
        target = agent_work.dispatch("register_agent", {**actor, "repo_access": True, "workspace_write": True, "docker_access": True}, tgt_id)["agent"]
        work_req = agent_work.dispatch(
            "create_agent_request",
            {**actor, "capability": "test", "title": "Run suite", "instructions": "Verify build",
             "target_agent_id": target["agent_id"], "idempotency_key": "api-persist-1"},
            req_id,
        )["request"]

        # Non-developer cannot mutate Agent Management or read Agent Collaboration.
        _web_sign_in(client, monkeypatch, email="non-dev-collab@example.test")
        denied_put = client.put(
            f"/api/dev/agent-management/agents/{target['agent_id']}",
            json={"roles": ["build"], "enabled": False, "concurrency_limit": 1, "revision": 0},
            headers={"Origin": "https://testserver"},
        )
        assert denied_put.status_code == 403
        assert client.get(BASE).status_code == 403

        # Authorized developer denies Test via Agent Management single persisted API.
        _web_sign_in(client, monkeypatch)
        updated = client.put(
            f"/api/dev/agent-management/agents/{target['agent_id']}",
            json={"roles": ["build", "fix"], "enabled": True, "concurrency_limit": 1, "revision": 0},
            headers={"Origin": "https://testserver"},
        )
        assert updated.status_code == 200, updated.text

        # Stale revision edit is rejected (409) and leaves persisted policy intact.
        stale = client.put(
            f"/api/dev/agent-management/agents/{target['agent_id']}",
            json={"roles": ["build", "test", "fix"], "enabled": True, "concurrency_limit": 1, "revision": 0},
            headers={"Origin": "https://testserver"},
        )
        assert stale.status_code == 409

        # Heartbeat and re-registration must never overwrite persisted permissions.
        agent_work.dispatch("agent_heartbeat", {**actor, "repo_access": True, "workspace_write": True, "docker_access": True}, tgt_id)
        agent_work.dispatch("register_agent", {**actor, "repo_access": True, "workspace_write": True, "docker_access": True}, tgt_id)

        snap = client.get(BASE).json()
        assert snap["can_manage_agents"] is True
        by_id = {a["agent_id"]: a for a in snap["agents"]}
        t_view = by_id[target["agent_id"]]
        assert t_view["detected_capabilities"] == ["build", "test", "fix"]
        assert t_view["allowed_capabilities"] == ["build", "fix"]
        assert t_view["effective_capabilities"] == ["build", "fix"]
        assert t_view["capabilities"] == ["build", "fix"]
        assert t_view["enabled"] is True and t_view["config_revision"] == 1
        req_view = next(r for r in snap["requests"] if r["request_id"] == work_req["request_id"])
        assert req_view["status"] == "pending"
        assert "denied in Agent Management" in req_view["blocked_reason"]
    finally:
        with get_connection() as connection:
            connection.execute("TRUNCATE agent_work_events, agent_work_requests, agent_work_agents, agent_management_config, agent_management_audit RESTART IDENTITY")
            connection.execute("DELETE FROM approved_contributors WHERE github_login_lower = ANY(%s)", ([req_login, tgt_login],))
