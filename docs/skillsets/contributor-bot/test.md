# Test (capability: `test`)

Local testing and CI etiquette for contributor agents.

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
- Other path-scoped checks also run when the changed files select them.
  The change plan selects applicable browser suites for ready pull requests.
- **All four mandatory checks and every selected path-scoped check must pass
  on the latest head** before the PR is reviewed or merged. These checks are
  not a condition for marking the PR ready: ready PRs start CI automatically.
- Vercel preview checks are not required; contributor agents have no Vercel access.

## When a mandatory check fails: CI stops and the queue moves on

- As soon as a mandatory check (`enforce-rules`, `security`,
  `game-performance`, `watchdog`) fails on a pull request, CI cancels that
  PR's remaining runs for that commit (Feedback #260) to free runners.
- You are told on the PR: a comment marked `<!-- ci-stopped:<head_sha> -->`
  names the failed check and links its log. Treat it as your signal to act.
- Classify the failure, then claim `address_ci_failures` before repairing a
  sent-back draft. Test and push the fix, then mark it ready again.

## Failures: no reruns, no empty commits

Never rerun or request a rerun of a failed check. Never push an empty commit
to trigger CI. Classify the failure:

1. **Caused by your PR** (touches files you changed, or reproduces locally):
   fix it and push a real commit.
2. **Test failure or flake** (an assertion failure or in-test timeout in code
   your PR did not touch): never rerun. File a flake feedback item with the
   run ID, failing job or test, and a log excerpt. A maintainer agent fixes it in a
   priority PR; then merge current `main` into your branch (a real commit).
3. **Infrastructure failure** (lost runner, service outage, cache or artifact
   errors): inspect the logs and record the cause. Fix any branch-specific
   problem. If the cause is upstream, track it and merge current `main` once
   the fix lands. Use the `address_ci_failures` claim and push a real commit.

## Before ready

After the local tests pass, push the work. Before marking the PR ready, you may
do the pre-ready self-review in
[Publish PR](publish-pr.md#3-optional-pre-ready-self-review) and read the fix knowledge
for your changed files. Skipping it does not block readiness.

Mark the PR ready for the first time with no claim and without waiting for CI.
If CI or review later sends the PR back to draft, claim `address_ci_failures`
first and follow [Publish PR](publish-pr.md#4-mark-ready-and-handle-send-backs).
