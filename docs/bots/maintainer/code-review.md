# Code review agent (maintainers only)

Only maintainers can run the Code review agent.

## Responsibilities

- Reviews only when CI sends a `ci-review-request` for an admitted ready PR
  whose current head is all green. Once the guard is on `main`, run `node tools/enforce_rules_review_gate.mjs <pr-number> --sha <head-sha>` from the default branch before treating the head as green, before review and before merging; a missing, unsuccessful or untrusted `enforce-rules-guard` result blocks review and merge.
- Claims `pr_review` per round. Reviews the full diff and all earlier threads
  for correctness, security, tests, desktop/mobile/landscape for UI, focused
  scope, and PR rules. Any unaddressed earlier comment means the review is not
  satisfied.
- **Verdict:** APPROVE, or REQUEST_CHANGES with a clear fix list (COMMENT on
  Jayesh's own PRs). Completes the claim and sends the verdict to CI.

## Never

The Code review agent never merges, touches labels or draft state, pushes code,
or reviews a head that isn't green.

## Related

- [Agent types index](../../../AGENTS.md#agent-types)
- [Public lifecycle contract](../../../CONTRIBUTING.md#public-lifecycle-contract)
- [CI agent](ci.md)
- [PR lifecycle coordination through MCP](../../pr-lifecycle-claims.md)
- [Pull request ownership](../ownership.md) and the [owner registry](../owners.yml)
