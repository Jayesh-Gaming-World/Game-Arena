"""Developer mode: who gets it, and the dev-only feedback list and edit endpoints."""
import uuid

import pytest
from fastapi.testclient import TestClient

from app import api_security, auth
from app.db import get_connection
from app.main import app

pytestmark = pytest.mark.reuse_schema

DEV_EMAIL = "dev@example.com"
FEEDBACK_KEYS = {
    "id", "kind", "priority", "message", "reporter", "platform", "source", "status",
    "pr_details", "implementation", "client_build", "server_build", "created_at",
    "scope", "game", "reported_game", "tags", "learning", "fixer", "in_progress_at",
    "reporter_actor", "fixer_actor",
    "author_phase", "author_branch", "author_note", "author_phase_at", "follow_up_required",
}


def _clear(connection):
    connection.execute(
        "TRUNCATE login_limits, sessions, user_identities, users, private_feedback, feedback, wallets "
        "RESTART IDENTITY CASCADE"
    )


@pytest.fixture
def client(disposable_database, api_database, monkeypatch):
    monkeypatch.setenv("DEV_MODE_EMAILS", f" Someone@Else.test , {DEV_EMAIL.upper()} ,,")
    monkeypatch.setattr(auth, "google_client_id", lambda: "google-test-id")
    with api_database(seed_contributors=True) as connection:
        _clear(connection)
    try:
        with TestClient(app) as test_client:
            yield test_client
    finally:
        with get_connection() as connection:
            _clear(connection)


def _identity(email, verified):
    return {"provider_user_id": str(uuid.uuid4()), "display_name": "Tester",
            "email": email, "email_verified": verified}


def _sign_in(client, monkeypatch, provider="google", email=DEV_EMAIL, verified=True, identity=None):
    identity = identity or _identity(email, verified)
    monkeypatch.setattr(auth, f"verify_{provider}", lambda _token: identity)
    body = {"provider": provider, "id_token": "t"} if provider == "google" else {"provider": provider, "access_token": "t"}
    response = client.post("/api/auth/login", json=body)
    assert response.status_code == 200, response.text
    login = response.json()
    # New accounts start with a neutral nickname. Developer-mode tests expect the
    # chosen display name "Tester", which a player can set in Settings.
    if login.get("new_account") and identity.get("display_name"):
        renamed = client.post(
            "/api/me/name",
            headers={"Authorization": "Bearer " + login["token"]},
            json={"display_name": identity["display_name"]},
        )
        assert renamed.status_code == 200, renamed.text
        login["player"] = renamed.json()
    return login


def _bearer(login):
    return {"Authorization": f"Bearer {login['token']}"}


@pytest.fixture
def dev(client, monkeypatch):
    return _bearer(_sign_in(client, monkeypatch))


def _report(client, **overrides):
    body = {"kind": "bug", "priority": "P2", "message": "Rim rattles", "player_name": "Ace",
            "platform": "web", "source": "arena", **overrides}
    response = client.post("/api/feedback", json=body)
    assert response.status_code == 201, response.text
    return response.json()


def test_verified_whitelisted_google_login_is_dev(client, monkeypatch):
    login = _sign_in(client, monkeypatch, email="  Dev@Example.COM ")
    assert login["player"]["is_dev"] is True
    profile = client.get("/api/me", headers=_bearer(login)).json()
    assert profile["is_dev"] is True
    assert "email" not in profile and "email" not in login["player"]
    assert DEV_EMAIL not in client.get("/api/me", headers=_bearer(login)).text.lower()
    renamed = client.post("/api/me/name", headers=_bearer(login), json={"display_name": "Coder"})
    assert renamed.json()["is_dev"] is True


@pytest.mark.parametrize("provider, email, verified", [
    ("google", "player@example.com", True),
    ("google", DEV_EMAIL, False),
    ("google", None, False),
    ("facebook", DEV_EMAIL, True),
])
def test_other_logins_are_not_dev(client, monkeypatch, provider, email, verified):
    login = _sign_in(client, monkeypatch, provider=provider, email=email, verified=verified)
    assert login["player"]["is_dev"] is False
    assert client.get("/api/me", headers=_bearer(login)).json()["is_dev"] is False
    assert client.get("/api/dev/feedback", headers=_bearer(login)).status_code == 403
    assert client.patch("/api/dev/feedback/1", headers=_bearer(login), json={"priority": "P0"}).status_code == 403


@pytest.mark.parametrize("value", ["", " , ,"])
def test_empty_whitelist_turns_developer_mode_off(client, monkeypatch, value):
    monkeypatch.setenv("DEV_MODE_EMAILS", value)
    login = _sign_in(client, monkeypatch)
    assert login["player"]["is_dev"] is False
    assert client.get("/api/dev/feedback", headers=_bearer(login)).status_code == 403


def test_removing_an_email_revokes_existing_sessions(client, monkeypatch, dev):
    assert client.get("/api/dev/feedback", headers=dev).status_code == 200
    monkeypatch.setenv("DEV_MODE_EMAILS", "someone@else.test")
    assert client.get("/api/dev/feedback", headers=dev).status_code == 403
    assert client.get("/api/dev/review-knowledge", headers=dev).status_code == 403
    assert client.get("/api/me", headers=dev).json()["is_dev"] is False


@pytest.mark.parametrize("headers", [{}, {"Authorization": "Bearer nope"}])
def test_signed_out_and_guest_requests_get_401(client, headers):
    assert client.get("/api/me", headers=headers).status_code == 401
    assert client.get("/api/dev/feedback", headers=headers).status_code == 401
    assert client.get("/api/dev/review-knowledge", headers=headers).status_code == 401
    assert client.patch("/api/dev/feedback/1", headers=headers, json={"priority": "P0"}).status_code == 401
    guest = {**headers, "X-Guest-Id": str(uuid.uuid4())}
    assert client.get("/api/dev/feedback", headers=guest).status_code == 401


def test_list_returns_private_and_legacy_reports_newest_first(client, dev):
    first = _report(client)
    second = _report(client, kind="ui", message="Button clipped", platform="ios", source="game")
    with get_connection() as connection:
        connection.execute(
            "INSERT INTO feedback (id, kind, message, reporter, platform, client_key, source) "
            "VALUES (100, 'feature', 'Old public idea', 'Vet', 'web', 'x', '')"
        )
        connection.commit()
    response = client.get("/api/dev/feedback", headers=dev)
    assert response.status_code == 200
    assert response.headers["cache-control"] == "private, no-store"
    body = response.json()
    assert body["total"] == 3
    assert [row["id"] for row in body["feedback"]] == [100, second["id"], first["id"]]
    assert all(set(row) == FEEDBACK_KEYS for row in body["feedback"])
    assert body["feedback"][0]["source"] == "game"
    assert all(row["reported_game"] is None for row in body["feedback"])


def test_feedback_preserves_the_game_where_it_was_filed(client, dev, monkeypatch):
    report = client.post("/api/feedback/private", headers=dev, json={
        "kind": "feature", "message": "Add longer matches", "platform": "web", "source": "game",
        "reported_game": "pool-masters",
    })
    assert report.status_code == 201, report.text
    report = report.json()
    assert report["reported_game"] == "pool-masters"
    assert report["game"] is None
    assert client.get("/api/feedback/mine", headers=dev).json() == [report]

    path = f"/api/dev/feedback/{report['id']}"
    updated = client.patch(path, headers=dev, json={"scope": "single_game", "game": "mini_golf_paradise"})
    assert updated.status_code == 200, updated.text
    assert updated.json()["feedback"]["reported_game"] == "pool-masters"
    assert updated.json()["feedback"]["game"] == "mini_golf_paradise"
    # Developers can correct the game of origin without touching the learning metadata game.
    corrected = client.patch(path, headers=dev, json={"reported_game": "mini-golf-paradise"})
    assert corrected.status_code == 200, corrected.text
    assert corrected.json()["feedback"]["reported_game"] == "mini-golf-paradise"
    assert corrected.json()["feedback"]["game"] == "mini_golf_paradise"
    restored = client.patch(path, headers=dev, json={"reported_game": "pool-masters"})
    assert restored.json()["feedback"]["reported_game"] == "pool-masters"

    listed = client.get("/api/dev/feedback", headers=dev, params={"q": "Pool Masters"})
    assert [row["id"] for row in listed.json()["feedback"]] == [report["id"]]
    monkeypatch.setenv("FEEDBACK_READ_TOKEN", "r" * 64)
    reader = client.get("/api/feedback/private", headers={"X-Feedback-Read-Token": "r" * 64},
                        params={"game": "Pool Masters"})
    assert reader.status_code == 200, reader.text
    assert [row["id"] for row in reader.json()] == [report["id"]]

    other = _bearer(_sign_in(client, monkeypatch, email="other@example.com"))
    assert client.get("/api/feedback/mine", headers=other).json() == []


def test_feedback_rejects_an_unknown_reported_game(client):
    response = client.post("/api/feedback/private", json={
        "kind": "feature", "message": "Add longer matches", "platform": "web", "source": "game",
        "reported_game": "unknown-game",
    })
    assert response.status_code == 422


def test_list_filters_search_and_limit(client, dev):
    bug = _report(client)
    ui = _report(client, kind="ui", priority="P0", message="Button 50% clipped",
                 reporter="Bo", platform="ios", source="game")

    def ids(**params):
        response = client.get("/api/dev/feedback", headers=dev, params=params)
        assert response.status_code == 200, response.text
        return [row["id"] for row in response.json()["feedback"]]

    assert ids(kind="ui") == ids(priority="P0") == ids(platform="ios") == ids(source="game") == [ui["id"]]
    assert ids(status="open") == [ui["id"], bug["id"]]
    assert ids(status="closed") == []
    assert ids(q="RIM RATT") == ids(q="ace") == [bug["id"]]
    assert ids(q=f"#{bug['id']}") == ids(q=str(bug["id"])) == [bug["id"]]
    assert ids(q="%") == [ui["id"]]
    assert ids(q="_") == []
    assert ids(q="clipped", kind="bug") == []
    limited = client.get("/api/dev/feedback", headers=dev, params={"limit": 1}).json()
    assert len(limited["feedback"]) == 1 and limited["total"] == 2


@pytest.mark.parametrize("params", [
    {"status": "done"}, {"priority": "P9"}, {"kind": "x"}, {"platform": "tv"},
    {"source": "x"}, {"limit": 0}, {"limit": 501},
])
def test_list_rejects_bad_filters(client, dev, params):
    assert client.get("/api/dev/feedback", headers=dev, params=params).status_code == 422


def test_edit_persists_every_editable_field(client, dev):
    report = _report(client)
    changes = {
        "status": "fixed", "priority": "P0", "kind": "gameplay", "message": "  New   wording ",
        "reporter": " Dev One ", "platform": "android", "source": "mcp",
        "pr_details": "PR 12", "implementation": "Reworked the rim.",
    }
    response = client.patch(f"/api/dev/feedback/{report['id']}", headers=dev, json=changes)
    assert response.status_code == 200, response.text
    saved = response.json()["feedback"]
    # Marking a report fixed records the developer as its fixer when it had none.
    assert saved == {**report, **changes, "message": "New wording", "reporter": "Dev One",
                     "fixer": "Tester (Google)"}
    assert client.get("/api/dev/feedback", headers=dev).json()["feedback"] == [{**saved, "follow_up_required": False}]

    cleared = client.patch(f"/api/dev/feedback/{report['id']}", headers=dev,
                           json={"pr_details": "", "implementation": None}).json()["feedback"]
    assert cleared == {**saved, "pr_details": None, "implementation": None}


def test_edit_updates_legacy_reports(client, dev):
    with get_connection() as connection:
        connection.execute(
            "INSERT INTO feedback (id, kind, message, reporter, platform, client_key) "
            "VALUES (7, 'bug', 'Old', 'Vet', 'web', 'x')"
        )
        connection.commit()
    response = client.patch("/api/dev/feedback/7", headers=dev, json={"status": "closed"})
    assert response.json()["feedback"]["status"] == "closed"


@pytest.mark.parametrize("changes", [
    {}, {"status": "done"}, {"priority": "P4"}, {"kind": "idea"}, {"platform": "tv"}, {"source": "x"},
    {"status": None}, {"message": None}, {"message": "   "}, {"message": "x" * 1001},
    {"reporter": "x" * 25}, {"reporter": "<b>"}, {"player_name": "<b>"}, {"pr_details": "x" * 501},
    {"implementation": "x" * 1001}, {"implementation": "A. B. C. D. E. F."},
    {"id": 99}, {"created_at": "2000-01-01"}, {"owner_key": "user:1"},
])
def test_edit_rejects_invalid_changes(client, dev, changes):
    report = _report(client)
    response = client.patch(f"/api/dev/feedback/{report['id']}", headers=dev, json=changes)
    assert response.status_code == 422, response.text
    assert client.get("/api/dev/feedback", headers=dev).json()["feedback"] == [{**report, "follow_up_required": False}]


def test_edit_missing_report_is_404(client, dev):
    assert client.patch("/api/dev/feedback/999", headers=dev, json={"priority": "P1"}).status_code == 404


def test_cookie_edits_need_a_trusted_origin(client, monkeypatch, dev):
    report = _report(client)
    client.cookies.set("mb_session", dev["Authorization"].split()[1])
    url = f"/api/dev/feedback/{report['id']}"
    hostile = client.patch(url, headers={"Origin": "https://evil.example"}, json={"priority": "P0"})
    assert hostile.status_code == 403
    same = client.patch(url, headers={"Origin": "https://testserver"}, json={"priority": "P0"})
    assert same.status_code == 200


def test_edit_saves_and_clears_learning_metadata(client, dev):
    report = _report(client)
    url = f"/api/dev/feedback/{report['id']}"
    saved = client.patch(url, headers=dev, json={
        "scope": "all_games", "game": "Fast Hoops", "tags": "Mobile, hud, mobile", "learning": "  Keep   headers clear. "})
    assert saved.status_code == 200, saved.text
    row = saved.json()["feedback"]
    assert row["status"] == report["status"]
    assert (row["scope"], row["game"], row["tags"], row["learning"]) == (
        "all_games", "fast_hoops", ["mobile", "hud"], "Keep headers clear.")
    listed = client.get("/api/dev/feedback", headers=dev, params={"q": "headers"}).json()["feedback"]
    assert [item["id"] for item in listed] == [report["id"]]
    assert client.patch(url,headers=dev,json={"status":"fixed"}).status_code == 200
    knowledge=client.get("/api/dev/review-knowledge",headers=dev,params={"q":"headers","game":"fast_hoops","tag":"hud","limit":1})
    assert knowledge.status_code==200 and knowledge.headers["cache-control"]=="private, no-store"
    assert knowledge.json()["total"]==1 and knowledge.json()["rules"][0]["rule"]=="Keep headers clear."
    assert client.get("/api/dev/review-knowledge",headers=dev,params={"limit":201}).status_code==422
    cleared = client.patch(url, headers=dev, json={"scope": None, "game": "", "tags": "", "learning": None})
    assert cleared.status_code == 200, cleared.text
    row = cleared.json()["feedback"]
    assert (row["scope"], row["game"], row["tags"], row["learning"]) == (None, None, [], None)
    assert row["status"] == "fixed"
    assert client.get("/api/dev/review-knowledge",headers=dev,params={"q":"headers"}).json()["total"]==0
    for bad in ({"scope": "everything"}, {"game": "no!"}, {"tags": "bad!"}):
        assert client.patch(url, headers=dev, json=bad).status_code == 422, bad

def test_developer_ui_records_the_developer_as_fixer(client, dev):
    report = _report(client)
    started = client.patch(f"/api/dev/feedback/{report['id']}", headers=dev, json={"status": "in_progress"})
    assert started.status_code == 200, started.text
    row = started.json()["feedback"]
    assert row["fixer"] == "Tester (Google)" and row["in_progress_at"] is not None

    # Explicit fixer wins, e.g. when backfilling who actually fixed a historical report.
    explicit = client.patch(f"/api/dev/feedback/{report['id']}", headers=dev,
                            json={"status": "in_progress", "fixer": "vsundramurthy (GitHub)"}).json()["feedback"]
    assert explicit["fixer"] == "vsundramurthy (GitHub)"
    assert explicit["in_progress_at"] == row["in_progress_at"]

    fixed = client.patch(f"/api/dev/feedback/{report['id']}", headers=dev,
                         json={"status": "fixed", "pr_details": "PR #9"}).json()["feedback"]
    assert fixed["fixer"] == "vsundramurthy (GitHub)"

    cleared = client.patch(f"/api/dev/feedback/{report['id']}", headers=dev, json={"fixer": None}).json()["feedback"]
    assert cleared["fixer"] is None
    closed = client.patch(f"/api/dev/feedback/{report['id']}", headers=dev, json={"status": "closed"}).json()["feedback"]
    assert closed["fixer"] == "Tester (Google)"
    assert client.patch(f"/api/dev/feedback/{report['id']}", headers=dev, json={"fixer": "<b>"}).status_code == 422


def test_developer_ui_filters_by_fixer_and_searches_it(client, dev):
    first, second, third = _report(client), _report(client), _report(client)
    client.patch(f"/api/dev/feedback/{first['id']}", headers=dev, json={"status": "in_progress"})
    client.patch(f"/api/dev/feedback/{second['id']}", headers=dev, json={"fixer": "y3shw8nth (GitHub)"})
    ids = lambda **params: [row["id"] for row in client.get("/api/dev/feedback", headers=dev, params=params).json()["feedback"]]
    assert ids(fixer="tester") == [first["id"]]
    assert ids(fixer="Tester (Google)") == [first["id"]]
    assert ids(fixer="y3shw8nth (GitHub)") == [second["id"]]
    assert ids(q="y3shw8nth") == [second["id"]]
    assert third["id"] not in ids(fixer="tester")
    with get_connection() as connection:
        connection.execute(
            "INSERT INTO feedback (id, kind, message, reporter, platform, client_key, fixer) "
            "VALUES (77, 'bug', 'Old', 'Vet', 'web', 'x', 'Legacy Dev (GitHub)')"
        )
        connection.commit()
    assert ids(fixer="legacy dev") == [77]


def test_developer_ui_fixer_on_legacy_reports(client, dev):
    with get_connection() as connection:
        connection.execute(
            "INSERT INTO feedback (id, kind, message, reporter, platform, client_key) "
            "VALUES (78, 'bug', 'Old', 'Vet', 'web', 'x')"
        )
        connection.commit()
    row = client.patch("/api/dev/feedback/78", headers=dev, json={"status": "in_progress"}).json()["feedback"]
    assert row["fixer"] == "Tester (Google)" and row["in_progress_at"] is not None


def test_developer_can_set_update_and_clear_reported_game(client, dev):
    """#148: the triage drawer can backfill, change and clear the game a report was filed from."""
    report = _report(client)
    assert report["reported_game"] is None
    path = f"/api/dev/feedback/{report['id']}"

    saved = client.patch(path, headers=dev, json={"reported_game": "turbo-rush"})
    assert saved.status_code == 200, saved.text
    assert saved.json()["feedback"]["reported_game"] == "turbo-rush"
    assert saved.json()["feedback"]["game"] is None

    changed = client.patch(path, headers=dev, json={"reported_game": "pool-masters", "game": "turbo_rush"})
    assert changed.status_code == 200, changed.text
    assert changed.json()["feedback"]["reported_game"] == "pool-masters"
    assert changed.json()["feedback"]["game"] == "turbo_rush"

    # Editing other fields leaves the stored game of origin alone.
    other = client.patch(path, headers=dev, json={"priority": "P1"})
    assert other.json()["feedback"]["reported_game"] == "pool-masters"

    listed = client.get("/api/dev/feedback", headers=dev).json()["feedback"]
    assert [row["reported_game"] for row in listed if row["id"] == report["id"]] == ["pool-masters"]

    for cleared in (None, "", "   "):
        assert client.patch(path, headers=dev, json={"reported_game": "basketball"}).status_code == 200
        response = client.patch(path, headers=dev, json={"reported_game": cleared})
        assert response.status_code == 200, response.text
        assert response.json()["feedback"]["reported_game"] is None


def test_developer_reported_game_updates_legacy_public_reports(client, dev):
    with get_connection() as connection:
        connection.execute(
            "INSERT INTO feedback (id, kind, message, reporter, platform, client_key, source) "
            "VALUES (100, 'feature', 'Old public idea', 'Vet', 'web', 'x', '')"
        )
        connection.commit()
    saved = client.patch("/api/dev/feedback/100", headers=dev, json={"reported_game": "cricket-smash"})
    assert saved.status_code == 200, saved.text
    assert saved.json()["feedback"]["reported_game"] == "cricket-smash"
    cleared = client.patch("/api/dev/feedback/100", headers=dev, json={"reported_game": None})
    assert cleared.status_code == 200, cleared.text
    assert cleared.json()["feedback"]["reported_game"] is None


# Catalog slugs are hyphenated; the underscore learning-game slug is not a catalog slug.
@pytest.mark.parametrize("bad", ["unknown-game", "turbo_rush", "fast_hoops", "Turbo Rush", 7, ["bullseye"]])
def test_developer_reported_game_rejects_unknown_games(client, dev, bad):
    report = _report(client, source="game", reported_game="bullseye")
    path = f"/api/dev/feedback/{report['id']}"
    response = client.patch(path, headers=dev, json={"reported_game": bad})
    assert response.status_code == 422, response.text
    listed = client.get("/api/dev/feedback", headers=dev).json()["feedback"]
    assert [row["reported_game"] for row in listed if row["id"] == report["id"]] == ["bullseye"]



def test_feedback_follow_up_uses_linked_workflow(client, dev):
    first = _report(client)
    second = _report(client, message="Other report")
    with get_connection() as connection:
        connection.execute(
            "INSERT INTO pr_workflow (pr_number, feedback_id, owner_login, owner_actor, fixer_login, "
            "fixer_actor, head_sha, state, next_check_at, updated_at) "
            "VALUES (9001, %s, 'dev', 'chatgpt', 'dev', 'chatgpt', 'abc', "
            "'follow_up_required', NOW(), NOW())", (first["id"],)
        )
        connection.commit()
    rows = client.get("/api/dev/feedback", headers=dev).json()["feedback"]
    assert {row["id"]: row["follow_up_required"] for row in rows} == {
        first["id"]: True, second["id"]: False,
    }
    assert all(row["status"] == "open" for row in rows)
