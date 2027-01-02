"""Regression for feedback #389 and #391: Developer pages must accept the real web cookie session.

On the web, sign-in returns the marker "cookie-session" and keeps the real session in the HttpOnly
mb_session cookie. A page may send that marker as a bearer. Developer endpoints must then use the
cookie, while any other bearer still takes priority over it.
These tests use the real web login path (Origin header, Set-Cookie) rather than a bearer fixture.
"""
import re

import pytest
from fastapi import HTTPException

from app import auth
from test_dev_mode import client, _sign_in, DEV_EMAIL  # noqa: F401
from test_route_composition import _api_routes, _application_routes

AGENT_COMM = "/api/dev/agent-communication"
BOT_ACTIONS = "/api/dev/agent-communication/actions"
WEB = {"Origin": "https://testserver"}
PLACEHOLDER = {"Authorization": "Bearer cookie-session"}
# CI uploads use their own shared secret, not a Developer session.
NOT_SESSION_ROUTES = {("POST", "/api/dev/test-suites/ingest")}
# Valid input for each write, so the request gets past validation to the sign-in check.
# A new Developer write endpoint needs an entry here.
BODIES = {
    ("PUT", "/api/dev/agent-management/tool-policy"): {
        "revision": 0, "policies": {"contributor": {}, "maintainer": {}}},
    ("PUT", "/api/dev/git-workflow/{pr_number}/repair-delegation"): {"enabled": True},
    ("PATCH", "/api/dev/feedback/{feedback_id}"): {"priority": "P2"},
    ("POST", "/api/dev/git-workflow/dashboard/{pr_number}/close-obsolete"): {
        "feedback_id": 1, "head_sha": "a" * 40, "reason": "test"},
    ("POST", "/api/dev/secrets/rotate"): {"token": "0" * 64},
    ("POST", "/api/dev/secrets/{name}"): {"is_protected": True},
    ("PUT", "/api/dev/secrets/{name}"): {"version": 0, "value": "example"},
    ("DELETE", "/api/dev/secrets/{name}"): {"version": 0, "confirm": True},
    ("PUT", "/api/dev/agent-management/agents/{agent_id}"): {
        "roles": [], "enabled": True, "concurrency_limit": 1, "revision": 0},
    ("PUT", "/api/dev/agent-management/ci-settings"): {"paused": False, "max_running": 1, "revision": 0},
    ("PUT", "/api/dev/ci-queue/overrides/{pr_number}"): {"reason": "test"},
    ("POST", "/api/dev/agent-skillset/skills"): {"id": "example", "name": "Example", "category": "operations"},
    ("PATCH", "/api/dev/agent-skillset/skills/{skill_id}"): {"name": "Example"},
    ("PUT", "/api/dev/agent-skillset/assignments"): {"bot_key": "a/b", "skill_id": "example"},
    ("PUT", "/api/dev/agent-skillset/capabilities"): {
        "bot_key": "a/b", "capability_key": "example", "status": "granted"},
    ("PATCH", "/api/dev/games/{slug}"): {"status": "active"},
    ("PUT", "/api/dev/boosts"): {"changes": [{"game": "a", "boost": "b", "cost": None}]},
    ("POST", "/api/dev/ac-reload"): {"target_user_id": 1, "amount_ac": 1},
    ("POST", "/api/dev/contributors"): {"github_login": "example"},
    ("PATCH", "/api/dev/contributors/{github_login}"): {"status": "active"},
}


def _web_sign_in(client, monkeypatch, email=DEV_EMAIL):
    """Sign in the way the browser does: the response sets mb_session and returns the marker."""
    monkeypatch.setattr("app.auth.verify_google", lambda _t: {
        "provider_user_id": "web-" + email, "display_name": "Tester", "email": email, "email_verified": True})
    response = client.post("/api/auth/login", headers=WEB, json={"provider": "google", "id_token": "t"})
    assert response.status_code == 200, response.text
    assert response.json()["token"] == "cookie-session"
    assert "mb_session" in client.cookies
    return response


@pytest.mark.parametrize("path", [AGENT_COMM, BOT_ACTIONS])
def test_web_cookie_developer_loads_agent_communication_and_bot_actions(client, monkeypatch, path):
    _web_sign_in(client, monkeypatch)
    assert client.get("/api/me").json()["is_dev"] is True
    response = client.get(path)
    assert response.status_code == 200, response.text


@pytest.mark.parametrize("path", [AGENT_COMM, BOT_ACTIONS, "/api/dev/agent-skillset"])
def test_cookie_session_marker_sent_as_bearer_uses_the_web_cookie(client, monkeypatch, path):
    _web_sign_in(client, monkeypatch)
    response = client.get(path, headers=PLACEHOLDER)
    assert response.status_code == 200, response.text
    assert client.get(path).status_code == 200


@pytest.mark.parametrize("path", [AGENT_COMM, BOT_ACTIONS])
def test_guest_and_non_developer_web_cookie_are_still_rejected(client, monkeypatch, path):
    client.cookies.clear()
    guest = client.get(path)
    assert guest.status_code == 401
    assert guest.json()["detail"] == "Sign in to use Developer mode."
    _web_sign_in(client, monkeypatch, email="player@example.test")
    assert client.get("/api/me").json()["is_dev"] is False
    assert client.get(path).status_code == 403
    client.cookies.clear()


def _developer_routes():
    """Every Developer endpoint the app serves, found in the route table."""
    return [
        (method, route.path, route.endpoint)
        for route in _api_routes(_application_routes()) if route.path.startswith("/api/dev/")
        for method in sorted(route.methods) if (method, route.path) not in NOT_SESSION_ROUTES
    ]


def _url(path):
    return re.sub(r"\{\w+(:path)?\}", "1", path).replace("/secrets/1", "/secrets/EXAMPLE_NAME")


def _call_all(client, headers):
    """Call every Developer endpoint and return {(method, path): (status, detail)}."""
    results = {}
    for method, path, _endpoint in _developer_routes():
        response = client.request(method, _url(path), headers=headers, json=BODIES.get((method, path)))
        results[method, path] = (response.status_code, response.json().get("detail"))
    return results


@pytest.fixture
def stop_after_sign_in(monkeypatch):
    """Run the real Developer check, then stop, so no endpoint changes data or calls GitHub."""
    real = auth.require_developer

    def check(authorization):
        real(authorization)
        raise HTTPException(418, "Developer accepted")

    monkeypatch.setattr(auth, "require_developer", check)
    for _method, _path, endpoint in _developer_routes():
        if endpoint.__globals__.get("require_developer") is real:
            monkeypatch.setitem(endpoint.__globals__, "require_developer", check)


def _all(status, detail):
    return {(method, path): (status, detail) for method, path, _endpoint in _developer_routes()}


def test_every_developer_endpoint_treats_the_marker_like_the_plain_cookie(client, monkeypatch, stop_after_sign_in):
    assert len(_developer_routes()) > 40
    signed_out = _all(401, "Sign in to use Developer mode.")
    assert _call_all(client, {**WEB, **PLACEHOLDER}) == signed_out

    _web_sign_in(client, monkeypatch)
    accepted = _all(418, "Developer accepted")
    assert _call_all(client, WEB) == accepted
    assert _call_all(client, {**WEB, **PLACEHOLDER}) == accepted
    # Only the exact marker falls back. Any other bearer is judged on its own.
    for bearer in ("expired-or-wrong", "Cookie-Session", "cookie-session2", "cookie-session x"):
        assert _call_all(client, {**WEB, "Authorization": "Bearer " + bearer}) == signed_out, bearer

    client.cookies.clear()
    _web_sign_in(client, monkeypatch, email="player@example.test")
    assert _call_all(client, {**WEB, **PLACEHOLDER}) == _all(403, "Developer access required.")


@pytest.mark.parametrize("origin", [{}, {"Origin": "https://evil.example"}, {**WEB, "Sec-Fetch-Site": "cross-site"}])
def test_the_marker_never_skips_the_origin_check_for_cookie_writes(client, monkeypatch, stop_after_sign_in, origin):
    _web_sign_in(client, monkeypatch)
    plain, marked = _call_all(client, origin), _call_all(client, {**origin, **PLACEHOLDER})
    assert marked == plain
    for (method, _path), result in marked.items():
        expected = (418, "Developer accepted") if method == "GET" else (403, "Untrusted request origin")
        assert result == expected


def test_the_marker_does_not_work_as_a_bearer_outside_developer_mode(client, monkeypatch):
    """Player endpoints keep their existing rule: the web app sends them no bearer at all."""
    _web_sign_in(client, monkeypatch)
    assert client.get("/api/me").status_code == 200
    assert client.get("/api/me", headers=PLACEHOLDER).status_code == 401
