"""Regression for feedback #389: Developer pages must authenticate through the real web cookie session.

On the web, sign-in returns the marker "cookie-session" and keeps the real session in the HttpOnly
mb_session cookie. The backend reads a bearer token before the cookie, so a page that sends the
marker as a bearer hides the valid cookie and gets 401 "Sign in to use Developer mode.".
These tests use the real web login path (Origin header, Set-Cookie) rather than a bearer fixture.
"""
import pytest

from test_dev_mode import client, _sign_in, DEV_EMAIL  # noqa: F401

AGENT_COMM = "/api/dev/agent-communication"
BOT_ACTIONS = "/api/dev/agent-communication/actions"
WEB = {"Origin": "https://testserver"}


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


@pytest.mark.parametrize("path", [AGENT_COMM, BOT_ACTIONS])
def test_cookie_session_marker_sent_as_bearer_hides_the_web_cookie(client, monkeypatch, path):
    """Documents the failure mode: the placeholder bearer overrides the valid cookie."""
    _web_sign_in(client, monkeypatch)
    response = client.get(path, headers={"Authorization": "Bearer cookie-session"})
    assert response.status_code == 401
    assert response.json()["detail"] == "Sign in to use Developer mode."
    # Without the placeholder the same cookie session is accepted.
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
