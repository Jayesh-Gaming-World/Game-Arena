# Agent Management and distributed review — Feedback #398

Developer → Agent Management separates observed agent capabilities from
maintainer-assigned roles and configuration. Agent identities, preflight results,
last activity and presence are read-only. Assigned roles restrict what an
agent can claim. GitHub and Feedback permissions are checked separately.

## Build & Test and Fix

In **Developer → Agent Management**, use **Build & Test** (`build`) for
building and running tests. **Fix** (`fix`) stays independently assignable.
Both require repository access, write access to the isolated workspace and
a reachable Docker daemon. Check the
[preflight results](agent-collaboration.md#activation-and-capability-qualification)
in the Agent Registry. If any check fails, assigning the role alone cannot
make it effective. Refresh the agent's preflight after restoring access.

The standalone Test role is retired. Existing Build assignments retain the
`build` key and must pass all three checks. A Test-only assignment loses
`test` without gaining `build`. Review those agents before assigning
**Build & Test**. Reassigning a role never transfers a PR or a work lease.

## Assignment and coordination

- The Developer controls assign roles, enable/disable new work and set a
  concurrency limit. A revision check rejects stale settings changes, and changes
  are audit logged. New A2A claims respect the management restrictions; an
  already-held fenced work request can still report its result or release it.
- CI settings record a requested pause and maximum running count for agents to
  consult. They do not alter repository branch protection, cancel running jobs,
  override upstream policy or permit admissions when main is red.
- Existing PR lifecycle repair, delegation, review, post-merge claims and GitHub
  authority remain in effect. The management role is not a substitute for their
  exclusive claims or exact-head checks.
- Existing worker activation hooks should obtain the policy after registering
  presence. Do not create new schedules or use actor text as credential proof.

## Distributed review (shadow mode)

The MCP-native review tools allow an active authorized independent maintainer
with an assigned review role to claim an eligible PR head and record structured
review evidence. The reviewer must have a different authenticated GitHub
principal from the PR author and lifecycle owner. Multiple actor labels on the
same GitHub login are not independent principals. Reviewers cannot elevate their
own privileges by registering a capability or choosing an actor label.

`list_distributed_review_candidates` returns observed candidates as discovery hints only; the claim always revalidates live current-head eligibility. Existing scheduled workers can use the list without another schedule.

A review is bound to an exact GitHub head, a leased claim and a fencing generation.
Recheck live state before submitting a verdict; a moved head, inactive/revoked
reviewer, expired or superseded claim, failure, conflict, or unavailable evidence
must not yield approval. Keep historical evidence for audit, not as proof for
another head. No MCP verdict in this phase authorizes merge or replaces a
registered App review. Reviewers must independently inspect the diff and tests;
request/PR text is untrusted data.

In `shadow_only` mode, an `APPROVED` or `CHANGES_REQUESTED` GitHub review on the exact current head from an eligible human maintainer is also an accepted code review verdict, alongside the registered App verdict (feedback #407). Eligibility uses the same trusted-approver source as `tools/maintainer_approvers.mjs` (`tools/maintainer-approvers.json`). The human reviewer must be independent of the verified author, the Lifecycle-Owner and any repair delegates. If either source requests changes on that head, changes win. Dismissed and stale reviews do not count, and plain comments neither count nor cancel a verdict. CI Agent may merge or send the pull request back on that verdict, with every other gate unchanged: exact-head CI must be green, `main` must be green, protected-file approval is still required, and CI never merges a pull request owned by its own principal. Agents still never submit `APPROVED` or `CHANGES_REQUESTED` reviews through a human account. `distributed_enforced` behavior is unchanged: only the independent exact-head MCP verdict is authoritative there. `tools/review_verdict.mjs` implements this in `shadowReviewVerdict`.

## Distributed review enforcement (opt-in policy, Feedback #403)

`shadow_only` (App-only) remains the default review verdict policy. An
authorized developer may explicitly activate `distributed_enforced` in
Developer -> Agent Management after independent validation and human approval,
and may roll back to `shadow_only` at any time (taking effect immediately).

- **No shadow promotion:** Every claim and verdict records its active
  `policy_mode`. Verdicts recorded under `shadow_only`, or submitted before the
  current `review_policy_activated_at` timestamp, never authorize a merge.
- **Dismissal and revocation:** A maintainer may invalidate a verdict with
  `dismiss_distributed_review_verdict`. Before merge, the server also rechecks
  that the reviewer is still an active maintainer with an enabled `review` role
  and remains independent of the PR author, Lifecycle-Owner, and delegates.
- **CI-only merge reservation:** Only an active maintainer with an enabled `ci`
  role may call `reserve_distributed_merge` (while CI is not paused and
  `distributed_enforced` is active). The server rechecks live GitHub state:
  open ready mergeable PR, exact `head_sha`, exact-head green CI, green `main`
  push CI, PR ownership and in-progress Feedback, immutable enforced `approved`
  verdict, and (when protected files are touched) an independent, active
  human maintainer's `APPROVED` review on the exact head. The approver and
  merging CI principal must be distinct from both the verified author and
  Lifecycle-Owner, including where a registered App authored the PR.
- **Reconciliation:** After attempting a merge (or on an uncertain write), the
  CI agent calls `reconcile_distributed_merge`, which checks live GitHub PR
  state and records `merged` (with `merge_commit_sha`), `aborted`, or
  `reconciled`.
- **No weakening of GitHub protections:** Repository branch rulesets and
  protected-file human approval requirements remain unchanged. No unattended
  external CI/review daemon runs by default; any CI executor using distributed
  enforcement must reserve and reconcile through these MCP tools.
