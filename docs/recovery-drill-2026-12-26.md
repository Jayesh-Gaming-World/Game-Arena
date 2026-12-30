# Recovery and rollback drill — 2026-12-26

Feedback #17. Isolated drill on a local PostgreSQL 17 instance using **synthetic data only**. No production database, Neon branch, credential or player record was used. This record contains aggregate counts only.

| Item | Value |
| --- | --- |
| Owner | The repository owner |
| Operator | Automated drill on the isolated box workspace |
| Database engine | PostgreSQL 17.12, dedicated local cluster (separate from any shared database) |
| Source schema revision | `main` at `4aafe48` (current backend on branch `ops/feedback-17-recovery-drill`) |
| Previous release rehearsed | `520474b` (merge of PR #93, the `main` revision immediately before PR #90, #94 and #95) |
| Data | Synthetic: 25 drill accounts, identities, sessions, 150 scores, 33 wallets, challenge rows, 4 feedback + 6 private feedback reports |
| Baseline targets | RPO ≤ 24 h (within the Neon PITR window), RTO ≤ 2 h |

## Timeline (UTC)

| Step | UTC | Duration |
| --- | --- | --- |
| Drill start; created isolated `arena_drill_src` | 2026-12-26T09:29:22.218Z | — |
| Current schema initialized (`init_db()` + Hyper Puck store startup) and synthetic data seeded | 2026-12-26T09:29:22.881Z | — |
| `verify_restore` on source | — | 0.511 s |
| `pg_dump -Fc --no-owner --no-privileges` of source | 2026-12-26T09:29:23.397Z → 09:29:23.481Z | 0.084 s (74,596 bytes) |
| `pg_restore --exit-on-error` into fresh `arena_drill_restored` | 2026-12-26T09:29:23.532Z → 09:29:23.633Z | 0.101 s |
| `verify_restore` on restored | — | 0.454 s |
| Current release (`4aafe48`) backend booted against restored DB | 2026-12-26T09:29:24.338Z | 0.560 s to healthy |
| Previous release (`520474b`) backend booted against restored DB | 2026-12-26T09:29:26.432Z | 0.559 s to healthy |
| Drill end; both drill databases dropped and archive deleted | 2026-12-26T09:29:28.251Z | — |

Total drill wall time: about 6.0 s. Measured recovery steps (dump + restore + verification) took well under 2 s on this small synthetic data set, far inside the 2 h RTO baseline. Production timings will be larger and must be measured in a Neon branch drill.

## Commands

```bash
pg_dump -Fc --no-owner --no-privileges --file=arena-drill.dump "$SOURCE_DATABASE_URL"
createdb arena_drill_restored
pg_restore --no-owner --no-privileges --exit-on-error --dbname="$RESTORED_DATABASE_URL" arena-drill.dump
cd backend && python -m tools.verify_restore   # DATABASE_URL = source, then restored
```

`pg_dump` exit 0, `pg_restore` exit 0.

## Aggregate checks (`tools/verify_restore`, `BEGIN READ ONLY`)

| Aggregate | Source | Restored | After current release boot | After previous release boot |
| --- | --- | --- | --- | --- |
| accounts (`users`) | 25 | 25 | 25 | 25 |
| identities | 25 | 25 | 25 | 25 |
| sessions | 22 | 22 | 22 | 22 |
| scores | 150 | 150 | 150 | 150 |
| wallets | 33 | 33 | 33 | 33 |
| total AC | 6421 | 6421 | 6421 | 6421 |
| negative wallet balances | 0 | 0 | 0 | 0 |
| orphan wallets | 0 | 0 | 0 | 0 |
| feedback reports | 4 | 4 | 4 | 4 |
| private feedback reports | 6 | 6 | 6 | 6 |
| daily challenge progress | 11 | 11 | 11 | 11 |
| daily challenge events | 8 | 8 | 8 | 8 |
| bullseye challenge progress | 6 | 6 | 6 | 6 |
| game challenge progress | 5 | 5 | 5 | 5 |
| wallet badges | 16 | 16 | 16 | 16 |
| other challenge tables | 0 | 0 | 0 | 0 |

Result: exact aggregate parity between source and restored databases, and unchanged after both application boots. `transaction_read_only: true`, `integrity_ok: true`, no missing tables.

Schema comparison (all public columns with types, index definitions and constraint definitions): source and restored identical — 36 tables, 252 columns, 57 indexes, 66 constraints — both immediately after restore and after each application boot.

## Application and rollback checks against `arena_drill_restored`

| Endpoint | Current release `4aafe48` | Previous release `520474b` |
| --- | --- | --- |
| `GET /health` | 200 `{"status":"ok"}` | 200 `{"status":"ok"}` |
| `GET /ready` | 200 `{"status":"ready"}` | 200 `{"status":"ready"}` |
| `GET /api/ready` | 200 `{"status":"ready"}` | 200 `{"status":"ready"}` |
| `GET /api/version` | 200 | 200 |
| `GET /api/leaderboard` | 200, ranked synthetic rows | 200, same ranked rows |
| `GET /api/stats` | 200 `games_played: 25, best_score: 187` | 200, same values |
| `GET /api/scores/1` | 200 | 200 |
| `GET /api/cricket/leaderboard` | 200 | 200 |

Schema compatibility: `git diff 520474b 4aafe48 -- backend` shows the only schema changes since the previous release are additive `ALTER TABLE user_identities ADD COLUMN IF NOT EXISTS email` and `email_verified` (PR #90). The previous release started cleanly (`init_db()` succeeded), served reads, and left the schema and aggregates unchanged. Rollback to `520474b` is schema-compatible with the current database.

## Cleanup

Both temporary databases `arena_drill_src` and `arena_drill_restored` were dropped (0 remaining), the dump archive was deleted, and the temporary previous-release worktree was removed.

## Unresolved items

- Provider backup / PITR window: confirm in the Neon console (history retention window, latest restore point, region) and record it in `docs/recovery.md`. This is a quick owner check and was not performed from the provider console in this drill.
- Run one Neon branch restore drill against production-scale data to measure real RPO/RTO before launch.
- Assign a backup operator and obtain owner approval of the baseline RPO/RTO targets.
