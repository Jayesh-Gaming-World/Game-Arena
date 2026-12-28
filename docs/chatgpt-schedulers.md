# ChatGPT/Codex contributor scheduling

This opt-in setup is for approved Game Arena contributors who want a local
ChatGPT/Codex worker when their computer is online and a cloud worker to resume
the **same** pull request lifecycle when it is unavailable. It supplements
[AGENTS.md](../AGENTS.md), the [contributor guide](../CONTRIBUTING.md#one-owner-from-assignment-to-closure),
the [CI guide](ci.md#unattended-cloud-pr-lifecycle), and
[bot hooks](bot-hooks.md). It does not grant permissions or install a scheduler,
a coordination service, or automatic failover by cloning the repository.

## 1. Choose owner, environment and cadence

Connect the GitHub and [Feedback MCP](feedback-mcp.md#connect) accounts and
verify that the contributor is approved and has the required access. Use
your own fork, not another contributor's fork. Replace `<your-login>` and
`<actor>` below with your confirmed GitHub login and actor slug.

A local/cloud pair is two replicas of **one logical lifecycle owner**:
`Lifecycle-Owner: <your-login> (<actor>)`, for example
`Lifecycle-Owner: alice (chatgpt)`. The PR receives `actor:chatgpt` from
the approved contributor gate. Discover open and merged PRs using
`author:<your-login> label:actor:<actor>` and confirm the source fork, base
branch, owner header and feedback ID. If the label is missing, read the PR
and diagnose the contributor gate; do not set or bypass the gate yourself.
Missing labels are not authority to advance a PR. A verified owner may
continue permissible read-only reconciliation and report the blocker.
Independent AI workers that own different work use distinct actor slugs,
such as `chatgpt-dev` and `chatgpt-qe`; the same-actor two-replica exception
below is a **proposed opt-in pattern**: obtain maintainer approval for an
exception to the repository's distinct-actor scheduler rule and explicit
contributor authorization for the standby replica to resume safely. Configure
and test the coordination protocol before using it. Until that approval
and verification, follow the existing distinct-actor rule or use only one
scheduler for the actor at a time. An actor slug is not a ChatGPT account ID.

| Setting | Local primary | Cloud standby |
| --- | --- | --- |
| Suggested task name | Manage Game Arena PR lifecycle (ONLINE-LOCAL MACHINE) | Manage Game Arena PR lifecycle (Cloud) |
| Execution | Contributor's computer, isolated worktree/workspace | Independently available cloud environment |
| Cadence | Exact, lowest supported interval; ideally every minute | Hourly reconciliation |
| When the computer sleeps or is offline | Cannot be assumed to run | Run at the next scheduled wake-up |
| Ownership | Same agreed actor as standby | Same agreed actor as primary |

In the ChatGPT desktop app's Scheduled page, create the local task, select
**Run on my machine** (or the equivalent local execution option), choose an
isolated worktree or agent-owned workspace, and select the shortest supported
cadence. Keep the computer powered on and the desktop app running for local
execution. Create or reuse the hourly cloud task with an independently
available environment; do not assume a title such as “Cloud” or an inherited
environment proves that it is offline-capable. Available toggles, schedules,
models and tools depend on the app and plan. Ordinary cloud condition
monitoring is hourly, not a one-minute daemon. Neither task needs the
contributor's normal checkout or port 8000.

Begin with only one writer enabled. Obtain the maintainer's approval for
same-actor failover, then configure and verify the shared mechanism below
**before** allowing both tasks to write. If the UI or tools cannot
configure the environment or coordination, pause the old schedule, wait for
its in-flight execution to stop, and enable the other manually. A paused
schedule does not necessarily cancel an existing execution.

## 2. Shared heartbeat and execution lease

Use a contributor-authorized, durable store accessible from both environments
with an atomic compare-and-set (CAS) operation. A local file, chat history,
the PR owner header, a read-back from Feedback MCP, or an expiring timestamp
alone is **not** a distributed lock. Prefer a private coordination store:
heartbeats can expose presence and working patterns and Git history is
persistent. No player details, credentials, tokens, machine names, personal
paths, raw logs or private messages belong in this state. Do not create
services, change access or publish presence data without contributor approval.

A Git-based option is a dedicated coordination branch, for example
`coordination/chatgpt`, in a contributor-approved **private** repository
accessible to both workers. Using a public fork for this metadata requires
explicit informed opt-in; use the same non-sensitive schema and never store
credentials. Keep this branch separate from task branches, fork `main` and
upstream: never open a PR from it, merge it, force-push it or configure
deployment. Verify existing workflow triggers cannot deploy or perform
unrelated writes for that branch. The repository guide does not create this
branch or turn on either scheduler.

Both replicas share exactly one state record per upstream repository,
contributor and logical actor. Initialize it once by agreement:

```json
{
  "version": 1,
  "upstream": "Jayesh-Gaming-World/Game-Arena",
  "owner": "<your-login> (<actor>)",
  "local_heartbeat_at": null,
  "last_generation": 0,
  "lease": null,
  "pending_write": null,
  "checkpoint": null
}
```

Use UTC timestamps from a reliable clock. `local_heartbeat_at` is the
last successful local liveness update, **not** proof the computer is online
now. A lease records unique invocation ID, replica (`local` or `cloud`),
monotonically advancing generation, expiry and renewal time; persist the
last generation even after release and never reuse it. A checkpoint records
only PR/feedback identifiers, verified head/base/merge SHAs, check links,
last completed step and next action. A pending write records generation,
unique operation ID, target and expected prior status/revision, not secrets.

For a Git-based CAS, read the exact coordination ref and state from its tip,
build a new commit whose sole parent is that exact tip (preserving the tree
except the coordination record), then call the authorized GitHub connector's
conditional `update_ref` with `expected_sha=<observed tip>` and
`force=false`. Read back the ref and record. If competing updates race,
only one sibling commit can fast-forward the ref; the other must refetch,
re-evaluate and construct a new update. Never overwrite state blindly or
use a force update. Verify the connector actually rejects an intentionally
stale expected SHA on a disposable coordination test ref before trusting it.
If conditional updates are unsupported, inaccessible or ambiguous, do not
enable two writers. Use an approved atomic store or manual switching instead.

## 3. Primary/standby rules

Suggested initial values: local heartbeat every minute if supported, heartbeat
stale after five minutes, lease duration five minutes, renew while holding the
lease at least every minute and immediately before starting a write. Use
bounded operations, reliable clocks and a safety margin for skew. A worker
that cannot renew safely must checkpoint and release before a long wait;
it cannot assume the next scheduled invocation will renew its lease.

| Situation | Local worker | Cloud worker |
| --- | --- | --- |
| Local heartbeat fresh, no lease | Acquire lease, reconcile and work | Skip mutations |
| Valid local or cloud lease | Respect the existing holder; update heartbeat only if local | Respect the existing holder |
| Local heartbeat stale, no lease or expired safe lease | When it returns, publish a new heartbeat and compete only after safe handoff | On its next hourly wake-up, reconcile and attempt CAS acquisition |
| Local resumes while cloud has a valid lease | Publish heartbeat; wait, no competing writes | Complete a safe bounded step, checkpoint and release; do not immediately reacquire |
| State unavailable, ownership uncertain or pending write unresolved | Read-only and report blocker | Read-only and report blocker |

A local invocation first publishes its heartbeat via CAS, including during
a cloud lease; it does not replace the cloud holder. Cloud checks that
heartbeat at the beginning of every run and before acquiring work. When a
local heartbeat is stale and no valid or unresolved lease/write is present,
cloud may compete for the lease under the *same* recorded owner. An expired
heartbeat does not revoke an active lease. A fresh heartbeat does not revoke
a valid cloud lease. Both local and cloud must acquire the lease before any
mutating task operation, including a feedback claim or a fork sync. On
uncertain CAS result, read back: proceed only if the state names the current
invocation and expected generation, not merely the replica name.

The cloud task runs at its configured cadence, so five-minute expiry is a
liveness threshold, **not a five-minute failover SLA**. With hourly runs,
takeover may wait until the next run plus platform/runner delay.

## 4. Reconcile before every mutation

The lease coordinates cooperating workers, not permissions. GitHub PR and
Feedback MCP writes do not accept the coordination generation as a
server-enforced fencing token. Consequently, a stale invocation or request
already in flight may continue after a lease expires. Do not claim strict
exactly-once writes, guaranteed exclusion, or automatic safety across those
separate APIs.

- Re-read lease/owner/head and current feedback status immediately before
  each write. Require a valid unique invocation/generation and adequate
  time remaining. If a worker resumes after suspension, lease loss or
  expiration, stop writing and reacquire through the same protocol.
- Persist the pending write intent under the current generation by CAS
  before issuing an external mutation. Use conditional branch updates
  on task refs, exact PR/head/feedback checks and no destructive retries.
  Verify the result, record completion and clear the pending intent by CAS.
- If the holder disappears with pending intent, the successor may read the
  external resource and reconcile an unambiguous result. If the previous
  request might still be in flight, or the result/ownership cannot be
  established, **stop writes** until the prior invocation is confirmed
  stopped or a human explicitly reconciles the ambiguity. Do not replay a
  possibly applied mutation.
- Release only your own invocation/generation after checkpointing. Do not
  delete another holder's lock. On CAS conflict, refresh state rather than
  retrying the same stale write. An unavailable coordinator is a blocker,
  not permission to work around it.
- Strict cross-service fencing would require a maintainer-approved atomic
  claim/fencing API on the mutation endpoints. Until then, favor safe
  reconciliation over automatic takeover in uncertain cases. If both
  workers cannot honor the protocol, keep only one writer.

After acquisition, follow [the repository workflow](../AGENTS.md) from the
last verified step: discover owned drafts/merged PRs; fix failing CI, review
requests and conflicts on their existing branch; verify all required
exact-head checks and previews; mark ready only when qualified; wait for
maintainer merge; reconcile feedback fixed, safely sync the fork, verify
merged desktop/mobile web or rendered docs, then close and read back.
Never reopen closed feedback, duplicate a PR, auto-merge, deploy, grant
access or edit unrelated branches. No routine changes or notifications
when no action is needed.

## 5. Copyable task setup prompt

Configure the same coordination location and logical actor in both tasks.
Use the **local** or **cloud** role explicitly. Do not include secrets in the
prompt or assume a scheduler has already been provisioned.

```text
Manage the complete Game Arena PR lifecycle for <your-login> (<actor>).
My role is <local|cloud>. Upstream is Jayesh-Gaming-World/Game-Arena:main;
my fork is <your-login>/Game-Arena. Read current upstream AGENTS.md,
CONTRIBUTING.md, docs/ci.md and docs/chatgpt-schedulers.md before acting.

Use the authorized GitHub connector for GitHub and Feedback MCP for
reports. Use an isolated workspace, never my regular checkout or port 8000.
Use the approved shared coordinator <configured-private-location>.
Implement its heartbeat, compare-and-set lease, pending-write,
checkpoint, safe handoff and fail-closed rules. The local worker publishes
a heartbeat; cloud skips when it is fresh, waits on a valid lease and
attempts safe takeover only on a scheduled wake-up after it is stale.
Both verify ownership and exclusive execution before every write.
If the coordinator/capabilities are unavailable, perform read-only
discovery, report the precise blocker and do not make competing writes.

Find only owned PRs and linked reports. Fix failing checks or merge
conflicts, address reviews, test and resubmit on the same branch. Mark
ready only when exact-head required checks and applicable verification
pass. After maintainer merge, safely sync, verify merged behavior and
close the matching feedback only with evidence. Preserve progress and
notify me privately once per material change or blocker.
```

## 6. Validate the setup before unattended failover

- Confirm both tasks can independently read GitHub and Feedback MCP; verify
  cloud access while the computer is offline. Test coordinator access and
  stale CAS rejection on a disposable non-production record.
- With the local scheduler online, confirm heartbeat updates and that an
  hourly cloud invocation performs no mutations. Verify an overlapping
  local invocation cannot acquire a held lease.
- Release a test lease, stop the local machine, allow the heartbeat to
  expire and observe the next cloud wake-up. Confirm it acquires exactly
  one lease and resumes from the last verified checkpoint, not a duplicate
  branch/PR.
- Bring the local machine back while the cloud worker holds a lease:
  verify only heartbeat updates occur until safe release. Test stale
  invocation rejection, interrupted-write reconciliation, lost update
  responses, store outages and explicit single-writer recovery.
- Use a real assigned feedback item for the PR lifecycle pilot per
  [bot hooks](bot-hooks.md#pilot-the-complete-lifecycle). Verify required
  CI, review readiness, maintainer merge, fork sync, exact merged
  verification and closure, and repeat read-only reconciliation.
- Report what was actually verified. A successful document/contract test,
  job launch or simulated race is not proof of live failover. Keep one
  writer if any capability or safety check is missing.
