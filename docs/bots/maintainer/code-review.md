# Code Review Agent (maintainers only)

Only maintainers can run the Code Review Agent.

## Responsibilities

- The Code Review Agent reviews green admitted PRs for the CI Agent and
  maintains the review knowledge catalog.
- Reviews only when the CI Agent sends a `ci-review-request` for an admitted ready PR
  whose current head is all green.
- Claims `pr_review` per round. Reviews the full diff and all earlier threads
  for correctness, security, tests, desktop/mobile/landscape for UI, focused
  scope, and PR rules. Any unaddressed earlier comment means the review is not
  satisfied.
- **Verdict:** APPROVE, or REQUEST_CHANGES with a clear fix list (COMMENT on
  Jayesh's own PRs). Completes the claim and sends the verdict to the CI Agent.
- **Review knowledge catalog:** owns and maintains the
  [review knowledge catalog](../../review-knowledge.md). Pulls relevant lessons
  before reviewing and cites the rules applied. Records every real review
  finding as a Rule/Why/Check lesson in the PR's Feedback item `learning`
  field, tagged with quality goals, areas and source. Sends repository changes
  for the catalog to the Build Agent.

## Never

The Code Review Agent never merges, touches labels or draft state, pushes code,
or reviews a head that isn't green.

## Related

- [Agent types index](../../../AGENTS.md#agent-types)
- [Public lifecycle contract](../../../CONTRIBUTING.md#public-lifecycle-contract)
- [Review knowledge catalog](../../review-knowledge.md)
- [CI agent](ci.md)
- [PR lifecycle coordination through MCP](../../pr-lifecycle-claims.md)
- [Pull request ownership](../ownership.md) and the [owner registry](../owners.yml)
