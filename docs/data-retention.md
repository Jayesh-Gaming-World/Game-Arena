# Data retention and cleanup

This document defines how long Game Arena keeps sign-in sessions and private feedback
reports, which records are exempt, who owns the policy, and how cleanup runs.
It also describes the signed-in self-service path for data export and account deletion.

## Policy

| Data | Kept while | Removed when | Notes |
| --- | --- | --- | --- |
| Sign-in sessions (`sessions`) | `expires_at > NOW()` | `expires_at <= NOW()` | Expired sessions already cannot authenticate (`auth.py` requires `expires_at > NOW()`). Logout deletes the session immediately. Account deletion deletes every session for that account immediately. |
| Private feedback reports (`private_feedback`) with `status = 'closed'` | Fewer than `RETENTION_CLOSED_REPORT_DAYS` days since closure | Closed at least `RETENTION_CLOSED_REPORT_DAYS` days ago (default **90**) and not on hold | The clock starts at `closed_at`, the time the report most recently became `closed`, not at submission. |
| Private reports that are `open`, `in_progress`, `fixed` or `deployed` | Always | Never by this job | Only `closed` reports are eligible. |
| Legacy public feedback (`feedback`) | Always | Never by this job | Kept as product history; review separately if it ever holds personal data. |
| Accounts, wallets, scores | Until the player deletes the account | Immediately on verified account deletion | Account deletion is a separate request path from the daily cleanup job. Guest wallets and guest scores are not account-linked. |

Eligible records are purged (deleted), not anonymized, except private reports that must
survive account deletion. Those surviving reports are unlinked from the deleted account
(`owner_key` cleared) and the stored `reporter` name is replaced with `Deleted player`.

## Self-service export and deletion

Signed-in players use **Settings → Player → Account & data**.

| Action | Path | Auth | Result |
| --- | --- | --- | --- |
| Download my data | `GET /api/account/data` | Signed-in session required (`401` otherwise) | JSON of **only** that player's account profile (`id`, `display_name`, `created_at`), linked OAuth identities (`provider`, plus that player's own stored `email` and `email_verified`, which are never shown in public responses), active session metadata (`provider`, `created_at`, `expires_at`), Arena Currency wallet and challenge progress, account-linked scores, and that player's private feedback reports, plus `exported_at` and a `retention_policy` summary. Tokens, token hashes, provider user IDs, and other secrets are never included. |
| Delete my account | `POST /api/account/delete` | Signed-in session required (`401` otherwise) and body `{"confirm":"DELETE"}` (`400`/`422` if missing or wrong) | In one transaction: delete the `users` row, `user_identities`, `sessions`, account wallet and challenge records, account-linked `scores`, and short-lived multiplayer queue and match rows keyed `user:{id}` (`club_queue`, `hyper_puck_queue`, `hyper_puck_matches`, `hyper_puck_reward_claims`). Apply the private-feedback rules below. Clear the `mb_session` cookie in the response. |

Browser writes still require a trusted Origin, matching the rest of the API.

### What deletion removes immediately

- Account profile and display name
- Linked Google, Facebook, or Apple identity rows
- Every session for the account
- Account Arena Currency wallet, badges, and challenge progress
- Scores saved to the account (`scores.user_id`)

Guest play has no server account. Guest scores, guest wallets, and data stored on the
device stay local and are not exported or deleted by this path.

### Private feedback after account deletion

Account deletion follows the same retention and hold rules as the cleanup job:

- **Kept, then unlinked:** reports with `retention_hold = TRUE`; reports whose status is
  `open`, `in_progress`, `fixed`, or `deployed`; and closed reports still inside the
  retention window.
- **Deleted with the account:** closed reports that are past the retention window and
  not on hold.

Unlinked reports remain available to authorized reviewers until the cleanup job or a
released hold makes them eligible for purge. They no longer appear in the deleted
player's "My reports" list because `owner_key` is cleared.

## Exceptions (records that survive)

- **Active sessions**: any session with `expires_at > NOW()`.
- **Open or unresolved reports**: `open`, `in_progress`, `fixed`, `deployed`.
- **Held reports**: a closed private report with `retention_hold = TRUE` is never purged,
  for example while it is needed for an investigation, legal request, or dispute.
  Place or release a hold with:

  ```sql
  UPDATE private_feedback SET retention_hold = TRUE  WHERE id = <report id>;
  UPDATE private_feedback SET retention_hold = FALSE WHERE id = <report id>;
  ```

- **Recently closed reports**: closed less than the retention window ago.
- **Reports closed before this feature shipped**: when `closed_at` is first added, already
  closed reports get `closed_at = NOW()`, so they receive a full retention window.
- **Guest and device data**: guest play is not an account. Clearing site data on the
  device removes local guest state; the server account-deletion path does not.
- **Backups**: provider backups follow the restore window in `docs/recovery.md` and may
  retain deleted rows until that window expires.

## Owner

The Game Arena repository owner (Jayesh Gaming World) owns this policy: approving the
retention windows, placing or releasing holds, scheduling the job, handling holds that
survive account deletion, and reviewing cleanup output.
Changes to the windows should be recorded in this document.

## Running the cleanup

From the `backend/` directory with `DATABASE_URL` pointing at the target database:

```bash
# Preview: prints counts only, deletes nothing.
python -m tools.cleanup_retention --dry-run

# Purge expired sessions and aged closed private reports.
python -m tools.cleanup_retention

# Use a different closed-report window for this run.
python -m tools.cleanup_retention --closed-report-days 90
```

Output is one JSON line of counts, for example:

```json
{"closed_private_reports": 3, "closed_report_days": 90, "dry_run": false, "expired_sessions": 12, "held_closed_private_reports": 1}
```

No tokens, report text, or player names are printed. Exit codes: `0` success,
`2` invalid retention configuration (nothing deleted), `1` database or other failure.

### Schedule

Run daily. Example cron entry on the host that can reach the database:

```cron
15 3 * * * cd /app/backend && python -m tools.cleanup_retention >> /var/log/arena-retention.log 2>&1
```

On platforms without cron (for example a serverless deployment), use the platform's
scheduled job or an external scheduler that runs the same command once a day. The job is
safe to run repeatedly and takes a Postgres advisory lock so overlapping runs do not race.
Always run `--dry-run` first against a new environment.

### Configuration

| Variable | Default | Meaning |
| --- | --- | --- |
| `DATABASE_URL` | required | Postgres connection string. |
| `RETENTION_CLOSED_REPORT_DAYS` | `90` | Days after closure before a closed private report is purged. Must be a whole number of at least 1. |

## Schema

The cleanup adds, idempotently, to `private_feedback`:

- `closed_at TIMESTAMPTZ`: maintained by the `trg_private_feedback_closed_at` trigger,
  set when a report becomes `closed` and cleared when it leaves `closed`.
- `retention_hold BOOLEAN NOT NULL DEFAULT FALSE`: exempts a report from purging.

## Verification

`backend/tests/test_retention.py` checks that expired sessions and aged closed private
reports are removed, while active sessions, recently closed reports, open/in-progress/
fixed/deployed reports, held reports, and legacy public feedback survive. It also covers
the closure-based clock, reopening, custom and invalid windows, dry run, idempotence, and
the CLI.

`backend/tests/test_account.py` checks self-service export isolation, verified deletion,
session invalidation, and the private-feedback retention and hold rules above.
