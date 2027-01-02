# PR lifecycle coordination through MCP

The existing Game Arena Feedback MCP service can coordinate independent
local and cloud workers through PostgreSQL, without requiring either worker
to know whether the other machine is online.

Claims exist to enable a multi-agent workflow, so a contributor or maintainer can put more than one agent on a job. A claim makes sure only one of those agents acts on a given stage at a time.

## PR workflow queue

Use `sync_pr_workflow` with `pr_number` and `actor` to check the live PR.
Discover due work with `list_pr_workflow` using your `actor`, a `stage` and
an optional `limit`. The stage is `draft`, `change`, `review`, `merge` or
`validation`. Use the [worker instructions](agent-hooks.md#workflow-queue-reconciliation)
to recover missed events. A list result never authorizes a write. Claim the
current revision atomically and continue only on a successful acquisition.

| Available | Claimed | Claim or reservation | Successful handoff |
| --- | --- | --- | --- |
| `draft_requested` | `draft_in_progress` | `draft_build` | `review_requested` |
| `change_requested` | `change_in_progress` | `address_ci_failures` | `review_requested` |
| `review_requested` | `review_in_progress` | `pr_review` or `claim_distributed_review` | `merge_requested` |
| `merge_requested` | `merge_in_progress` | `pr_merge` or `reserve_distributed_merge` | `validation_requested` |
| `validation_requested` | `validation_in_progress` | `post_merge_verification` | `closed` |

The six responsibilities below map to five claims. CI checks and send-backs
determine which job is due. They do not require a worker to hold the review
lease while waiting for a result.

- **Draft and change.** Claim a newly opened draft on its current head.
  For [Change Requested](#change-requested), claim `address_ci_failures` on Ready or Draft.
  `ready_for_review` is a deprecated alias for this repair job.
  For either job, test locally, push and verify the new head, advance the
  claim to that revision and reserve `mark_ready` before changing GitHub.
  Verify ready status and complete the claim to publish `review_requested`.
  Expiry alone never marks a draft ready.
- **Review.** Verify that the PR is ready, mergeable and green on its exact
  head. Use the [live review policy](../AGENTS.md#live-review-policy-and-worker-eligibility)
  to choose one authoritative review claim. Every PR requires independent
  review, including maintainer PRs. An author, its App or a participant in
  the implementation cannot approve its own work. A change request, failed
  check or conflict publishes
  `change_requested`. A new commit on a ready PR invalidates the old
  verdict and requires `review_requested` on the new head.
- **Merge.** Only maintainers may merge, including their own PR. Recheck the live head, independent verdict, mergeability,
  required approvals, every selected check and green upstream `main`.
  In shadow mode, claim `pr_merge`, reserve `merge` with `begin_pr_action`,
  merge conditionally on the approved head, verify the merged revision,
  then finish the action and complete the job. In enforced mode use the
  [distributed reservation](#distributed-review-rounds-and-ci-merge-reservations).
  The former `reserve_maintainer_merge` self-release path is disabled in both modes.
- **Validation.** After GitHub confirms the merge, keep feedback `fixed`
  while the worker verifies the merged revision. For a temporary delay
  complete with `outcome: "retry"` to return to `validation_requested`. On a confirmed defect, complete with
  `outcome: "validation_failed"` and report `follow_up_required`. The
  original PR stays merged. Link follow-up work to the failure. Only a passing
  verification and confirmed feedback closure can complete as `closed`.
  A PR closed without merge is `cancelled` and cannot mark feedback fixed.

### Change Requested

On an event or due retry, the Build Agent reads `list_pr_workflow` with
`stage: "change"` and refreshes the PR with `sync_pr_workflow`. For an open
Ready or Draft PR in `change_requested`, claim `address_ci_failures` on the
verified head. Skip merged or closed PRs. Follow the [ownership and access
rules](#build-ownership-and-history) before taking over.

1. On Ready, reserve `convert_to_draft` with `begin_pr_action` under the
   current claim and generation. Convert on GitHub, verify the PR is open
   and Draft on the same head and call `finish_pr_action`. If already Draft,
   reconcile any pending conversion without repeating it. Only edit code
   after verifying Draft. Stop on lost ownership, changed head or uncertain
   results and reconcile first.
2. Inspect all failed checks, review feedback and conflicts with current
   `main` together. Merge `main` to resolve conflicts, never rebase. Address
   the whole round, run local tests, push real changes and advance the
   claim to the verified new head and generation. Never push an empty commit.
3. Reserve `mark_ready`, mark the PR ready, verify the same head is open
   and Ready, then `finish_pr_action` and `complete_pr_job`. This publishes
   `review_requested` even when a repair needed no commit. Let events and
   due retries drive the next stage.

### PR Dashboard

In **Developer → PR Dashboard**, select a state count to filter the list.
Counts cover the entire queue. The dashboard opens on Draft in progress
and refreshes every five seconds while visible. Each row shows status,
next action and whether an agent is working, awaited or finished. Expand a
row for the full log with timestamps, roles, durations and dropped attempts.
Repeated visits to a stage and retries after a dropped or released claim
start new rounds. Checkpoints and renewals stay in the same round.
The list shows 50 items per page. The history shows 100 events per page. The dashboard shows Open, Requested and In Progress for each of
Draft, Review, Change, Merge and Validation, then Closed. **Change Requested**
means `change_requested`. Follow Up Required and Cancelled appear when
applicable. Reading the dashboard does not claim work.

On first discovery, the one-time import checks open PRs #422, #423, #424,
#426, #427, #429, #431 and #437 against their exact saved head, verified
GitHub author, owner, actor and linked feedback. Matching snapshots enter
`change_requested` without overwriting existing workflow history or active
claims. Only actual GitHub opening, Draft and Ready events are recorded
alongside the import event. The SHA identifies the checked snapshot.
Historical commits, workers, leases and work durations are never inferred.
Unassigned or fixed feedback stays unchanged and blocks repair with
`feedback_unassigned` or `feedback_fixed` until eligible. Other PRs use
ordinary discovery.

### Timing and recovery

All five stages use five-minute leases. Renew every two minutes while
working and immediately before an external write. Stop on a lost claim.
Each new holder must use the returned generation. A renewal extends the
lease from server time while preserving the original attempt start time.

When prerequisites are pending, record `last_checked_at` and defer the
next check with `next_check_at` for three minutes. Relevant events may
wake the job sooner. Use due work as the fallback for missed events.
Success and voluntary release allow an immediate handoff. After an expired
lease, enforce the full three-minute cooldown from expiry even if an event
arrives. For example, a renewal at 10:02 expires at 10:07 and a new worker
can claim at 10:10. Reconcile interrupted actions before writing again.

### Draft claim requirements

Every `draft_build` work claim and renewal, including a takeover, requires active
MCP registration and an effective **Build & Test** role (`build`) for the
authenticated worker and actor. Use `environment: "local"` for `local-primary`
and `environment: "cloud"` for `cloud-standby`. Each environment reports its
own [preflight](agent-collaboration.md#activation-and-capability-qualification)
through `register_agent`. Repository access, isolated workspace write access
and Docker daemon access must all pass.

If GitHub already shows Ready on the same head after an interrupted
`mark_ready`, a recovery claim may acknowledge that transition after
Docker loss. Beginning or retrying a write still requires Build & Test.

Check `agent.effective_roles` with `get_agent_management_policy`. Refresh
presence with `agent_heartbeat` roughly every minute while active. Renew
the PR lease separately every two minutes. If registration expires or a
renewal fails, stop work and reconcile before resuming. Fix uses the separate
`address_ci_failures` claim. A Fix assignment cannot qualify a draft worker.

### Build ownership and history

Contributors may work only on their own drafts and fixes. An eligible
maintainer may claim a due, never-claimed `change_requested` job across
owners without a release. The GitHub PR may be Draft or Ready. A fixer
name or an agent heartbeat alone does not establish a lease. Fresh
`draft_requested` work stays with its owner. Draft takeovers follow the same
[requirements](#draft-claim-requirements) as initial claims.

Check the workflow state, active claims, holds and pending actions first.
For previously claimed work, confirm release or expiry with the full
three-minute cooldown. An interrupted action requires reconciliation.
For a due repair, call `claim_pr_job` with `address_ci_failures` once on
the verified head. Only the winner may proceed. On denial or a changed
revision, move on without changing the fixer, PR or branch. Confirm Draft
before editing. Existing explicit repair delegations still apply to opted-in PRs. Confirm actual write access to the existing head branch,
including fork permissions. A claim cannot grant that access. Verify the
live PR, owner, feedback and head before taking over. Keep the same PR,
original GitHub author, `Lifecycle-Owner` header and feedback ID. A Build
handoff updates the feedback `fixer` and `fixer_actor` and records the
successor as executor. Review, merge and validation workers preserve those
fields. Stop if the observed owner or revision changes unexpectedly.

Use `list_dev_lifecycle_log` with `pr_number` and `actor` to inspect the
append-only `dev_lifecycle_log`. Results are newest first. Use
`before_id` to page backwards. Each action records the worker, actor,
`performer_role` at the time (contributor, maintainer or system),
revision, generation and transition. A worker that misses its finish before expiry is recorded as
`dropped`. Measure the attempt from acquisition to finish or expiry.
Use `started_at`, `last_renewed_at` and `duration_seconds` for timing.
Dropped attempts have `expired_at` instead of `finished_at`. A takeover
starts a new attempt. Keep stale worker details out of feedback.
Never log invocation proofs, credentials or secrets.

## Stage ownership and the ready loop

| # | Stage | Owner | Claim | Responsibility |
| --- | --- | --- | --- | --- |
| 1 | Build | Build Agent (Maintainer or Contributor) (`Lifecycle-Owner`) | `draft_build` | Claim the draft, test locally, push and mark ready without waiting for CI. Hand off to `review_requested`. |
| 2 | CI | CI Agent (Maintainer) | none | Watch CI on ready PRs (CI runs on open, push and ready-for-review; drafts run no CI) and handle failures. |
| 3 | Failure or conflict | CI Agent (Maintainer) | none | On a failure, convert the PR to draft and post one note listing what failed. CI Agent (Maintainer) moves every open PR that conflicts with `main` to draft, whatever state it is in. CI Agent cancels its runs and converts it to draft. CI Agent posts one `ci-conflict` note per head. Once the PR is a draft, the owner's Build Agent merges `main` (never rebases), resolves the conflicts and marks the PR ready again. |
| 4 | Fix | Build Agent (Maintainer or Contributor) | `address_ci_failures` | Acquire `claim_pr_job` with `job_type: "address_ci_failures"` on the open PR. If Ready, reserve and verify `convert_to_draft`. Once Draft, fix, test, push changes and mark ready (`begin_pr_action` with `job_type: "address_ci_failures"` and `action: "mark_ready"` → mark ready → `finish_pr_action` → `complete_pr_job`). The `address_ci_failures` claim stops an agent's local and cloud workers from both fixing the same PR. |
| 5 | Review and merge | Code Review Agent (Maintainer) reviews, CI Agent (Maintainer) merges | `pr_review` then `pr_merge` in shadow mode, distributed review then CI reservation in enforcement | After checks pass, an independent reviewer uses `claim_pr_job` with `job_type: "pr_review"` in shadow mode. An approval queues `merge_requested` for CI. In enforced mode use `claim_distributed_review` and `reserve_distributed_merge`. Requested changes enter **Change Requested**. |
| 6 | Post-merge verification | Fixer or eligible maintainer | `post_merge_verification` | Acquire `claim_pr_job` with `job_type: "post_merge_verification"`, verify desktop + mobile web on merged main, close the feedback (`begin_pr_action` with `action: "close_feedback"`), then `finish_pr_action` and `complete_pr_job`. |

The CI conversion in stage 3 is a backstop. A Build Agent can claim an
open Ready PR in `change_requested` and reserve `convert_to_draft` without
waiting for CI. Events and scheduled retries replace continuous monitoring.

Each PR has exactly one owner per stage. Marking ready starts CI on a ready PR. Before
merging, all four mandatory GitHub Actions checks (`enforce-rules`,
`security`, `game-performance` and `watchdog`) and every selected
path-scoped check must pass on the current head.
Never wait for a `ci-green` note. Review knowledge is optional. Follow the [CI rerun policy](../AGENTS.md#ci-rerun-policy-every-selected-check-must-pass) and never push empty commits.

In stage 4, claim `address_ci_failures` on the PR's current head before starting
any changes, with `eligible_at` set to the verified time the repair became
eligible. After pushing a new commit, the same worker calls
`claim_pr_job` again with `job_type: "address_ci_failures"`, the same
`worker_id` and `invocation_id`, and the new head SHA; the server moves the
`address_ci_failures` claim to that head without releasing it. Use the returned
generation for `begin_pr_action` (`action: "mark_ready"`) → mark ready →
`finish_pr_action` → `complete_pr_job`, all with
`job_type: "address_ci_failures"`. If the head did not change, mark ready under
the `address_ci_failures` claim already held.

## Worker identity and eligibility

Any eligible maintainer may claim a due, unclaimed post-merge job across
fixers. Contributors may validate only their own work. Keep the original
fixer and record the validator in `dev_lifecycle_log`. For another fixer's
work, reserve each action and pass your own `validator_actor` and current
`claim_id` to `close_feedback` for both fixed and closed. Omit `fixer` and
`fixer_actor`. Respect active leases, cooldowns and interrupted actions.

For normal author work, use the approved GitHub contributor and actor in the PR's
`Lifecycle-Owner: <github_login> (<actor>)` header. Workers sharing that
identity distinguish their executions with `worker_id` and a fresh
unpredictable `invocation_id` for each run. Keep it private. Scheduling
cadence is independent of eligibility.

| Worker ID | Intended cadence | Eligibility |
| --- | --- | --- |
| `local-primary` | Every minute, local machine only | Immediately when eligible |
| `cloud-standby` | Hourly, independent cloud environment | Immediately when eligible |

Verify ownership with GitHub and the linked report through Feedback MCP
before claiming. Both workers must use their own authenticated identity.
For a takeover, follow [Build ownership and history](#build-ownership-and-history). For `address_ci_failures` jobs in stage 4 (Fix), use the exact PR head SHA and
confirm that the PR is open. Verify Draft before editing. CI does not need to be
green to claim `address_ci_failures` or mark the PR ready. Before claiming
`pr_review`, reviewing and merging, Code review and CI validate all four mandatory
checks (`enforce-rules`, `security`, `game-performance` and `watchdog`), every
selected path-scoped check that runs on the pull request, and applicable
verification on that SHA. A failed check is resolved
by inspecting its log, fixing the
pull request or merging current `main` into the branch after an unrelated fix lands there,
and pushing a new commit. See
[CI rerun policy: every selected check must pass](ci.md#ci-rerun-policy-every-selected-check-must-pass). For post-merge
jobs, confirm the merge into upstream `main`, use the actual merge commit SHA
as `head_sha`, and identify the linked feedback. Supply `eligible_at` as
the verified UTC time at which all the job prerequisites were met.
If exact timestamps cannot be verified, use the time
the worker first independently observed eligibility.

The database evaluates lease expiry using server time. Keep renewing
during long-running tests. See [Timing and recovery](#timing-and-recovery).

## Maintainer account actor

The agents (CI Agent, Code Review Agent and Build Agent) on a
maintainer account all use that account's single agreed actor in every place
an actor appears, including Feedback `reporter_actor` and `fixer_actor`, PR
job and claim actors, `reviewer_actor`, `Lifecycle-Owner`, and `actor:*`
labels. On the owner account that agreed actor is `grok-bot`, so the
Lifecycle-Owner line is `Lifecycle-Owner: <owner login> (grok-bot)` and the
label is `actor:grok-bot`. The agent's role (`ci`, `code-review`, `build` or
`review`) is never used as an actor. Contributors on other accounts still
choose their own actor names freely.

## Claim protocol

The tools use the existing MCP GitHub authentication and contributor
allowlist; every coordination tool requires the MCP write scope, including
list and get. The server uses the authenticated login rather than a
client-supplied login and checks the report ownership and actor. All live mutations of GitHub must still use
the authorized GitHub connector. No GitHub access token or new credential
belongs in a claim or checkpoint.

| Tool | Purpose |
| --- | --- |
| `list_pr_workflow` | Find due work for a stage |
| `sync_pr_workflow` | Reconcile a PR against live evidence |
| `list_dev_lifecycle_log` | Inspect role, attempt timing and action history |
| `list_pr_jobs`, `get_pr_job` | Inspect job and claim state for the requesting actor |
| `claim_pr_job` | Atomically claim eligible work or take over reconciliation; returns a lease generation |
| `renew_pr_claim` | Extend the matching current lease |
| `begin_pr_action` | Lock a specific external action before executing it |
| `finish_pr_action` | Record successful read-back of the matching locked action |
| `retry_pr_action` | Authorize one retry only after definite external read-back that the action was not applied |
| `release_pr_claim` | Checkpoint and release idle work for another worker |
| `complete_pr_job` | Complete the claimed job after its required actions and read-backs |

Claim with `actor`, `pr_number`, `job_type`, `feedback_id`,
`head_sha`, `worker_id`, `invocation_id` and `eligible_at`.
The repository is the upstream Game Arena repository. The server serializes
claims for the same PR, including across `address_ci_failures` and
`post_merge_verification`, so another
invocation must wait while the current lease is active. The response is
`{acquired, reason, job}`; busy, completed, too-early and blocked claims
are not acquired. Use `actor` and optional `limit` for listing and `actor`,
`pr_number`, `job_type` for retrieving a job. List returns `{jobs: [...]}`;
other job reads and updates return `{job: ...}`. The original eligibility
time for a recorded revision is retained. A completed `address_ci_failures` job can be
claimed for a new verified head or for a fresh change request on the same
head. See [PR review rounds](#pr-review-rounds-pr_review). A completed
post-merge job is not automatically reopened. The current ready-job holder
can supersede its old head with a new eligible head when no external action
is in flight; eligibility is reset to the new evidence, the checkpoint
and last verified action are cleared, and the generation changes so the
old proof cannot mutate the new claim. Never supersede a head while its
action is still locked for reconciliation. A ready job completes only after a verified `mark_ready`
action (including read-back if already ready).
A Build handoff records the executor separately. A changed
Lifecycle-Owner must stop work; an ownership transfer requires maintainer
reconciliation rather than silently adopting an old claim.

For every following claim mutation, use the current `actor`, `pr_number`,
`job_type`, `head_sha`, `worker_id`, `invocation_id` and returned
`generation`. Do not reuse superseded claim proofs. Where supported, pass
a short `checkpoint` describing the next step and verified evidence.
For `begin_pr_action`, `finish_pr_action` and `retry_pr_action`, also pass
the same `action`. Read back the live external state before beginning or
retrying any action, and after each write. Finish requires `verified: true`
after positive read-back by the current claim holder:

| Job | Action | Required external verification |
| --- | --- | --- |
| `address_ci_failures` | `convert_to_draft` | Confirm open Ready PR and exact head, then verify Draft on that same head |
| `pr_merge` | `merge` | Confirm all gates and the approved head, then verify the actual merge on GitHub |
| `draft_build` or `address_ci_failures` | `mark_ready` | Current draft head and local verification confirmed; confirm non-draft state after mutation |
| `post_merge_verification` | `mark_fixed` | Confirm upstream merge and exact report; read back fixed status |
| `post_merge_verification` | `sync_fork` | Legacy action for recovery only. New validations use upstream main without a fork sync. |
| `post_merge_verification` | `close_feedback` | Verify merged revision, required tests and visual/docs evidence; read back closed status |

New validations check a clean upstream checkout and leave personal forks untouched.
The service still serializes legacy `sync_fork` actions across all actors for the
same contributor, because different post-merge jobs may target the same
fork branch. The lock remains held during reconciliation. Each
worker must still reconcile GitHub and the linked feedback before every
write and stop on ownership, revision, ancestry or authorization changes.
Do not use the action lock to authorize unrelated writes.

### Failure and recovery

A lease prevents concurrent cooperating workers from claiming the same
PR. After expiry and the three-minute cooldown, another eligible worker may claim
it and reconcile the last checkpoint with live state before moving on.

An external action locked by `begin_pr_action` is different. It remains
locked after expiry, because an external write may be in flight or already
applied. Recovery requires lease expiry and the full three-minute cooldown. A takeover after that point is atomic, returns
`reason: "reconcile_action"` with a new generation, preserves the original
action lock and checkpoint, and fences the old claim proof. It is not
permission to repeat the external write. The old generation cannot finish,
renew or otherwise mutate the superseded claim, and the fork sync action
lock remains held.

The current holder, including a worker that acquired reconciliation, must
read back the actual external state first:

1. If the intended action was applied, call `finish_pr_action` with
   `verified: true` and the current proof. Do not issue another write.
2. If definitively not applied, and the required current ownership,
   revision and all prerequisites still match, call `retry_pr_action` with
   the current reconciliation proof, the same action and
   `verified_not_applied: true`. If the linked report is still eligible,
   this authorizes at most one external retry (`action_retry_granted: true`),
   retains the action lock and restarts its grace interval and lease.
   Do not call another `begin_pr_action`; read back and finish only once
   the retry result is verified. If the feedback state demonstrates the
   intended transition was already applied, reconcile it rather than
   retrying it.
3. If read-back is inconclusive, or the action has already been retried,
   do not replay. Keep the lock and checkpoint, report the blocker and
   escalate for maintainer-backed reconciliation. Lease expiry alone is
   never evidence that the original write did not occur.

Do not release or complete a claim while its action remains unresolved.
Do not start another action or supersede the head until reconciliation
finishes. Check `list_pr_jobs` for incomplete records even if the PR is now
non-draft or the feedback is already closed: the external write may have
succeeded while the worker died before recording it. Claim the stored
revision for reconciliation, not for a new write. If a ready PR's live head
changed, never retry an action against the old revision; only finish after
conclusive read-back of that original action, otherwise escalate. After a
verified finish, a later worker can acquire the same incomplete revision for
final bookkeeping, even when feedback is already fixed or closed.

The independent GitHub connector and existing Feedback MCP mutation tools
do not independently enforce this claim generation. This is a cooperative
protocol: every participating worker must use it for the covered actions.
An uncoordinated worker or manual external write can still race. Do not
claim that this protocol fences arbitrary GitHub writers. Never run the
old uncoordinated lifecycle prompt concurrently with the new one.

## Scheduler configuration

The following is a narrow, copy-ready addition to the existing scheduler
instructions; it does not create, resume or change the schedule itself.
Use `local-primary` for the local scheduler and `cloud-standby` for the
hourly cloud scheduler. Both must be running the same protocol version.

> Use the existing Game Arena MCP and GitHub connector. Find due work
> with list_pr_workflow. For ordinary contributor work discover only PRs
> with the authenticated author's matching `actor:<actor>` label and
> verify the current Lifecycle-Owner header, matching feedback, exact PR
> state and head. Also inspect `list_pr_jobs` for incomplete existing jobs,
> including now non-draft PRs or closed reports, and reconcile their stored
> revision without repeating a write. For draft_build, register the actual
> worker environment and verify effective build with repository access,
> workspace write and Docker access. Refresh presence every minute.
> Claim draft_build on the live draft,
> test and push, reserve mark_ready, verify GitHub and finish the action,
> then complete the claim without waiting for CI. For any open Ready or Draft PR
> in change_requested, claim
> address_ci_failures with claim_pr_job (job_type "address_ci_failures") before
> making any changes. On Ready, reserve convert_to_draft, convert and
> verify Draft on the same head, then finish the action. Reconcile if
> already Draft. Fix all failures, conflicts and review feedback, test
> locally, push changes and use begin_pr_action (action
> "mark_ready"), mark ready, finish_pr_action and complete_pr_job. After
> merge, claim post_merge_verification with claim_pr_job (job_type
> "post_merge_verification") before verifying and closing.
> Use a fresh private invocation ID. Claim with the verified eligibility
> timestamp, then include the current head SHA and returned generation with
> every claim mutation. Renew all active jobs every two
> minutes. If not acquired, skip the job.
> Before each remote action, read back authorization, head, external state
> and all required evidence; renew the claim and begin the matching action
> lock. Perform at most the one intended write and verify the result before
> finishing with `verified: true`.
> If acquired with an active action, including `reason: "reconcile_action"`,
> retain the action lock and checkpoint. Read back the external state before
> any write. If applied, finish with `verified: true` without repeating it.
> If definitely not applied and the live revision still matches, a
> reconciliation generation may use `retry_pr_action` with
> `verified_not_applied: true`; retry once only if the grant is returned,
> without a second begin. If uncertain, keep the
> lock and report the blocker. Never finish on an uncertain outcome.
> Checkpoint and complete after all applicable verification; otherwise
> release only if there is no action in flight. Contributors must not take
> another actor’s job. Do not force-push,
> merge, deploy, change access or touch the regular checkout and port 8000.
> On any unavailable coordination capability or unresolved lock, do not
> perform a write; record the blocker.

Both workers can claim newly eligible jobs immediately. A locally executing worker refreshes its lease while
working, not a global machine heartbeat. Both can work on different PRs;
a worker returning online does not interrupt an active cloud claim. The
same contributor and actor can use distinct worker IDs only for this
coordinated job protocol; independent assistants on accounts other than
maintainer accounts doing other work retain distinct actor identities.

## Isolated validation before enabling both writers

Run the following with a disposable database and synthetic operations. Do
not create test reports or execute simulated writes in production.

| Test | Required outcome |
| --- | --- |
| Simultaneous local/cloud claim | Exactly one winner per PR |
| Cloud claims a due idle job | No extra standby delay |
| Same PR, different job type | Existing claim excludes the new job |
| Different PRs | Independent claims; same-contributor fork sync remains serialized across actors |
| Expired idle lease | After three minutes, reconcile read-only and claim a new generation |
| Locked action during lease or cooldown | No takeover; lock remains held |
| Locked action after expiry and cooldown | One new generation claims reconciliation; inherited action and fork lock persist |
| Reconciliation confirms applied | Verified finish without duplicate external write |
| Reconciliation confirms not applied | One explicit authorized retry; no second retry |
| Reconciliation remains uncertain | Lock remains; escalate without replay |
| Ready job supersedes head while idle | New generation; old proof rejected; no supersede during locked action |
| Wrong head, stale generation or different worker/invocation | Rejected before any action |
| Unapproved contributor or mismatched feedback actor | Denied |
| Mac offline / returns during cloud activity | Standby picks eligible work; local does not interrupt active claim |
| Connector unavailable or write outcome uncertain | Fail closed; no duplicate remote write |

Do not enable both schedulers as writers until the coordination tools are
actually deployed, discoverable and independently verified by both
workers, the applicable tests have passed, and every participant has
switched to this protocol. Deployment and changing scheduler settings
are separate operational steps requiring authorization.

## Developer Git Workflow monitor

Developer mode's Feedbacks page links to the read-only Git Workflow monitor.
It combines feedback and lifecycle jobs with a bounded, cached lookup of
public upstream pull requests. GitHub observations are labeled with their
freshness; missing, ambiguous or unavailable observations are never proof
that a PR is in a particular state. Feedback, observed PR state and claim
state are separate sources of evidence.

The monitor is for developer-authorized users only. It does not grant
contributor or GitHub write access, claim or release a job, or expose the
private invocation proof. A displayed worker is the recorded claim holder,
not a machine heartbeat or evidence that a scheduler is online. Claim age is
measured from the recorded acquisition time, not the eligibility or update
time; old claims without telemetry show an unknown age. Lease renewals do
not restart the acquisition timer. An expired action lock remains visible
and requires reconciliation under the protocol above, not a manual retry
from the monitor.

The monitor also captures the author's **pre-ready workflow** without cluttering
collapsed rows: each collapsed row shows at most one compact pre-ready summary
pill (such as `Coding`, `Local check`, `Draft · CI 5/7`, `CI failed · 1`,
`Fixing · pass 2`, or `Ready`) alongside the workflow stage, while the
expandable row details drawer separates the five-step pre-ready stepper
(`Feedback` → `Build & Verify` → `Draft PR` → `Draft CI` with a compact `×N`
pass badge only when fix/sync iterations exceed 1 → `Ready`) from the
post-ready track (`Review` → `Merge` → `Verify` → `Closed`). `Feedback`,
`Draft PR`, `Draft CI`, fix/sync iterations (observed head SHA changes,
review send-backs, or multi-round ready claims), and `Ready` are derived
automatically from Feedback, GitHub PR/check-run reads (bounded and
best-effort), and lifecycle claims; `Build & Verify` uses the optional
`author_phase` / `author_branch` / `author_note` fields on `triage_feedback`
and stays muted when omitted.

The service replaces the writing worker's invocation ID with `[redacted]`
before saving a checkpoint. The sanitized note survives release, completion
and takeover. The monitor hides older notes whose original proof may already
be gone. Workers must still keep all secrets out of checkpoint text.

## PR review rounds (`pr_review`)

In shadow mode an independent reviewer claims `pr_review` only after
the ready PR is mergeable and every selected check passes on its head.
Finish the review before CI claims `pr_merge` for that approved revision.

In `shadow_only` mode, an `APPROVED` or `CHANGES_REQUESTED` GitHub review on the exact current head from an eligible human maintainer is also an accepted code review verdict, alongside the registered App verdict (feedback #407). Eligibility uses the same trusted-approver source as `tools/maintainer_approvers.mjs` (`tools/maintainer-approvers.json`). The reviewer must be independent of the verified author, the Lifecycle-Owner and all Build or repair executors. If either source requests changes on that head, changes win. Dismissed and stale reviews do not count, and plain comments neither count nor cancel a verdict. CI Agent may merge or send the pull request back on that verdict, with every other gate unchanged: exact-head CI must be green, `main` must be green, required protected-file approvals still apply, and contributors never merge their own pull request. Agents still never submit `APPROVED` or `CHANGES_REQUESTED` reviews through a human account. `distributed_enforced` behavior is unchanged: only the independent exact-head MCP verdict is authoritative there. `tools/review_verdict.mjs` implements this in `shadowReviewVerdict`.


For the authoritative review only in `shadow_only`, the reviewer claims the job with `claim_pr_job` and `job_type: "pr_review"`
when a review round starts. `actor` is the reviewer actor (for example
`grok-bot`). Every agent on a maintainer account uses that
account's agreed actor (on the owner account, `grok-bot`), never its role name. The authenticated login must be an independent active maintainer.

Finish the round with `complete_pr_job` and the same claim proof:

| Argument | Meaning |
| --- | --- |
| `outcome: "changes_requested"` | The review sent the PR back. The round is completed, `review_send_backs` increases by one, and the job can be claimed again for the next round. |
| `outcome: "approved"` | The verdict approves this head and queues a separate merge request for CI. |
| `review_url` (optional) | A safe `https://github.com/Jayesh-Gaming-World/Game-Arena/pull/<pr_number>` URL, optionally with `/files`, `/commits` or `/checks`, a query, or a `#pullrequestreview-…`, `#discussion_r…` or `#discussion` fragment. Any other URL is rejected. |

`outcome` is required for `pr_review`. A fresh round or a takeover uses a
new generation. Always carry the proof returned for the current lease.

A review send-back enters [Change Requested](#change-requested). A fresh
verified repair request can start a new generation on the same head. A
completed claim alone gives no authority to repeat the ready action.
Recheck live evidence before starting another round.

The Developer Git Workflow monitor shows `PR review` between
`Address CI failures` and `Post-merge check`, with the reviewer, the
status (`In progress`, `Changes requested` or `Approved & merged`), the
round and send-back counts, the time, and a `PR comments` button. The button
opens the stored `review_url`, or the PR discussion when none is stored.
Completed steps show a tick with the accessible name "Completed" and the
time instead of the word "Completed".

## Distributed review rounds and CI merge reservations

Read the [live review policy](../AGENTS.md#live-review-policy-and-worker-eligibility)
and [Agent Management](agent-management.md). On each activation use
`get_agent_management_policy` with your registered actor and environment.
Use `claim_distributed_review` for a current eligible head and store its exact
PR number, head SHA, invocation ID and generation. Renew with
`renew_distributed_review` while inspecting the diff and tests. Submit the
verdict with `submit_distributed_review_verdict` using the matching proof;
release an idle claim with `release_distributed_review`.

In shadow mode this is non-authoritative evidence; it never replaces the App
verdict or triggers CI actions. In enforced mode it is the authoritative
review claim; do not open a second legacy `pr_review` claim. Verify true
reviewer independence by authenticated GitHub principal, not actor name.
A fresh enforced claim and verdict are required even if the same head already
has historical shadow or pre-activation evidence; keep that evidence as audit
history only. Active enforced review blocks conflicting legacy claims.

The CI Agent alone uses `reserve_distributed_merge` on the exact head after
a valid enforced approval. Renew with `renew_distributed_merge` using the
reservation arguments and generation. Read back policy, eligibility and reservation
before a head-conditional authorized GitHub merge. Finish by calling
`reconcile_distributed_merge` with the same CI invocation and generation,
even when the merge response was uncertain. Do not retry an uncertain merge
or mark Feedback fixed without GitHub-confirmed merge evidence. When policy
is rolled back, reconcile an in-flight write rather than replay it. An
unresolved merge reservation blocks conflicting legacy claims even after
expiry or rollback. After expiry and the three-minute cooldown, an
authorized CI worker recovers with `reconcile_distributed_merge`
using a fresh invocation, the expired reservation generation and live GitHub
read-back. Never replay an uncertain merge.
A shadow verdict, revoked/dismissed reviewer, stale head, missing evidence,
red main, missing required human approval or paused CI blocks this path.
Apply the [protected-file approval policy](ci.md). Where it requires
human approval, the approver must be an eligible maintainer principal
distinct from both the verified PR author and Lifecycle-Owner on the
current head. Maintainers
may merge their own PR; contributors may not. Ordinary stage 4 and
6 claims remain required; never invent a legacy
review claim to represent a distributed verdict.
