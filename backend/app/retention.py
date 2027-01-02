"""Retention cleanup for expired sessions and aged closed private feedback reports.

Sessions are deleted on logout and ignored once `expires_at` has passed, but expired
rows otherwise stay in Postgres forever. Closed private reports likewise stay forever.
This module removes only records that are past their retention window and never touches
active sessions, reports that are not closed, or reports placed on retention hold.

See docs/data-retention.md for the policy, schedule, exceptions and owner.

Account deletion is a separate request path. It removes the account immediately
and keeps only private reports that this policy still requires.
"""

from __future__ import annotations

from dataclasses import asdict, dataclass

from app.db import get_connection
from app.runtime_config import getenv

DEFAULT_CLOSED_REPORT_DAYS = 90
CLOSED_REPORT_DAYS_ENV = "RETENTION_CLOSED_REPORT_DAYS"
# Arbitrary but fixed key so two cleanup runs never overlap.
LOCK_KEY = 20020


class RetentionConfigError(ValueError):
    """Raised when the configured retention window is not a positive number of days."""


@dataclass(frozen=True)
class RetentionResult:
    dry_run: bool
    closed_report_days: int
    expired_sessions: int
    closed_private_reports: int
    held_closed_private_reports: int

    def as_dict(self) -> dict:
        return asdict(self)


def closed_report_days(override: int | None = None) -> int:
    """Retention window for closed private reports, from the argument, runtime setting, or default."""
    if override is not None:
        value = override
    else:
        raw = getenv(CLOSED_REPORT_DAYS_ENV, "").strip()
        if not raw:
            return DEFAULT_CLOSED_REPORT_DAYS
        try:
            value = int(raw)
        except ValueError as error:
            raise RetentionConfigError(f"{CLOSED_REPORT_DAYS_ENV} must be a whole number of days") from error
    if isinstance(value, bool) or not isinstance(value, int) or value < 1:
        raise RetentionConfigError("Closed report retention must be at least 1 day")
    return value


def ensure_retention_schema() -> None:
    """Add closed_at and retention_hold to private reports, idempotently.

    `closed_at` records when a report most recently became `closed` so the retention
    clock starts at closure, not submission. A trigger keeps it in sync for every writer
    (reviewer API, manual SQL). Reports already closed before this column existed get
    `closed_at = NOW()` once, so they receive a full retention window instead of being
    purged immediately because they were submitted long ago.
    """
    with get_connection() as connection:
        connection.execute("SELECT pg_advisory_xact_lock(%s)", (LOCK_KEY,))
        exists = connection.execute("SELECT to_regclass('private_feedback') IS NOT NULL AS present").fetchone()
        if not exists["present"]:
            return
        # No-op ALTER TABLE still takes AccessExclusiveLock and can deadlock a
        # feedback close that holds the row with SELECT ... FOR UPDATE.
        columns = {
            row["column_name"]
            for row in connection.execute(
                """
                SELECT column_name FROM information_schema.columns
                WHERE table_schema = current_schema() AND table_name = 'private_feedback'
                """
            ).fetchall()
        }
        if "closed_at" not in columns:
            connection.execute("ALTER TABLE private_feedback ADD COLUMN IF NOT EXISTS closed_at TIMESTAMPTZ")
        if "retention_hold" not in columns:
            connection.execute(
                "ALTER TABLE private_feedback ADD COLUMN IF NOT EXISTS retention_hold BOOLEAN NOT NULL DEFAULT FALSE"
            )
        if "closed_at" not in columns:
            connection.execute("UPDATE private_feedback SET closed_at = NOW() WHERE status = 'closed'")
        connection.execute(
            """
            CREATE OR REPLACE FUNCTION private_feedback_track_closed_at() RETURNS trigger AS $$
            BEGIN
                IF NEW.status = 'closed' THEN
                    IF TG_OP = 'INSERT' THEN
                        NEW.closed_at := COALESCE(NEW.closed_at, NOW());
                    ELSIF OLD.status IS DISTINCT FROM 'closed' THEN
                        NEW.closed_at := NOW();
                    END IF;
                ELSE
                    NEW.closed_at := NULL;
                END IF;
                RETURN NEW;
            END;
            $$ LANGUAGE plpgsql
            """
        )
        # Check pg_trigger catalog fields rather than pg_get_triggerdef() string
        # formatting (which leaves standard schemas like public unquoted) so an
        # already-matching trigger never triggers a no-op DROP/CREATE under
        # AccessExclusiveLock. tgtype 23 = ROW(1) | BEFORE(2) | INSERT(4) | UPDATE(16).
        trigger = connection.execute(
            """
            SELECT
                t.tgtype,
                t.tgenabled,
                t.tgqual IS NULL AS has_no_when,
                p.proname AS fn_name,
                pn.nspname = current_schema() AS fn_in_current_schema,
                ARRAY(
                    SELECT a.attname::text
                    FROM unnest(t.tgattr) WITH ORDINALITY AS u(attnum, ord)
                    JOIN pg_attribute a ON a.attrelid = t.tgrelid AND a.attnum = u.attnum
                    ORDER BY u.ord
                ) AS update_columns
            FROM pg_trigger t
            JOIN pg_class c ON c.oid = t.tgrelid
            JOIN pg_namespace n ON n.oid = c.relnamespace
            JOIN pg_proc p ON p.oid = t.tgfoid
            JOIN pg_namespace pn ON pn.oid = p.pronamespace
            WHERE n.nspname = current_schema()
              AND c.relname = 'private_feedback'
              AND t.tgname = 'trg_private_feedback_closed_at'
              AND NOT t.tgisinternal
            """
        ).fetchone()
        trigger_matches = (
            trigger is not None
            and trigger["tgtype"] == 23
            and trigger["tgenabled"] == "O"
            and trigger["has_no_when"]
            and trigger["fn_name"] == "private_feedback_track_closed_at"
            and trigger["fn_in_current_schema"]
            and trigger["update_columns"] == ["status"]
        )
        if not trigger_matches:
            connection.execute("DROP TRIGGER IF EXISTS trg_private_feedback_closed_at ON private_feedback")
            connection.execute(
                """
                CREATE TRIGGER trg_private_feedback_closed_at
                BEFORE INSERT OR UPDATE OF status ON private_feedback
                FOR EACH ROW EXECUTE FUNCTION private_feedback_track_closed_at()
                """
            )
        if connection.execute(
            "SELECT to_regclass('idx_private_feedback_closed') IS NULL AS missing"
        ).fetchone()["missing"]:
            connection.execute(
                "CREATE INDEX IF NOT EXISTS idx_private_feedback_closed ON private_feedback (status, closed_at)"
            )
        if connection.execute(
            "SELECT to_regclass('idx_sessions_expires') IS NULL AS missing"
        ).fetchone()["missing"]:
            connection.execute("CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions (expires_at)")
        connection.commit()


# A session is expired once it can no longer authenticate (auth requires expires_at > NOW()).
EXPIRED_SESSIONS = "expires_at <= NOW()"
ELIGIBLE_CLOSED_REPORTS = """
    status = 'closed'
    AND NOT retention_hold
    AND COALESCE(closed_at, created_at) < NOW() - (%s * INTERVAL '1 day')
"""
HELD_CLOSED_REPORTS = "status = 'closed' AND retention_hold"
UNRESOLVED_REPORT_STATUSES = ("open", "in_progress", "fixed", "deployed")
DELETED_ACCOUNT_PLAYER_NAME = "Deleted player"


def account_owner_key(user_id: int) -> str:
    return f"user:{int(user_id)}"


def retention_policy_summary() -> dict:
    """Player-facing retention summary included in a self-service data export."""
    days = closed_report_days()
    return {
        "sessions": (
            "Sign-in sessions last 30 days or until logout. "
            "Account deletion ends every session for the account immediately."
        ),
        "private_feedback": (
            "Private reports stay while they are open, in progress, fixed, or deployed. "
            f"Closed reports stay for {days} days after closure. "
            "A report with retention_hold is kept until the hold is released. "
            "After account deletion, reports that must still be kept are unlinked from the "
            "account and the stored player name is replaced with "
            f"'{DELETED_ACCOUNT_PLAYER_NAME}'."
        ),
        "closed_report_days": days,
        "accounts_wallets_scores": (
            "Account profile, linked sign-in providers, Arena Currency, challenge progress, "
            "and scores saved to the account are deleted immediately when the account is deleted."
        ),
        "guest_data": (
            "Guest play has no server account. Guest scores, wallets, and data stored on the "
            "device are not part of an account export or account deletion."
        ),
        "legacy_feedback": "Legacy public feedback rows are product history and are not account-linked.",
    }


def apply_account_deletion_to_private_feedback(connection, user_id: int) -> dict[str, int]:
    """Keep reports the retention policy still requires; delete the rest of this account's reports.

    Reports that survive are unlinked (`owner_key` cleared) and the stored player name is
    replaced so the deleted account is no longer identified. Eligible aged closed reports
    without a hold are deleted with the account.
    """
    owner = account_owner_key(user_id)
    days = closed_report_days()
    retained = connection.execute(
        """
        UPDATE private_feedback
        SET owner_key = NULL,
            reporter = %s
        WHERE owner_key = %s
          AND (
            retention_hold
            OR status <> 'closed'
            OR COALESCE(closed_at, created_at) >= NOW() - (%s * INTERVAL '1 day')
          )
        """,
        (DELETED_ACCOUNT_PLAYER_NAME, owner, days),
    ).rowcount
    deleted = connection.execute(
        "DELETE FROM private_feedback WHERE owner_key = %s",
        (owner,),
    ).rowcount
    return {"retained": int(retained or 0), "deleted": int(deleted or 0)}


def run_retention_cleanup(*, dry_run: bool = False, closed_days: int | None = None) -> RetentionResult:
    """Purge expired sessions and aged closed private reports in one transaction.

    With `dry_run` nothing is deleted; the counts report what would be removed.
    """
    days = closed_report_days(closed_days)
    ensure_retention_schema()
    with get_connection() as connection:
        connection.execute("SELECT pg_advisory_xact_lock(%s)", (LOCK_KEY,))
        if dry_run:
            sessions = connection.execute(
                f"SELECT COUNT(*) AS count FROM sessions WHERE {EXPIRED_SESSIONS}"
            ).fetchone()["count"]
            reports = connection.execute(
                f"SELECT COUNT(*) AS count FROM private_feedback WHERE {ELIGIBLE_CLOSED_REPORTS}",
                (days,),
            ).fetchone()["count"]
        else:
            sessions = connection.execute(f"DELETE FROM sessions WHERE {EXPIRED_SESSIONS}").rowcount
            reports = connection.execute(
                f"DELETE FROM private_feedback WHERE {ELIGIBLE_CLOSED_REPORTS}",
                (days,),
            ).rowcount
        held = connection.execute(
            f"SELECT COUNT(*) AS count FROM private_feedback WHERE {HELD_CLOSED_REPORTS}"
        ).fetchone()["count"]
        connection.commit()
    return RetentionResult(
        dry_run=dry_run,
        closed_report_days=days,
        expired_sessions=int(sessions),
        closed_private_reports=int(reports),
        held_closed_private_reports=int(held),
    )
