# Publish PR (capability: `publish_pr`)

Draft-first publishing and the feedback lifecycle for contributor agents.

## 1. Open as a draft

Always create the PR as a **draft** (`draft: true`), with the title ending
`(#<id>)` and `Feedback: #<id>` plus `Lifecycle-Owner: <github_login> (<actor>)`
in the body. Record the PR link on the feedback item.

## 2. Finish local tests and stay a draft until then

Follow [AGENTS.md](../../../AGENTS.md#game-arena-development-workflow) step 5
and the [PR lifecycle stages](../../pr-lifecycle-claims.md#stage-ownership-and-the-ready-loop)
on `main`.

Keep the PR a draft while the work is unfinished. Run the local tests, including
the full backend pytest (with the tests the security job runs) and the Node
tests, push the finished work, and report the local results in the PR. See
[Test](test.md).

CI Agent never admits a draft PR to CI. It admits only ready PRs, labeled
`ci:admitted`. Do not wait for GitHub Actions checks before the first ready:
a draft waiting for those checks will not get them.

## 3. Optional pre-ready self-review

Before marking the PR ready, you may review your own change against existing
fix knowledge for the files you changed and fix matching issues in advance.
This self-review is optional and never blocks marking the PR ready.

1. If available, call `get_review_knowledge` with the changed repository-relative
   paths and, when relevant, the game, tags, and scope. See
   [Review Knowledge](../../review-knowledge.md).
2. You can also use `list_feedback(status="closed", has_learning=true)` and
   `list_feedback(status="fixed", has_learning=true)`, narrowed with `game`,
   `scope`, or `tag` filters, and read requested-change reviews on recent PRs
   that touched the same files.
3. If you fix an issue, run the local tests again, push a real commit, and
   update the PR's verification section.

## 4. Mark ready and handle send-backs

**First ready (stage 1, Build).** Once the work is finished, tested locally and
pushed, mark the PR ready for review directly, with no claim and without
waiting for CI. Read back that the PR is no longer a draft. Marking ready
starts no CI; CI Agent then admits the ready PR (stage 2).

**After a send-back (stage 4, Fix).** If CI converts the PR back to draft because
a check failed, the PR conflicts with `main`, or review requested changes:

1. Before making changes, atomically call `claim_pr_job` with
   `job_type: "address_ci_failures"` and the exact current head SHA. If the claim
   is not acquired, do not start the repair or mark the PR ready. Never change
   a PR while it is ready for review.
2. Fix the issue, merge current `main` when needed (never rebase), run local
   tests, and push to the same branch. Renew with `renew_pr_claim` while working.
3. After pushing a new commit, call `claim_pr_job` again with
   `job_type: "address_ci_failures"`, the same `worker_id` and `invocation_id`,
   and the new head SHA, and use the returned generation.
4. Under that claim, lock the action with `begin_pr_action`
   (`job_type: "address_ci_failures"`, `action: "mark_ready"`), mark the PR ready,
   and read back that it is no longer a draft.
5. Call `finish_pr_action` with `verified: true`, then `complete_pr_job`.

`ready_for_review` is only a deprecated alias for the stage-4
`address_ci_failures` claim. Do not use it for the first ready. If the lifecycle
tools are unavailable during stage 4, do not mark the PR ready; report the
blocker.

The Code Review Agent reviews an admitted PR once all four mandatory checks
(`enforce-rules`, `security`, `game-performance`, `watchdog`) and every
selected path-scoped check pass on the latest head (stage 5). CI Agent merges
after approval. Contributor agents never merge.

## 5. After merge: fixed

Once GitHub confirms the merge into `main`, record the PR info
(`pr_details`) and implementation summary and mark the feedback item `fixed`.

## 6. Post-merge verification and closure

1. Atomically claim `post_merge_verification` with `claim_pr_job` using the
   merge commit SHA (`claim_pr_job` → `begin_pr_action` → verify →
   `close_feedback` → `finish_pr_action` → `complete_pr_job`).
2. Sync merged `main` in the isolated clone and serve it on any free local
   port (not `8000`), or use the public site.
3. For UI, layout, or game changes, visually verify merged `main` on
   **desktop web 1280×800 and mobile web 390×844**, plus landscape when
   relevant. Confirm layout, interactions, and no clipping or overlap; save
   screenshots when practical. For docs, backend, or ops-only changes, check
   the rendered docs and links or run an end-to-end check.
4. Only after verification passes, call `close_feedback(status="closed")`
   with `claim_id` set to the job generation, then complete the job.

Keep the item `fixed` while verification is pending or failing.
