# PR lifecycle coordination through MCP

The existing Game Arena Feedback MCP service can coordinate independent
local and cloud workers through PostgreSQL, without requiring either worker
to know whether the other machine is online.

Claims exist to enable a multi-agent workflow, so a contributor or maintainer can put more than one agent on a job. A claim makes sure only one of those agents acts on a given stage at a time.

This applies only to these
lifecycle jobs:

- `address_ci_failures`: stage 4 (Fix). The author claims this job on a PR that
  CI converted back to draft because a check failed, the PR conflicts
  with `main`, or review sent it back. The author acquires it with
  `claim_pr_job` (`job_type: "address_ci_failures"`) before fixing, so the agent's
  local and cloud workers cannot both fix the same PR. It is not used for the
  first ready: in stage 1 (Build), the author implements, tests locally,
  pushes and marks the PR ready with no claim and no CI wait.
- `ready_for_review` is a deprecated alias for `address_ci_failures`; the server still accepts it on input and treats it as `address_ci_failures`. Existing stored jobs keep working.
- `pr_review`: stage 5 in App-only/shadow mode. Code review claims this job with `claim_pr_job`
  (`job_type: "pr_review"`) once every selected check passes on the current
  head and reviews; on approval CI merges, or CI sends the PR back to draft
  with comments.
- `post_merge_verification`: stage 6. After a confirmed upstream merge, the
  author claims this job with `claim_pr_job`
  (`job_type: "post_merge_verification"`) before verifying merged `main` and
  closing the linked feedback.

In enforced mode stage 5 uses the distributed review and CI merge reservations
outlined in [live review policy](../AGENTS.md#live-review-policy-and-worker-eligibility).
The other lifecycle jobs remain unchanged.

These claims coordinate participating workers; they do not themselves merge
PRs or deploy releases. Initial development (stage 1) is not claimed.
Follow [AGENTS.md](../AGENTS.md) and the
[CI guide](ci.md#unattended-cloud-pr-lifecycle) for the full workflow.
The [scheduler setup guide](CHATGPT_SCHEDULER_SETUP.md) describes the broader
heartbeat-based fallback design; the job types above can instead use
per-job MCP claims, without a machine heartbeat or a separate state store.

## Maintainer-owned releases

This exception replaces the CI and review handoffs in stages 2, 3 and 5 for
a maintainer releasing their own PR. It applies in both review modes. All
contributor PRs, App authors and PRs belonging to someone else follow the
standard process below. No existing PR is selected automatically.

1. Confirm the signed-in GitHub account has maintain or admin permission
   upstream. Use the same active Feedback maintainer with enabled `ci` and
   `merge` roles, registered actor and environment. The PR author, Lifecycle-Owner
   and in-progress feedback fixer must match. Use the usual draft and ready
   steps. Use your own fork or an authorized upstream branch.
2. Monitor the ready PR yourself. On failure or conflict, use the CI send-back
   procedure on your own PR, including the head-specific note, and convert it
   to draft. Claim `address_ci_failures` before repair and mark ready under
   that claim. Never rerun jobs. Review your own diff without filing an
   approval. Resolve change requests and respect active claims.
3. Require green `main`, the current head's full Lobby startup run with every
   selected job passing, and the owner header check. Protected changes still
   require an independent human maintainer's GitHub approval on this head,
   including for renamed files. A successful later review check can clear
   only the pending approval failure. Never bypass GitHub protections.
4. Call `reserve_maintainer_merge` with `actor`, `environment`, `pr_number`,
   `head_sha` and a fresh `invocation_id`. The service verifies live evidence
   and uses the same exclusive reservation as distributed review. It records
   `route=maintainer` and a null `review_generation`. No separate agent
   verdict or `pr_review` claim is needed. Stop on unavailable evidence,
   competing work, an expired lease or any response without `acquired=true`.
5. Recheck ownership, policy, base, head and approvals. During the lease use
   GitHub's PR merge endpoint with `sha` set to the reserved head. Always
   call `reconcile_distributed_merge` with the same actor, environment, PR
   number, invocation and returned generation, including after a timeout
   or an aborted attempt. Never replay an uncertain write.
6. After GitHub confirms the merge, use the normal `post_merge_verification`
   claim and actions. Mark feedback fixed, sync and verify the merged
   revision in production. Check desktop and mobile for UI changes or
   exercise the affected service for backend changes. Close feedback only
   after verification succeeds.

## Stage ownership and the ready loop

| # | Stage | Owner | Claim | Responsibility |
| --- | --- | --- | --- | --- |
| 1 | Build | Build Agent (Maintainer or Contributor) (`Lifecycle-Owner`) | none | Implement, test locally, push and mark ready. No claim, no CI wait. |
| 2 | CI | CI Agent (Maintainer) | none | Watch CI on ready PRs (CI runs on open, push and ready-for-review; drafts run no CI) and handle failures. |
| 3 | Failure or conflict | CI Agent (Maintainer) | none | On a failure, convert the PR to draft and post one note listing what failed. CI Agent (Maintainer) moves every open PR that conflicts with `main` to draft, whatever state it is in. CI Agent cancels its runs and converts it to draft. CI Agent posts one `ci-conflict` note per head. Once the PR is a draft, the owner's Build Agent merges `main` (never rebases), resolves the conflicts and marks the PR ready again. |
| 4 | Fix | Build Agent (Maintainer or Contributor) | `address_ci_failures` | Acquire `claim_pr_job` with `job_type: "address_ci_failures"` on the PR, then fix, push and mark ready (`begin_pr_action` with `job_type: "address_ci_failures"` and `action: "mark_ready"` → mark ready → `finish_pr_action` → `complete_pr_job`). The `address_ci_failures` claim stops an agent's local and cloud workers from both fixing the same PR. |
| 5 | Review and merge | Code Review Agent (Maintainer) reviews, CI Agent (Maintainer) merges | `pr_review` in App-only/shadow mode; `claim_distributed_review` and CI merge reservation in enforcement | When every selected check passes on that head: App-only uses `claim_pr_job` with `job_type: "pr_review"` and the App verdict, then `complete_pr_job` (`outcome: "approved_merged"` or `"changes_requested"`); enforced mode uses an independent exact-head MCP verdict and `reserve_distributed_merge` / `reconcile_distributed_merge`. CI alone merges or sends back to draft; a send-back goes to stage 4. |
| 6 | Post-merge verification | Build Agent (Contributor) | `post_merge_verification` | Acquire `claim_pr_job` with `job_type: "post_merge_verification"`, verify desktop + mobile web on merged main, close the feedback (`begin_pr_action` with `action: "close_feedback"`), then `finish_pr_action` and `complete_pr_job`. |

Each PR has exactly one owner per stage. Marking ready starts CI on a ready PR. Before
merging, all four mandatory GitHub Actions checks (`enforce-rules`,
`security`, `game-performance` and `watchdog`) and every selected
path-scoped check must pass on the current head.
Never wait for a `ci-green` note. Review knowledge is optional. Follow the [CI rerun policy](../AGENTS.md#ci-rerun-policy-every-selected-check-must-pass) and never push empty commits.

In stage 4, claim `address_ci_failures` on the PR's current head before starting
any changes, with `eligible_at` set to the verified time the PR was converted
back to draft. After pushing a new commit, the same worker calls
`claim_pr_job` again with `job_type: "address_ci_failures"`, the same
`worker_id` and `invocation_id`, and the new head SHA; the server moves the
`address_ci_failures` claim to that head without releasing it. Use the returned
generation for `begin_pr_action` (`action: "mark_ready"`) → mark ready →
`finish_pr_action` → `complete_pr_job`, all with
`job_type: "address_ci_failures"`. If the head did not change, mark ready under
the `address_ci_failures` claim already held.

## Worker identity and eligibility

Use the same approved GitHub contributor and actor as the PR's
`Lifecycle-Owner: <github_login> (<actor>)` header. Workers sharing that
identity distinguish their executions with `worker_id` and a fresh
unpredictable `invocation_id` for each run; keep it private. The following values select the scheduling
priority:

| Worker ID | Intended cadence | Eligibility |
| --- | --- | --- |
| `local-primary` | Every minute, local machine only | Immediately when eligible |
| `cloud-standby` | Hourly, independent cloud environment | Eligible for at least five minutes |

Verify ownership with GitHub and the linked report through Feedback MCP
before claiming. Both workers must use the same actor as the stored fixer
actor. For `address_ci_failures` jobs in stage 4 (Fix), use the exact PR head SHA and
confirm that CI converted the PR back to draft. CI does not need to be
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
the verified UTC time at which all the job prerequisites were met. Never estimate an earlier timestamp to bypass
the standby delay; if exact timestamps cannot be verified, use the time
the worker first independently observed eligibility.

The database checks the standby delay and lease expiry using server time.
A ready-for-review claim has a five-minute lease and a post-merge
verification claim a 15-minute lease. Renew while active (at least every
minute for ready jobs and every three minutes for post-merge jobs), and
immediately before each external mutation.
A renewal extends the job's full duration without releasing ownership.
The lease is not a total execution deadline; long tests can continue as
long as the worker successfully renews and retains its claim.
The eligibility timestamp, PR head and other GitHub evidence are worker
attestations; the MCP service does not independently query GitHub. The five
minute threshold is not a guarantee of pickup within five minutes: the
hourly standby may only see a job at its next invocation.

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
claimed for a new verified head, or on the same head after a completed
`pr_review` send-back or when GitHub shows the PR is currently a draft
(kicked back by a CI failure or merge conflict); see
[PR review rounds](#pr-review-rounds-pr_review). A completed
post-merge job is not automatically reopened. The current ready-job holder
can supersede its old head with a new eligible head when no external action
is in flight; eligibility is reset to the new evidence, the checkpoint
and last verified action are cleared, and the generation changes so the
old proof cannot mutate the new claim. Never supersede a head while its
action is still locked for reconciliation. A ready job completes only after a verified `mark_ready`
action (including read-back if already ready).
Jobs retain their original login, actor and feedback association. A changed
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
| `address_ci_failures` | `mark_ready` | Current draft head and local verification confirmed; confirm non-draft state after mutation |
| `post_merge_verification` | `mark_fixed` | Confirm upstream merge and exact report; read back fixed status |
| `post_merge_verification` | `sync_fork` | Verify ancestry and expected tip before a non-force update; read back new tip |
| `post_merge_verification` | `close_feedback` | Verify merged revision, required tests and visual/docs evidence; read back closed status |

The service also serializes `sync_fork` actions across all actors for the
same contributor, because different post-merge jobs may target the same
fork branch. The lock remains held during reconciliation. Each
worker must still reconcile GitHub and the linked feedback before every
write and stop on ownership, revision, ancestry or authorization changes.
Do not use the action lock to authorize unrelated writes.

### Failure and recovery

A lease prevents concurrent cooperating workers from claiming the same
PR. If a lease expires with no action in flight, another worker may claim
it and reconcile the last checkpoint with live state before moving on.

An external action locked by `begin_pr_action` is different. It remains
locked after expiry, because an external write may be in flight or already
applied. Recovery requires both lease expiry and the action grace interval
elapsed from `action_started_at` (five minutes for ready jobs, 15 minutes
for post-merge jobs). A takeover after that point is atomic, returns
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

> Use the existing Game Arena MCP and GitHub connector. Discover only PRs
> with the authenticated author's matching `actor:<actor>` label and
> verify the current Lifecycle-Owner header, matching feedback, exact PR
> state and head. Also inspect `list_pr_jobs` for incomplete existing jobs,
> including now non-draft PRs or closed reports, and reconcile their stored
> revision without repeating a write. Mark a finished PR ready the first time
> directly, with no claim and no CI wait. If the PR was converted back to
> draft for a failure, conflict or review send-back, claim
> address_ci_failures with claim_pr_job (job_type "address_ci_failures") before
> making any changes, then push and use begin_pr_action (action
> "mark_ready"), mark ready, finish_pr_action and complete_pr_job. After
> merge, claim post_merge_verification with claim_pr_job (job_type
> "post_merge_verification") before verifying and closing.
> Use a fresh private invocation ID. Claim with the verified eligibility
> timestamp, then include the current head SHA and returned generation with
> every claim mutation. Renew ready jobs at least every minute and post-merge
> jobs at least every three minutes. If not acquired, skip the job.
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
> release only if there is no action in flight. Do not adopt another actor's job. Do not force-push,
> merge, deploy, change access or touch the regular checkout and port 8000.
> On any unavailable coordination capability or unresolved lock, do not
> perform a write; record the blocker.

Only the local worker may claim newly eligible jobs; standby must wait at
least five minutes. A locally executing worker refreshes its lease while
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
| Simultaneous local/cloud claim after five minutes | Exactly one winner per PR |
| Cloud attempts before five minutes | Not acquired; local may claim |
| Same PR, different job type | Existing claim excludes the new job |
| Different PRs | Independent claims; same-contributor fork sync remains serialized across actors |
| Expired idle lease | Safe read-only reconciliation, then a new generation may claim |
| Locked action before grace and lease expiry | No takeover; lock remains held |
| Locked action after grace and expiry | One new generation claims reconciliation; inherited action and fork lock persist |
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

`pr_review` records the legacy App-only maintainer review that happens after the PR is marked
ready (directly in stage 1, or under `address_ci_failures` in stage 4) and before
`post_merge_verification`. It coordinates nothing
external: it locks no action, and it never makes a PR busy for the
contributor's `address_ci_failures` or `post_merge_verification` jobs. Those
two flows are unchanged.

In `shadow_only` mode, an `APPROVED` or `CHANGES_REQUESTED` GitHub review on the exact current head from an eligible human maintainer is also an accepted code review verdict, alongside the registered App verdict (feedback #407). Eligibility uses the same trusted-approver source as `tools/maintainer_approvers.mjs` (`tools/maintainer-approvers.json`). The human reviewer must be independent of the verified author, the Lifecycle-Owner and any repair delegates. If either source requests changes on that head, changes win. Dismissed and stale reviews do not count, and plain comments neither count nor cancel a verdict. CI Agent may merge or send the pull request back on that verdict, with every other gate unchanged: exact-head CI must be green, `main` must be green, protected-file approval is still required, and CI never merges a pull request owned by its own principal. Agents still never submit `APPROVED` or `CHANGES_REQUESTED` reviews through a human account. `distributed_enforced` behavior is unchanged: only the independent exact-head MCP verdict is authoritative there. `tools/review_verdict.mjs` implements this in `shadowReviewVerdict`.


For the authoritative review only in `shadow_only`, the reviewer claims the job with `claim_pr_job` and `job_type: "pr_review"`
when a review round starts. `actor` is the reviewer actor (for example
`grok-bot`). Every agent on a maintainer account uses that
account's agreed actor (on the owner account, `grok-bot`), never its role name. The authenticated login must be the repository maintainer
(`jayeshvenkat`) or the feedback's fixer login. The review lease lasts 15
minutes. The review row stores the reviewer login and actor, so it is
excluded from the lifecycle-owner checks on the other jobs of the same PR.

Finish the round with `complete_pr_job` and the same claim proof:

| Argument | Meaning |
| --- | --- |
| `outcome: "changes_requested"` | The review sent the PR back. The round is completed, `review_send_backs` increases by one, and the job can be claimed again for the next round. |
| `outcome: "approved_merged"` | The review approved and merged the PR. The job is completed and later review claims return `reason: "completed"`. |
| `review_url` (optional) | A safe `https://github.com/Jayesh-Gaming-World/Game-Arena/pull/<pr_number>` URL, optionally with `/files`, `/commits` or `/checks`, a query, or a `#pullrequestreview-…`, `#discussion_r…` or `#discussion` fragment. Any other URL is rejected. |

`outcome` is required for `pr_review` and rejected for the other job types.
Each new round after a completed `changes_requested` round increments
`generation`, so `generation` is the review round number. An expired round
that never completed is resumed without increasing the round. A new round
needs `eligible_at` later than the previous round's completion, and it
clears the previous outcome and review URL while keeping the send-back count.

When a review requests changes and the PR is converted back to draft, the
contributor enters stage 4 (Fix): it claims `address_ci_failures` with
`claim_pr_job` before making changes, then marks the PR ready again without
waiting for CI. If a previous `address_ci_failures` job completed and the head
SHA changed, `address_ci_failures` can be claimed for the new head. If the head SHA
is unchanged, `claim_pr_job(job_type="address_ci_failures")` starts a new ready
round (generation + 1) only when the PR's latest review round completed with
`changes_requested` after that ready completion, and `eligible_at` is later
than both. Otherwise a completed ready job on the same head still returns
`reason: "completed"`.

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
a valid enforced approval. Read back policy, eligibility and reservation
before a head-conditional authorized GitHub merge. Finish by calling
`reconcile_distributed_merge` with the same CI invocation and generation,
even when the merge response was uncertain. Do not retry an uncertain merge
or mark Feedback fixed without GitHub-confirmed merge evidence. When policy
is rolled back, reconcile an in-flight write rather than replay it. An
unresolved merge reservation blocks conflicting legacy claims even after
expiry or rollback.
A shadow verdict, revoked/dismissed reviewer, stale head, missing evidence,
red main, missing protected-file human approval or paused CI blocks this
path. For a protected-file PR, approval must come from an eligible human
maintainer principal distinct from both the verified PR author and
Lifecycle-Owner, on the current head, whether the PR was authored by an
authorized maintainer's own GitHub login or its registered App. CI must
remain independent of the author and owner at merge. Ordinary stage 4 and
6 claims remain required; never invent a legacy
review claim to represent a distributed verdict.
