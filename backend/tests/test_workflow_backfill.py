"""Versioned import of observed GitHub history, using disposable PostgreSQL only."""
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from threading import Barrier

import pytest

from app import db, pr_lifecycle, pr_workflow, workflow_backfill as migration


def binding(number):
    snapshot = migration.V1[number]
    return dict(pr_number=number, feedback_id=snapshot.feedback_id, head_sha=snapshot.head_sha,
                owner_login="vsundramurthy", owner_actor="grok-bot" if number == 422 else "chatgpt",
                author_login="vsundramurthy", author_type="User", author_github_user_id="1459567",
                state="ready" if number in (423, 424, 427) else "draft")


def _clear_snapshot(conn):
    # Hints can predate a workflow row and have no cascading foreign key.
    conn.execute(
        "TRUNCATE pr_workflow, pr_workflow_hints, dev_lifecycle_log, "
        "pr_lifecycle_jobs, pr_history_imports, private_feedback, feedback CASCADE"
    )


@pytest.fixture(autouse=True)
def snapshot_db(disposable_database):
    db.init_db()
    with db.get_connection() as conn:
        _clear_snapshot(conn)
        for number, snapshot in migration.V1.items():
            status = "open" if number in (422, 423) else "fixed" if number == 437 else "in_progress"
            conn.execute("""
                INSERT INTO private_feedback(id,kind,message,reporter,platform,client_key,status,created_at,
                                             source,priority,fixer,fixer_actor)
                VALUES (%s,'feature','test','test','web','test',%s,now(),'mcp','P2',%s,%s)
            """, (snapshot.feedback_id, status, None if status == "open" else "vsundramurthy (GitHub)",
                  None if status == "open" else snapshot.owner_actor))
    yield
    with db.get_connection() as conn:
        _clear_snapshot(conn)


def test_snapshot_reset_clears_due_hints_without_workflow_rows():
    with db.get_connection() as conn:
        conn.execute("INSERT INTO pr_workflow_hints(pr_number) VALUES (43202)")
        _clear_snapshot(conn)
        assert not conn.execute("SELECT 1 FROM pr_workflow_hints").fetchone()


def test_all_eight_preserve_observations_without_inventing_worker_time():
    with db.get_connection() as conn:
        now = pr_lifecycle._lock(conn)
        reports = conn.execute("SELECT * FROM private_feedback ORDER BY id").fetchall()
        assert set(migration.V1) == {422, 423, 424, 426, 427, 429, 431, 437}
        for n in migration.V1:
            row = migration.backfill(conn, binding(n), now)
            assert row["state"] == "change_requested"
            assert row["worker_id"] is row["lease_expires_at"] is None
            if n in (422, 423, 437):
                assert row["reason"] == ("feedback_fixed" if n == 437 else "feedback_unassigned")
                assert row["next_check_at"] > now
            else:
                assert row["reason"] == ("convert_to_draft" if n in (424, 427) else None)
                assert row["next_check_at"] == now
            assert migration.backfill(conn, binding(n), now) is None
        assert conn.execute("SELECT * FROM private_feedback ORDER BY id").fetchall() == reports
        assert not conn.execute("SELECT 1 FROM pr_lifecycle_jobs").fetchone()
        events = conn.execute("SELECT * FROM dev_lifecycle_log ORDER BY id").fetchall()
        assert len(events) == 26 + 8
        assert all(row[k] is None for row in events for k in (
            "actor", "worker_id", "generation", "started_at", "finished_at", "duration_seconds", "outcome"))
        history = [row for row in events if row["pr_number"] == 424]
        assert [row["to_state"] for row in history] == ["draft", "ready", "draft", "ready", "change_requested"]
        assert (history[3]["created_at"] - history[2]["created_at"]).total_seconds() == 5786
        assert history[3]["action"] == "backfill_github_ready_for_review"


def test_skip_changes_to_any_binding_and_preserve_existing_work():
    with db.get_connection() as conn:
        now = pr_lifecycle._lock(conn)
        live = binding(424)
        for key, value in (("pr_number", 999), ("feedback_id", 419), ("state", "merged"),
                           ("state", "closed"), ("head_sha", "e"*40), ("owner_login", "other"),
                           ("owner_actor", "human"), ("author_github_user_id", "4"), ("author_type", "Bot")):
            assert migration.backfill(conn, {**live, key: value}, now) is None
        conn.execute("UPDATE private_feedback SET fixer_actor='another' WHERE id=419")
        assert migration.backfill(conn, binding(427), now) is None
        conn.execute("""
            INSERT INTO pr_lifecycle_jobs(pr_number,job_type,feedback_id,owner_login,actor,head_sha,eligible_at,
                                          generation,worker_id,invocation_id,lease_expires_at)
            VALUES (424,'address_ci_failures',413,'vsundramurthy','chatgpt',%s,now(),3,
                    'local-primary','in-flight',now()+interval '5 minutes')
        """, (live["head_sha"],))
        assert migration.backfill(conn, live, now) is None
        assert not conn.execute("SELECT 1 FROM dev_lifecycle_log").fetchone()
        assert not conn.execute("SELECT 1 FROM pr_workflow").fetchone()
        assert conn.execute("SELECT generation FROM pr_lifecycle_jobs").fetchone()["generation"] == 3


def test_concurrent_discovery_seeds_once_and_cannot_revert_later_work():
    barrier = Barrier(2)

    def seed():
        with db.get_connection() as conn:
            barrier.wait(timeout=5)
            return migration.backfill(conn, binding(426), pr_lifecycle._lock(conn))

    with ThreadPoolExecutor(max_workers=2) as workers:
        assert sum(row is not None for row in workers.map(lambda _: seed(), range(2))) == 1
    with db.get_connection() as conn:
        now = pr_lifecycle._lock(conn)
        conn.execute("UPDATE pr_workflow SET state='review_requested' WHERE pr_number=426")
        assert migration.backfill(conn, binding(426), now) is None
        assert conn.execute("SELECT state FROM pr_workflow").fetchone()["state"] == "review_requested"
        assert conn.execute("SELECT count(*) AS n FROM dev_lifecycle_log").fetchone()["n"] == 2


def test_workflow_refresh_imports_snapshot_with_ineligible_feedback_without_claiming(monkeypatch):
    from app import pr_workflow, workflow_evidence

    monkeypatch.setattr(workflow_evidence, "import_binding", binding)
    monkeypatch.setattr(pr_workflow, "_observe", lambda *args: pytest.fail("unexpected ordinary discovery"))
    row = pr_workflow._refresh(422, (None, None, "system"))
    assert row["state"] == "change_requested" and row["reason"] == "feedback_unassigned"
    with db.get_connection() as conn:
        conn.execute("UPDATE pr_workflow SET next_check_at=now() WHERE pr_number=422")
        assert not conn.execute("SELECT 1 FROM pr_lifecycle_jobs WHERE pr_number=422").fetchone()
    assert not pr_workflow._discover("change", ("vsundramurthy", "chatgpt", "maintainer"), 50)["jobs"]


def _v2_binding(number):
    live = dict(migration.V2[number]._asdict(), pr_number=number)
    del live["events"]  # Timeline observations come from the manifest, never the caller.
    return live


def _v2_report(conn, live, status, *, feedback_id=None, login=None, actor=None, details=None):
    number = live["pr_number"]
    if details is None and status in ("fixed", "closed"):
        details = f"https://github.com/Jayesh-Gaming-World/Game-Arena/pull/{number}"
    conn.execute("""
        INSERT INTO private_feedback(id,kind,message,reporter,platform,client_key,status,created_at,
                                     source,priority,fixer,fixer_actor,pr_details)
        VALUES (%s,'feature','test','test','web','test',%s,now(),'mcp','P2',%s,%s,%s)
    """, (feedback_id or live["feedback_id"], status, f"{login or live['owner_login']} (GitHub)",
          actor or live["owner_actor"], details))


def test_v2_open_work_waits_for_build_without_granting_claims():
    number, reason = 441, "on_hold"
    live = _v2_binding(number)
    with db.get_connection() as conn:
        now = pr_lifecycle._lock(conn)
        _v2_report(conn, live, "in_progress")
        migration.backfill_v2(conn, live, now)
        row = conn.execute("SELECT * FROM pr_workflow WHERE pr_number=%s", (number,)).fetchone()
        assert row["state"] == "change_requested" and row["reason"] == reason
        assert row["feedback_id"] == live["feedback_id"] and row["head_sha"] == live["head_sha"]
        assert row["worker_id"] is row["lease_expires_at"] is row["generation"] is None
        assert not conn.execute("SELECT 1 FROM pr_lifecycle_jobs").fetchone()


@pytest.mark.parametrize("number", [438, 392])
def test_v2_fixed_report_validates_the_merge_commit_once(number):
    live = _v2_binding(number)
    if number == 438:
        assert live["feedback_id"] == 432
    assert live["state"] == "merged" and live["merge_sha"] != live["head_sha"]
    with db.get_connection() as conn:
        now = pr_lifecycle._lock(conn)
        details = f"#392 merged as {live['merge_sha']}" if number == 392 else None
        _v2_report(conn, live, "fixed", details=details)
        reports = conn.execute("SELECT * FROM private_feedback ORDER BY id").fetchall()
        migration.backfill_v2(conn, live, now)
        row = conn.execute("SELECT * FROM pr_workflow WHERE pr_number=%s", (number,)).fetchone()
        assert row["state"] == "validation_requested" and row["head_sha"] == live["merge_sha"]
        assert row["feedback_id"] == live["feedback_id"] and row["lease_expires_at"] is None
        history = conn.execute("SELECT * FROM dev_lifecycle_log ORDER BY id").fetchall()
        assert history and all(event["duration_seconds"] is None for event in history)
        if number == 438:
            # GitHub recorded both transitions in the same second. Timestamp
            # alone cannot distinguish a replay from another genuine event.
            at = datetime(2026, 12, 31, 10, 46, 25, tzinfo=timezone.utc)
            assert sorted(event["action"] for event in history if event["created_at"] == at) == [
                "backfill_github_ready_for_review", "backfill_github_review_requested"]
        migration.backfill_v2(conn, live, pr_lifecycle._lock(conn))
        assert conn.execute("SELECT * FROM pr_workflow").fetchall() == [row]
        assert conn.execute("SELECT * FROM dev_lifecycle_log ORDER BY id").fetchall() == history
        assert conn.execute("SELECT * FROM private_feedback ORDER BY id").fetchall() == reports
        assert not conn.execute("SELECT 1 FROM pr_lifecycle_jobs").fetchone()


def test_v2_history_only_preserves_the_actual_feedback_binding_and_never_queues_validation():
    with db.get_connection() as conn:
        now = pr_lifecycle._lock(conn)
        closed, mismatch = _v2_binding(372), _v2_binding(412)
        _v2_report(conn, closed, "closed", feedback_id=362)
        _v2_report(conn, closed, "fixed", feedback_id=364)
        _v2_report(conn, mismatch, "fixed", feedback_id=399, login="vsundramurthy", actor="chatgpt")
        reports = conn.execute("SELECT * FROM private_feedback ORDER BY id").fetchall()
        for live in (closed, mismatch):
            migration.backfill_v2(conn, live, now)
        history = conn.execute("SELECT * FROM dev_lifecycle_log ORDER BY id").fetchall()
        assert {(event["pr_number"], event["feedback_id"]) for event in history} == {(372, 362), (412, 399)}
        assert all(event["worker_id"] is None and event["duration_seconds"] is None for event in history)
        blocked = conn.execute("SELECT pr_number, report_id, blocked_reason FROM pr_history_imports").fetchall()
        assert {(r["pr_number"], r["report_id"], r["blocked_reason"]) for r in blocked} == {
            (372, 364, "feedback_mismatch"), (412, 399, "fixer_mismatch")}
        for live in (closed, mismatch):
            migration.backfill_v2(conn, live, pr_lifecycle._lock(conn))
        assert conn.execute("SELECT * FROM dev_lifecycle_log ORDER BY id").fetchall() == history
        assert conn.execute("SELECT * FROM private_feedback ORDER BY id").fetchall() == reports
        assert not conn.execute("SELECT 1 FROM pr_workflow").fetchone()
        assert not conn.execute("SELECT 1 FROM pr_lifecycle_jobs").fetchone()


def test_v2_mismatched_upstream_bindings_cannot_seed_history_or_work():
    live = _v2_binding(438)
    with db.get_connection() as conn:
        now = pr_lifecycle._lock(conn)
        _v2_report(conn, live, "fixed")
        for key, value in (("pr_number", 9999), ("feedback_id", 9999), ("state", "ready"),
                           ("head_sha", "d"*40), ("merge_sha", "f"*40), ("merge_sha", None),
                           ("owner_login", "unrelated"), ("owner_actor", "unrelated"),
                           ("author_login", "unrelated"), ("author_github_user_id", "999999")):
            migration.backfill_v2(conn, {**live, key: value}, now)
            assert not conn.execute("SELECT 1 FROM pr_workflow").fetchone(), key
            assert not conn.execute("SELECT 1 FROM dev_lifecycle_log").fetchone(), key


def test_v2_fixed_report_linking_a_different_pr_does_not_queue_validation():
    live = _v2_binding(438)
    with db.get_connection() as conn:
        now = pr_lifecycle._lock(conn)
        _v2_report(conn, live, "fixed", details="#4380 merged as 1234567")
        migration.backfill_v2(conn, live, now)
        assert not conn.execute("SELECT 1 FROM pr_workflow").fetchone()


def test_v2_respects_an_existing_worker_and_fencing_generation():
    live = _v2_binding(441)
    with db.get_connection() as conn:
        now = pr_lifecycle._lock(conn)
        _v2_report(conn, live, "in_progress")
        claim = conn.execute("""
            INSERT INTO pr_lifecycle_jobs(pr_number,job_type,feedback_id,owner_login,actor,head_sha,eligible_at,
                                          generation,worker_id,invocation_id,lease_expires_at)
            VALUES (441,'address_ci_failures',%s,%s,%s,%s,now(),7,'local-primary','existing',
                    now()+interval '5 minutes') RETURNING *
        """, (live["feedback_id"], live["owner_login"], live["owner_actor"], live["head_sha"])).fetchone()
        migration.backfill_v2(conn, live, now)
        assert conn.execute("SELECT * FROM pr_lifecycle_jobs").fetchall() == [claim]
        assert not conn.execute("SELECT 1 FROM pr_workflow").fetchone()


def test_v2_does_not_repeat_github_history_after_v1_or_revert_newer_work():
    with db.get_connection() as conn:
        now = pr_lifecycle._lock(conn)
        first = migration.backfill(conn, binding(424), now)
        current = pr_workflow._move(conn, first, "review_requested", now, "completed")
        prior = conn.execute("SELECT * FROM dev_lifecycle_log ORDER BY id").fetchall()
        migration.backfill_v2(conn, _v2_binding(424), now)
        history = conn.execute("SELECT * FROM dev_lifecycle_log ORDER BY id").fetchall()
        assert history[:len(prior)] == prior
        github = [(event["action"], event["created_at"]) for event in history
                  if event["action"].startswith("backfill_github_")]
        assert len(github) == len(set(github)) == len(migration.V2[424].events)
        assert sum(event["action"] == "backfill_v2" for event in history) == 1
        migration.backfill_v2(conn, _v2_binding(424), pr_lifecycle._lock(conn))
        assert conn.execute("SELECT * FROM dev_lifecycle_log ORDER BY id").fetchall() == history
        assert conn.execute("SELECT * FROM pr_workflow").fetchall() == [current]


def test_v2_full_import_via_recovery_and_discovery(monkeypatch):
    from app import dev_git_workflow as monitor, workflow_evidence

    with db.get_connection() as conn:
        conn.execute("UPDATE private_feedback SET pr_details='https://github.com/Jayesh-Gaming-World/Game-Arena/pull/436' WHERE id=430")
        for number in migration.V2.keys() - migration.V1.keys() - {436}:
            live = _v2_binding(number)
            if number == 372:
                _v2_report(conn, live, "closed")
                _v2_report(conn, live, "fixed", feedback_id=364)
            elif number == 443:
                _v2_report(conn, live, "in_progress")
            elif number == 412:
                _v2_report(conn, live, "fixed", login="vsundramurthy", actor="chatgpt")
            else:
                _v2_report(conn, live, "fixed" if live["merge_sha"] else "in_progress")
        migration.seed_v2(conn)
        migration.seed_v2(conn)
        assert conn.execute("SELECT count(*) AS n FROM pr_workflow_hints").fetchone()["n"] == 24
        reports = conn.execute("SELECT * FROM private_feedback ORDER BY id").fetchall()

    monkeypatch.setattr(workflow_evidence, "import_binding", _v2_binding)
    monkeypatch.setattr(pr_workflow, "_observe", lambda *args: pytest.fail("unexpected fallback"))
    empty = monitor.PullSnapshot("unavailable", None, False, ())
    for _ in range(3):
        assert pr_workflow.reconcile_due(empty) == {"checked": 8, "deferred": 0}
    with db.get_connection() as conn:
        migration.seed_v2(conn)
        assert not conn.execute("SELECT 1 FROM pr_workflow_hints").fetchone()
        assert not conn.execute("SELECT 1 FROM pr_lifecycle_jobs").fetchone()
        assert conn.execute("SELECT * FROM private_feedback ORDER BY id").fetchall() == reports
        assert conn.execute("SELECT count(*) AS n FROM dev_lifecycle_log WHERE action LIKE 'backfill_github_%'").fetchone()["n"] == 128
        states = conn.execute("SELECT state,count(*) AS n FROM pr_workflow GROUP BY state").fetchall()
        assert {r["state"]: r["n"] for r in states} == {"validation_requested": 13, "change_requested": 9}
    rows = {r["pr_number"]: r for r in monitor.dashboard("validation_requested", 50, 0)["rows"]}
    assert rows[372]["reason"] == "feedback_mismatch" and rows[372]["feedback_id"] == 364
    assert rows[412]["reason"] == "fixer_mismatch"
    actor = ("vsundramurthy", "chatgpt", "maintainer")
    assert pr_workflow._refresh(412, actor)["state"] == "validation_blocked"
    changes = pr_workflow._discover("change", actor, 50)["jobs"]
    assert {r["pr_number"] for r in changes} == {424, 426, 427, 429, 431}
    assert len(pr_workflow._discover("validation", actor, 50)["jobs"]) == 13
    with db.get_connection() as conn:
        row = pr_workflow._get(conn, 441)
        assert pr_workflow._sync(conn, _v2_binding(441), row, pr_lifecycle._lock(conn), actor)["reason"] == "on_hold"
    history = monitor.dashboard_history(372, None)["events"]
    assert len(history) == 15 and history[-1]["action"] == "backfill_github_opened_draft"
    assert history[1]["action"] == "backfill_github_merged" and history[1]["login"] == "jayeshVenkat"
