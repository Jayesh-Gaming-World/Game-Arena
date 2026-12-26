# Incident response and monitoring

This runbook covers how to detect, triage and recover from Game Arena production incidents. It complements [recovery.md](recovery.md) (database restore and rollback drills) and [release-readiness.md](release-readiness.md) (feedback #14).

## Signals

| Signal | What it means | How to check |
| --- | --- | --- |
| `GET /health` | Liveness. Returns `{"status":"ok"}` once the app has started. It does **not** check the database. | `curl -s https://game-arena-live.vercel.app/health` |
| `GET /api/ready` (also `/ready`) | Database readiness. `200 {"status":"ready"}` when Postgres answers a bounded `SELECT 1` within 2 seconds, otherwise `503 {"status":"unavailable"}`. Responses never include connection details and are `no-store`. | `curl -s -o /dev/null -w '%{http_code}\n' https://game-arena-live.vercel.app/api/ready` |
| `GET /api/version` | Deployed revision and environment. Compare with the approved release SHA. | `curl -s https://game-arena-live.vercel.app/api/version` |
| `POST /api/client-error` | Browser failure reports (script load, exception, rejection, timeout). Logged as bounded, redacted entries; they never trigger deployments by themselves. | Vercel runtime logs |
| `GET /api/leaderboard` | A database-backed read. Use it to confirm the database answers real queries. | `curl -s -o /dev/null -w '%{http_code}\n' https://game-arena-live.vercel.app/api/leaderboard` |
| Lobby startup workflow | `.github/workflows/lobby-smoke.yml` runs startup checks on pull requests and checks the production alias after pushes to `main`. After three startup failures on `main`, it restores the verified previous deployment. | GitHub Actions runs for the commit |

**Known observation (Dec 26, 2026, 01:27 PT):** on production revision `4aafe48`, `/health` returned 200 and `/api/leaderboard` returned 200, but `/api/ready` and `/ready` returned 503 `{"status":"unavailable"}` on repeated checks. Until this is explained, confirm database health with a database-backed read as well as `/api/ready`, and track the readiness mismatch as a follow-up.

## Severity levels

| Severity | Example | Response target (proposed) |
| --- | --- | --- |
| SEV-1 | Site down, sign-in broken for everyone, data loss or suspected data exposure | Start immediately; incident lead decides rollback or recovery |
| SEV-2 | One game or multiplayer mode broken, database readiness failing while pages load, feedback submission failing | Same day |
| SEV-3 | Degraded performance, visual defects, isolated errors | Next release |

Response targets are proposals until the owner approves them.

## Response steps

1. **Confirm:** record the UTC time, `/api/version` revision, `/health`, `/api/ready`, and a database-backed read. Take screenshots of player-facing errors without personal data.
2. **Classify:** assign a severity and name the incident lead.
3. **Contain:**
   - **Bad deployment (code-only regression):** roll back the app (see below).
   - **Database problem or data corruption:** follow the incident procedure in [recovery.md](recovery.md). Pause writes, preserve a snapshot and logs, and restore to an isolated target before switching traffic.
   - **Suspected security or privacy incident:** preserve logs, do not delete evidence, and escalate to the owner before changing data.
4. **Verify:** check `/api/version` matches the intended revision, `/health` is 200, a database-backed read works, sign-in and guest play work, and the lobby loads.
5. **Record:** timeline, cause, fix, verification and follow-ups. Link the fix pull request and its feedback item.

## Application rollback (Vercel)

- Automatic: the `browser` job in `.github/workflows/lobby-smoke.yml` restores the verified previous deployment after three production startup failures on `main`. It uses `tools/rollback.mjs` with `VERCEL_ROLLBACK_TOKEN`, `VERCEL_PROJECT_ID` and `VERCEL_TEAM_ID`.
- Manual: an operator with Vercel access can promote the last known good deployment in the Vercel dashboard. Confirm the previous app works with the current database schema first, because startup runs `init_db()`.
- `tools/rollback.mjs` refuses unsafe rollbacks (for example when the previous build cannot be validated). See `tools/rollback.test.mjs`.

## Database recovery

Follow [recovery.md](recovery.md): restore to a separate isolated target, run the read-only aggregate checks, verify with synthetic accounts, and rehearse the previous compatible app. Feedback #17 tracks the restore drill evidence.

## Escalation contacts (placeholders)

| Role | Name | Contact |
| --- | --- | --- |
| Owner / incident lead | Jayesh (to confirm) | To be added |
| Backup operator | To be assigned | To be added |
| Database provider support | To be confirmed | To be added |
| Privacy contact (data incidents) | To be named | To be added |

## Monitoring gaps

- No external uptime monitor or alert routing is configured in the repository. Add a monitor for `/`, `/health` and `/api/ready` once contacts are named.
- Explain and fix the production `/api/ready` 503 noted above.
