"""Authenticated PR owner identity check backed by approved_contributors."""
import pytest
from fastapi.testclient import TestClient

from app import contributors, db
from app.main import app

ORIGIN = "https://testserver"
SECRET = "owner-check-test-secret-value"
PATH = "/api/contributors/owner-check"


def _clear():
    with db.get_connection() as connection:
        connection.execute("TRUNCATE approved_contributors RESTART IDENTITY CASCADE")
        connection.commit()


def _add(login: str, role: str = "contributor", status: str = "active"):
    with db.get_connection() as connection:
        connection.execute(
            """
            INSERT INTO approved_contributors (github_login, github_login_lower, role, status, added_by)
            VALUES (%s, %s, %s, %s, 'test')
            """,
            (login, login.lower(), role, status),
        )
        connection.commit()


def _sessions() -> int:
    with db.get_connection() as connection:
        return int(connection.execute("SELECT COUNT(*) AS n FROM sessions").fetchone()["n"])


@pytest.fixture()
def client(disposable_database, monkeypatch):
    monkeypatch.setenv("OWNER_CHECK_TOKEN", SECRET)
    db.init_db()
    _clear()
    contributors._owner_check_hits.clear()
    with TestClient(app, base_url=ORIGIN) as test_client:
        yield test_client
    _clear()


def _get(client, login, actor, token=SECRET):
    headers = {"Authorization": f"Bearer {token}"} if token is not None else {}
    return client.get(PATH, params={"login": login, "actor": actor}, headers=headers)


def test_requires_the_bearer_secret(client):
    assert _get(client, "owner-login", "human", token=None).status_code == 401
    assert _get(client, "owner-login", "human", token="wrong-secret").status_code == 401
    res = client.get(PATH, params={"login": "x", "actor": "human"}, headers={"Authorization": SECRET})
    assert res.status_code == 401
    assert res.headers.get("www-authenticate") == "Bearer"


def test_fails_closed_when_secret_is_not_configured(client, monkeypatch):
    monkeypatch.delenv("OWNER_CHECK_TOKEN", raising=False)
    assert _get(client, "owner-login", "human", token="").status_code == 401
    assert _get(client, "owner-login", "human").status_code == 401


def test_returns_only_two_booleans(client):
    _add("Repo-Owner", "owner")
    _add("Some-Contributor")
    before = _sessions()
    res = _get(client, "some-contributor", "chatgpt")
    assert res.status_code == 200
    assert res.json() == {"approved": True, "maintainer": False}
    assert res.headers["cache-control"] == "no-store"
    text = res.text.lower()
    for leak in ["some-contributor", "email", "display", "role", "note"]:
        assert leak not in text
    assert _sessions() == before


def test_owner_role_with_maintainer_actor_is_maintainer(client):
    _add("Repo-Owner", "owner")
    for actor in ["ci", "review"]:
        assert _get(client, "repo-owner", actor).json() == {"approved": True, "maintainer": True}
    for actor in ["human", "grok-bot"]:
        assert _get(client, "REPO-OWNER", actor).json() == {"approved": True, "maintainer": False}


def test_contributor_claiming_maintainer_actor_is_not_maintainer(client):
    _add("Some-Contributor")
    assert _get(client, "some-contributor", "ci").json() == {"approved": True, "maintainer": False}


def test_revoked_unknown_and_invalid_are_not_approved(client):
    _add("Gone-Contributor", status="revoked")
    _add("Repo-Owner", "owner", status="revoked")
    for login, actor in [
        ("gone-contributor", "claude"),
        ("repo-owner", "ci"),
        ("nobody-here", "human"),
        ("bad login", "human"),
        ("", "human"),
        ("some-contributor", "not an actor"),
    ]:
        res = _get(client, login, actor)
        assert res.status_code == 200
        assert res.json() == {"approved": False, "maintainer": False}, (login, actor)


def test_rate_limit(client):
    codes = [_get(client, "nobody", "human", token="wrong").status_code for _ in range(contributors.OWNER_CHECK_RATE_LIMIT + 1)]
    assert codes[-1] == 429
    assert set(codes[:-1]) == {401}
