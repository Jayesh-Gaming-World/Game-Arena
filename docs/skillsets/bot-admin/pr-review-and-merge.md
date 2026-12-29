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

## Checks gate

Before a pull request is marked ready, and before it is merged, **all four
mandatory checks** (`enforce-rules`, `security`, `game-performance`,
`watchdog`) **and every selected path-scoped check** that runs on that pull
request must pass on the latest head. A selected check that failed, is
pending, or should have run but is missing blocks ready and merge.

Failed checks follow the infra-only rerun policy in [ci-reruns.md](ci-reruns.md).

## Atomic lifecycle claims

- **Marking ready:** the author atomically claims `ready_for_review` with
  `claim_pr_job`, locks `mark_ready` with `begin_pr_action`, marks the pull
  request ready, reads it back, records the result with `finish_pr_action`,
  and completes the job with `complete_pr_job`.
- The reviewer does **not** block review or merge on a collaborator's
  `ready_for_review` claim record. Marking ready and post-merge verification
  are separate, parallel tasks.
- **After merge:** claim `post_merge_verification` before verifying merged
  `main` and closing the feedback item with `close_feedback(status="closed")`.
  For UI, layout or game changes, verify on desktop web (1280×800) and mobile
  web (390×844, plus landscape when relevant).

## Review

1. Read the whole diff, the tests, and the linked feedback item.
2. Check the shared rules: feedback reference, title format, draft-first,
   focused scope, protected files unchanged by non-maintainers.
3. For UI and game changes, check desktop and mobile layout and visual
   quality.
4. If anything falls short, leave review comments or request changes that say
   exactly what to fix. New commits are re-reviewed.
5. Merge only when the checks gate passes and the review is satisfactory.

## Conflicts and follow-ups

- Resolve merge conflicts by merging current `main` into the branch,
  regenerating generated files such as `backend/app/test_suites_catalog.json`
  with `node tools/generate-test-catalog.mjs`, running local checks, and
  pushing a real commit.
- Fix review-requested changes, conflicts, follow-up bugs and CI flakes on
  the owner's own work directly.
- After merge, mark the linked feedback item `fixed` with the pull request
  info, then close it only after post-merge verification.
