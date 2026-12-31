# Skill: PR review and merge

- **Skillset:** Maintainer Agent (#300)
- **Capability flag:** `pr_review_merge`
- **Agent type:** `admin` (requires admin access)

Review every incoming pull request, ask for fixes when not satisfied, and
merge only when the change is good and every required check passed.

## Before review

- Every pull request is opened as a **draft**. Do not review a draft as if it
  were ready; wait until it is marked ready for review.
- The title must end with the linked feedback ID as `(#<id>)`, matching the
  single `Feedback: #<id>` line in the body, and the body carries
  `Lifecycle-Owner: <github_login> (<actor>)`.
- One feedback item per pull request. Send back pull requests that bundle
  unrelated items or contain empty commits.

## Marking ready and the checks gate

The author finishes the work, runs the full backend pytest (including the tests
the security job runs) and the Node tests locally, pushes, and reports the
results in the pull request. The author then marks the pull request ready for
the first time under `draft_build` without waiting for CI. Draft
pull requests run no CI.

Before a pull request is reviewed, and before it is merged, **all four
mandatory checks** (`enforce-rules`, `security`, `game-performance`,
`watchdog`) **and every selected path-scoped check** that runs on that pull
request must pass on the latest head on a ready pull request. A selected check that
failed, is pending, or should have run but is missing blocks review and merge.

Failed checks follow the no-reruns policy in [ci-reruns.md](ci-reruns.md).

## Atomic lifecycle claims

- **Draft.** Use `claim_pr_job` with `draft_build` on the live draft head.
  Renew every active lease every two minutes. Reserve and verify
  `mark_ready` and complete the claim before passing to review.
- **After a send-back:** if CI converts the pull request back to draft because
  a check failed, it conflicts with `main`, or review requested changes, the
  author first claims `address_ci_failures` with `claim_pr_job` on the current
  head. No agent changes a pull request while it is ready for review.
- The author fixes the pull request, pushes, and moves the claim to the new
  head by calling `claim_pr_job` again with the same worker and invocation.
  Under that claim, the author locks `mark_ready` with `begin_pr_action`, marks
  the pull request ready, reads it back, records the result with
  `finish_pr_action`, and completes the job with `complete_pr_job`.
  `ready_for_review` is a deprecated alias for `address_ci_failures`.
- In shadow mode an independent Code Review Agent claims `pr_review`
  once every selected check passes on the ready head. On approval CI
  claims `pr_merge` for that head. In enforced mode use
  `claim_distributed_review` and `reserve_distributed_merge` instead.
- **After merge:** claim `post_merge_verification` before verifying merged
  `main` and closing the feedback item with `close_feedback(status="closed")`.
  For UI, layout or game changes, verify on desktop web (1280×800) and mobile
  web (390×844, plus landscape when relevant).

See [PR lifecycle coordination](../../pr-lifecycle-claims.md).

## Review

1. Read the whole diff, the tests, and the linked feedback item.
2. Check the shared rules: feedback reference, title format, draft-first,
   focused scope, protected files unchanged by non-maintainers.
3. For UI and game changes, check desktop and mobile layout and visual
   quality.
4. If anything falls short, leave review comments or request changes that say
   exactly what to fix. New commits are re-reviewed.
5. Only CI Agent merges, after the Code Review Agent approves and the checks gate passes. A pull request that changes a rule file also needs a maintainer's GitHub approval on its current head.

## Conflicts and follow-ups

- Resolve merge conflicts under an `address_ci_failures` claim on the draft
  pull request by making a normal merge of current `main` into the branch
  (never rebase), preserving the intent of both sides, running local checks,
  and pushing a real commit.
- Never commit a change to `backend/app/test_suites_catalog.json`. The
  post-merge job on `main` regenerates and commits that file. If it conflicts
  or differs from `main`, take `main`'s version:
  `git checkout origin/main -- backend/app/test_suites_catalog.json`.
- Fix review-requested changes, conflicts, follow-up bugs and CI flakes on
  the owner's own work directly.
- After merge, mark the linked feedback item `fixed` with the pull request
  info, then close it only after post-merge verification.
