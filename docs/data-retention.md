# Data retention and cleanup

This document defines how long Game Arena keeps sign-in sessions and private feedback
reports, which records are exempt, who owns the policy, and how cleanup runs.
It also describes the signed-in self-service paths for account information, data export and account deletion.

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

Signed-in players use **Settings → Player → Account Info** to check their current account and **Settings → Player → Account & data** for export and deletion.

| Action | Path | Auth | Result |
| --- | --- | --- | --- |
| View my account info | `GET /api/account/info` | Signed-in session required (`401` otherwise) | Non-cacheable account summary for the current user and session only: Gamer ID, current sign-in provider, that provider's stored email when available, original member date, current session creation date, and Gamer ID change quota. Email is masked by default in Settings and is never added to public profiles or leaderboards. No session tokens, provider IDs, or unrelated account records are returned. |
| Download my data | `GET /api/account/data` | Signed-in session required (`401` otherwise) | JSON of **only** that player's account profile (`id`, `display_name`, `created_at`), linked OAuth identities (`provider`, plus that player's own stored `email` and `email_verified`, which are never shown in public responses), active session metadata (`provider`, `created_at`, `expires_at`), Arena Currency wallet and challenge progress, account-linked scores, and that player's private feedback reports, plus `exported_at` and a `retention_policy` summary. Tokens, token hashes, provider user IDs, and other secrets are never included. |
| Delete my account | `POST /api/account/delete` | Signed-in session required (`401` otherwise) and body `{"confirm":"DELETE"}` (`400`/`422` if missing or wrong) | In one transaction: delete the `users` row, `user_identities`, `sessions`, account wallet and challenge records, account-linked `scores`, and short-lived multiplayer queue and match rows keyed `user:{id}` (`club_queue`, `hyper_puck_queue`, `hyper_puck_matches`, `hyper_puck_reward_claims`). Apply the private-feedback rules below. Clear the `mb_session` cookie in the response. |

Browser writes still require a trusted Origin, matching the rest of the API.

### What deletion removes immediately

- Account profile and display name
- Linked Google, Facebook, or Apple identity rows
- Every session for the account
- Account Arena Currency wallet, badges, challenge progress, Arena Boosts spend records, and Turbo Rush cars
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

Production runs on Vercel, which has no host cron. The daily cleanup is a **Vercel Cron
Job** declared in `vercel.json`:

```json
"crons": [
  { "path": "/api/internal/cleanup-retention", "schedule": "15 3 * * *" }
]
```

| Item | Value |
| --- | --- |
| Schedule | `15 3 * * *`, every day at **03:15 UTC** (Vercel Cron schedules are UTC). |
| Request | Vercel sends `GET /api/internal/cleanup-retention` to the production deployment only. Preview deployments never run cron jobs. |
| Handler | `backend/app/retention_cron.py` calls `run_retention_cleanup()`, the same helper used by `python -m tools.cleanup_retention`, so the policy, holds, and advisory lock are identical. |
| Auth guard | `CRON_SECRET` on the Vercel project. When it is set, Vercel adds `Authorization: Bearer <CRON_SECRET>` to every cron request. |
| Response | `200` with `{"status": "ok", ...}` plus the same count summary the CLI prints. Counts only: no tokens, report text, or player names. Every response is `Cache-Control: no-store`. |

The endpoint fails closed:

- `503` `{"detail": "Scheduled cleanup is not configured"}` when `CRON_SECRET` is unset or
  blank, even if a bearer token is sent. Nothing is deleted.
- `401` `{"detail": "Unauthorized"}` when the `Authorization` header is missing, is not a
  `Bearer` token, or does not match `CRON_SECRET` (constant-time comparison). Nothing is
  deleted.
- `500` `{"detail": "Retention cleanup failed"}` when the retention window is invalid or the
  database call fails. The response never includes database details.

The job is safe to run repeatedly: a second run on the same day removes nothing new, and
the Postgres advisory lock keeps overlapping runs from racing. A missed day is caught up by
the next successful run, because eligibility depends only on the current time.

Vercel Cron was chosen over a scheduled GitHub Actions workflow because it runs inside the
production deployment and uses that deployment's own `DATABASE_URL`. It needs no copy of the
production database credentials in GitHub secrets, so there is no second secret to keep in
sync, and the cron definition is reviewed with the code in `vercel.json`.

#### Enabling the schedule

1. In the Vercel project settings, add an environment variable `CRON_SECRET` for
   **Production**. Use a long random value (for example `openssl rand -hex 32`). Never commit
   it or paste it into logs, issues, or pull requests.
2. Redeploy production so the deployment picks up `CRON_SECRET` and the `crons` entry.
3. Confirm the job appears under the project's **Cron Jobs** in Vercel.

Until `CRON_SECRET` is set, the daily request is refused with `503` and nothing is deleted.
Rotating `CRON_SECRET` only needs the new value saved and a redeploy; Vercel sends the
current value automatically.

#### Manual fallback

If the schedule is disabled or a run failed, run the same cleanup by hand from `backend/`
with `DATABASE_URL` pointing at the target database (see [Running the cleanup](#running-the-cleanup)):

```bash
python -m tools.cleanup_retention --dry-run   # preview counts
python -m tools.cleanup_retention            # purge
```

An operator can also trigger the scheduled endpoint with the secret, without printing it:

```bash
curl -sS -H "Authorization: Bearer $CRON_SECRET" \
  https://game-arena-live.vercel.app/api/internal/cleanup-retention
```

#### Verifying the schedule

- **Automated:** `backend/tests/test_retention.py` checks that `vercel.json` schedules
  `/api/internal/cleanup-retention` at `15 3 * * *`, that the endpoint returns `503` when
  `CRON_SECRET` is unset or blank and `401` for a missing or wrong token without running the
  cleanup, that an authorized call purges expired sessions and aged closed reports while
  active sessions and held reports survive, that the response holds only the redacted count
  summary and matches the CLI helper, that repeat calls are safe, and that failures return a
  generic `500`.
- **Guard in production (safe, deletes nothing):** without the secret the endpoint must
  refuse the request.

  ```bash
  curl -sS -o /dev/null -w '%{http_code}\n' https://game-arena-live.vercel.app/api/internal/cleanup-retention
  ```

  Expect `401` once `CRON_SECRET` is configured, or `503` while it is not. A `200` here
  would mean the guard is broken.
- **Scheduled run:** after 03:15 UTC, check the cron job's invocations in the Vercel
  dashboard (Cron Jobs and runtime logs). A successful run logs `GET
  /api/internal/cleanup-retention` with status `200`; `401` or `503` means `CRON_SECRET` is
  missing or out of sync and needs a redeploy after fixing it.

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
the closure-based clock, reopening, custom and invalid windows, dry run, idempotence,
the CLI, and the scheduled cleanup endpoint and its `CRON_SECRET` guard.

`backend/tests/test_account.py` checks self-service export isolation, verified deletion,
session invalidation, and the private-feedback retention and hold rules above.
