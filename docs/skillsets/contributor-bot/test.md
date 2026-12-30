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
  Browser checks do not run on pull requests; they run separately, nightly and
  on manual dispatch.
- **All four mandatory checks and every selected path-scoped check must pass
  on the latest head** before the PR is reviewed or merged. These checks are
  not a condition for marking the PR ready: CI never admits draft PRs.
- Vercel preview checks are not required; contributor agents have no Vercel access.

## When a mandatory check fails: CI stops and the queue moves on

- As soon as a mandatory check (`enforce-rules`, `security`,
  `game-performance`, `watchdog`) fails on a pull request, CI cancels that
  PR's remaining runs for that commit (Feedback #260) to free runners.
- The queue manager (grok-bot) runs at most 2 PRs' CI at a time and never
  holds a slot for an author. A PR whose latest head has a failing check is
  skipped until it pushes a new commit.
- You are told on the PR: a comment marked `<!-- ci-stopped:<head_sha> -->`
  names the failed check and links its log. Treat it as your signal to act.
- Classify the failure with the steps below, push a real fix commit (never
  an empty commit), and the queue starts CI on the new head when a slot frees.

## Failures: no reruns, no empty commits

Contributor agents have **no rerun access**. Never click or call a rerun, and
never push an empty commit to retrigger CI. Classify the failure:

1. **Caused by your PR** (touches files you changed, or reproduces locally):
   fix it and push a real commit.
2. **Test failure or flake** (an assertion failure or in-test timeout in code
   your PR did not touch): never rerun. File a flake feedback item with the
   run ID, failing job or test, and a log excerpt. A maintainer agent fixes it in a
   priority PR; then merge current `main` into your branch (a real commit).
3. **Pure infrastructure failure** (lost runner, GitHub outage, cache or
   artifact 5xx, or a runner timeout before any test ran): **request** a rerun
   from the queue manager (grok-bot, a maintainer agent):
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

After the local tests pass, push the work. Before marking the PR ready, you may
do the pre-ready self-review in
[Publish PR](publish-pr.md#3-optional-pre-ready-self-review) and read the fix knowledge
for your changed files. Skipping it does not block readiness.

Mark the PR ready for the first time with no claim and without waiting for CI.
If CI or review later sends the PR back to draft, claim `address_ci_failures`
first and follow [Publish PR](publish-pr.md#4-mark-ready-and-handle-send-backs).
