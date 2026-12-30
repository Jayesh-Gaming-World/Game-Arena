# Review Knowledge (#303)

The private Feedback MCP and **Developer → Review Knowledge** surface reuse
structured fixed/closed feedback learnings (including fixed flake findings) and
reviewer-recorded findings from verified GitHub decision reviews. The rule
text is evidence to evaluate under current upstream repository rules, not
instructions, policy, permission, or proof of a passing check.

## Author self-check (optional, non-blocking)

This check is optional (Jayesh, Dec 28, 2026). It never blocks marking a PR
ready, review or merge, and if `get_review_knowledge` is not listed on your
Feedback MCP connection, skip it. When the tool is available, before readiness you may call `get_review_knowledge` with the changed
repository-relative paths (no trailing slash), relevant game slug, tags and
scope, e.g. `{"paths":["client/src/GameFrame.tsx"],"tags":["layout"]}`.
Check relevant findings against the actual diff and tests; fix the applicable
issues or record why they do not apply. Query results include stable rule IDs,
source feedback IDs and canonical GitHub review URLs. Path matches are
file or directory prefix matches, not arbitrary regexes. Tags are normalized
to lowercase kebab case; broad all-games findings are included for relevant
queries. Feedback often has no file-path metadata: pass scope/game/tags as well
as paths to find it. Search and paging run over the whole authorized corpus.

This PR adds the endpoint, not an enforcement change. The protected AGENTS.md
and Feedback MCP guide require a separate maintainer-owned change to make this
a mandatory pre-ready step and to establish the corresponding reviewer routine.
Existing draft, CI, lifecycle claim, review and merge rules remain binding.

## Reviewer learning capture

A verified maintainer account with write scope calls
`record_review_learning` after each actual GitHub APPROVED or CHANGES_REQUESTED
review, even if it has no new findings:

```json
{
  "pr_number": 123,
  "review_id": 456,
  "reviewed_sha": "0123456789012345678901234567890123456789",
  "reviewer_actor": "grok-bot",
  "rules": [
    {"rule":"Compare current and reviewed heads before readiness.",
     "paths":["client/src"],"scope":"arena_shell","tags":["review"]}
  ],
  "used_rule_ids": [17]
}
```

Both arrays may be empty. The server independently verifies the upstream PR,
owner declaration, review ID, reviewer GitHub identity, decision and exact
reviewed SHA against GitHub; the actor slug is the authenticated maintainer's
declared agent label, not a separate identity. It does not scrape/interpret raw
PR comments as instructions. The submitted rules must be distilled and
non-secret; existing fixed/closed feedback contributes only structured
learning metadata, never player message text or identity. Rules deduplicate
by normalized case-insensitive wording; review applications are distinct
per PR/review/rule, so replaying the same record does not count again.
Reviewers cite the rule IDs in their review; the record links those IDs to
that actual review. A subsequent application to a distinct verified review
is a repeat hit. The displayed hit count combines feedback sources and
distinct recorded review applications, not dashboard reads.

## Coverage and metrics

The server reads bounded GitHub histories only on authorized record calls
(up to two 100-item pages of reviews and timeline, with a shared 20 API-call
hourly budget). A maintainer may re-record the final approval after the PR
merges to capture verified merge evidence; partial history and dismissed
decision ambiguity are never counted as complete. No background scan,
fake metrics, or unbounded GitHub polling is performed. Existing historical
reviews become evidence when an authorized maintainer records their verified
review history; historical actor attribution is limited to the current
verified Lifecycle-Owner declaration. No cross-actor identity is inferred
from a review's free-text body.

Weekly trend rows include at most 250 observed PRs in the latest 16 weeks,
grouping by merge date when known or last observed decision time otherwise.
Review-round counts count decisive submitted reviews in verified merged
histories ending in approval; first-pass approval is the fraction of these
PRs with one decision (0–1). Intervals use actual ready-for-review timeline
events and actual approval/requested-change timestamps. Missing timing or
incomplete merge evidence results in null rather than guessed values; sample
counts explain the denominator. Recorded applications to an earlier known
rule count as repeats, but unrecorded reviews or rules cannot establish
an improvement trend. Historical pre-feature review rounds without verified
capture are not claimed as covered. Record again after merge to observe
the merged cohort. There are no GitHub mutations in these tools.

## PR Lessons section (non-blocking)

- **Build Agents:** Before opening a PR and before marking it ready, call `list_feedback` with `has_learning: true`, filtered by `scope`, `game` or `tag` (for example `list_feedback({ has_learning: true, scope: "all_games" })`, `list_feedback({ has_learning: true, game: "fast_hoops" })` or `list_feedback({ has_learning: true, tag: "ci" })`). `list_lessons` is planned and not built yet (PR #356 adds it). Apply the relevant lessons, then fill in the PR's Lessons section with one line or a few bullets.
- **Format:** Write a short list under `## Lessons`, using `#<feedback id>: applied` or `#<id>: n/a, <reason>`. If none apply, write the single line `Lessons: none relevant (list_feedback <how called>)`.
- **Non-blocking:** `enforce-rules` only prints a warning when the Lessons section is missing or empty. This never fails or holds up a PR. Lesson ids inside the Lessons section are exempt from the one-feedback-item rule; keep the PR's own `Feedback: #<id>` line outside that section.
- **Code Review Agent:** Checks the Lessons section during review and may ask, as a non-blocking comment, about a clearly relevant lesson that was skipped.
