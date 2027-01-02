from datetime import datetime

from app import db
from app.feedback_claim_summary import active_claims


def test_feedback_claims_use_live_executor_without_exposing_proof(disposable_database):
    db.init_db()
    with db.get_connection() as conn, conn.transaction(force_rollback=True):
        conn.execute("""
            INSERT INTO pr_lifecycle_jobs
                (pr_number, feedback_id, job_type, actor, owner_login, executor_actor, head_sha,
                 generation, eligible_at, worker_id, invocation_id, lease_expires_at)
            SELECT id, id, 'address_ci_failures', 'owner', 'login', 'helper', repeat('a', 40),
                   1, now(), 'local-primary', 'private-proof', now() + duration
            FROM (VALUES (900001, interval '1 minute'), (900002, interval '-1 second'),
                         (900003, interval '1 minute')) AS fixtures(id, duration)
        """)
        assert active_claims(conn, []) == {}
        active = active_claims(conn, [900001, 900002])
        assert set(active) == {900001}
        expiry = active[900001]["expires_at"]
        assert datetime.fromisoformat(expiry).tzinfo
        assert active[900001] == dict(stage="change", actor="helper", expires_at=expiry, pr_number=900001)

        # Shadow the optional table even on installations predating pre-PR leases.
        conn.execute("""CREATE TEMP TABLE pre_pr_work (
            feedback_id INTEGER, actor TEXT, lease_expires_at TIMESTAMPTZ, invocation_id TEXT
        ) ON COMMIT DROP""")
        conn.execute("""INSERT INTO pre_pr_work VALUES
            (900001,'older',now()+interval '3 minutes','private'),
            (900002,'active',now()+interval '1 minute','private'),
            (900003,'expired',now()-interval '1 second','private')""")
        active = active_claims(conn, [900001, 900002])
        assert active[900001]["actor"] == "helper"
        assert active[900002] == dict(stage="pre_pr", actor="active", expires_at=active[900002]["expires_at"])
        conn.execute("UPDATE pre_pr_work SET lease_expires_at=now() WHERE feedback_id=900002")
        assert active_claims(conn, [900002]) == {}
