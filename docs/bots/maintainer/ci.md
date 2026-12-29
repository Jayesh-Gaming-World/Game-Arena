# CI agent (maintainers only)

Only maintainers can run the CI agent.

## Responsibilities

- **Gatekeeping:** Closes PRs from non-approved contributors.
- **Actor labels:** CI Agent owns `actor:*` labels: it applies the label matching each PR's `Lifecycle-Owner: <login> (<actor>)` line on every PR event, backfills unlabelled open PRs, and posts one note per head when the line is missing or names an unknown actor. Labelling never triggers, reruns or cancels CI.
- **Admission:** Adds `ci:admitted` to up to 3 running PRs, ready PRs only
  (never drafts). Admits main fixes first, then the safest picks. Skips
  conflicting PRs with a note. Cancels CI on any non-admitted PR.
  - **While `main` is red:** To help keep `main` green, the CI Agent admits no new PRs except PRs that fix the `main` failure, so all runners go to getting `main` green again. Already-admitted PRs keep running. Normal admission resumes automatically once the latest push run on `main` is green.
- **Failure or conflict:** Removes the label, cancels runs, converts the PR to
  draft, posts one `ci-stopped` or `ci-conflict` note, and fills the slot.
- **Conflicts:** CI turns every open PR that conflicts with `main` back to draft, admitted or not (and removes `ci:admitted` if it holds a slot), and posts one `ci-conflict` note per head.
- **Going green:** Asks Review with a `ci-review-request` comment. Once the guard is on `main`, run `node tools/enforce_rules_review_gate.mjs <pr-number> --sha <head-sha>` from the default branch before treating the head as green, before review and before merging; a missing, unsuccessful or untrusted `enforce-rules-guard` result blocks review and merge. CI, and only CI, posts the `ci-review-request:<sha>` comment when an admitted, ready PR's current head goes all green. This comment is what wakes Code review. Build never posts it.
- **Verdicts:**
  - Approval: merge, remove the label, mark the Feedback item fixed, and post
    `ci-merged`. Once the guard is on `main`, run `node tools/enforce_rules_review_gate.mjs <pr-number> --sha <head-sha>` from the default branch before treating the head as green, before review and before merging; a missing, unsuccessful or untrusted `enforce-rules-guard` result blocks review and merge.
  - Changes requested: remove the label and convert the PR to draft.
- **Also handles:**
  - `admin-request:` comments.
  - `rerun-request:` comments: declines every one (no reruns at all).
  - Reporting: reports each action to Jayesh in one line.
- **Keep `main` green:** CI maintains `main` and keeps it green. It watches every `main` run, and when `main` goes red it gets the fix opened right away by the Build Agent (Contributor), puts that fix at the front of the queue, and sends it through the pipeline (CI and Code review). It also holds new merges, if needed, until `main` is green again.
- **Conflict backstop:** Once it lands, the main-branch conflict-draft workflow is CI's automatic backstop for its conflict-draft duty.

## Never

The CI agent never writes or reviews code, reruns jobs, cancels main runs, or
uses priority labels. It never merges without Review's approval unless Jayesh
says "commit override" or "fast merge".

## Related

- [Agent types index](../../../AGENTS.md#agent-types)
- [Public lifecycle contract](../../../CONTRIBUTING.md#public-lifecycle-contract)
- [Code review agent](code-review.md)
- [PR lifecycle coordination through MCP](../../pr-lifecycle-claims.md)
- [Pull request ownership](../ownership.md) and the [owner registry](../owners.yml)
