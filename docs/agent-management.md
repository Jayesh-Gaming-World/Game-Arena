# Agent Management and distributed review — Feedback #398

Developer → Agent Management separates observed agent capabilities from
maintainer-assigned roles and configuration. Agent identities, preflight results,
last activity and presence are read-only. An enabled role is a restriction on
what an agent may claim, not an access grant. An agent still needs its actual
GitHub and Feedback permissions, and a detected build/test/fix capability.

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

## Migration proposal (not active policy)

Once the shadow path is independently tested, a separate, authorized maintainer
PR can propose using a verified server-side exact-head MCP verdict in the merge
gate. That migration must prove reviewer identity independently, preserve all
required checks, live main health, protected-file human approval, independent
merge, and fail closed on missing or unavailable verdict evidence. It must also
ensure historical App and shadow evidence cannot be confused and that existing
review/repair claims and verdicts reconcile without double execution. Until that
PR is approved and merged, the current App verdict requirement remains unchanged.
