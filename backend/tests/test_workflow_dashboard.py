"""Developer dashboard uses authenticated, read-only PostgreSQL snapshots."""
from datetime import datetime, timedelta

import pytest

from app import dev_git_workflow, pr_workflow
from app.db import get_connection
from test_dev_mode import _bearer, _sign_in, client, dev  # noqa: F401
from test_pr_lifecycle import ACTOR, HEAD, LOGIN, report

PATH = "/api/dev/git-workflow/dashboard"


def reset_queue():
    # Clear every table the closure guard reads. Feedback IDs restart in every test,
    # so a job left by another file can match a new report.
    with get_connection() as conn:
        conn.execute("TRUNCATE pr_lifecycle_jobs, pr_workflow, dev_lifecycle_log, distributed_merge_reservations")


@pytest.fixture(autouse=True)
def queue(client, monkeypatch):
    monkeypatch.setattr(dev_git_workflow, "github_snapshot", lambda: pytest.fail("unexpected GitHub read"))
    reset_queue()
    yield
    reset_queue()
    with get_connection() as conn:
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


CLOSE = "/api/dev/git-workflow/dashboard/{pr_number}/close-obsolete".format(pr_number=431)
BUILDER = "dashboard-test-builder"


@pytest.fixture
def cancelled(client, monkeypatch):
    from app import distributed_review as review

    item = report(431, login=BUILDER)
    monkeypatch.setenv("DEV_MAINTAINER_GITHUB_IDS", '{"dev@example.com":"81234"}')
    with get_connection() as conn:
        conn.execute("""
            INSERT INTO approved_contributors(github_login,github_login_lower,role,status,added_by,mcp_github_user_id)
            VALUES (%s,%s,'owner','active','test','81234')
        """, (BUILDER, BUILDER))
        now = conn.execute("SELECT now() AS n").fetchone()["n"]
        pr_workflow._create(conn, dict(pr_number=431, feedback_id=item, owner_login=BUILDER,
                                       owner_actor=ACTOR, head_sha=HEAD), "cancelled", now)
    raw = dict(number=431, state="closed", merged=False, draft=True, labels=[],
               updated_at="2026-12-31T12:00:00Z",
               body=f"Feedback: `#{item}`\nLifecycle-Owner: {BUILDER} ({ACTOR})",
               base=dict(ref="main", repo=dict(full_name=review.REPOSITORY)),
               head=dict(ref="test", sha=HEAD, repo=dict(full_name="test/Game-Arena", id=2)),
               user=dict(login=BUILDER, type="User", id=81234))
    monkeypatch.setattr(review, "_fetch_pr", lambda number: raw)
    return dict(feedback_id=item, head_sha=HEAD, reason="  Superseded by the main workflow  "), raw


def test_obsolete_preserves_cancelled_history_and_cannot_repeat(client, dev, cancelled):
    body, _ = cancelled
    row = page(client, dev, state="cancelled")["rows"][0]
    assert row["can_close_obsolete"] and row["head_sha"] == HEAD
    response = client.post(CLOSE, headers=dev, json=body)
    assert response.json() == {"status": "closed", "id": body["feedback_id"]}
    after = page(client, dev, state="cancelled")["rows"][0]
    assert after["feedback_status"] == "closed" and not after["can_close_obsolete"]
    assert client.post(CLOSE, headers=dev, json=body).status_code == 409
    latest, original = client.get(PATH + "/431/history", headers=dev).json()["events"]
    assert original["action"] == "discovered"
    assert (latest["action"], latest["role"], latest["login"], latest["actor"], latest["detail"]) == (
        "closed_obsolete", "maintainer", BUILDER, "human", body["reason"].strip())


def test_obsolete_requires_mapped_current_maintainer(client, dev, cancelled, monkeypatch):
    body, _ = cancelled
    assert client.post(CLOSE, json=body).status_code == 401
    for bad in ("{}", "bad", '{"dev@example.com":"123"}'):
        monkeypatch.setenv("DEV_MAINTAINER_GITHUB_IDS", bad)
        assert not page(client, dev)["rows"][0]["can_close_obsolete"]
        assert client.post(CLOSE, headers=dev, json=body).status_code == 403
    monkeypatch.setenv("DEV_MAINTAINER_GITHUB_IDS", '{"dev@example.com":"81234"}')
    with get_connection() as conn:
        conn.execute("UPDATE approved_contributors SET role='contributor' WHERE github_login_lower=%s", (BUILDER,))
    assert client.post(CLOSE, headers=dev, json=body).status_code == 403


def test_obsolete_rejects_changed_or_ambiguous_evidence(client, dev, cancelled):
    body, raw = cancelled
    for change in (dict(reason=" "), dict(reason=""), dict(reason="x"*501), dict(actor="admin"),
                   dict(head_sha="b"*40), dict(feedback_id=body["feedback_id"]+1)):
        assert client.post(CLOSE, headers=dev, json={**body, **change}).status_code in (409, 422)
    for change in (dict(state="open"), dict(merged=True, merge_commit_sha="c"*40),
                   dict(merged=None), dict(body=""), dict(head={**raw["head"], "sha": "c"*40})):
        original = raw.copy()
        raw.update(change)
        assert client.post(CLOSE, headers=dev, json=body).status_code == 409
        raw.update(original)
    assert page(client, dev)["rows"][0]["feedback_status"] == "in_progress"


def test_obsolete_rechecks_state_after_github(client, dev, cancelled, monkeypatch):
    from app import distributed_review as review
    body, raw = cancelled

    def concurrent_update(number):
        with get_connection() as conn:
            conn.execute("UPDATE pr_workflow SET state='validation_requested' WHERE pr_number=%s", (number,))
        return raw

    monkeypatch.setattr(review, "_fetch_pr", concurrent_update)
    assert client.post(CLOSE, headers=dev, json=body).status_code == 409
    assert page(client, dev)["rows"][0]["feedback_status"] == "in_progress"


def test_obsolete_mcp_uses_same_atomic_closure(client, dev, cancelled, monkeypatch):
    from app import feedback_mcp
    from app.mcp_oauth import Identity, WRITE

    body, _ = cancelled
    monkeypatch.delenv("DEV_MAINTAINER_GITHUB_IDS")
    identity = Identity(BUILDER, "81234", frozenset({WRITE}))
    args = dict(body, actor="chatgpt", pr_number=431)
    assert feedback_mcp._call("close_obsolete_feedback", args, identity) == {
        "status": "closed", "id": body["feedback_id"]}
    event = client.get(PATH + "/431/history", headers=dev).json()["events"][0]
    assert event["actor"] == "chatgpt" and event["state"] == "cancelled"


def test_obsolete_blocks_sibling_workflow(client, dev, cancelled):
    body, _ = cancelled
    with get_connection() as conn:
        now = conn.execute("SELECT now() AS n").fetchone()["n"]
        pr_workflow._create(conn, dict(pr_number=432, feedback_id=body["feedback_id"], owner_login=BUILDER,
                                       owner_actor=ACTOR, head_sha=HEAD), "review_requested", now)
    assert client.post(CLOSE, headers=dev, json=body).status_code == 409
    assert page(client, dev, state="cancelled")["rows"][0]["feedback_status"] == "in_progress"


def test_reset_clears_a_leftover_job_that_blocks_closure(client, dev, cancelled):
    body, _ = cancelled
    with get_connection() as conn:
        conn.execute("""
            INSERT INTO pr_lifecycle_jobs(owner_login,actor,pr_number,job_type,feedback_id,head_sha,
                                          worker_id,invocation_id,generation,lease_expires_at,eligible_at)
            VALUES (%s,%s,43202,'draft_build',%s,%s,'local-primary','leftover',1,now()+interval '5 minutes',now())
        """, (BUILDER, ACTOR, body["feedback_id"], HEAD))
    assert client.post(CLOSE, headers=dev, json=body).status_code == 409
    reset_queue()
    with get_connection() as conn:
        assert conn.execute("SELECT count(*) AS n FROM pr_lifecycle_jobs").fetchone()["n"] == 0
