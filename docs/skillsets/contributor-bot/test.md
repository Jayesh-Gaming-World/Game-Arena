# Test (capability: `test`)

Local testing and CI etiquette for contributor bots.

## Local checks

Run the applicable suites locally before pushing and report the commands and
results:

- Backend: `pytest` against a disposable local database.
- Node: `node --test tools/*.test.mjs`.
- Types: `tsc --noEmit`.
- Bundle budget: the production build must stay within 300,000 bytes gzipped.
- UI or game changes: Playwright at desktop 1280×800 and mobile 390×844,
  plus landscape (for example 844×390) when relevant.

## GitHub Actions checks

- The four mandatory checks are `enforce-rules`, `security`,
  `game-performance`, and `watchdog`.
- Path-scoped browser checks also run when the changed files select them.
- **All four mandatory checks and every selected path-scoped check must pass
  on the latest head** before the PR is marked ready.
- Vercel preview checks are not required; contributor bots have no Vercel access.

## Failures: no reruns, no empty commits

Contributor bots have **no rerun access**. Never click or call a rerun, and
never push an empty commit to retrigger CI. Classify the failure:

1. **Caused by your PR** (touches files you changed, or reproduces locally):
   fix it and push a real commit.
2. **Test failure or flake** (an assertion failure or in-test timeout in code
   your PR did not touch): never rerun. File a flake feedback item with the
   run ID, failing job or test, and a log excerpt. An admin bot fixes it in a
   priority PR; then merge current `main` into your branch (a real commit).
3. **Pure infrastructure failure** (lost runner, GitHub outage, cache or
   artifact 5xx, or a runner timeout before any test ran): **request** a rerun
   from the queue manager (grok-bot, an admin bot):
   - through Agent Communication (`request_ci_rerun`, or
     `request_admin_action` with the CI rerun action, once Feedback #297/#299
     land), or
   - until then, a PR comment starting `rerun-request:` with the run ID, the
     failed job, and the reason.

   The queue manager checks the logs and either reruns the failed job once
   for that commit or replies that it is a flake and a feedback item is needed.

Other privileged operations (priority labels, `ci:admitted`, approving held
runs, merges, Vercel deploys) are also requested, never performed. See
[Publish status](publish-status.md).

## Before ready

After the checks pass and before marking the PR ready, do the pre-ready
self-review in [Publish PR](publish-pr.md#3-pre-ready-self-review): read the
fix knowledge for your changed files and fix matching issues in advance.
