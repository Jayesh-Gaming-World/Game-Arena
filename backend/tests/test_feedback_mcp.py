import base64
import hashlib
import json
from urllib.parse import parse_qs, urlsplit

import httpx
import pytest
from fastapi.testclient import TestClient

from app import db, mcp_oauth
from app.main import app

pytestmark = pytest.mark.reuse_schema

ORIGIN = "https://testserver"
RESOURCE = ORIGIN + "/mcp"
REDIRECT = "https://chatgpt.com/connector_platform_oauth_redirect"
VERIFIER = "v" * 64
CHALLENGE = base64.urlsafe_b64encode(hashlib.sha256(VERIFIER.encode()).digest()).rstrip(b"=").decode()
EXPECTED_AGENT_WORK_TOOLS = {
    "register_agent", "agent_heartbeat", "list_agents", "list_agent_requests", "get_agent_request",
    "create_agent_request", "claim_agent_request", "renew_agent_claim", "update_agent_request",
    "submit_agent_result", "release_agent_request", "close_agent_request",
}
EXPECTED_WRITER_TOOLS = EXPECTED_AGENT_WORK_TOOLS | {
    "get_agent_management_policy", "list_eligible_pr_jobs",
    "who_am_i", "list_feedback", "list_lessons", "create_feedback", "triage_feedback", "close_feedback",
    "list_pr_workflow", "sync_pr_workflow", "list_dev_lifecycle_log", "list_pr_jobs", "get_pr_job", "claim_pr_job", "renew_pr_claim", "release_pr_claim",
    "complete_pr_job", "begin_pr_action", "finish_pr_action", "retry_pr_action",
    "ask_maintainer", "get_request_status", "list_my_requests",
    "list_pr_inbox_query_types", "open_pr_inbox_query", "reply_pr_inbox_thread", "ping_pr_inbox_thread",
    "read_pr_inbox", "resolve_pr_inbox_thread", "list_my_pr_inboxes",
    "get_review_knowledge",
    "ci_queue_state", "ci_queue_heartbeat", "list_ci_queue_work_orders",
    # Bot action catalog (Feedback #299). Admin-only tools appear only for active Owners.
    "register_bot", "publish_bot_action", "list_bot_actions", "list_action_categories",
    "list_admin_actions", "request_admin_action", "list_admin_action_requests",
}
EXPECTED_OWNER_TOOLS = EXPECTED_WRITER_TOOLS | {
    "register_setting", "get_setting_status", "set_unprotected_setting",
    "claim_distributed_review", "renew_distributed_review", "submit_distributed_review_verdict",
    "release_distributed_review", "get_distributed_review", "list_distributed_reviews", "list_distributed_review_candidates",
    "dismiss_distributed_review_verdict", "reserve_distributed_merge", "renew_distributed_merge", "reserve_maintainer_merge", "reconcile_distributed_merge",
    "list_maintainer_apps", "list_maintainer_inbox", "claim_request", "reply_to_request", "record_review_learning",
    "claim_pr_inbox_thread", "list_handler_pr_inbox_threads", "publish_pr_inbox_query_type",
    "claim_ci_queue_work_order", "finish_ci_queue_work_order", "record_ci_queue_decision",
    "publish_ci_queue_observation", "list_repair_delegations", "cancel_pr_action", "close_obsolete_feedback",
    # Bot action catalog admin tools are visible to the live database Owner.
    "add_action_category", "update_admin_action_request",
}
ENV = {
    "GITHUB_MCP_CLIENT_ID": "gh-client",
    "GITHUB_MCP_CLIENT_SECRET": "gh-secret",
    "FEEDBACK_MCP_TOKEN_SECRET": "s" * 48,
    "FEEDBACK_MCP_WRITERS": " JayeshVenkat , second-writer",
    "FEEDBACK_MCP_READERS": "ReaderDev",
}


@pytest.fixture()
def github(monkeypatch):
    """Stand in for GitHub. Set github['login'] to choose who signs in."""
    who = {"login": "jayeshvenkat", "id": 101, "sent": None}

    def fake_post(url, **kwargs):
        assert url == "https://github.com/login/oauth/access_token"
        assert kwargs["headers"]["Accept"] == "application/json"
        who["sent"] = kwargs["data"]
        return httpx.Response(200, json={"access_token": "gho_test"}, request=httpx.Request("POST", url))

    def fake_get(url, **kwargs):
        assert url == "https://api.github.com/user"
        assert kwargs["headers"]["Authorization"] == "Bearer gho_test"
        return httpx.Response(200, json={"login": who["login"], "id": who["id"]},
                              request=httpx.Request("GET", url))

    monkeypatch.setattr(mcp_oauth.httpx, "post", fake_post)
    monkeypatch.setattr(mcp_oauth.httpx, "get", fake_get)
    return who


@pytest.fixture()
def client(disposable_database, api_database, monkeypatch, github):
    for name, value in ENV.items():
        monkeypatch.setenv(name, value)
    monkeypatch.delenv("FEEDBACK_MCP_PUBLIC_ORIGIN", raising=False)
    monkeypatch.delenv("BOT_COLLAB_MAINTAINER_GITHUB_ID", raising=False)
    monkeypatch.delenv("CI_QUEUE_TEAM_LOGINS", raising=False)
    with api_database(seed_contributors=True) as connection:
        connection.execute(
            "TRUNCATE login_limits, feedback, private_feedback, mcp_oauth_clients, mcp_oauth_states, "
            "mcp_oauth_codes, mcp_oauth_refresh_tokens, mcp_oauth_actors RESTART IDENTITY CASCADE"
        )
        connection.execute("TRUNCATE pr_lifecycle_jobs, pr_workflow, dev_lifecycle_log, pr_workflow_hints")
        for test_login in ("second-writer", "ReaderDev"):
            connection.execute(
                "INSERT INTO approved_contributors (github_login, github_login_lower, role, status, added_by) "
                "VALUES (%s, %s, 'contributor', 'active', 'test') "
                "ON CONFLICT (github_login_lower) DO UPDATE SET status = 'active', revoked_at = NULL",
                (test_login, test_login.lower()),
            )
    with TestClient(app, base_url=ORIGIN) as test_client:
        yield test_client


def register(client, redirect=REDIRECT, name="grok-bot"):
    response = client.post("/oauth/register", json={"redirect_uris": [redirect], "client_name": name})
    assert response.status_code == 201, response.text
    return response.json()["client_id"]


def authorize(client, client_id, **overrides):
    params = {"response_type": "code", "client_id": client_id, "redirect_uri": REDIRECT,
              "code_challenge": CHALLENGE, "code_challenge_method": "S256", "state": "app-state",
              "resource": RESOURCE, **overrides}
    params = {key: value for key, value in params.items() if value is not None}
    return client.get("/oauth/authorize", params=params, follow_redirects=False)


def query(url):
    return {key: values[0] for key, values in parse_qs(urlsplit(url).query).items()}


def callback(client, started):
    state = query(started.headers["location"])["state"]
    return client.get("/oauth/github/callback", params={"code": "gh-code", "state": state},
                      follow_redirects=False)


def approve(client, page, decision="allow", actor="grok-bot", *, shared=False):
    consent = page.text.split("name='consent' value='")[1].split("'")[0]
    fields = {"consent": consent, "decision": decision}
    if shared:
        fields["shared_profiles"] = "yes"
    if actor is not None:
        fields["actor"] = actor
    return client.post("/oauth/consent", data=fields,
                       headers={"Origin": ORIGIN}, follow_redirects=False)


def get_code(client, client_id, *, actor="grok-bot", decision="allow", **overrides):
    page = callback(client, authorize(client, client_id, **overrides))
    assert page.status_code == 200, page.text
    done = approve(client, page, decision=decision, actor=actor)
    assert done.status_code == 302, done.text
    return query(done.headers["location"])["code"]


def exchange(client, app_id, code, **overrides):
    return client.post("/oauth/token", data={
        "grant_type": "authorization_code", "code": code, "client_id": app_id,
        "redirect_uri": REDIRECT, "code_verifier": VERIFIER, "resource": RESOURCE, **overrides})


def refresh(client, client_id, token, **extra):
    return client.post("/oauth/token", data={
        "grant_type": "refresh_token", "refresh_token": token, "client_id": client_id, **extra})


def sign_in(client, github, login="jayeshvenkat", *, actor="grok-bot", **overrides):
    github["login"] = login
    client_id = register(client, name=actor)
    response = exchange(client, client_id, get_code(client, client_id, actor=actor, **overrides))
    assert response.status_code == 200, response.text
    return client_id, response.json()


def rpc(client, token, method, params=None, headers=None):
    body = {"jsonrpc": "2.0", "id": 1, "method": method}
    if params is not None:
        body["params"] = params
    return client.post("/mcp", json=body,
                       headers={"Authorization": f"Bearer {token}", **(headers or {})})


def call(client, token, name, **arguments):
    response = rpc(client, token, "tools/call", {"name": name, "arguments": arguments})
    assert response.status_code == 200, response.text
    return response.json()["result"]


def add_report(client, message="Cricket Smash ball clips the bat", kind="bug"):
    response = client.post("/api/feedback/private", headers={"Origin": ORIGIN}, json={
        "kind": kind, "message": message, "platform": "web", "player_name": "Sam"})
    assert response.status_code == 201, response.text
    return response.json()["id"]


def test_discovery_documents(client, monkeypatch):
    for path in ("/.well-known/oauth-protected-resource", "/.well-known/oauth-protected-resource/mcp"):
        assert client.get(path).json() == {
            "resource": RESOURCE, "authorization_servers": [ORIGIN],
            "scopes_supported": ["feedback:read", "feedback:write", "offline_access"],
            "bearer_methods_supported": ["header"]}
    server = client.get("/.well-known/oauth-authorization-server").json()
    assert server["issuer"] == ORIGIN
    for key, path in (("authorization", "authorize"), ("token", "token"), ("registration", "register")):
        assert server[f"{key}_endpoint"] == f"{ORIGIN}/oauth/{path}"
    assert server["code_challenge_methods_supported"] == ["S256"]
    assert server["client_id_metadata_document_supported"] is True
    assert server["authorization_response_iss_parameter_supported"] is True

    forwarded = {"X-Forwarded-Proto": "https", "X-Forwarded-Host": "arena.example"}
    assert client.get("/.well-known/oauth-protected-resource",
                      headers=forwarded).json()["resource"] == "https://arena.example/mcp"
    monkeypatch.setenv("FEEDBACK_MCP_PUBLIC_ORIGIN", "https://fixed.example/")
    assert client.get("/.well-known/oauth-protected-resource",
                      headers=forwarded).json()["resource"] == "https://fixed.example/mcp"


def test_unauthenticated_requests_get_a_challenge(client):
    for headers in ({}, {"Authorization": "Bearer nonsense"}, {"Authorization": "Basic abc"}):
        response = client.post("/mcp", json={"jsonrpc": "2.0", "id": 1, "method": "ping"}, headers=headers)
        assert response.status_code == 401
        challenge = response.headers["www-authenticate"]
        assert challenge.startswith(
            f'Bearer resource_metadata="{ORIGIN}/.well-known/oauth-protected-resource", ')
        assert 'scope="feedback:read feedback:write"' in challenge
    assert client.get("/mcp").status_code == 405
    assert client.delete("/mcp").status_code == 204


@pytest.mark.parametrize("missing", [
    "GITHUB_MCP_CLIENT_ID", "GITHUB_MCP_CLIENT_SECRET", "FEEDBACK_MCP_TOKEN_SECRET", "allowlists",
    "short-secret"])
def test_fails_closed_without_configuration(client, github, monkeypatch, missing):
    client_id, tokens = sign_in(client, github)
    if missing == "allowlists":
        monkeypatch.setenv("FEEDBACK_MCP_WRITERS", " , ")
        monkeypatch.delenv("FEEDBACK_MCP_READERS")
    elif missing == "short-secret":
        monkeypatch.setenv("FEEDBACK_MCP_TOKEN_SECRET", "s" * 31)
    else:
        monkeypatch.delenv(missing)
    assert rpc(client, tokens["access_token"], "tools/list").status_code == 503
    assert client.post("/oauth/register", json={"redirect_uris": [REDIRECT]}).status_code == 503
    assert authorize(client, client_id).status_code == 503
    assert refresh(client, client_id, tokens["refresh_token"]).status_code == 503


def test_registration_validates_redirect_uris(client):
    for good in (REDIRECT, "http://localhost:8787/callback", "http://127.0.0.1:5000/cb",
                 "https://www.cursor.com/agents/mcp/oauth/callback",
                 "cursor://anysphere.cursor-mcp/oauth/callback"):
        register(client, good)
    for bad in ("http://evil.example/cb", "javascript:alert(1)", "https://a.example/#x",
                "https://user@a.example/", "http://localhost.evil.example/", "other://x",
                "https://a.example/a b", "https://a.example\\@b.example/"):
        response = client.post("/oauth/register", json={"redirect_uris": [bad]})
        assert response.json()["error"] == "invalid_redirect_uri", bad
    assert client.post("/oauth/register", json={"redirect_uris": []}).status_code == 400
    assert client.post("/oauth/register", content=b"not json").status_code == 400
    body = client.post("/oauth/register", json={
        "redirect_uris": [REDIRECT], "token_endpoint_auth_method": "client_secret_post"}).json()
    assert body["token_endpoint_auth_method"] == "none" and "client_secret" not in body
    assert body["grant_types"] == ["authorization_code", "refresh_token"]


def test_authorize_validates_the_request(client):
    client_id = register(client)
    # Unverified targets are never redirected to.
    for overrides in ({"client_id": "mcp_unknown"}, {"redirect_uri": "https://evil.example/cb"}):
        response = authorize(client, overrides.pop("client_id", client_id), **overrides)
        assert response.status_code == 400 and "location" not in response.headers
    for overrides, error in (
        ({"response_type": "token"}, "unsupported_response_type"),
        ({"code_challenge_method": "plain"}, "invalid_request"),
        ({"code_challenge": None}, "invalid_request"),
        ({"state": None}, "invalid_request"),
        ({"resource": "https://other.example/mcp"}, "invalid_target"),
        ({"scope": "admin"}, "invalid_scope"),
    ):
        location = authorize(client, client_id, **overrides).headers["location"]
        assert location.startswith(REDIRECT) and query(location)["error"] == error, overrides
        assert query(location)["iss"] == ORIGIN
    started = authorize(client, client_id, resource=ORIGIN)
    location = started.headers["location"]
    assert location.startswith("https://github.com/login/oauth/authorize?")
    assert query(location)["scope"] == "read:user"
    assert query(location)["redirect_uri"] == ORIGIN + "/oauth/github/callback"
    cookie = started.headers["set-cookie"].lower()
    assert "httponly" in cookie and "secure" in cookie and "samesite=lax" in cookie


def test_loopback_port_may_change(client, github):
    client_id = register(client, "http://localhost:8787/callback")
    ok = authorize(client, client_id, redirect_uri="http://localhost:51234/callback")
    assert ok.status_code == 302 and "github.com" in ok.headers["location"]
    assert authorize(client, client_id, redirect_uri="http://localhost:8787/other").status_code == 400


def test_sign_in_and_consent(client, github):
    client_id = register(client, name="<script>x</script>")
    started = authorize(client, client_id)
    page = callback(client, started)
    assert page.status_code == 200 and "location" not in page.headers
    assert "&lt;script&gt;" in page.text and "<script>" not in page.text
    assert "https://chatgpt.com" in page.text and "read and change" in page.text
    assert github["sent"]["client_secret"] == "gh-secret"
    assert callback(client, started).status_code == 400  # state is single use
    done = approve(client, page, actor="human")
    assert done.headers["location"].startswith(REDIRECT)
    result = query(done.headers["location"])
    assert result["state"] == "app-state" and result["iss"] == ORIGIN and result["code"]
    assert approve(client, page).status_code == 400  # approval is single use

    denied = approve(client, callback(client, authorize(client, client_id)), "deny")
    assert query(denied.headers["location"])["error"] == "access_denied"
    assert "code" not in query(denied.headers["location"])


def test_sign_in_is_bound_to_the_browser_that_started_it(client, github):
    client_id = register(client)
    started = authorize(client, client_id)
    with TestClient(app, base_url=ORIGIN) as other:
        assert callback(other, started).status_code == 400
    page = callback(client, started)
    with TestClient(app, base_url=ORIGIN) as other:
        assert approve(other, page).status_code == 400
    consent = page.text.split("name='consent' value='")[1].split("'")[0]
    foreign = client.post("/oauth/consent", data={"consent": consent, "decision": "allow"},
                          headers={"Origin": "https://evil.example"})
    assert foreign.status_code == 403


def test_unlisted_user_gets_no_code(client, github):
    github["login"] = "stranger"
    response = callback(client, authorize(client, register(client)))
    assert response.status_code == 403
    assert "location" not in response.headers and "consent" not in response.text


def test_pkce_and_single_use_code(client, github):
    client_id = register(client)
    for overrides in ({"code_verifier": "w" * 64}, {"code_verifier": ""},
                      {"redirect_uri": "https://chatgpt.com/other"}, {"client_id": register(client)},
                      {"resource": "https://other.example/mcp"}):
        code = get_code(client, client_id)
        response = exchange(client, client_id, code, **overrides)
        assert response.status_code == 400, overrides
        assert exchange(client, client_id, code).json()["error"] == "invalid_grant"  # spent

    code = get_code(client, client_id)
    first = exchange(client, client_id, code)
    assert first.status_code == 200
    assert first.headers["cache-control"] == "no-store"
    token = first.json()["access_token"]
    assert rpc(client, token, "ping").json()["result"] == {}
    # Replaying a code revokes what it issued.
    assert exchange(client, client_id, code).status_code == 400
    assert rpc(client, token, "ping").status_code == 401
    assert refresh(client, client_id, first.json()["refresh_token"]).status_code == 400


def test_token_accepts_json_and_basic_client_id(client, github):
    client_id = register(client)
    code = get_code(client, client_id)
    basic = base64.b64encode(f"{client_id}:".encode()).decode()
    response = client.post("/oauth/token", headers={"Authorization": f"Basic {basic}"}, json={
        "grant_type": "authorization_code", "code": code, "redirect_uri": REDIRECT,
        "code_verifier": VERIFIER})
    assert response.status_code == 200, response.text
    assert response.json()["expires_in"] == 3600
    with db.get_connection() as connection:
        stored = connection.execute("SELECT token_hash FROM mcp_oauth_refresh_tokens").fetchone()
    assert stored["token_hash"] == hashlib.sha256(response.json()["refresh_token"].encode()).hexdigest()


def test_scopes_by_role(client, github):
    _, writer = sign_in(client, github, "JAYESHVENKAT")
    assert writer["scope"] == "feedback:read feedback:write"
    _, reader = sign_in(client, github, "readerdev",
                        scope="feedback:read feedback:write offline_access")
    assert reader["scope"] == "feedback:read offline_access"
    _, narrow = sign_in(client, github, "jayeshvenkat", scope="feedback:read")
    assert narrow["scope"] == "feedback:read"
    _, default = sign_in(client, github, "second-writer", scope="offline_access")
    assert default["scope"] == "feedback:read feedback:write offline_access"


@pytest.mark.parametrize("actor", ["human", "openclaw"])
def test_writer_confirms_actor_on_oauth_consent(client, github, actor):
    client_id = register(client, name="OpenClaw")
    page = callback(client, authorize(client, client_id))
    assert "human" in page.text and "openclaw" in page.text
    approved = approve(client, page, actor=actor)
    assert approved.status_code == 302, approved.text
    tokens = exchange(client, client_id, query(approved.headers["location"])["code"]).json()
    token = tokens["access_token"]

    identity = call(client, token, "who_am_i")["structuredContent"]
    assert identity["actor"] == actor
    assert identity["actor_setup_required"] is False
    assert identity["role"] == "writer"

    other_actor = "human" if actor == "openclaw" else "openclaw"
    denied = call(client, token, "create_feedback", message="Forged actor", reporter_actor=other_actor)
    assert denied["isError"] is True
    assert "confirmed actor" in denied["content"][0]["text"]
    report = call(client, token, "create_feedback", message="Confirmed actor", reporter_actor=actor)
    assert report["structuredContent"]["reporter_actor"] == actor


@pytest.mark.parametrize("actor", [None, "another-app"])
def test_oauth_consent_cannot_create_writer_without_confirming_an_offered_actor(client, github, actor):
    client_id = register(client, name="OpenClaw")
    page = callback(client, authorize(client, client_id))
    response = approve(client, page, actor=actor)
    assert response.status_code == 400, response.text
    assert "Choose an actor" in response.text
    assert "location" not in response.headers
    approved = approve(client, response, actor="openclaw")
    assert approved.status_code == 302 and query(approved.headers["location"])["code"]


def test_writer_can_choose_read_only_while_actor_is_missing(client, github):
    client_id = register(client, name="OpenClaw")
    tokens = exchange(client, client_id, get_code(client, client_id, decision="read", actor=None)).json()
    token = tokens["access_token"]
    assert tokens["scope"] == "feedback:read"
    assert call(client, token, "who_am_i")["structuredContent"]["actor"] is None
    assert call(client, token, "list_feedback")["isError"] is False
    denied = call(client, token, "create_feedback", message="Read-only attempt", reporter_actor="human")
    assert denied["isError"] is True


def test_reconnect_and_refresh_preserve_confirmed_actor(client, github):
    client_id = register(client, name="OpenClaw")
    first = exchange(client, client_id, get_code(client, client_id, actor="human")).json()
    renewed = refresh(client, client_id, first["refresh_token"]).json()
    reconnected = exchange(client, client_id, get_code(client, client_id, actor=None)).json()
    for tokens in (renewed, reconnected):
        identity = call(client, tokens["access_token"], "who_am_i")["structuredContent"]
        assert identity["actor"] == "human"
        assert identity["role"] == "writer"

    # The same OAuth client does not inherit the actor for a different GitHub account.
    github.update(id=202, login="second-writer")
    other = exchange(client, client_id, get_code(client, client_id, actor="openclaw")).json()
    assert call(client, other["access_token"], "who_am_i")["structuredContent"]["actor"] == "openclaw"


def test_legacy_oauth_connection_keeps_reads_without_an_actor(client, github):
    client_id = register(client, name="OpenClaw")
    family = "legacy-family"
    refresh_token = "old-refresh-token"
    scope = "feedback:read feedback:write offline_access"
    with db.get_connection() as connection:
        connection.execute(
            "INSERT INTO mcp_oauth_refresh_tokens "
            "(token_hash, family_id, client_id, github_login, github_id, scopes, resource, expires_at) "
            "VALUES (%s, %s, %s, %s, %s, %s, %s, NOW() + INTERVAL '1 day')",
            (hashlib.sha256(refresh_token.encode()).hexdigest(), family, client_id,
             github["login"], str(github["id"]), scope, RESOURCE),
        )
    legacy = mcp_oauth.sign_access_token({
        "iss": ORIGIN, "aud": RESOURCE, "sub": str(github["id"]), "login": github["login"],
        "client_id": client_id, "scope": scope, "fam": family, "exp": mcp_oauth.time.time() + 600,
    })
    assert call(client, legacy, "who_am_i")["structuredContent"]["actor_setup_required"] is True
    renewed = refresh(client, client_id, refresh_token).json()
    assert renewed["scope"] == "feedback:read offline_access"

    report = add_report(client)
    for token in (legacy, renewed["access_token"]):
        identity = call(client, token, "who_am_i")["structuredContent"]
        assert identity["role"] == "reader" and identity["actor"] is None
        assert "feedback:write" not in identity["scopes"]
        tools = {item["name"] for item in rpc(client, token, "tools/list").json()["result"]["tools"]}
        assert "list_feedback" in tools and "create_feedback" not in tools
        assert report in {row["id"] for row in call(client, token, "list_feedback")["structuredContent"]["feedback"]}
        denied = call(client, token, "create_feedback", message="Actor setup still needed", reporter_actor="human")
        assert denied["isError"] is True
    assert "confirm human" in call(client, legacy, "triage_feedback", id=report, priority="P0")["content"][0]["text"]
    assert call(client, legacy, "list_feedback")["structuredContent"]["feedback"][0]["priority"] == "P2"


def test_access_tokens_are_checked(client, github, monkeypatch):
    _, tokens = sign_in(client, github)
    token = tokens["access_token"]
    head, claims, signature = token.split(".")
    assert rpc(client, f"{head}.{claims}.{signature[::-1]}", "ping").status_code == 401
    now = mcp_oauth.time.time()
    monkeypatch.setattr(mcp_oauth.time, "time", lambda: now + 3601)
    assert rpc(client, token, "ping").status_code == 401
    monkeypatch.setattr(mcp_oauth.time, "time", lambda: now)
    monkeypatch.setenv("FEEDBACK_MCP_PUBLIC_ORIGIN", "https://other.example")
    assert rpc(client, token, "ping").status_code == 401  # wrong issuer and audience


def test_removal_and_demotion_apply_immediately(client, github, monkeypatch):
    report = add_report(client)
    client_id, tokens = sign_in(client, github)
    token = tokens["access_token"]
    monkeypatch.setenv("FEEDBACK_MCP_WRITERS", "second-writer")
    monkeypatch.setenv("FEEDBACK_MCP_READERS", "jayeshvenkat")
    assert call(client, token, "triage_feedback", id=report, priority="P0")["isError"] is True
    demoted = refresh(client, client_id, tokens["refresh_token"]).json()
    assert demoted["scope"] == "feedback:read"

    monkeypatch.setenv("FEEDBACK_MCP_READERS", "readerdev")
    assert rpc(client, token, "ping").status_code == 401
    assert rpc(client, demoted["access_token"], "ping").status_code == 401
    assert refresh(client, client_id, demoted["refresh_token"]).json()["error"] == "invalid_grant"
    monkeypatch.setenv("FEEDBACK_MCP_WRITERS", "jayeshvenkat")
    # Being added back does not revive the revoked sign-in.
    assert refresh(client, client_id, demoted["refresh_token"]).status_code == 400
    assert rpc(client, token, "ping").status_code == 401


def test_refresh_rotates_and_reuse_revokes_the_sign_in(client, github):
    client_id, first = sign_in(client, github)
    assert refresh(client, register(client), first["refresh_token"]).status_code == 400
    second = refresh(client, client_id, first["refresh_token"])
    assert second.status_code == 200, second.text
    second = second.json()
    assert second["refresh_token"] != first["refresh_token"]
    assert rpc(client, second["access_token"], "ping").status_code == 200
    assert refresh(client, client_id, first["refresh_token"]).json()["error"] == "invalid_grant"
    assert refresh(client, client_id, second["refresh_token"]).status_code == 400
    assert rpc(client, second["access_token"], "ping").status_code == 401


def test_legacy_protocol_handshake(client, github):
    _, tokens = sign_in(client, github)
    token = tokens["access_token"]
    for version in ("2025-11-25", "2025-06-18"):
        result = rpc(client, token, "initialize", {"protocolVersion": version}).json()["result"]
        assert result["protocolVersion"] == version
        assert result["serverInfo"] == {"name": "game-arena-feedback", "version": "1.0.0"}
        assert result["capabilities"] == {"tools": {}}
    assert rpc(client, token, "initialize",
               {"protocolVersion": "1999-01-01"}).json()["result"]["protocolVersion"] == "2025-11-25"
    notified = client.post("/mcp", headers={"Authorization": f"Bearer {token}"},
                           json={"jsonrpc": "2.0", "method": "notifications/initialized"})
    assert notified.status_code == 202 and notified.content == b""
    assert rpc(client, token, "nope").json()["error"]["code"] == -32601
    headers = {"Authorization": f"Bearer {token}"}
    assert client.post("/mcp", content=b"{", headers=headers).json()["error"]["code"] == -32700
    assert client.post("/mcp", json=[], headers=headers).status_code == 400
    assert rpc(client, token, "ping", headers={"Origin": "https://chatgpt.com"}).status_code == 200
    assert rpc(client, token, "ping", headers={"Origin": "https://evil.example"}).status_code == 403


def test_stateless_2026_protocol(client, github):
    _, tokens = sign_in(client, github)
    token = tokens["access_token"]
    meta = {"io.modelcontextprotocol/protocolVersion": "2026-07-28",
            "io.modelcontextprotocol/clientCapabilities": {}}

    def modern(method, params=None, name=None, version="2026-07-28"):
        headers = {"MCP-Protocol-Version": version, "Mcp-Method": method}
        if name:
            headers["Mcp-Name"] = name
        body = {**(params or {}), "_meta": {**meta, "io.modelcontextprotocol/protocolVersion": version}}
        return rpc(client, token, method, body, headers)

    discovered = modern("server/discover").json()["result"]
    assert "2026-07-28" in discovered["supportedVersions"]
    assert discovered["resultType"] == "complete" and discovered["cacheScope"] == "private"
    tools = modern("tools/list").json()["result"]["tools"]
    assert sorted(tool["name"] for tool in tools) == sorted(EXPECTED_OWNER_TOOLS)
    called = modern("tools/call", {"name": "who_am_i"}, "who_am_i").json()["result"]
    assert called["structuredContent"]["github_user"] == "jayeshvenkat"
    mismatch = modern("tools/call", {"name": "who_am_i"}, "list_feedback")
    assert mismatch.status_code == 400 and mismatch.json()["error"]["code"] == -32020
    unsupported = modern("tools/list", version="2099-01-01")
    assert unsupported.status_code == 400 and unsupported.json()["error"]["code"] == -32022
    assert modern("ping").status_code == 404


def test_tools_end_to_end(client, github):
    first = add_report(client)
    second = add_report(client, "Please add a pause button to Turbo Rush", "feature")
    _, tokens = sign_in(client, github)
    token = tokens["access_token"]

    tools = {tool["name"]: tool for tool in rpc(client, token, "tools/list").json()["result"]["tools"]}
    assert set(tools) == EXPECTED_OWNER_TOOLS
    assert tools["who_am_i"]["_meta"]["openai/profile"] is True

    me = call(client, token, "who_am_i")["structuredContent"]
    assert me["id"] == "github:101" and me["github_user"] == "jayeshvenkat"
    assert me["role"] == "writer" and me["scopes"] == ["feedback:read", "feedback:write"]
    assert me["maintainer_authorized"] is True

    def listed(**filters):
        return [row["id"] for row in
                call(client, token, "list_feedback", **filters)["structuredContent"]["feedback"]]

    assert listed() == [second, first]
    assert listed(kind="feature") == [second]
    assert listed(game="cricket") == [first]
    assert listed(limit=1) == [second]
    assert listed(status="closed") == []
    for bad in ({"limit": 201}, {"status": "done"}, {"owner": "x"}):
        assert call(client, token, "list_feedback", **bad)["isError"] is True

    triaged = call(client, token, "triage_feedback", id=first, priority="P1", status="in_progress", fixer_actor="grok-bot")
    assert triaged["structuredContent"]["priority"] == "P1"
    assert listed(status="in_progress") == [first]
    for bad in ({"id": first, "status": "fixed"}, {"id": first}, {"id": 9999, "priority": "P1"},
                {"id": "1", "priority": "P1"}, {"id": first, "priority": "P9"}):
        assert call(client, token, "triage_feedback", **bad)["isError"] is True, bad

    for bad in ({"id": first, "status": "open", "pr_details": "PR #1"},
                {"id": first, "status": "fixed"},
                {"id": first, "status": "fixed", "pr_details": "  "},
                {"id": first, "status": "fixed", "pr_details": "PR", "implementation": "A. B. C. D. E. F."}):
        assert call(client, token, "close_feedback", **bad)["isError"] is True, bad
    closed = call(client, token, "close_feedback", id=first, status="fixed", pr_details="PR #80", fixer_actor="grok-bot",
                  implementation="Moved the bat hitbox.", scope="single_game", game="cricket",
                  tags=["ci-flake","collision"], learning="Stabilize the bat collision check.")["structuredContent"]
    assert closed["status"] == "fixed" and closed["pr_details"] == "PR #80"
    result = call(client, token, "get_review_knowledge", tags=["ci_flake"])["structuredContent"]
    rule = next(rule for rule in result["rules"] if rule["rule"] == "Stabilize the bat collision check.")
    assert rule["hit_count"] == 1 and rule["game"] == "cricket"
    assert rule["sources"] == [{"kind":"feedback","feedback_id":first,"pr_number":None,"review_id":None}]
    assert "reporter" not in str(rule) and "Moved the bat hitbox." not in str(rule)
    assert call(client,token,"triage_feedback",id=first,learning=None)["isError"] is False
    assert not call(client,token,"get_review_knowledge",q="Stabilize the bat collision check.")["structuredContent"]["rules"]


def test_close_obsolete_feedback_is_maintainer_only(client, github, monkeypatch):
    from app import pr_obsolete

    name = "close_obsolete_feedback"
    args = dict(pr_number=431, feedback_id=423, actor="ChatGPT", head_sha="A" * 40,
                reason="  Superseded by the label migration.  ")
    calls = []

    def close(**kwargs):
        calls.append(kwargs)
        if len(calls) == 3:
            raise PermissionError("Maintainer identity changed.")
        if len(calls) == 2:
            raise pr_obsolete.ObsoleteError("The PR reopened.")
        return {"id": 423, "status": "closed"}

    monkeypatch.setattr(pr_obsolete, "close_obsolete", close)
    for uid, login in [(202, "second-writer"), (303, "readerdev")]:
        github["id"] = uid
        _, tokens = sign_in(client, github, login, actor="chatgpt")
        token = tokens["access_token"]
        assert name not in {t["name"] for t in rpc(client, token, "tools/list").json()["result"]["tools"]}
        denied = call(client, token, name, **args)
        assert denied["isError"] and "structuredContent" not in denied
        assert ("maintainer" if login == "second-writer" else "Insufficient scope") in denied["content"][0]["text"]

    github["id"] = 101
    _, owner = sign_in(client, github, actor="chatgpt")
    token = owner["access_token"]
    tool = next(t for t in rpc(client, token, "tools/list").json()["result"]["tools"] if t["name"] == name)
    assert tool["annotations"]["destructiveHint"] and not tool["annotations"]["readOnlyHint"]
    assert set(tool["inputSchema"]["required"]) == set(args)
    assert tool["securitySchemes"][0]["scopes"] == ["feedback:write"]
    for key in args:
        assert call(client, token, name, **{k: v for k, v in args.items() if k != key})["isError"]
    for invalid in ({"actor": "  "}, {"head_sha": "x" * 40}, {"pr_number": True},
                    {"feedback_id": 0}, {"reason": "  "}, {"reason": "x" * 501}, {"login": "forged"}):
        assert call(client, token, name, **(args | invalid))["isError"]
    assert not calls
    assert call(client, token, name, **args)["structuredContent"] == {"id": 423, "status": "closed"}
    identity = calls[0].pop("identity")
    assert identity.login == "jayeshvenkat" and identity.user_id == "101"
    assert calls == [args | dict(actor="chatgpt", head_sha="a" * 40,
                                 reason=args["reason"].strip())]
    failed = call(client, token, name, **args)
    assert failed["isError"] and failed["content"][0]["text"] == "The PR reopened."
    revoked = call(client, token, name, **args)
    assert revoked["isError"] and "maintainer" in revoked["content"][0]["text"]


def test_repair_delegations_require_active_owner(client, github):
    _, owner = sign_in(client, github, "jayeshvenkat")
    visible = call(client, owner["access_token"], "list_repair_delegations", actor="chatgpt")
    assert visible["isError"] is False
    assert isinstance(visible["structuredContent"]["delegations"], list)

    github["id"] = 202
    _, contributor = sign_in(client, github, "second-writer")
    token = contributor["access_token"]
    me = call(client, token, "who_am_i")["structuredContent"]
    assert me["role"] == "writer"
    assert me["maintainer_authorized"] is False
    names = {tool["name"] for tool in rpc(client, token, "tools/list").json()["result"]["tools"]}
    assert not {"list_repair_delegations", "cancel_pr_action"} & names
    denied = call(client, token, "list_repair_delegations", actor="chatgpt")
    assert denied["isError"] is True
    assert "active Owner" in denied["content"][0]["text"]
    assert "structuredContent" not in denied


def test_reader_cannot_write(client, github):
    report = add_report(client)
    _, tokens = sign_in(client, github, "readerdev")
    token = tokens["access_token"]
    names = [tool["name"] for tool in rpc(client, token, "tools/list").json()["result"]["tools"]]
    assert names == ["who_am_i", "list_feedback", "list_lessons", "get_request_status", "list_my_requests",
                     "list_pr_inbox_query_types", "read_pr_inbox", "list_my_pr_inboxes", "get_review_knowledge",
                     "ci_queue_state", "list_ci_queue_work_orders",
                     "list_bot_actions", "list_action_categories", "list_admin_actions",
                     "list_admin_action_requests"]
    assert call(client, token, "who_am_i")["structuredContent"]["role"] == "reader"
    assert len(call(client, token, "list_feedback")["structuredContent"]["feedback"]) == 1
    for name, arguments in (("triage_feedback", {"id": report, "priority": "P0"}),
                            ("close_feedback", {"id": report, "status": "closed", "pr_details": "x"}),
                            ("ping_pr_inbox_thread", {"pr_number": 1, "thread_id": 1, "message_id": 1,
                                                     "actor": "reader", "idempotency_key": "reader-ping"}),
                            ("ci_queue_heartbeat", {"bot_slug": "reader", "accepting_tasks": True})):
        result = call(client, token, name, **arguments)
        assert result["isError"] is True and "Insufficient scope" in result["content"][0]["text"]
        assert "insufficient_scope" in result["_meta"]["mcp/www_authenticate"][0]
    with db.get_connection() as connection:
        row = connection.execute("SELECT status, priority FROM private_feedback").fetchone()
    assert (row["status"], row["priority"]) == ("open", "P2")


CREATED_FIELDS = {"id", "kind", "priority", "status", "message", "reporter", "platform", "source",
                  "created_at"}


def test_create_feedback_is_listed_for_writers_only(client, github):
    _, writer = sign_in(client, github)
    tools = {tool["name"]: tool for tool in rpc(client, writer["access_token"], "tools/list").json()["result"]["tools"]}
    tool = tools["create_feedback"]
    assert tool["inputSchema"]["required"] == ["message", "reporter_actor"]
    assert tool["inputSchema"]["additionalProperties"] is False
    assert tool["annotations"]["readOnlyHint"] is False
    assert tool["securitySchemes"] == [{"type": "oauth2", "scopes": ["feedback:write"]}]
    assert tool["annotations"] == tools["triage_feedback"]["annotations"]
    _, reader = sign_in(client, github, "readerdev")
    names = [item["name"] for item in rpc(client, reader["access_token"], "tools/list").json()["result"]["tools"]]
    assert "create_feedback" not in names


def test_writer_creates_feedback_with_defaults(client, github):
    _, tokens = sign_in(client, github, "JAYESHVENKAT")
    token = tokens["access_token"]
    result = call(client, token, "create_feedback", message="  Menu   overlaps\n the score  ", reporter_actor="grok-bot")
    assert result["isError"] is False, result
    created = result["structuredContent"]
    assert CREATED_FIELDS <= set(created)
    assert created["id"] >= 1
    assert created["message"] == "Menu overlaps the score"
    assert (created["kind"], created["priority"], created["status"]) == ("bug", "P2", "open")
    assert created["reporter"] == "JAYESHVENKAT (GitHub)"
    assert (created["platform"], created["source"]) == ("web", "mcp")
    assert created["created_at"]
    assert json.loads(result["content"][0]["text"]) == created

    blank = call(client, token, "create_feedback", message="Blank name", player_name="   ", reporter_actor="grok-bot")
    assert blank["structuredContent"]["reporter"] == "JAYESHVENKAT (GitHub)"

    listed = call(client, token, "list_feedback", status="open")["structuredContent"]["feedback"]
    assert [row["id"] for row in listed][:2] == [blank["structuredContent"]["id"], created["id"]]
    assert listed[1]["source"] == "mcp" and listed[1]["reporter"] == "JAYESHVENKAT (GitHub)"
    # Created reports are private: they are not owned by any player session.
    with db.get_connection() as connection:
        rows = connection.execute("SELECT owner_key, client_key FROM private_feedback ORDER BY id").fetchall()
        assert connection.execute("SELECT COUNT(*) AS n FROM feedback").fetchone()["n"] == 0
    assert [(row["owner_key"], row["client_key"]) for row in rows] == [(None, "mcp:jayeshvenkat")] * 2


def test_writer_creates_feedback_with_explicit_fields(client, github):
    _, tokens = sign_in(client, github, actor="chatgpt")
    token = tokens["access_token"]
    created = call(client, token, "create_feedback", message="Add a shot clock", kind="feature",
                   priority="P1", player_name="Arena QA", platform="ios", source="arena", reporter_actor="chatgpt")
    assert created["isError"] is False, created
    created = created["structuredContent"]
    assert (created["kind"], created["priority"], created["reporter"]) == ("feature", "P1", "Arena QA (GitHub)")
    assert (created["platform"], created["source"], created["status"]) == ("ios", "arena", "open")
    listed = call(client, token, "list_feedback", kind="feature")["structuredContent"]["feedback"]
    assert [row["id"] for row in listed] == [created["id"]]
    triaged = call(client, token, "triage_feedback", id=created["id"], status="in_progress", fixer_actor="chatgpt")
    assert triaged["structuredContent"]["status"] == "in_progress"


def test_create_feedback_takes_reporter_and_legacy_player_name(client, github):
    """Feedback #96: reporter is canonical; player_name stays accepted for older bots."""
    _, tokens = sign_in(client, github, actor="human")
    token = tokens["access_token"]
    tools = {tool["name"]: tool for tool in rpc(client, token, "tools/list").json()["result"]["tools"]}
    properties = tools["create_feedback"]["inputSchema"]["properties"]
    assert "reporter" in properties and "player_name" in properties

    named = call(client, token, "create_feedback", message="Reporter argument", reporter="Relay Rita", reporter_actor="human")
    assert named["isError"] is False, named
    assert named["structuredContent"]["reporter"] == "Relay Rita (GitHub)"
    assert "player_name" not in named["structuredContent"]

    legacy = call(client, token, "create_feedback", message="Legacy argument", player_name="Old Bot", reporter_actor="human")
    assert legacy["structuredContent"]["reporter"] == "Old Bot (GitHub)"

    both = call(client, token, "create_feedback", message="Both arguments", reporter="Primary", player_name="Legacy", reporter_actor="human")
    assert both["structuredContent"]["reporter"] == "Primary (GitHub)"

    listed = call(client, token, "list_feedback")["structuredContent"]["feedback"]
    assert all("reporter" in row and "player_name" not in row for row in listed)


def test_players_cannot_claim_the_mcp_source(client):
    response = client.post("/api/feedback/private", headers={"Origin": ORIGIN}, json={
        "kind": "bug", "message": "Pretend to be a developer report", "platform": "web", "source": "mcp"})
    assert response.status_code == 422


def test_reader_cannot_create_feedback(client, github):
    _, reader = sign_in(client, github, "readerdev")
    _, narrow = sign_in(client, github, "jayeshvenkat", scope="feedback:read")
    for tokens in (reader, narrow):
        result = call(client, tokens["access_token"], "create_feedback", message="Should not be stored")
        assert result["isError"] is True and "Insufficient scope" in result["content"][0]["text"]
        assert "feedback:write" in result["content"][0]["text"]
        assert "insufficient_scope" in result["_meta"]["mcp/www_authenticate"][0]
    with db.get_connection() as connection:
        assert connection.execute("SELECT COUNT(*) AS n FROM private_feedback").fetchone()["n"] == 0


@pytest.mark.parametrize("bad", [
    {},
    {"message": ""},
    {"message": "   \n\t "},
    {"message": "x" * 1001},
    {"message": 5},
    {"message": "ok", "kind": "crash"},
    {"message": "ok", "priority": "P9"},
    {"message": "ok", "platform": "windows"},
    {"message": "ok", "source": "lobby"},
    {"message": "ok", "player_name": "bad <name>"},
    {"message": "ok", "player_name": "n" * 25},
    {"message": "ok", "status": "closed"},
])
def test_create_feedback_rejects_invalid_input(client, github, bad):
    _, tokens = sign_in(client, github)
    result = call(client, tokens["access_token"], "create_feedback", **bad)
    assert result["isError"] is True, bad
    assert result["content"][0]["text"]
    with db.get_connection() as connection:
        assert connection.execute("SELECT COUNT(*) AS n FROM private_feedback").fetchone()["n"] == 0


def test_client_id_metadata_document(client, github, monkeypatch):
    document_url = "https://app.example/oauth/client.json"
    monkeypatch.setattr(mcp_oauth, "fetch_client_metadata", lambda url: {
        "client_id": url, "client_name": "Metadata app", "redirect_uris": [REDIRECT]})
    response = exchange(client, document_url, get_code(client, document_url, actor="metadata-app"))
    assert response.status_code == 200, response.text
    assert authorize(client, document_url, redirect_uri="https://evil.example/cb").status_code == 400


@pytest.mark.parametrize("address", ["127.0.0.1", "10.0.0.5", "169.254.169.254", "::1", "192.168.1.1",
                                     "::ffff:127.0.0.1", "100.64.0.1"])
def test_client_metadata_rejects_private_hosts(monkeypatch, address):
    monkeypatch.setattr(mcp_oauth.socket, "getaddrinfo",
                        lambda *args, **kwargs: [(0, 0, 0, "", (address, 443))])
    with pytest.raises(mcp_oauth.OAuthError):
        mcp_oauth.fetch_client_metadata("https://app.example/client.json")


@pytest.mark.parametrize("status,body,ok", [
    (200, {"client_id": "https://app.example/client.json", "redirect_uris": [REDIRECT]}, True),
    (200, {"client_id": "https://someone-else.example/client.json"}, False),
    (302, {}, False),
    (200, {"client_id": "https://app.example/client.json", "pad": "x" * 70000}, False),
])
def test_client_metadata_fetch(monkeypatch, status, body, ok):
    def handler(request):
        # The connection goes to the checked address, with the real name for TLS and routing.
        assert request.url.host == "93.184.215.14" and request.headers["host"] == "app.example"
        assert request.extensions["sni_hostname"] == "app.example"
        return httpx.Response(status, content=json.dumps(body).encode())

    real = httpx.Client
    monkeypatch.setattr(mcp_oauth.socket, "getaddrinfo",
                        lambda *args, **kwargs: [(0, 0, 0, "", ("93.184.215.14", 443))])
    monkeypatch.setattr(mcp_oauth.httpx, "Client",
                        lambda **kwargs: real(transport=httpx.MockTransport(handler), **kwargs))
    if ok:
        assert mcp_oauth.fetch_client_metadata("https://app.example/client.json") == body
    else:
        with pytest.raises(mcp_oauth.OAuthError):
            mcp_oauth.fetch_client_metadata("https://app.example/client.json")


def test_existing_rest_tokens_are_separate(client, github, monkeypatch):
    _, tokens = sign_in(client, github)
    reader = "r" * 64
    monkeypatch.setenv("FEEDBACK_READ_TOKEN", reader)
    assert client.get("/api/feedback/private", headers={"X-Feedback-Read-Token": reader}).status_code == 200
    token = tokens["access_token"]
    assert client.get("/api/feedback/private",
                      headers={"X-Feedback-Read-Token": token}).status_code == 403
    assert rpc(client, reader, "ping").status_code == 401


@pytest.mark.parametrize("sent,stored", [
    ("Ada (Google)", "Ada (Google)"),
    ("Ada (github)", "Ada (GitHub)"),
    ("n" * 24, "n" * 24 + " (GitHub)"),
])
def test_mcp_report_names_carry_one_account_tag(client, github, sent, stored):
    _, tokens = sign_in(client, github)
    token = tokens["access_token"]
    result = call(client, token, "create_feedback", message="Tagged", player_name=sent, reporter_actor="grok-bot")
    assert result["structuredContent"]["reporter"] == stored


def stored_reported_game(report_id):
    with db.get_connection() as connection:
        row = connection.execute(
            "SELECT reported_game, game FROM private_feedback WHERE id = %s", (report_id,)
        ).fetchone()
    return row["reported_game"], row["game"]


def test_triage_feedback_backfills_reported_game(client, github):
    """#148: developers and bots can set, change and clear reported_game through MCP triage."""
    report = add_report(client)
    _, tokens = sign_in(client, github)
    token = tokens["access_token"]

    tools = {tool["name"]: tool for tool in rpc(client, token, "tools/list").json()["result"]["tools"]}
    assert "reported_game" in tools["triage_feedback"]["inputSchema"]["properties"]
    assert "reported_game" not in tools["close_feedback"]["inputSchema"]["properties"]

    saved = call(client, token, "triage_feedback", id=report, reported_game="turbo-rush")["structuredContent"]
    assert saved["reported_game"] == "turbo-rush" and saved["status"] == "open"
    assert stored_reported_game(report) == ("turbo-rush", None)

    changed = call(client, token, "triage_feedback", id=report, reported_game="pool-masters",
                   game="turbo_rush")["structuredContent"]
    assert changed["reported_game"] == "pool-masters" and changed["game"] == "turbo_rush"

    # Other triage edits keep the stored game of origin.
    kept = call(client, token, "triage_feedback", id=report, priority="P1")["structuredContent"]
    assert kept["reported_game"] == "pool-masters"

    for cleared in (None, ""):
        call(client, token, "triage_feedback", id=report, reported_game="basketball")
        result = call(client, token, "triage_feedback", id=report, reported_game=cleared)["structuredContent"]
        assert result["reported_game"] is None
    assert stored_reported_game(report) == (None, "turbo_rush")


# Catalog slugs are hyphenated; the underscore learning-game slug is not a catalog slug.
# (A list is left out: the MCP layer reads a list argument as a batch of calls.)
@pytest.mark.parametrize("bad", ["unknown-game", "turbo_rush", "fast_hoops", 7])
def test_triage_feedback_rejects_unknown_reported_game(client, github, bad):
    report = add_report(client)
    _, tokens = sign_in(client, github)
    token = tokens["access_token"]
    assert call(client, token, "triage_feedback", id=report, reported_game="bullseye")["isError"] is False
    rejected = call(client, token, "triage_feedback", id=report, reported_game=bad)
    assert rejected["isError"] is True
    assert stored_reported_game(report)[0] == "bullseye"


def record_post_merge_job(feedback_id, pr_number, *, owner="jayeshvenkat", actor="grok-bot",
                         state="active", generation=1):
    """Record a post_merge_verification job directly for close_feedback enforcement tests.

    state: active (unexpired lease), expired, released (unclaimed) or completed.
    """
    held = state in ("active", "expired")
    with db.get_connection() as connection:
        connection.execute(
            """
            INSERT INTO pr_lifecycle_jobs
                (pr_number, job_type, feedback_id, owner_login, actor, head_sha, eligible_at, generation,
                 worker_id, invocation_id, lease_expires_at, completed_at)
            VALUES (%s, 'post_merge_verification', %s, %s, %s, %s, clock_timestamp() - interval '1 hour', %s,
                    %s, %s,
                    CASE WHEN %s = 'active' THEN clock_timestamp() + interval '15 minutes'
                         WHEN %s = 'expired' THEN clock_timestamp() - interval '1 minute' END,
                    CASE WHEN %s = 'completed' THEN clock_timestamp() END)
            ON CONFLICT (pr_number, job_type) DO UPDATE SET
                feedback_id = EXCLUDED.feedback_id, owner_login = EXCLUDED.owner_login,
                actor = EXCLUDED.actor, generation = EXCLUDED.generation,
                worker_id = EXCLUDED.worker_id, invocation_id = EXCLUDED.invocation_id,
                lease_expires_at = EXCLUDED.lease_expires_at, completed_at = EXCLUDED.completed_at,
                active_action = NULL, action_started_at = NULL
            """,
            (pr_number, feedback_id, owner, actor, "a" * 40, generation,
             "local-primary" if held else None, "test-invocation" if held else None,
             state, state, state),
        )


def test_feedback_mcp_instructions_describe_six_stage_pr_lifecycle():
    from app.feedback_mcp import INSTRUCTIONS

    for expected in [
        '(1) Claim draft_build',
        "(2) CI admits ready PRs first",
        "(3) on failure or conflict CI",
        '(4) Claim address_ci_failures before fixing',
        'begin_pr_action action "mark_ready"',
        '(5) Require independent review on every current green head',
        '(6) Claim post_merge_verification',
        "Never wait for a ci-green note",
        "Review knowledge is OPTIONAL",
    ]:
        assert expected in INSTRUCTIONS


def test_feedback_tools_call_items_feedback_tickets_and_keep_review_for_code():
    from app.feedback_mcp import INSTRUCTIONS, TOOLS_BY_NAME

    # Some clients cut long instructions off, so the wording rule stays near the start.
    assert '"feedback ticket" and use "review" only for a code review' in INSTRUCTIONS[:300]
    for name in ("list_feedback", "create_feedback", "triage_feedback", "close_feedback", "close_obsolete_feedback"):
        description = TOOLS_BY_NAME[name]["description"]
        assert "feedback ticket" in description, name
        assert "feedback report" not in description and "feedback item" not in description, name


def test_agent_work_tools_require_active_writer(client, github):
    """MCP discovery and direct calls are denied to readers, including read tools."""
    _, owner = sign_in(client, github)
    github["id"] = 202
    _, contributor = sign_in(client, github, "second-writer")
    github["id"] = 303
    _, reader = sign_in(client, github, "readerdev")
    for token in (owner, contributor):
        tools = {
            tool["name"]: tool
            for tool in rpc(client, token["access_token"], "tools/list").json()["result"]["tools"]
        }
        assert set(tools) >= EXPECTED_AGENT_WORK_TOOLS
        for name in EXPECTED_AGENT_WORK_TOOLS:
            assert tools[name]["securitySchemes"] == [{"type": "oauth2", "scopes": ["feedback:write"]}]
        assert tools["list_agents"]["annotations"]["readOnlyHint"] is True
        assert tools["register_agent"]["annotations"]["readOnlyHint"] is False

    reader_token = reader["access_token"]
    tools = rpc(client, reader_token, "tools/list").json()["result"]["tools"]
    assert not EXPECTED_AGENT_WORK_TOOLS.intersection(tool["name"] for tool in tools)
    for name in EXPECTED_AGENT_WORK_TOOLS:
        denied = call(client, reader_token, name)
        assert denied["isError"] is True
        assert "Insufficient scope" in denied["content"][0]["text"]
        assert "structuredContent" not in denied


@pytest.fixture
def agent_work_mcp_db(client):
    with db.get_connection() as connection:
        connection.execute("TRUNCATE agent_work_events, agent_work_requests, agent_work_agents RESTART IDENTITY")
    yield
    with db.get_connection() as connection:
        connection.execute("TRUNCATE agent_work_events, agent_work_requests, agent_work_agents RESTART IDENTITY")


def test_shared_local_profiles_require_consent_and_account_registration(client, github, agent_work_mcp_db):
    client_id = register(client, name="Game Arena Local Router")
    page = callback(client, authorize(client, client_id))
    assert "name='shared_profiles'" in page.text
    approved = approve(client, page, actor="game-arena-local-router", shared=True)
    tokens = exchange(client, client_id, query(approved.headers["location"])["code"]).json()
    token = tokens["access_token"]
    checks = dict(repo_access=True, workspace_write=True, docker_access=True)
    for actor in ("ryan", "sam"):
        denied = call(client, token, "create_feedback", message="Unregistered", reporter_actor=actor)
        assert denied["isError"] and "confirmed actor" in denied["content"][0]["text"]
        registered = call(client, token, "register_agent", actor=actor, environment="local", **checks)
        assert not registered["isError"], registered

    renewed = refresh(client, client_id, tokens["refresh_token"]).json()["access_token"]
    for actor in ("sam", "ryan"):
        result = call(client, renewed, "agent_heartbeat", actor=actor, environment="local")
        assert not result["isError"], result
        report = call(client, renewed, "create_feedback", message="Shared gateway", reporter_actor=actor)
        assert report["structuredContent"]["reporter_actor"] == actor
    assert call(client, renewed, "register_agent", actor="human", environment="local", **checks)["isError"]
    assert call(client, renewed, "register_agent", actor="sam", environment="cloud", **checks)["isError"]

    # Reconnecting without sharing must not inherit another grant's opt-in.
    page = callback(client, authorize(client, client_id))
    approved = approve(client, page, actor=None)
    single = exchange(client, client_id, query(approved.headers["location"])["code"]).json()["access_token"]
    assert call(client, single, "agent_heartbeat", actor="sam", environment="local")["isError"]
    github.update(id=202, login="second-writer")
    page = callback(client, authorize(client, client_id))
    approved = approve(client, page, actor="game-arena-local-router", shared=True)
    other = exchange(client, client_id, query(approved.headers["location"])["code"]).json()["access_token"]
    denied = call(client, other, "create_feedback", message="Wrong account", reporter_actor="sam")
    assert denied["isError"] and "confirmed actor" in denied["content"][0]["text"]


def test_oauth_consent_offers_existing_registered_actor(client, github, agent_work_mcp_db):
    _, first = sign_in(client, github, actor="chatgpt")
    token = first["access_token"]
    denied = call(client, token, "register_agent", actor="human", environment="local",
                  repo_access=True, workspace_write=True, docker_access=False)
    assert denied["isError"] is True
    registered = call(client, token, "register_agent", actor="chatgpt", environment="local",
                      repo_access=True, workspace_write=True, docker_access=False)
    assert registered["isError"] is False, registered

    client_id = register(client, name="OpenClaw")
    page = callback(client, authorize(client, client_id))
    assert "value='chatgpt'" in page.text
    approved = approve(client, page, actor="chatgpt")
    tokens = exchange(client, client_id, query(approved.headers["location"])["code"]).json()
    assert call(client, tokens["access_token"], "who_am_i")["structuredContent"]["actor"] == "chatgpt"


def test_agent_work_mcp_register_and_route_test_request(client, github, agent_work_mcp_db):
    """Real OAuth identities exchange a capability-routed work request without PR authority."""
    from uuid import uuid4

    suffix = uuid4().hex[:8]
    requester_actor = "build-" + suffix
    executor_actor = "test-" + suffix
    _, owner = sign_in(client, github, actor=requester_actor)
    github["id"] = 202
    _, contributor = sign_in(client, github, "second-writer", actor=executor_actor)
    requester = owner["access_token"]
    executor = contributor["access_token"]
    requester_args = {"actor": requester_actor, "environment": "local"}
    executor_args = {"actor": executor_actor, "environment": "local"}

    for token, agent, docker in ((requester, requester_args, False), (executor, executor_args, True)):
        registered = call(
            client, token, "register_agent", **agent,
            repo_access=True, workspace_write=True, docker_access=docker,
        )
        assert registered["isError"] is False, registered

    registry = call(client, requester, "list_agents")["structuredContent"]["agents"]
    request_agent = next(a for a in registry if a["actor"] == requester_actor)
    execute_agent = next(a for a in registry if a["actor"] == executor_actor)
    assert request_agent["login"] == "jayeshvenkat"
    assert execute_agent["login"] == "second-writer"
    assert set(request_agent["capabilities"]) == {"build"}
    assert set(execute_agent["capabilities"]) == {"build", "test", "fix"}

    created = call(
        client, requester, "create_agent_request", **requester_args, capability="test",
        title="MCP integration validation " + suffix, instructions="Test the exact supplied revision.",
        target_agent_id=execute_agent["agent_id"], idempotency_key="route-" + suffix,
        head_sha="a" * 40,
    )
    assert created["isError"] is False, created
    listed = call(client, executor, "list_agent_requests", **executor_args)
    assert listed["isError"] is False, listed
    work = next(row for row in listed["structuredContent"]["requests"]
                if row["title"] == "MCP integration validation " + suffix)
    assert work["target_agent_id"] == execute_agent["agent_id"]
    assert work["requester_agent_id"] == request_agent["agent_id"]
    assert work["head_sha"] == "a" * 40
    assert work["status"] == "pending"
    assert work["pr_number"] is None
    request_id = work["request_id"]

    claimed = call(client, executor, "claim_agent_request", **executor_args,
                   request_id=request_id, invocation_id="claim-" + suffix)
    assert claimed["isError"] is False, claimed
    fetched = call(client, executor, "get_agent_request", **executor_args, request_id=request_id)
    assert fetched["isError"] is False, fetched
    job = fetched["structuredContent"]["request"]
    assert job["status"] == "in_progress" and job["executor_agent_id"] == execute_agent["agent_id"]
    proof = {"request_id": request_id, "invocation_id": "claim-" + suffix,
             "generation": job["generation"]}
    # The requester may not act as the executor, even with the correct fence.
    forbidden = call(client, requester, "submit_agent_result", **requester_args, **proof,
                     outcome="passed", result="Not validated by this agent.")
    assert forbidden["isError"] is True
    passed = call(client, executor, "submit_agent_result", **executor_args, **proof,
                  outcome="passed", result="Synthetic test evidence.")
    assert passed["isError"] is False, passed
    closed = call(client, requester, "close_agent_request", **requester_args, request_id=request_id)
    assert closed["isError"] is False, closed
    stored = call(client, requester, "get_agent_request", **requester_args, request_id=request_id)
    assert stored["structuredContent"]["request"]["status"] == "closed"


def test_distributed_review_tools_are_maintainer_only_and_policy_is_writer_only(client, github):
    """Discovery and direct invocation must enforce actual scopes, not actor labels."""
    _, owner = sign_in(client, github)
    github["id"] = 202
    _, contributor = sign_in(client, github, "second-writer")
    github["id"] = 303
    _, reader = sign_in(client, github, "readerdev")
    names = {"claim_distributed_review", "renew_distributed_review", "submit_distributed_review_verdict",
             "release_distributed_review", "get_distributed_review", "list_distributed_reviews", "list_distributed_review_candidates",
             "dismiss_distributed_review_verdict", "reserve_distributed_merge", "renew_distributed_merge", "reserve_maintainer_merge", "reconcile_distributed_merge"}
    for identity, owner_access, writer_access in ((owner, True, True), (contributor, False, True), (reader, False, False)):
        token = identity["access_token"]
        tools = {t["name"]: t for t in rpc(client, token, "tools/list").json()["result"]["tools"]}
        assert names.intersection(tools) == (names if owner_access else set())
        assert ("get_agent_management_policy" in tools) == writer_access
        if not owner_access:
            denied = call(client, token, "list_distributed_reviews")
            assert denied["isError"] is True
            assert "structuredContent" not in denied
        else:
            result = call(client, token, "list_distributed_reviews")
            assert result["structuredContent"]["mode"] == "shadow_only"
        if not writer_access:
            assert call(client, token, "get_agent_management_policy", actor="chatgpt", environment="local")["isError"] is True


def test_maintainer_settings_do_not_grant_secret_access(client, github, monkeypatch):
    from app import runtime_config
    monkeypatch.setenv("DEV_SECRETS_MASTER_KEY", base64.b64encode(b"x" * 32).decode())
    _, tokens = sign_in(client, github, actor="chatgpt")
    token = tokens["access_token"]
    actor = "chatgpt"
    key = "MATCH_LABEL"
    secret = "NEW_PROVIDER_KEY"
    with db.get_connection() as conn:
        conn.execute("TRUNCATE dev_secret_history, dev_secret_values")
    try:
        for name, protected in [(key, False), (secret, True)]:
            result = call(client, token, "register_setting", key=name, actor=actor, is_protected=protected)
            assert not result["isError"], result
            assert result["structuredContent"]["is_protected"] is protected
        assert call(client, token, "register_setting", key="DEV_MODE_EMAILS", actor=actor, is_protected=False)["isError"]
        for name in [secret, "DEV_MODE_EMAILS"]:
            denied = call(client, token, "set_unprotected_setting", key=name, actor=actor, version=0, value="never-echo")
            assert denied["isError"] and "never-echo" not in str(denied)
        args = dict(key=key, actor=actor, version=0, value="Weekend")
        assert not call(client, token, "set_unprotected_setting", **args)["isError"]
        assert runtime_config.getenv(key) == "Weekend"
        assert call(client, token, "set_unprotected_setting", **args)["isError"]
        metadata = call(client, token, "get_setting_status", key=key)["structuredContent"]
        assert metadata == {"name": key, "is_protected": False, "configured": True, "version": 1}
        github.update(login="second-writer", id=102)
        _, other = sign_in(client, github, actor="chatgpt")
        assert call(client, other["access_token"], "set_unprotected_setting", **dict(args, version=1))["isError"]
        assert call(client, other["access_token"], "get_setting_status", key=key)["isError"]
    finally:
        with db.get_connection() as conn:
            conn.execute("TRUNCATE dev_secret_history, dev_secret_values")
