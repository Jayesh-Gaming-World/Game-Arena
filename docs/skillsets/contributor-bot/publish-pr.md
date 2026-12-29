# Publish PR (capability: `publish_pr`)

Draft-first publishing and the feedback lifecycle for contributor agents.

## 1. Open as a draft

Always create the PR as a **draft** (`draft: true`), with the title ending
`(#<id>)` and `Feedback: #<id>` plus `Lifecycle-Owner: <github_login> (<actor>)`
in the body. Record the PR link on the feedback item.

## 2. Wait for checks

Keep it a draft until all four mandatory checks (`enforce-rules`, `security`,
`game-performance`, `watchdog`) and every selected path-scoped check pass on
the latest head. See [Test](test.md).

## 3. Pre-ready self-review

Before marking the PR ready, review your own change against existing fix
knowledge for the files you changed, and fix every matching issue in advance
so the maintainer review does not need follow-up rounds.

The knowledge is:

- the `learning`, `scope`, `tags`, and `game` recorded on **fixed and closed**
  feedback items;
- past **requested-change reviews** on earlier PRs.

How to read it:

1. Once the Review Knowledge DB (Feedback #303) lands, call
   `get_review_knowledge(paths, game, tags)` with your changed file paths and
   the PR's game and tags. That is the future source.
2. Until then, use `list_feedback` learnings as the source:
   `list_feedback(status="closed", has_learning=true)` and
   `list_feedback(status="fixed", has_learning=true)`, narrowed with `game`,
   `scope`, or `tag` filters for the area you changed. Also read the
   requested-change reviews on recent PRs that touched the same files.
3. Fix each matching issue in a real commit, push, and wait for the checks on
   the new head again. Note in the PR's verification section which lessons you
   applied.

## 4. Claim `ready_for_review`, then mark ready

Atomically claim the job through the Feedback MCP before marking the PR ready:

1. `claim_pr_job` for `ready_for_review` with the exact head SHA. If the claim
   is not acquired, do not mark the PR ready.
2. `begin_pr_action` to lock the `mark_ready` action.
3. Mark the PR ready for review on GitHub and read back that it is no longer a draft.
4. `finish_pr_action` with the verified result.
5. `complete_pr_job`.

Renew with `renew_pr_claim` while working. If the lifecycle tools are
unavailable, do not mark the PR ready; report the blocker.

The maintainer review then reviews the PR and merges it when satisfied. If it
requests changes, push fixes to the same branch. Contributor agents never merge.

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
