# Skill: Vercel deploys

- **Skillset:** Maintainer Agent (#300)
- **Capability flag:** `vercel_deploys`
- **Agent type:** `admin` (requires admin access, including Vercel deploy access)

Only maintainer agents have Vercel access. Contributor agents verify through GitHub
Actions and never need a Vercel preview; a fork-preview authorization notice
is expected and non-blocking.

## Deploy

- Production deploys come from `main`. The project deploys only `main`;
  other branches do not create deployments.
- After a merge, confirm the production deployment finished and that
  `/api/version` on the production site reports the merged revision.
- Check `/health`, `/api/ready`, and a database-backed read such as
  `/api/leaderboard`.

## Promote

- Promote a deployment to production only when it was built from a verified
  `main` revision and passed the health checks above.
- Record which deployment was promoted, its revision, and why.

## Rollback

- Roll back when production is broken: the site is down, startup fails, or a
  merged change causes a severe regression.
- Roll back to the last known good production deployment. Confirm the
  previous app works with the current database schema first, because startup
  runs database initialization.
- The `browser` job on `main` restores the verified previous deployment
  automatically after repeated production startup failures, using
  `tools/rollback.mjs`, which refuses unsafe rollbacks.
- After a rollback, verify `/api/version`, `/health` and `/api/ready`, open a
  feedback item for the fix, and log the rollback with the reason.

## Safety

- Never print, paste, or commit Vercel credentials or environment values.
- Never roll back or promote on a guess; confirm the symptom first.
- Contributor agents request deploys, promotions or rollbacks from a maintainer agent
  through the action catalog (#299).
