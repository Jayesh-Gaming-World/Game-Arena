"""Developer dashboard uses authenticated, read-only PostgreSQL snapshots."""
from datetime import datetime, timedelta

import pytest

from app import dev_git_workflow, pr_workflow
from app.db import get_connection
from test_dev_mode import _bearer, _sign_in, client, dev  # noqa: F401
from test_pr_lifecycle import ACTOR, HEAD, LOGIN, report

PATH = "/api/dev/git-workflow/dashboard"


@pytest.fixture(autouse=True)
def queue(client, monkeypatch):
    monkeypatch.setattr(dev_git_workflow, "github_snapshot", lambda: pytest.fail("unexpected GitHub read"))
    with get_connection() as conn:
        conn.execute("TRUNCATE pr_workflow, dev_lifecycle_log")
    yield
    with get_connection() as conn:
        conn.execute("TRUNCATE pr_workflow, dev_lifecycle_log")
        conn.execute("DELETE FROM approved_contributors WHERE github_login_lower='dashboard-test-builder'")


def page(client, dev, **params):
    response = client.get(PATH, headers=dev, params=params)
    assert response.status_code == 200, response.text
    assert response.headers["cache-control"] == "private, no-store"
    return response.json()


def test_dashboard_is_developer_only(client, dev, monkeypatch):
    assert client.get(PATH).status_code == 401
    other = _bearer(_sign_in(client, monkeypatch, email="player@example.com"))
    assert client.get(PATH, headers=other).status_code == 403
    for invalid in ({"state": "bogus"}, {"limit": 0}, {"limit": 201}, {"offset": -1}):
        assert client.get(PATH, headers=dev, params=invalid).status_code == 422
    empty = page(client, dev)
    assert empty["total"] == 0 and empty["rows"] == [] and not any(empty["counts"].values())
    assert empty["feedback_counts"] == {"open": 0, "in_progress": 0, "fixed": 0, "pending": 0, "closed": 0}
    assert set(empty["counts"]) == {
        "open", "draft_requested", "draft_in_progress", "change_requested", "change_in_progress",
        "review_requested", "review_in_progress", "merge_requested", "merge_in_progress",
        "validation_requested", "validation_in_progress", "closed", "cancelled", "follow_up_required",
    }
    monkeypatch.setenv("DEV_MODE_EMAILS", "revoked@example.com")
    assert client.get(PATH, headers=dev).status_code == 403


def test_global_counts_filtered_pagination_and_feedback_fallback(client, dev):
    prequeue = report(101, status="open")
    report(102, login="dashboard-test-builder")
    report(103, status="fixed")
    item = report(104)
    with get_connection() as conn:
        conn.execute("""
            INSERT INTO approved_contributors(github_login,github_login_lower,role,status,added_by)
            VALUES ('dashboard-test-builder','dashboard-test-builder','owner','active','test')
        """)
        # A historical duplicate shares the private report's ID. Private data wins.
        conn.execute("""
            INSERT INTO feedback(id,kind,message,reporter,platform,client_key,status)
            VALUES (%s,'bug','duplicate','test','web','private-key','closed'),
                   (905,'bug','already deployed','test','web','private-key','deployed'),
                   (906,'bug','historic','test','web','private-key','closed')
        """, (prequeue,))
        pr_workflow._create(conn, dict(pr_number=104, feedback_id=item, owner_login=LOGIN, owner_actor=ACTOR,
                                       head_sha=HEAD), "review_requested", conn.execute("SELECT now() AS n").fetchone()["n"])
    result = page(client, dev, limit=1, state="open")
    assert result["total"] == 2 and sum(result["counts"].values()) == 6
    assert result["counts"]["closed"] == result["counts"]["review_requested"] == 1
    assert result["counts"]["validation_requested"] == 2
    assert result["feedback_counts"] == {"open": 1, "in_progress": 2, "fixed": 1, "pending": 3, "closed": 1}
    assert [r["feedback_id"] for r in page(client, dev, state="feedback_open")["rows"]] == [prequeue]
    assert [r["feedback_id"] for r in page(client, dev, state="feedback_closed")["rows"]] == [906]
    second = page(client, dev, limit=1, state="open", offset=1)
    assert second["counts"] == result["counts"]
    rows = result["rows"] + second["rows"]
    assert len({row["feedback_id"] for row in rows}) == 2
    assert all(row["pr_number"] is None and row["message"] != "duplicate" for row in rows)
    assert next(row for row in rows if row["github_login"] == "dashboard-test-builder")["performer_role"] == "maintainer"
    beyond = page(client, dev, state="review_requested", offset=1)
    assert beyond["total"] == 1 and beyond["rows"] == []


def test_pending_pages_once_per_report_and_keeps_all_pr_stage_rows(client, dev):
    active = report(120)
    fixed = report(121, status="fixed")
    report(122, status="open")
    with get_connection() as conn:
        now = conn.execute("SELECT now() AS n").fetchone()["n"]
        for number, updated in [(120, now), (123, now - timedelta(hours=1))]:
            pr_workflow._create(conn, dict(pr_number=number, feedback_id=active, owner_login=LOGIN,
                                           owner_actor=ACTOR, head_sha=HEAD), "review_requested", updated)
    pages = [page(client, dev, state="pending", limit=1, offset=i) for i in range(3)]
    assert all(p["total"] == p["feedback_counts"]["pending"] == 2 for p in pages)
    assert [len(p["rows"]) for p in pages] == [1, 1, 0]
    assert {(r["feedback_id"], r["feedback_status"], r["pr_number"]) for p in pages for r in p["rows"]} == {
        (active, "in_progress", 120), (fixed, "fixed", None),
    }
    reviews = page(client, dev, state="review_requested")
    assert reviews["total"] == reviews["counts"]["review_requested"] == 2
    assert [r["pr_number"] for r in reviews["rows"]] == [120, 123]


def test_dashboard_projects_expiry_and_preserves_previous_duration(client, dev):
    item = report(110)
    with get_connection() as conn:
        now = conn.execute("SELECT now() AS n").fetchone()["n"]
        expired = now - timedelta(seconds=20)
        start = expired - timedelta(minutes=5)
        row = pr_workflow._create(conn, dict(pr_number=110, feedback_id=item, owner_login=LOGIN,
                                             owner_actor=ACTOR, head_sha=HEAD), "review_requested", start)
        pr_workflow._start(conn, row, "review", start,
                           dict(generation=1, head_sha=HEAD, worker_id="hidden", lease_expires_at=expired),
                           ("reviewer", "agent", "maintainer"), "lifecycle")
    waiting = page(client, dev, state="review_requested")["rows"][0]
    assert waiting["reason"] == "cooldown"
    assert datetime.fromisoformat(waiting["next_check_at"].replace("Z", "+00:00")) == expired + timedelta(minutes=3)
    assert waiting["dropped_count"] == 1 and waiting["duration_seconds"] == 300
    assert waiting["started_at"] is waiting["lease_expires_at"] is None
    assert waiting["github_login"] == LOGIN and waiting["actor"] == ACTOR
    assert "worker_id" not in waiting and "head_sha" not in waiting
    with get_connection() as conn:
        row = pr_workflow._get(conn, 110)
        assert row["state"] == "review_in_progress"  # Viewing the page must not write an expiry.
        pr_workflow._expire(conn, row, now)
        conn.execute("UPDATE pr_workflow SET next_check_at=%s WHERE pr_number=110", (now,))
        row = pr_workflow._start(conn, pr_workflow._get(conn, 110), "review", now,
                                 dict(generation=2, head_sha=HEAD, worker_id="hidden", lease_expires_at=now+timedelta(minutes=5)),
                                 ("new-reviewer", "other", "maintainer"), "lifecycle")
    active = page(client, dev, state="review_in_progress")["rows"][0]
    assert (active["github_login"], active["actor"], active["performer_role"]) == ("new-reviewer", "other", "maintainer")
    assert active["started_at"] and active["lease_expires_at"] and active["duration_seconds"] >= 0
    with get_connection() as conn:
        pr_workflow._move(conn, row, "merge_requested", now+timedelta(seconds=74), "completed", outcome="completed")
    done = page(client, dev, state="merge_requested")["rows"][0]
    url = "/api/dev/git-workflow/dashboard/{pr_number}/history".format(pr_number=110)
    assert client.get(url).status_code == 401
    assert client.get(url, headers=dev, params={"before": -1}).status_code == 422
    history = client.get(url, headers=dev).json()
    last = history["events"][0]
    assert history["older"] is None and last["finished_at"]
    assert last["stage"] == "review" and last["rounds"] == last["round_no"] == 2
    with get_connection() as conn:
        conn.execute("""INSERT INTO dev_lifecycle_log
            (pr_number,feedback_id,stage,action,to_state,performer_role,head_sha,created_at)
            SELECT 110,%s,'review','checked','review_requested','system',%s,now()
            FROM generate_series(1,100)""", (item, HEAD))
    first = client.get(url, headers=dev).json()
    assert len(first["events"]) == 100 and first["older"]
    assert client.get(url, headers=dev, params={"before": first["older"]}).json() == history
    assert (last["state"], last["role"], last["duration"]) == ("merge_requested", "maintainer", 74)
    assert "worker_id" not in last and "head_sha" not in last
    assert done["duration_seconds"] == 74 and done["dropped_count"] == 1
