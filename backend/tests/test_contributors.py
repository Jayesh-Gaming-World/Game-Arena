from app import contributors
"""Approved contributors allowlist, trusted-dev admin API, and instant Feedback MCP revocation."""
import base64
import hashlib
import uuid
from urllib.parse import parse_qs, urlsplit

import httpx
import pytest
from fastapi.testclient import TestClient

from app import auth, contributors, db, mcp_oauth
from app.main import app

ORIGIN = "https://testserver"
RESOURCE = ORIGIN + "/mcp"
REDIRECT = "https://chatgpt.com/connector_platform_oauth_redirect"
VERIFIER = "v" * 64
CHALLENGE = base64.urlsafe_b64encode(hashlib.sha256(VERIFIER.encode()).digest()).rstrip(b"=").decode()
DEV_EMAIL = "owner-dev@example.com"
PLAYER_EMAIL = "external-contributor@example.com"


def _clear_all():
    with db.get_connection() as connection:
        connection.execute(
            "TRUNCATE login_limits, sessions, user_identities, users, wallets, "
            "approved_contributors, mcp_oauth_clients, mcp_oauth_states, "
            "mcp_oauth_codes, mcp_oauth_refresh_tokens RESTART IDENTITY CASCADE"
        )
        connection.commit()


@pytest.fixture()
def client(disposable_database, monkeypatch):
    monkeypatch.setenv("DEV_MODE_EMAILS", DEV_EMAIL)
    monkeypatch.setenv(
        "APPROVED_CONTRIBUTORS_SEED",
        "jayeshVenkat:owner:grok-bot,vsundramurthy:contributor,y3shw8nth:contributor",
    )
    monkeypatch.setattr(auth, "google_client_id", lambda: "google-test-id")
    db.init_db()
    _clear_all()
    db.init_db()
    with TestClient(app, base_url=ORIGIN) as test_client:
        yield test_client
    _clear_all()


def _sign_in_google(client, monkeypatch, email: str, display_name: str):
    identity = {
        "provider_user_id": str(uuid.uuid4()),
        "display_name": display_name,
        "email": email,
        "email_verified": True,
    }
    monkeypatch.setattr(auth, "verify_google", lambda _token: identity)
    res = client.post("/api/auth/login", json={"provider": "google", "id_token": "t"})
    assert res.status_code == 200, res.text
    login = res.json()
    return login, {"Authorization": f"Bearer {login['token']}", "Origin": ORIGIN}


def _setup_mcp(monkeypatch, writers: str):
    monkeypatch.setenv("GITHUB_MCP_CLIENT_ID", "gh-client")
    monkeypatch.setenv("GITHUB_MCP_CLIENT_SECRET", "gh-secret")
    monkeypatch.setenv("FEEDBACK_MCP_TOKEN_SECRET", "s" * 48)
    monkeypatch.setenv("FEEDBACK_MCP_WRITERS", writers)
    monkeypatch.delenv("FEEDBACK_MCP_READERS", raising=False)
    monkeypatch.delenv("FEEDBACK_MCP_PUBLIC_ORIGIN", raising=False)

    who = {"login": "jayeshVenkat", "id": 101}

    def fake_post(url, **kwargs):
        return httpx.Response(200, json={"access_token": "gho_test"}, request=httpx.Request("POST", url))

    def fake_get(url, **kwargs):
        return httpx.Response(
            200, json={"login": who["login"], "id": who["id"]}, request=httpx.Request("GET", url)
        )

    monkeypatch.setattr(mcp_oauth.httpx, "post", fake_post)
    monkeypatch.setattr(mcp_oauth.httpx, "get", fake_get)
    return who


def _mcp_sign_in(client, who, login: str):
    who["login"] = login
    reg = client.post("/oauth/register", json={"redirect_uris": [REDIRECT], "client_name": "Bot"})
    assert reg.status_code == 201, reg.text
    client_id = reg.json()["client_id"]
    authz = client.get(
        "/oauth/authorize",
        params={
            "response_type": "code",
            "client_id": client_id,
            "redirect_uri": REDIRECT,
            "code_challenge": CHALLENGE,
            "code_challenge_method": "S256",
            "state": "st",
            "resource": RESOURCE,
        },
        follow_redirects=False,
    )
    state = parse_qs(urlsplit(authz.headers["location"]).query)["state"][0]
    page = client.get("/oauth/github/callback", params={"code": "gh-code", "state": state}, follow_redirects=False)
    assert page.status_code == 200, page.text
    consent = page.text.split("name='consent' value='")[1].split("'")[0]
    done = client.post(
        "/oauth/consent",
        data={"consent": consent, "decision": "allow"},
        headers={"Origin": ORIGIN},
        follow_redirects=False,
    )
    assert done.status_code == 302, done.text
    code = parse_qs(urlsplit(done.headers["location"]).query)["code"][0]
    tok = client.post(
        "/oauth/token",
        data={
            "grant_type": "authorization_code",
            "code": code,
            "client_id": client_id,
            "redirect_uri": REDIRECT,
            "code_verifier": VERIFIER,
            "resource": RESOURCE,
        },
    )
    assert tok.status_code == 200, tok.text
    return tok.json()["access_token"]


def _mcp_ping(client, token: str):
    return client.post(
        "/mcp",
        json={"jsonrpc": "2.0", "id": 1, "method": "ping"},
        headers={"Authorization": f"Bearer {token}"},
    )


def test_seeded_contributors_and_public_endpoint(client):
    res = client.get("/api/contributors/approved")
    assert res.status_code == 200
    assert "no-store" in res.headers.get("cache-control", "")
    items = res.json()["contributors"]
    assert [c["github_login"] for c in items] == ["jayeshVenkat", "vsundramurthy", "y3shw8nth"]
    assert items[0]["role"] == "owner"
    assert all(c["auto_merge_enabled"] is True for c in items)
    # Public endpoint must never leak notes, audit metadata, or secrets
    for item in items:
        assert set(item.keys()) == {"github_login", "role", "auto_merge_enabled", "maintainer_actor", "updated_at"}


def test_dev_endpoints_require_trusted_dev_and_stay_separate_from_contributors(client, monkeypatch):
    # Unauthenticated -> 401
    assert client.get("/api/dev/contributors").status_code == 401
    assert client.post("/api/dev/contributors", json={"github_login": "octocat"}, headers={"Origin": ORIGIN}).status_code == 401
    assert client.patch("/api/dev/contributors/vsundramurthy", json={"status": "revoked"}, headers={"Origin": ORIGIN}).status_code == 401

    assert client.patch("/api/dev/contributors/vsundramurthy", json={"role": "owner"}, headers={"Origin": ORIGIN}).status_code == 401

    # Non-dev Google user -> 403 even after being added as an approved contributor
    player_login, player_headers = _sign_in_google(client, monkeypatch, PLAYER_EMAIL, "External Dev")
    assert player_login["player"]["is_dev"] is False

    _, dev_headers = _sign_in_google(client, monkeypatch, DEV_EMAIL, "Jayesh")
    added = client.post(
        "/api/dev/contributors",
        headers=dev_headers,
        json={"github_login": "external-dev", "display_name": "External Dev"},
    )
    assert added.status_code == 201

    # Still NOT a trusted developer!
    assert client.get("/api/me", headers=player_headers).json()["is_dev"] is False
    assert client.get("/api/dev/contributors", headers=player_headers).status_code == 403
    assert client.post("/api/dev/contributors", headers=player_headers, json={"github_login": "another"}).status_code == 403
    assert client.patch("/api/dev/contributors/vsundramurthy", headers=player_headers, json={"status": "revoked"}).status_code == 403
    assert client.patch("/api/dev/contributors/external-dev", headers=player_headers, json={"role": "owner"}).status_code == 403
    external = next(c for c in client.get("/api/contributors/approved").json()["contributors"] if c["github_login"] == "external-dev")
    assert external["role"] == "contributor"


def test_add_validate_revoke_restore_and_owner_protection(client, monkeypatch):
    _, dev_headers = _sign_in_google(client, monkeypatch, DEV_EMAIL, "Jayesh")

    # Invalid GitHub usernames rejected with 422
    for bad in ("-leading", "trailing-", "double--hyphen", "has space", "a" * 40, "@"):
        res = client.post("/api/dev/contributors", headers=dev_headers, json={"github_login": bad})
        assert res.status_code == 422, (bad, res.text)

    # Add with leading @ stripped
    added = client.post(
        "/api/dev/contributors",
        headers=dev_headers,
        json={"github_login": "@Octo-Cat", "display_name": "Octo", "auto_merge_enabled": False, "note": "Guest PRs"},
    )
    assert added.status_code == 201, added.text
    body = added.json()
    assert body["reactivated"] is False
    assert body["contributor"]["github_login"] == "Octo-Cat"
    assert body["contributor"]["auto_merge_enabled"] is False
    assert body["contributor"]["status"] == "active"
    assert body["contributor"]["note"] == "Guest PRs"

    # Case-insensitive duplicate while active -> 409
    dup = client.post("/api/dev/contributors", headers=dev_headers, json={"github_login": "octo-cat"})
    assert dup.status_code == 409

    # Toggle auto_merge_enabled
    toggled = client.patch(
        "/api/dev/contributors/octo-cat",
        headers=dev_headers,
        json={"auto_merge_enabled": True},
    )
    assert toggled.status_code == 200
    assert toggled.json()["contributor"]["auto_merge_enabled"] is True

    # Revoke removes from public endpoint immediately
    revoked = client.patch(
        "/api/dev/contributors/OCTO-CAT",
        headers=dev_headers,
        json={"status": "revoked"},
    )
    assert revoked.status_code == 200
    assert revoked.json()["contributor"]["status"] == "revoked"
    assert revoked.json()["contributor"]["revoked_at"] is not None

    public_logins = [c["github_login"].lower() for c in client.get("/api/contributors/approved").json()["contributors"]]
    assert "octo-cat" not in public_logins

    # Admin list summary reflects 3 active + 1 revoked
    listed = client.get("/api/dev/contributors", headers=dev_headers).json()
    assert listed["summary"] == {"total": 4, "active": 3, "revoked": 1}

    # Re-adding a revoked contributor reactivates them cleanly
    reactivated = client.post(
        "/api/dev/contributors",
        headers=dev_headers,
        json={"github_login": "octo-cat", "note": "Back on the team"},
    )
    assert reactivated.status_code == 200
    assert reactivated.json()["reactivated"] is True
    assert reactivated.json()["contributor"]["status"] == "active"
    assert reactivated.json()["contributor"]["revoked_at"] is None
    assert reactivated.json()["contributor"]["note"] == "Back on the team"

    # An explicitly promoted active contributor becomes protected immediately.
    promoted = client.patch("/api/dev/contributors/octo-cat", headers=dev_headers, json={"role": "owner"})
    assert promoted.status_code == 200, promoted.text
    assert promoted.json()["contributor"]["role"] == "owner"
    assert promoted.json()["contributor"]["is_protected"] is True
    assert promoted.json()["contributor"]["auto_merge_enabled"] is True
    assert any(c["github_login"].lower() == "octo-cat" and c["role"] == "owner"
               for c in client.get("/api/contributors/approved").json()["contributors"])
    assert client.patch("/api/dev/contributors/octo-cat", headers=dev_headers, json={"role": "contributor"}).status_code == 400
    assert client.patch("/api/dev/contributors/octo-cat", headers=dev_headers, json={"status": "revoked"}).status_code == 400

    # Owner protection: jayeshVenkat cannot be revoked or demoted
    assert client.patch(
        "/api/dev/contributors/jayeshVenkat", headers=dev_headers, json={"status": "revoked"}
    ).status_code == 400
    assert client.patch(
        "/api/dev/contributors/jayeshvenkat", headers=dev_headers, json={"role": "contributor"}
    ).status_code == 400


def test_feedback_mcp_enforces_active_contributor_and_instant_403_on_revoke(client, monkeypatch):
    _, dev_headers = _sign_in_google(client, monkeypatch, DEV_EMAIL, "Jayesh")
    who = _setup_mcp(monkeypatch, "jayeshVenkat, vsundramurthy, unlisted-user")

    # 1. Valid OAuth token for user NOT in approved_contributors -> immediate 403
    unlisted_token = _mcp_sign_in(client, who, "unlisted-user")
    denied = _mcp_ping(client, unlisted_token)
    assert denied.status_code == 403, denied.text
    assert denied.json()["error"] == "contributor_revoked"

    # 2. Active approved contributor succeeds (200)
    active_token = _mcp_sign_in(client, who, "vsundramurthy")
    ok = _mcp_ping(client, active_token)
    assert ok.status_code == 200, ok.text

    # 3. Revoke via Developer API -> exact same unexpired bearer token immediately gets 403
    rev = client.patch("/api/dev/contributors/vsundramurthy", headers=dev_headers, json={"status": "revoked"})
    assert rev.status_code == 200
    blocked = _mcp_ping(client, active_token)
    assert blocked.status_code == 403, blocked.text
    assert blocked.json()["error"] == "contributor_revoked"

    # 4. Restore via Developer API -> MCP access immediately works again
    restored = client.patch("/api/dev/contributors/vsundramurthy", headers=dev_headers, json={"status": "active"})
    assert restored.status_code == 200
    ok_again = _mcp_ping(client, active_token)
    assert ok_again.status_code == 200, ok_again.text


def test_empty_db_has_no_hardcoded_seed_contributors(disposable_database, monkeypatch):
    monkeypatch.delenv("APPROVED_CONTRIBUTORS_SEED", raising=False)
    db.init_db()
    _clear_all()
    db.init_db()
    with TestClient(app, base_url=ORIGIN) as test_client:
        res = test_client.get("/api/contributors/approved")
        assert res.status_code == 200
        assert res.json()["contributors"] == []


def test_maintainer_role_alias_and_maintainer_actor_and_owner_identity_status(client, monkeypatch):
    from app import contributors

    _, dev_headers = _sign_in_google(client, monkeypatch, DEV_EMAIL, "Dev")

    # Accepting role="maintainer" normalizes to stored "owner" and validates maintainer_actor
    created = client.post(
        "/api/dev/contributors",
        headers=dev_headers,
        json={"github_login": "second-maint", "role": "maintainer", "maintainer_actor": "claude"},
    )
    assert created.status_code == 201, created.text
    row = created.json()["contributor"]
    assert row["role"] == "owner"
    assert row["maintainer_actor"] == "claude"
    assert row["is_protected"] is True

    # Non-owner cannot configure maintainer_actor
    bad_contrib = client.post(
        "/api/dev/contributors",
        headers=dev_headers,
        json={"github_login": "regular-dev", "role": "contributor", "maintainer_actor": "grok-bot"},
    )
    assert bad_contrib.status_code == 422

    # Invalid actor slug rejected
    bad_slug = client.patch(
        "/api/dev/contributors/second-maint",
        headers=dev_headers,
        json={"maintainer_actor": "Not Valid!"},
    )
    assert bad_slug.status_code == 422

    # PATCH accepts role="maintainer" and updates maintainer_actor on active owners
    updated = client.patch(
        "/api/dev/contributors/vsundramurthy",
        headers=dev_headers,
        json={"role": "maintainer", "maintainer_actor": "gemini"},
    )
    assert updated.status_code == 200, updated.text
    assert updated.json()["contributor"]["role"] == "owner"
    assert updated.json()["contributor"]["maintainer_actor"] == "gemini"

    # Public endpoint exposes maintainer_actor
    public = {c["github_login"].lower(): c for c in client.get("/api/contributors/approved").json()["contributors"]}
    assert public["second-maint"]["maintainer_actor"] == "claude"
    assert public["vsundramurthy"]["maintainer_actor"] == "gemini"

    # owner_identity_status (PR #368 compatible) checks role='owner' and configured maintainer_actor
    assert contributors.owner_identity_status("second-maint", "claude") == {"approved": True, "maintainer": True}
    assert contributors.owner_identity_status("second-maint", "grok-bot") == {"approved": True, "maintainer": False}
    assert contributors.owner_identity_status("vsundramurthy", "gemini") == {"approved": True, "maintainer": True}
    assert contributors.owner_identity_status("y3shw8nth", "grok-bot") == {"approved": True, "maintainer": False}
    assert contributors.owner_identity_status("unknown-user", "grok-bot") == {"approved": False, "maintainer": False}


@pytest.mark.parametrize("role", ["maintainer", "owner"])
def test_maintainer_and_legacy_owner_inputs_preserve_authorization(client, monkeypatch, role):
    from app import ci_queue, contributors

    _, dev_headers = _sign_in_google(client, monkeypatch, DEV_EMAIL, "Developer")

    def stored(login):
        with db.get_connection() as connection:
            return connection.execute(
                "SELECT role, status FROM approved_contributors WHERE github_login_lower = %s", (login,)
            ).fetchone()

    created = client.post(
        "/api/dev/contributors", headers=dev_headers,
        json={"github_login": "created-maintainer", "role": role},
    )
    assert created.status_code == 201, created.text
    assert created.json()["contributor"]["role"] == "owner"
    assert created.json()["contributor"]["is_protected"] is True
    assert stored("created-maintainer") == {"role": "owner", "status": "active"}

    promoted_identity = mcp_oauth.Identity("vsundramurthy", "102", frozenset({mcp_oauth.WRITE}))
    assert contributors.is_mcp_owner(promoted_identity) is False
    assert ci_queue.queue_role(promoted_identity) == "contributor"

    promoted = client.patch(
        "/api/dev/contributors/vsundramurthy", headers=dev_headers, json={"role": role}
    )
    assert promoted.status_code == 200, promoted.text
    assert promoted.json()["contributor"]["role"] == "owner"
    assert promoted.json()["contributor"]["is_protected"] is True
    assert stored("vsundramurthy") == {"role": "owner", "status": "active"}

    assert contributors.is_mcp_owner(promoted_identity) is True
    assert ci_queue.queue_role(promoted_identity) == "owner"
    wrong_identity = mcp_oauth.Identity("vsundramurthy", "999", frozenset({mcp_oauth.WRITE}))
    assert contributors.is_mcp_owner(wrong_identity) is False
    read_only = mcp_oauth.Identity("vsundramurthy", "102", frozenset({mcp_oauth.READ}))
    assert contributors.is_mcp_owner(read_only) is False

    # Repeated startup keeps the persisted role and identity binding unchanged.
    contributors.init_contributors()
    contributors.init_contributors()
    assert stored("vsundramurthy") == {"role": "owner", "status": "active"}
    assert contributors.is_mcp_owner(promoted_identity) is True

    # Old and new clients may repeat either alias without changing permissions.
    for alias in ("owner", "maintainer"):
        repeated = client.patch(
            "/api/dev/contributors/vsundramurthy", headers=dev_headers, json={"role": alias}
        )
        assert repeated.status_code == 200, repeated.text
        assert repeated.json()["contributor"]["role"] == "owner"

    revoked = client.patch(
        "/api/dev/contributors/vsundramurthy", headers=dev_headers, json={"status": "revoked"}
    )
    assert revoked.status_code == 400
    assert revoked.json()["detail"] == "A maintainer cannot be revoked."
    demoted = client.patch(
        "/api/dev/contributors/vsundramurthy", headers=dev_headers, json={"role": "contributor"}
    )
    assert demoted.status_code == 400
    assert demoted.json()["detail"] == "The maintainer role cannot be removed."

    assert client.patch(
        "/api/dev/contributors/y3shw8nth", headers=dev_headers, json={"status": "revoked"}
    ).status_code == 200
    restored = client.post(
        "/api/dev/contributors", headers=dev_headers,
        json={"github_login": "y3shw8nth", "role": role},
    )
    assert restored.status_code == 200, restored.text
    assert restored.json()["reactivated"] is True
    assert restored.json()["contributor"]["role"] == "owner"
    assert stored("y3shw8nth") == {"role": "owner", "status": "active"}

    for endpoint in ("/api/contributors/approved", "/api/dev/contributors"):
        items = client.get(endpoint, headers=dev_headers).json()["contributors"]
        assert {c["github_login"].lower(): c["role"] for c in items} == {
            "jayeshvenkat": "owner",
            "vsundramurthy": "owner",
            "y3shw8nth": "owner",
            "created-maintainer": "owner",
        }


@pytest.mark.parametrize("bad_role", ["admin", "Maintainer", "", 1])
def test_invalid_contributor_roles_are_rejected(client, monkeypatch, bad_role):
    _, dev_headers = _sign_in_google(client, monkeypatch, DEV_EMAIL, "Developer")
    assert client.post(
        "/api/dev/contributors", headers=dev_headers,
        json={"github_login": "invalid-role", "role": bad_role},
    ).status_code == 422
    assert client.patch(
        "/api/dev/contributors/vsundramurthy", headers=dev_headers, json={"role": bad_role}
    ).status_code == 422
    roles = {
        c["github_login"]: c["role"]
        for c in client.get("/api/contributors/approved").json()["contributors"]
    }
    assert "invalid-role" not in roles
    assert roles["vsundramurthy"] == "contributor"


def test_maintainer_promotion_requires_trusted_developer(client, monkeypatch):
    from app import contributors

    body = {"github_login": "unapproved-maintainer", "role": "maintainer"}
    assert client.post("/api/dev/contributors", json=body, headers={"Origin": ORIGIN}).status_code == 401
    assert client.patch(
        "/api/dev/contributors/vsundramurthy", json={"role": "maintainer"}, headers={"Origin": ORIGIN}
    ).status_code == 401

    _, player_headers = _sign_in_google(client, monkeypatch, PLAYER_EMAIL, "Player")
    assert client.post("/api/dev/contributors", json=body, headers=player_headers).status_code == 403
    assert client.patch(
        "/api/dev/contributors/vsundramurthy", json={"role": "maintainer"}, headers=player_headers
    ).status_code == 403
    assert contributors.is_approved_contributor("unapproved-maintainer") is False
    identity = mcp_oauth.Identity("vsundramurthy", "102", frozenset({mcp_oauth.WRITE}))
    assert contributors.is_mcp_owner(identity) is False


def test_upgrade_from_pre_actor_schema_backfills_default_maintainer_actor(client):
    """Blocker #1: upgrading an existing DB without maintainer_actor preserves the agreed actor rule."""
    with db.get_connection() as conn:
        conn.execute("ALTER TABLE approved_contributors DROP COLUMN IF EXISTS maintainer_actor")
        conn.execute(
            """
            INSERT INTO approved_contributors (github_login, github_login_lower, role, status, added_by)
            VALUES ('alice-legacy', 'alice-legacy', 'owner', 'active', 'test'),
                   ('bob-contrib', 'bob-contrib', 'contributor', 'active', 'test')
            """
        )
        conn.commit()

    contributors.init_contributors()

    with db.get_connection() as conn:
        rows = {
            r["github_login_lower"]: r["maintainer_actor"]
            for r in conn.execute("SELECT github_login_lower, maintainer_actor FROM approved_contributors").fetchall()
        }
    assert rows["alice-legacy"] == contributors.DEFAULT_MAINTAINER_ACTOR
    assert rows["bob-contrib"] is None


def test_legacy_github_id_backfill_never_binds_to_second_maintainer(client, monkeypatch):
    """Blocker #3: an already-bound BOT_COLLAB_MAINTAINER_GITHUB_ID must not be bound to another maintainer."""
    with db.get_connection() as conn:
        conn.execute(
            """
            INSERT INTO approved_contributors (
                github_login, github_login_lower, role, status, added_by, maintainer_actor, mcp_github_user_id
            )
            VALUES
              ('alice-bound', 'alice-bound', 'owner', 'active', 'test', 'grok-bot', '12345'),
              ('bob-unbound', 'bob-unbound', 'owner', 'active', 'test', 'claude', NULL)
            """
        )
        conn.commit()

    monkeypatch.setenv("BOT_COLLAB_MAINTAINER_GITHUB_ID", "12345")
    monkeypatch.delenv("BOT_COLLAB_MAINTAINER_GITHUB_LOGIN", raising=False)
    contributors.init_contributors()

    with db.get_connection() as conn:
        rows = {
            r["github_login_lower"]: r["mcp_github_user_id"]
            for r in conn.execute("SELECT github_login_lower, mcp_github_user_id FROM approved_contributors").fetchall()
        }
    assert rows["alice-bound"] == "12345"
    assert rows["bob-unbound"] is None


def test_maintainer_actor_max_length_is_32(client, monkeypatch):
    _, headers = _sign_in_google(client, monkeypatch, DEV_EMAIL, 'Dev')
    too_long = "a" * 33
    res = client.post(
        "/api/dev/contributors",
        headers=headers,
        json={"github_login": "len-maint", "role": "maintainer", "maintainer_actor": too_long},
    )
    assert res.status_code == 422, res.text
    ok = client.post(
        "/api/dev/contributors",
        headers=headers,
        json={"github_login": "len-maint", "role": "maintainer", "maintainer_actor": "a" * 32},
    )
    assert ok.status_code == 201, ok.text
