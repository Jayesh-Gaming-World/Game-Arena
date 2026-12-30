# Game Arena recovery and rollback

Treat recovery as unverified until the operator attaches a dated drill record to the private operations ticket. Keep credentials, player records and raw exports out of tickets and source control.

## Before releasing

1. Record the on-call owner, backup operator, approved maximum outage and acceptable data loss. Verify the provider's latest successful backup, restore window, region, retention, encryption and access controls. Escalate any gap before rollout.
2. Record the running revision from `/api/version`, the last known good deployment and the schema changes between them. Keep the previous deployment available. Confirm the previous app can read and write the current schema in staging. Startup calls `init_db()` and can change the schema.
3. Select a separate recovery project with restricted access, disabled outgoing notifications and no production traffic. Never point the test suite at restored data. Test fixtures truncate tables.

## Restore drill

1. Start the clock. Record a target time in UTC and expected aggregate counts at that time from an approved snapshot. Use the provider's restore-to-new-instance option, or restore an approved PostgreSQL archive into an empty isolated database. Verify the target host and database with a second operator before restoring. Leave the source untouched.
2. Run the following read-only checks on the restored database. Compare with the same snapshot, accounting for transactions outside the recovery window.

```sql
BEGIN READ ONLY;
SELECT count(*) AS accounts FROM users;
SELECT count(*) AS scores FROM scores;
SELECT count(*) AS wallets, coalesce(sum(balance), 0) AS total_ac,
       count(*) FILTER (WHERE balance < 0) AS invalid_balances FROM wallets;
SELECT count(*) AS orphan_wallets FROM wallets w
  LEFT JOIN users u ON u.id = w.user_id
  WHERE w.user_id IS NOT NULL AND u.id IS NULL;
SELECT count(*) AS reports FROM private_feedback;
ROLLBACK;
```

3. Start a private staging copy against the restore. Use synthetic accounts to verify sign-in, score history, challenge credit exactly once, wallet balance and feedback visibility. Verify the expected revision and a database-backed read. A green `/health` alone is insufficient.
4. Rehearse the prior compatible app deployment against the same isolated copy. Repeat the checks. Stop on any mismatch, record the discrepancy and keep production unchanged. Remove drill resources under the approved retention policy.

## Incident procedure

Pause affected writes and preserve a fresh snapshot and logs. For a code-only regression, restore the tested compatible deployment and repeat smoke checks. For data corruption, restore separately to a point before the incident, reconcile later writes and invalidate restored sessions that could revive signed-out accounts. Obtain incident lead approval before switching traffic. Keep the prior database isolated for investigation. Reopen writes only after verification, then monitor errors, score submissions and duplicate awards. If verification fails, keep writes paused and escalate.

## Evidence for each drill

Record owner, UTC start and end, source and target revisions, snapshot time, last recovered transaction time, measured outage and loss against approved limits, aggregate checks, smoke results, rollback result, cleanup and unresolved items. Repeat after schema or hosting changes.

## Production environment

| Item | Value |
| --- | --- |
| Database provider | Neon Postgres (production project; connection string only in Vercel environment variables) |
| Application hosting | Vercel Pro (`game-arena-live.vercel.app`, deployed from `Jayesh-Gaming-World/Game-Arena` `main`) |
| Recovery owner | The repository owner |
| Backup operator | The backup operator |
| Provider PITR / history window | To confirm in the Neon console (Project → Settings → History / restore window) and record here (tracked in feedback #114) |
| Last verified provider backup | Not yet verified; record the date and the Neon console evidence reference here |

### Backup and PITR verification checklist

- [ ] In the Neon console, confirm the production branch, region and Postgres major version.
- [ ] Confirm the history retention (point-in-time restore) window and that it covers the RPO target below.
- [ ] Confirm instant restore / branch-from-timestamp is available on the current Neon plan.
- [ ] Confirm who has console access and that access is limited to the owner and backup operator.
- [ ] Confirm storage encryption at rest and TLS-only connections (`sslmode=require`).
- [ ] Record the date, operator and result here or in the dated drill record. Never paste connection strings or credentials.

## Recovery objectives (baseline)

| Objective | Baseline target | Notes |
| --- | --- | --- |
| RPO (acceptable data loss) | ≤ 24 hours, and never beyond the Neon PITR window | The effective RPO is the smaller of 24 hours and the confirmed Neon history window. |
| RTO (acceptable downtime) | ≤ 2 hours | Measured from incident declaration to verified service on the recovered database or rolled-back deployment. |

These are baseline targets pending owner approval. Update them if the owner approves different limits. Confirming the Neon PITR window and researching and approving these baselines is tracked in feedback #114.

## Isolated restore drill commands

Run every command against isolated databases only. Never restore over production and never point the test suite at restored production data.

### Option A: PostgreSQL archive (`pg_dump -Fc` / `pg_restore`)

```bash
# 1. Take a custom-format archive of the source (read-only on the source).
#    Use a libpq service or .pgpass entry so no password appears on the command line.
pg_dump -Fc --no-owner --no-privileges --file=arena-drill.dump "$SOURCE_DATABASE_URL"

# 2. Create an empty isolated target database.
createdb --maintenance-db="$ADMIN_DATABASE_URL" arena_drill_restored

# 3. Restore into the isolated target and stop on the first error.
pg_restore --no-owner --no-privileges --exit-on-error \
  --dbname="$RESTORED_DATABASE_URL" arena-drill.dump

# 4. Verify aggregate integrity on both databases and compare.
cd backend
DATABASE_URL="$SOURCE_DATABASE_URL"   python -m tools.verify_restore > source.json
DATABASE_URL="$RESTORED_DATABASE_URL" python -m tools.verify_restore > restored.json
diff source.json restored.json   # ignore only the checked_at timestamp

# 5. Delete the archive and drop the drill databases when finished.
rm -f arena-drill.dump
```

### Option B: Neon branch restore (production drill)

1. In the Neon console, open the production project and choose **Restore** → restore to a new branch (or **Create branch** from a timestamp / snapshot). Pick the recovery timestamp in UTC.
2. Name the branch `recovery-drill-<date>` and do not set it as the primary branch. The production branch stays untouched.
3. Copy the new branch's connection string into a private shell variable (`RESTORED_DATABASE_URL`); never commit it or paste it into tickets.
4. Run `python -m tools.verify_restore` against the branch and compare with the production aggregates captured at the recovery timestamp.
5. Point a private preview deployment (no production traffic, notifications disabled) at the branch for the smoke checks below.
6. Delete the drill branch after recording the evidence.

## Schema-compatible previous-release rollback

1. Record the running revision from `/api/version` and identify the last known good deployment.
2. List schema changes between the two revisions (`git diff <previous> <current> -- backend/app backend/tools`). Rollback is schema-compatible only when changes are additive (`CREATE TABLE IF NOT EXISTS`, `ADD COLUMN IF NOT EXISTS`) and the previous release does not assume removed or renamed columns.
3. Check out the previous release in a separate directory and start its backend against the isolated restored database. Startup calls `init_db()`, so confirm it does not fail or rewrite data.
4. Verify `/health`, `/api/ready`, `/api/version` and core read endpoints (`/api/leaderboard`, `/api/stats`, `/api/scores/{id}`) return the expected results.
5. Re-run `python -m tools.verify_restore` and confirm the aggregates are unchanged.
6. Only after the isolated rehearsal passes, roll the Vercel production alias back to the previous deployment (`tools/rollback.mjs` automates this for failed `main` builds) and repeat the smoke checks.
