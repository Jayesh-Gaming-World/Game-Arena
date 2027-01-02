# ChatGPT/Codex contributor scheduler setup and failover

This guide explains how one approved Game Arena contributor can run a
**local primary scheduler** and an **hourly cloud standby scheduler** as two
workers of the **same logical lifecycle owner**, so pull request follow-up
continues when the contributor's computer is offline and returns safely when
it comes back.

It is reusable for any new project that follows the same workflow. It
supplements [AGENTS.md](../AGENTS.md), [CONTRIBUTING.md](../CONTRIBUTING.md),
the [CI guide](ci.md#unattended-cloud-pr-lifecycle), [agent hooks](agent-hooks.md)
and the [project setup playbook](PROJECT_SETUP_PLAYBOOK.md#scheduler-and-multi-agent-discovery).

**Documentation only.** Reading or copying this guide does not provision a
scheduler, create a coordination branch, store or service, change access
controls, or deploy anything. Set up schedulers and shared state only with
the contributor's and maintainer's approval.

**Do not assume ChatGPT/Codex scheduling natively supports automatic
failover, leader election or shared locks.** Treat each scheduled run as an
independent invocation. Failover exists only if the shared coordination
described below is configured and verified; otherwise use manual
single-writer operation (see [Fail-safe behavior](#8-fail-safe-manual-single-writer-operation)).

## Contents

1. [Roles and cadence](#1-roles-and-cadence)
2. [Lifecycle ownership and worker identifiers](#2-lifecycle-ownership-and-worker-identifiers)
3. [Configuration](#3-configuration)
4. [Shared coordination design](#4-shared-coordination-design)
5. [Automatic failover](#5-automatic-failover)
6. [Automatic recovery](#6-automatic-recovery)
7. [Repository workflow each run follows](#7-repository-workflow-each-run-follows)
8. [Fail-safe manual single-writer operation](#8-fail-safe-manual-single-writer-operation)
9. [Copy-ready prompt: local primary scheduler](#9-copy-ready-prompt-local-primary-scheduler)
10. [Copy-ready prompt: cloud standby scheduler](#10-copy-ready-prompt-cloud-standby-scheduler)
11. [First-run validation checklist](#11-first-run-validation-checklist)

See also [Atomic PR lifecycle job claims](#atomic-pr-lifecycle-job-claims), which every scheduler must use for `address_ci_failures` in stage 4 (Fix) and `post_merge_verification` in stage 6.

## 1. Roles and cadence

| | Local primary scheduler | Cloud standby scheduler |
| --- | --- | --- |
| Where it runs | The contributor's own computer, in an agent-owned workspace | An independent cloud environment that does not depend on the contributor's computer |
| Cadence | The lowest supported interval, ideally every minute | Every hour |
| Normal behavior | Writes the heartbeat, holds the primary role, does the lifecycle work | Checks the heartbeat and lease; skips execution while the local primary is healthy |
| When the computer sleeps, shuts down or loses network | Stops running; its heartbeat goes stale | Keeps running every hour and takes over when the heartbeat is stale and no lease is active |
| When the computer returns | Resumes the primary role after any active cloud lease finishes or expires | Finishes its current leased step, checkpoints and releases |

- Keep the contributor's regular checkout and host port `8000` untouched;
  use an isolated clone or worktree.
- The cloud standby must be verified to run while the contributor's computer
  is offline. A task name containing "cloud" does not prove this.
- With an hourly standby, takeover can take up to about one hour plus
  platform delay after the local primary stops. The heartbeat staleness
  threshold is not a failover time guarantee.

## 2. Lifecycle ownership and worker identifiers

Both schedulers represent the **same logical contributor and the same
actor**. They use the same pull request header and the same discovery label:

```text
Lifecycle-Owner: <github_login> (<actor>)
```

For example `Lifecycle-Owner: <github_login> (chatgpt)`, discovered with
`actor:chatgpt`.

Each scheduler has a **distinct worker identifier**, recorded in heartbeats,
leases, checkpoints and logs so the two workers can be told apart:

| Worker | `worker_id` |
| --- | --- |
| Local primary scheduler | `local-primary` |
| Cloud standby scheduler | `cloud-standby` |

The worker identifier is **not** an actor. Never put it in the
`Lifecycle-Owner` line and never create an `actor:local-primary` or
`actor:cloud-standby` label. Because both workers share one actor, they
must serialize through the shared lease below.

**Independent assistants keep distinct actor identities.** When one
contributor runs separate assistants or schedulers that own different work
(for example a QE assistant and a development assistant), give each a
distinct kebab-case actor slug, such as `chatgpt-qe`, `chatgpt-dev`,
`claude` or `grok-bot`, which become `actor:chatgpt-qe`,
`actor:chatgpt-dev`, `actor:claude` and `actor:grok-bot`. A
local/cloud pair is only for two replicas of one assistant; it does not let
one assistant act on another assistant's pull requests.

## 3. Configuration

### Prerequisites

1. The contributor is an approved Private Contributor (see
   [Private Contributors and pull request ownership](../CONTRIBUTING.md#private-contributors-and-pull-request-ownership)).
2. **GitHub access** for both workers: read pull requests, branches, commits
   and GitHub Actions results, and push to the contributor's own branches.
3. **Feedback MCP access** for both workers: read feedback, mark it
   `in_progress`, `fixed` and `closed`, and record `pr_details` and
   `implementation`.
4. A **shared state store** reachable from both the local computer and the
   cloud environment, with an atomic compare-and-set (or equivalent
   conditional write).
5. Reliable clocks on both workers (UTC).

Store credentials only in each environment's secret storage. Never put
tokens, passwords, private URLs, email addresses or personal paths in this
guide, in prompts, in pull requests or in the shared state.

### Shared state store options

Choose one store that both workers can reach and that supports atomic
conditional updates:

- A small private key-value or database record with conditional writes
  (for example "update only if version equals N").
- A dedicated coordination file on a branch in a **private** repository the
  contributor controls, updated with a conditional ref update that requires
  the previously observed commit SHA and refuses non-fast-forward updates.
  Keep it separate from task branches and never open a pull request from it.

A local file, chat history, the `Lifecycle-Owner` line, or a Feedback MCP
read-back is **not** a shared lock. Do not use a public repository for
heartbeat data unless the contributor explicitly accepts that presence
information becomes public.

### Recommended timing values

The scheduler lock below coordinates optional machine failover only.
The [PR queue](pr-lifecycle-claims.md#pr-workflow-queue) always controls
individual jobs with five-minute leases, two-minute renewals and a
three-minute cooldown after expiry. A scheduler lock cannot override the
PR claim or authorize work when the Feedback MCP is unavailable.

| Setting | Recommended value | Notes |
| --- | --- | --- |
| Local primary interval | Lowest supported, ideally 1 minute | Each tick refreshes the heartbeat |
| Cloud standby interval | 60 minutes | Runs even when the local computer is offline |
| Heartbeat stale after | 5 minutes (at least 3 missed local ticks) | Allows for slow runs and clock skew |
| Scheduler lock TTL | 10 minutes | Applies only to optional machine coordination |
| Lease renewal | At least every TTL/3, and immediately before each mutation | A worker that cannot renew must stop writing |
| Clock skew margin | 30–60 seconds | Treat borderline expiry as still held |

Adjust these to the platform's real minimum interval, but keep the stale
threshold comfortably larger than the local interval.

## 4. Shared coordination design

Keep one coordination record per upstream repository, contributor and
logical actor:

```json
{
  "version": 1,
  "repository": "<owner>/<repo>",
  "owner": "<github_login> (<actor>)",
  "heartbeat": { "worker_id": "local-primary", "at": "<utc-timestamp>" },
  "lease": null,
  "last_lease_generation": 0,
  "checkpoint": null
}
```

Every update to this record uses the store's atomic compare-and-set against
the version (or commit SHA) that was read. If the update is rejected, re-read
and re-evaluate; never overwrite blindly.

### 4.1 Shared heartbeat

- On every healthy tick, the local primary writes
  `heartbeat = { "worker_id": "local-primary", "at": "<utc-timestamp>" }`.
- The heartbeat says the local primary was alive at that time. It does not
  grant the right to write; only the lease does.
- The local primary refreshes its heartbeat even while the cloud standby
  holds a lease. A fresh heartbeat never revokes a valid lease.

### 4.2 Atomic execution lease

The lease is the single-writer lock. A held lease looks like:

```json
{
  "worker_id": "cloud-standby",
  "invocation_id": "<unique-per-run-id>",
  "generation": 7,
  "acquired_at": "<utc-timestamp>",
  "expires_at": "<utc-timestamp>"
}
```

- **Acquire:** only if `lease` is `null` or `expires_at` is in the past
  (plus skew margin), write a new lease with `generation = last_lease_generation + 1`
  by compare-and-set. If the compare-and-set fails, another worker won; do
  not proceed.
- **Verify:** after acquiring, read the record back and continue only if it
  names this `worker_id`, this `invocation_id` and this `generation`.
- **Renew:** extend `expires_at` by compare-and-set while still holding the
  same generation, at least every TTL/3 and immediately before each mutation.
- **Release:** after checkpointing, set `lease` to `null` by
  compare-and-set, keeping `last_lease_generation`. Release only your own
  lease.
- Generations increase monotonically and are never reused, so a stale worker
  can detect that it lost the lease.
- The lease coordinates cooperating workers. GitHub and the Feedback MCP do
  not check the generation, so a worker that lost its lease must stop writing
  immediately, and every mutation is preceded by re-reading the lease, the
  branch tip and the `Lifecycle-Owner` line.

### 4.3 Durable checkpoint

After each completed step, the lease holder writes a checkpoint:

```json
{
  "feedback_id": 0,
  "pr_number": 0,
  "branch": "<branch>",
  "head_sha": "<sha>",
  "merge_sha": null,
  "feedback_status": "in_progress",
  "last_completed_step": "<step>",
  "next_action": "<action>",
  "updated_by": "local-primary",
  "updated_at": "<utc-timestamp>"
}
```

Before acting, a worker compares the checkpoint with the live pull request,
branch tip and feedback status. If a comment, commit, ready-for-review mark
or feedback transition is already recorded or already visible on GitHub or
in the Feedback MCP, it does not repeat it. If a previous write may still be
in flight or its result is unclear, the worker stops writing and reports the
blocker instead of replaying it. This prevents duplicate PR updates,
comments, commits and feedback changes across failover.

### 4.4 Ownership verification

Before **every** mutation (pushing commits, commenting, marking ready for
review, changing feedback status), the lease holder re-reads the
`Lifecycle-Owner: <github_login> (<actor>)` line in the pull request body
and confirms it still matches its own `<github_login> (<actor>)`. If
ownership changed, for example to `Lifecycle-Owner: <github_login> (human)`
or to another assistant, it stops immediately, makes no further writes,
checkpoints the blocker and releases its lease.

## 5. Automatic failover

At the start of each hourly run, the cloud standby reads the coordination
record:

1. If the record cannot be read, or compare-and-set cannot be verified,
   do not take over; follow [fail-safe behavior](#8-fail-safe-manual-single-writer-operation).
2. If the local heartbeat is **fresh** (newer than the stale threshold), the
   local primary is healthy: skip execution and exit without mutating
   anything.
3. If a lease is **active** (not expired), another run is working: skip
   execution.
4. If the heartbeat is **stale** and there is **no active lease**, the local
   primary is unavailable: acquire the lease by compare-and-set, verify it,
   load the checkpoint, reconcile it with GitHub and the Feedback MCP, and
   continue the lifecycle from the last verified step.
5. Before each mutation, renew or confirm the lease and verify
   `Lifecycle-Owner`. When done, checkpoint and release the lease.

## 6. Automatic recovery

When the local computer returns, the local primary:

1. Writes a fresh heartbeat. This marks it healthy again but does not take
   anything away from the cloud standby.
2. Reads the lease. If the cloud standby holds an **active lease**, the local
   primary does not interrupt it: it keeps refreshing the heartbeat and waits
   until the cloud run checkpoints and releases the lease, or until that
   lease expires.
3. Once there is no active lease, acquires the lease itself, loads the
   checkpoint, reconciles with GitHub and the Feedback MCP, and resumes the
   primary role from the last verified step.
4. Meanwhile, the next hourly cloud run sees a fresh heartbeat and skips, so
   the local primary is the only writer again.

If the cloud lease expired without a checkpoint because the cloud run died,
the local primary first reconciles any possibly unfinished write before
continuing.

## 7. Repository workflow each run follows

Whichever worker holds the lease follows the standard Game Arena lifecycle
from the last verified step:

1. **Feedback first.** Find or create the feedback item and mark it
   `in_progress`. Record the reporter with the account provider in
   parentheses, such as `<name> (GitHub)`.
2. **Branch and draft PR.** Create a separate branch off current upstream
   `main` and open one pull request per feedback item as a **draft**
   (`draft: true`) with exactly one `` Feedback: `#<id>` `` line and the
   `Lifecycle-Owner: <github_login> (<actor>)` line.
3. **Discover owned work.**
   - Open pull requests:
     `is:pr is:open author:<login> label:actor:<actor>`
   - Merged pull requests still needing verification:
     `is:pr is:merged author:<login> label:actor:<actor>`
   Confirm the `Lifecycle-Owner` line on each result before acting.
4. **Ready.** When the work is finished, tested locally and pushed, mark the
   pull request ready for review under `draft_build` without waiting for CI. CI admits ready pull requests first, and Code review claims
   `pr_review` with `claim_pr_job` (`job_type: "pr_review"`) only after the four
   mandatory GitHub Actions checks (`enforce-rules`, `security`,
   `game-performance` and `watchdog`) and every selected path-scoped check
   pass on the latest head.
5. **Change Requested.** For an open Ready or Draft PR in `change_requested`,
   acquire
   `address_ci_failures` with `claim_pr_job` (`job_type: "address_ci_failures"`)
   and [verify Draft](pr-lifecycle-claims.md#change-requested) before editing. Push changes and mark it
   ready again under that `address_ci_failures` claim.
6. **Merged.** After GitHub confirms the merge, record the PR URL, merge SHA
   and implementation, and mark the feedback `fixed`.
7. **Verify merged `main`.** Acquire `post_merge_verification` with
   `claim_pr_job` (`job_type: "post_merge_verification"`), then sync merged
   `main` and verify it. For UI,
   layout or game changes, check **desktop web (e.g. 1280×800)** and
   **mobile web (e.g. 390×844, plus landscape when relevant)**. For
   documentation, backend or operations changes, check the rendered text and
   links or run an end-to-end check.
8. **Close.** Only after verification passes, under the
   `post_merge_verification` claim, mark the feedback `closed` with
   `close_feedback`, read it back and call `complete_pr_job`.

Checkpoint after each step so the other worker can resume without repeating
it.

## Atomic PR lifecycle job claims

Claims exist to enable a multi-agent workflow, so a contributor or maintainer can put more than one agent on a job. A claim makes sure only one of those agents acts on a given stage at a time.

`ready_for_review` is a deprecated alias for the stage 4 `address_ci_failures` claim; the server still accepts it.

For all PR workflow jobs, every
scheduler, whether the local primary, the hourly cloud standby, or a
scheduler run by Claude, ChatGPT, Gemini, Maintainer Agent or a human contributor,
MUST use the atomic PostgreSQL PR lifecycle jobs
(`pr_lifecycle_jobs`) claims in the Feedback MCP instead of relying only on
the scheduler heartbeat and shared lease described above. Each active job
has a five-minute lease. Renew it every two minutes. Wait three minutes
after expiry before reclaiming and reconcile external writes first. Full lease, fencing, generation and reconciliation
semantics are in
[PR lifecycle coordination through MCP](pr-lifecycle-claims.md).

- **Ready for review.** Claim `draft_build` with `claim_pr_job` on the current
  draft head. Reserve and verify `mark_ready` after local testing and pushing.
  Complete the claim to queue `review_requested` without waiting for CI.
- **Change Requested.** Claim `address_ci_failures` for an open Ready or Draft
  PR. If Ready, reserve and verify `convert_to_draft` under that claim.
  Do not edit until the same open head is Draft. If already Draft,
  reconcile any pending conversion without repeating it.
  If CI already moved the PR to Draft, use this path instead.
  In stage 4 (Fix), after the pull request is converted back to draft for a
  failed check, a merge conflict or a review send-back, and before fixing it,
  the scheduler MUST atomically claim the `address_ci_failures` job with
  `claim_pr_job` (`job_type: "address_ci_failures"`). This stops local and cloud
  workers from both fixing the same pull request. If the `address_ci_failures`
  claim is not acquired, do not make changes and do not mark it ready.
  Renew with `renew_pr_claim`, make and push the changes, and if the head
  changed, call `claim_pr_job` again with `job_type: "address_ci_failures"`, the
  same `worker_id` and `invocation_id`, and the new head SHA. With
  `job_type: "address_ci_failures"`, lock `mark_ready` with `begin_pr_action`
  (`action: "mark_ready"`), mark it ready, read back the non-draft state,
  finish with `finish_pr_action` (`verified: true`) and complete with
  `complete_pr_job`. A pull request is merged only after all four mandatory
  GitHub Actions checks (`enforce-rules`, `security`, `game-performance` and
  `watchdog`) and every selected path-scoped check pass on its current head.
  In shadow mode Code review claims `pr_review` with `claim_pr_job`
  (`job_type: "pr_review"`) and CI claims `pr_merge` after approval. Use
  distributed claims for these two stages under enforced policy.
- **Post-merge verification and closure.** After the merge into upstream
  `main` is confirmed, and before post-merge verification of merged `main`
  on desktop web and mobile web and before closing the linked feedback item
  with `close_feedback` (`status: "closed"`), the scheduler MUST atomically
  claim the `post_merge_verification` job with `claim_pr_job`
  (`job_type: "post_merge_verification"`). If the claim
  is not acquired, do not verify or close on behalf of another holder. Lock
  `mark_fixed`, `sync_fork` and `close_feedback` with `begin_pr_action` as
  applicable, finish each verified action with `finish_pr_action`, use
  `retry_pr_action` only after definite read-back that an action was not
  applied, and complete the job with `complete_pr_job`.
- **Unavailable coordination means no write.** If the claim tools are
  unavailable at any stage, do not
  mark the pull request ready and do not close the
  feedback item; report the blocker.
- **PR bodies do not need a claim ID.** Keep `` Feedback: `#<id>` `` and
  `Lifecycle-Owner: <github_login> (<actor>)` unchanged.

## 8. Fail-safe manual single-writer operation

If shared coordination cannot be reliably established or reached, for
example the store is unavailable, compare-and-set is unsupported or fails
its test, clocks disagree badly, the record is corrupt, or a previous write
cannot be reconciled, **both schedulers fail safe**:

- Do not run both schedulers as writers without coordination.
- Fall back to **manual single-writer operation**: pause one scheduler, wait
  for any in-flight run of it to finish, and let only the other scheduler
  (or a person) write under a valid MCP claim. If claim verification is
  unavailable, remain read-only. Record which one is the single writer.
- The paused worker may still do read-only discovery and report the blocker.
- Resume the paired setup only after coordination is restored and the
  [first-run validation checklist](#11-first-run-validation-checklist) passes
  again.

## 9. Copy-ready prompt: local primary scheduler

Replace every `<PLACEHOLDER>`. Do not paste secrets.

```text
You are the LOCAL PRIMARY scheduler for Game Arena pull request lifecycle work.
Repository: <owner>/<repo> (base branch: main)
Logical owner: Lifecycle-Owner: <github_login> (<actor>)
Discovery label: actor:<actor>
Worker ID: <worker_id, default local-primary>
Shared coordination record: <shared_state_location>
Heartbeat stale after: <heartbeat_stale_minutes, default 5> minutes
Scheduler lock TTL: <lease_ttl_minutes, default 10> minutes
PR claim TTL: 5 minutes, renewed every 2 minutes while working

Schedule: run on the contributor's computer at the lowest supported interval,
ideally every minute. Use an isolated workspace; never touch the regular
checkout or port 8000.

Each run:
1. Read <shared_state_location>. If it cannot be read or atomic
   compare-and-set is not available, do read-only discovery only, report the
   blocker, and follow manual single-writer operation. Do not assume the
   scheduling platform provides failover or locks.
2. Refresh the heartbeat with worker_id <worker_id> and the current UTC time,
   using compare-and-set.
3. If the lease is active and held by another worker (for example
   cloud-standby), do not interrupt it. Wait for it to be released or to
   expire, then continue on a later tick.
4. Otherwise acquire the lease by compare-and-set with a new generation and a
   unique invocation ID, then read it back and confirm you hold it.
5. Load the durable checkpoint and reconcile it with GitHub and the Feedback
   MCP. Continue from the last verified step without repeating comments,
   commits, ready-for-review marks or feedback transitions.
6. Find due work with list_pr_workflow by assigned stage and reconcile
   each due PR with sync_pr_workflow. Cross-check owned work with:
   is:pr is:open author:<github_login> label:actor:<actor>
   is:pr is:merged author:<github_login> label:actor:<actor>
7. Before claiming or renewing draft_build, register_agent for this actor
   and environment (local-primary uses local, cloud-standby uses cloud).
   Verify repo_access, workspace_write and docker_access and confirm the
   effective build role via get_agent_management_policy. Refresh presence
   with agent_heartbeat every minute while active.
   Follow the repository workflow: feedback in_progress, separate branch,
   draft PR with "Feedback: `#<id>`" and "Lifecycle-Owner: <github_login> (<actor>)",
   claim draft_build using claim_pr_job and renew every two minutes. After
   local testing and pushing, reserve mark_ready with begin_pr_action,
   mark ready without waiting for CI, verify, finish_pr_action and
   complete_pr_job to queue review_requested. For change_requested on a
   Ready PR, claim address_ci_failures then reserve convert_to_draft, convert
   once, verify the same open head is Draft and finish the action before
   editing. Skip merged and closed PRs. If the pull request is converted
   back to draft for a failure, conflict or review send-back, atomically claim
   the address_ci_failures lifecycle job with claim_pr_job (job_type
   "address_ci_failures") before fixing it. Reconcile any existing Draft.
   Check main conflicts, CI failures and review requests in one round.
   Run local tests, push changes if any, and if the head
   changed move the same address_ci_failures claim to the new head with
   claim_pr_job; then call begin_pr_action (job_type "address_ci_failures",
   action "mark_ready"), mark it ready, finish_pr_action and complete_pr_job.
   Confirm the ready result before finishing. Publish review_requested
   even for the same head.
   In shadow mode Code review claims pr_review with claim_pr_job (job_type
   "pr_review") and CI claims pr_merge. Use the distributed equivalents in
   enforced mode. CI merges only after independent approval and after
   enforce-rules, security, game-performance, watchdog and every selected
   path-scoped check pass. Never wait for a ci-green note,
   follow the [CI rerun policy](../AGENTS.md#ci-rerun-policy-every-selected-check-must-pass)
   and never push empty commits. The get_review_knowledge self-check is
   optional. After merge, mark feedback fixed,
   atomically claim the post_merge_verification lifecycle job with
   claim_pr_job (job_type "post_merge_verification"), verify merged main (desktop 1280x800 and mobile 390x844 for
   UI changes; rendered docs and links for docs), then mark it closed.
   If a claim is not acquired, do not perform that step. Recheck pending
   prerequisites after three minutes or sooner on events. Observe the
   three-minute cooldown after claim expiry even when an event arrives.
8. Before every mutation, confirm you still hold the lease and re-read the
   Lifecycle-Owner line. If it no longer matches <github_login> (<actor>),
   for example "<github_login> (human)", stop immediately.
9. Renew the lease while working. Checkpoint after each completed step and
   release only your own lease when finished.
Never merge pull requests yourself unless the repository rules allow it,
never deploy, and never write secrets to prompts, logs or pull requests.
```

## 10. Copy-ready prompt: cloud standby scheduler

Replace every `<PLACEHOLDER>`. Do not paste secrets.

```text
You are the CLOUD STANDBY scheduler for Game Arena pull request lifecycle work.
Repository: <owner>/<repo> (base branch: main)
Logical owner: Lifecycle-Owner: <github_login> (<actor>)
Discovery label: actor:<actor>
Worker ID: <worker_id, default cloud-standby>
Primary worker ID: <primary_worker_id, default local-primary>
Shared coordination record: <shared_state_location>
Heartbeat stale after: <heartbeat_stale_minutes, default 5> minutes
Scheduler lock TTL: <lease_ttl_minutes, default 10> minutes
PR claim TTL: 5 minutes, renewed every 2 minutes while working

Schedule: run independently in the cloud every hour, including when the
contributor's computer is offline. Use an isolated workspace.

Each run:
1. Read <shared_state_location>. If it cannot be read or atomic
   compare-and-set is not available, do read-only discovery only, report the
   blocker, and follow manual single-writer operation. Do not assume the
   scheduling platform provides failover or locks.
2. If the heartbeat from <primary_worker_id> is fresh (newer than
   <heartbeat_stale_minutes> minutes), the local primary is healthy: skip
   execution and exit without mutating anything.
3. If a lease is active, skip execution.
4. If the heartbeat is stale and no lease is active, acquire the lease by
   compare-and-set with a new generation and a unique invocation ID, read it
   back and confirm you hold it. You have taken over for the same logical
   owner <github_login> (<actor>); do not change the Lifecycle-Owner line.
5. Load the durable checkpoint and reconcile it with GitHub and the Feedback
   MCP. Continue from the last verified step without repeating comments,
   commits, ready-for-review marks or feedback transitions. If a previous
   write may still be in flight or its result is unclear, stop and report.
6. Find due work with list_pr_workflow by assigned stage and reconcile
   each due PR with sync_pr_workflow. Cross-check owned work with:
   is:pr is:open author:<github_login> label:actor:<actor>
   is:pr is:merged author:<github_login> label:actor:<actor>
7. Before claiming or renewing draft_build, register_agent for this actor
   and environment (local-primary uses local, cloud-standby uses cloud).
   Verify repo_access, workspace_write and docker_access and confirm the
   effective build role via get_agent_management_policy. Refresh presence
   with agent_heartbeat every minute while active.
   Follow the repository workflow: feedback in_progress, separate branch,
   draft PR with "Feedback: `#<id>`" and "Lifecycle-Owner: <github_login> (<actor>)",
   claim draft_build using claim_pr_job and renew every two minutes. After
   local testing and pushing, reserve mark_ready with begin_pr_action,
   mark ready without waiting for CI, verify, finish_pr_action and
   complete_pr_job to queue review_requested. For change_requested on a
   Ready PR, claim address_ci_failures then reserve convert_to_draft, convert
   once, verify the same open head is Draft and finish the action before
   editing. Skip merged and closed PRs. If the pull request is converted
   back to draft for a failure, conflict or review send-back, atomically claim
   the address_ci_failures lifecycle job with claim_pr_job (job_type
   "address_ci_failures") before fixing it. Reconcile any existing Draft.
   Check main conflicts, CI failures and review requests in one round.
   Run local tests, push changes if any, and if the head
   changed move the same address_ci_failures claim to the new head with
   claim_pr_job; then call begin_pr_action (job_type "address_ci_failures",
   action "mark_ready"), mark it ready, finish_pr_action and complete_pr_job.
   Confirm the ready result before finishing. Publish review_requested
   even for the same head.
   In shadow mode Code review claims pr_review with claim_pr_job (job_type
   "pr_review") and CI claims pr_merge. Use the distributed equivalents in
   enforced mode. CI merges only after independent approval and after
   enforce-rules, security, game-performance, watchdog and every selected
   path-scoped check pass. Never wait for a ci-green note,
   follow the [CI rerun policy](../AGENTS.md#ci-rerun-policy-every-selected-check-must-pass)
   and never push empty commits. The get_review_knowledge self-check is
   optional. After merge, mark feedback fixed,
   atomically claim the post_merge_verification lifecycle job with
   claim_pr_job (job_type "post_merge_verification"), verify merged main (desktop 1280x800 and mobile 390x844 for
   UI changes; rendered docs and links for docs), then mark it closed.
   If a claim is not acquired, do not perform that step. Recheck pending
   prerequisites after three minutes or sooner on events. Observe the
   three-minute cooldown after claim expiry even when an event arrives.
8. Before every mutation, confirm you still hold the lease and re-read the
   Lifecycle-Owner line. If it no longer matches <github_login> (<actor>),
   for example "<github_login> (human)", stop immediately.
9. If the local primary returns while you hold the lease, finish only your
   current bounded step, checkpoint and release. Do not start new work in
   this run after the local heartbeat becomes fresh.
10. Renew the lease while working. Checkpoint after each completed step and
    release only your own lease when finished.
Never merge pull requests yourself unless the repository rules allow it,
never deploy, and never write secrets to prompts, logs or pull requests.
```

## 11. First-run validation checklist

Run these checks with a disposable coordination record or a test feedback
item before leaving both schedulers unattended. Record the result of each.

- [ ] **Access.** Both workers can read GitHub pull requests, branches and
      Actions results, and can read the Feedback MCP. The cloud standby can
      do so while the contributor's computer is offline.
- [ ] **Atomic updates.** On the disposable record, a compare-and-set with a
      stale version or SHA is rejected. If it is not rejected, do not enable
      both writers.
- [ ] **Healthy primary, cloud skips.** With the local primary running,
      confirm the heartbeat updates with `worker_id: local-primary` about
      every minute, and confirm an hourly cloud run sees the fresh heartbeat
      and exits without mutating any pull request or feedback item.
- [ ] **Simulated primary offline, cloud failover.** Stop the local
      scheduler, wait until the heartbeat is older than the stale threshold,
      and let the next cloud run start. Confirm it acquires exactly one
      lease with `worker_id: cloud-standby`, resumes from the checkpoint,
      and does not create a duplicate branch, pull request, comment, commit
      or feedback transition.
- [ ] **Local recovery while the cloud lease is active.** Restart the local
      scheduler while the cloud standby holds a lease. Confirm the local
      primary refreshes its heartbeat but makes no writes until the cloud
      lease is released or expires, then acquires the lease and resumes.
- [ ] **Overlapping runs.** Start two runs at the same time and confirm only
      one obtains the lease.
- [ ] **Ownership takeover abort.** On a test pull request, change the
      `Lifecycle-Owner` line to `<github_login> (human)` while a worker
      holds the lease. Confirm the worker stops before its next mutation.
- [ ] **Lease expiry.** Let a lease expire while its holder is paused, then
      resume that holder. Confirm it detects the lost or newer generation
      and stops writing.
- [ ] **Fail-safe manual fallback.** Make the coordination record
      unreachable for both workers. Confirm both do read-only discovery,
      report the blocker, and that only one writer is enabled manually.
- [ ] **Lifecycle compliance.** For a real assigned feedback item, confirm
      the draft-first flow, the first ready under `draft_build` without
      waiting for CI, the `address_ci_failures` claim before stage 4 (Fix), the four
      mandatory checks before merge, `fixed` after merge, desktop and mobile verification (or
      rendered docs check) on merged `main`, and `closed` afterwards.

A passing documentation test or a started scheduled task is not proof of
live failover. Keep a single writer until every applicable check above has
actually been observed.
