"""Developer > Reload AC: who may use it, searching, granting, the audit log and account deletion."""
import pytest

from app.db import get_connection
from tests.test_dev_mode import DEV_EMAIL, _bearer, _sign_in, client  # noqa: F401 - fixture


pytestmark = pytest.mark.reuse_schema

def _allow(monkeypatch, value=DEV_EMAIL):
    monkeypatch.setenv("DEV_AC_RELOAD_EMAILS", value)


def _player(client, monkeypatch, email, name="Tester"):
    login = _sign_in(client, monkeypatch, email=email)
    client.cookies.clear()
    renamed = client.post("/api/me/name", headers=_bearer(login), json={"display_name": name})
    assert renamed.status_code == 200, renamed.text
    return _bearer(login)


def _rows(sql, params=()):
    with get_connection() as connection:
        return connection.execute(sql, params).fetchall()


def _user_id(email):
    return int(_rows("SELECT user_id FROM user_identities WHERE email = %s", (email,))[0]["user_id"])


def _calls(client, headers, target=1):
    return [
        client.get("/api/dev/ac-reload/users", headers=headers),
        client.get("/api/dev/ac-reload/history", headers=headers),
        client.post("/api/dev/ac-reload", headers=headers, json={"target_user_id": target, "amount_ac": 100}),
    ]


def _assert_refused(client, headers, status):
    assert [response.status_code for response in _calls(client, headers)] == [status] * 3
    assert _rows("SELECT * FROM dev_ac_reloads") == []
    assert _rows("SELECT * FROM wallets WHERE balance > 0") == []


@pytest.mark.parametrize("value", [None, "", " , ,"])
def test_empty_whitelist_disables_reload_even_for_a_developer(client, monkeypatch, value):
    if value is None:
        monkeypatch.delenv("DEV_AC_RELOAD_EMAILS", raising=False)
    else:
        _allow(monkeypatch, value)
    headers = _player(client, monkeypatch, DEV_EMAIL)
    profile = client.get("/api/me", headers=headers).json()
    assert profile["is_dev"] is True and profile["can_reload_ac"] is False
    _assert_refused(client, headers, 403)


def test_reload_list_alone_is_not_enough(client, monkeypatch):
    _allow(monkeypatch, "outsider@example.com")
    headers = _player(client, monkeypatch, "outsider@example.com")
    profile = client.get("/api/me", headers=headers).json()
    assert profile["is_dev"] is False and profile["can_reload_ac"] is False
    _assert_refused(client, headers, 403)


def test_developer_not_on_the_reload_list_is_refused(client, monkeypatch):
    _allow(monkeypatch, "someone@else.test")
    headers = _player(client, monkeypatch, DEV_EMAIL)
    assert client.get("/api/me", headers=headers).json()["can_reload_ac"] is False
    _assert_refused(client, headers, 403)


@pytest.mark.parametrize("provider, verified", [("google", False), ("facebook", True)])
def test_only_a_verified_google_sign_in_counts(client, monkeypatch, provider, verified):
    _allow(monkeypatch)
    login = _sign_in(client, monkeypatch, provider=provider, email=DEV_EMAIL, verified=verified)
    client.cookies.clear()
    assert login["player"]["can_reload_ac"] is False
    _assert_refused(client, _bearer(login), 403)


def test_signed_out_requests_get_401(client, monkeypatch):
    _allow(monkeypatch)
    _assert_refused(client, {}, 401)


def test_search_grant_and_history(client, monkeypatch):
    _allow(monkeypatch, f" Other@X.test, {DEV_EMAIL.upper()} ")
    player = _player(client, monkeypatch, "rim.rattler@example.com", "Rim Rattler")
    dev = _player(client, monkeypatch, DEV_EMAIL, "Coder")
    assert client.get("/api/me", headers=dev).json()["can_reload_ac"] is True
    player_id, dev_id = _user_id("rim.rattler@example.com"), _user_id(DEV_EMAIL)
    with get_connection() as connection:
        connection.execute("DELETE FROM wallets")
        connection.commit()

    def search(q, **params):
        response = client.get("/api/dev/ac-reload/users", headers=dev, params={"q": q, **params})
        assert response.status_code == 200, response.text
        assert response.headers["cache-control"] == "private, no-store"
        return response.json()["users"]

    found = search("rATTl")
    assert found == [{"user_id": player_id, "display_name": "Rim Rattler", "email": "rim.rattler@example.com",
                      "providers": ["google"], "balance": 0, "is_self": False}]
    assert [u["user_id"] for u in search("RATTLER@example")] == [player_id]
    assert search(str(player_id))[0]["user_id"] == player_id
    assert {u["user_id"] for u in search("")} == {player_id, dev_id}
    assert len(search("", limit=1)) == 1
    assert [u["is_self"] for u in search("Coder")] == [True]
    # Wildcards and SQL are matched as plain text.
    for text in ("%", "_attler", "' OR 1=1 --", "99999999999999999999", "\x00zz"):
        assert search(text) == []
    assert client.get("/api/dev/ac-reload/users", headers=dev, params={"limit": 51}).status_code == 422

    assert _rows("SELECT * FROM wallets WHERE user_id = %s", (player_id,)) == []
    first = client.post("/api/dev/ac-reload", headers=dev,
                        json={"target_user_id": player_id, "amount_ac": 500, "note": "  boost\n test  "})
    assert first.status_code == 200, first.text
    assert first.headers["cache-control"] == "private, no-store"
    body = first.json()
    assert (body["balance"], body["amount_ac"], body["target_user_id"], body["is_self"]) == (500, 500, player_id, False)
    assert body["reload"]["note"] == "boost test" and body["reload"]["admin_email"] == DEV_EMAIL
    second = client.post("/api/dev/ac-reload", headers=dev, json={"target_user_id": player_id, "amount_ac": 10_000})
    assert second.json()["balance"] == 10_500 and second.json()["wallet_id"] == body["wallet_id"]
    own = client.post("/api/dev/ac-reload", headers=dev, json={"target_user_id": dev_id, "amount_ac": 1})
    assert own.json()["is_self"] is True

    assert client.get("/api/wallet", headers=player).json()["balance"] == 10_500
    assert search("rattler")[0]["balance"] == 10_500
    audit = _rows("SELECT * FROM dev_ac_reloads ORDER BY id")
    assert [(r["admin_user_id"], r["target_user_id"], r["amount_ac"], r["balance_after"]) for r in audit] == [
        (dev_id, player_id, 500, 500), (dev_id, player_id, 10_000, 10_500), (dev_id, dev_id, 1, 1)]
    assert audit[0]["target_wallet_id"] == body["wallet_id"]
    # Grants are not AC earned by playing.
    for table in ("wallet_badges", "daily_challenge_progress", "daily_extra_challenge_claims",
                  "bullseye_challenge_claims"):
        assert _rows(f"SELECT * FROM {table} WHERE wallet_id = %s AND " +
                     ("claimed" if table == "daily_challenge_progress" else "TRUE"), (body["wallet_id"],)) == []

    history = client.get("/api/dev/ac-reload/history", headers=dev, params={"limit": 2})
    assert history.headers["cache-control"] == "private, no-store"
    entries = history.json()["reloads"]
    assert [e["amount_ac"] for e in entries] == [1, 10_000]
    assert entries[1]["target_name"] == "Rim Rattler" and entries[1]["target_email"] == "rim.rattler@example.com"
    assert entries[1]["balance_after"] == 10_500 and entries[1]["created_at"].endswith("Z")


@pytest.mark.parametrize("change", [
    {"amount_ac": 0}, {"amount_ac": -10}, {"amount_ac": 10_001}, {"amount_ac": 1.5}, {"amount_ac": "100"},
    {"amount_ac": True}, {"target_user_id": 0}, {"target_user_id": 2**31}, {"note": "x" * 161}, {"extra": 1},
])
def test_invalid_grants_change_nothing(client, monkeypatch, change):
    _allow(monkeypatch)
    dev = _player(client, monkeypatch, DEV_EMAIL)
    body = {"target_user_id": _user_id(DEV_EMAIL), "amount_ac": 100, **change}
    assert client.post("/api/dev/ac-reload", headers=dev, json=body).status_code == 422
    assert _rows("SELECT * FROM dev_ac_reloads") == []
    assert _rows("SELECT * FROM wallets WHERE balance > 0") == []


def test_unknown_account_and_untrusted_origin(client, monkeypatch):
    _allow(monkeypatch)
    dev = _player(client, monkeypatch, DEV_EMAIL)
    body = {"target_user_id": 999, "amount_ac": 100}
    assert client.post("/api/dev/ac-reload", headers=dev, json=body).status_code == 404
    body["target_user_id"] = _user_id(DEV_EMAIL)
    evil = {**dev, "Origin": "https://evil.example"}
    assert client.post("/api/dev/ac-reload", headers=evil, json=body).status_code == 403
    assert _rows("SELECT * FROM dev_ac_reloads") == []


def test_accounts_in_the_audit_log_can_still_be_deleted(client, monkeypatch):
    _allow(monkeypatch)
    player = _player(client, monkeypatch, "gone@example.com", "Gone Soon")
    dev = _player(client, monkeypatch, DEV_EMAIL, "Coder")
    player_id = _user_id("gone@example.com")
    grant = {"target_user_id": player_id, "amount_ac": 200, "note": "for Gone Soon"}
    assert client.post("/api/dev/ac-reload", headers=dev, json=grant).status_code == 200
    # A developer's grant to themselves points at the same account from all three keys.
    own = {"target_user_id": _user_id(DEV_EMAIL), "amount_ac": 5}
    assert client.post("/api/dev/ac-reload", headers=dev, json=own).status_code == 200
    exported = client.get("/api/account/data", headers=player).json()
    assert '"developer_ac_grants"' in client.get("/api/account/data", headers=player).text, exported

    assert client.post("/api/account/delete", headers=player, json={"confirm": "DELETE"}).status_code == 200
    row, _own = _rows("SELECT * FROM dev_ac_reloads ORDER BY id")
    assert row["target_user_id"] is None and row["target_wallet_id"] is None and row["note"] is None
    assert (row["amount_ac"], row["admin_email"]) == (200, DEV_EMAIL)
    _own_entry, entry = client.get("/api/dev/ac-reload/history", headers=dev).json()["reloads"]
    assert entry["target_name"] is None and entry["target_email"] is None

    assert client.post("/api/account/delete", headers=dev, json={"confirm": "DELETE"}).status_code == 200
    for row in _rows("SELECT * FROM dev_ac_reloads"):
        assert (row["admin_user_id"], row["target_user_id"], row["target_wallet_id"]) == (None, None, None)
        assert row["admin_email"] == ""
