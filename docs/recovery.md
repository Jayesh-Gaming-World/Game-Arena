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
