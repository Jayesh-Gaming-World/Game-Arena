"""Versioned import of observed GitHub history, using disposable PostgreSQL only."""
from concurrent.futures import ThreadPoolExecutor
from threading import Barrier

import pytest

from app import db, pr_lifecycle, workflow_backfill as migration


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
        "pr_lifecycle_jobs, private_feedback, feedback CASCADE"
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
