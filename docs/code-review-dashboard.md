# Developer Code Review dashboard

The code review dashboard is a read-only, developer-authenticated view of the
fixed public upstream repository. It shows open PRs and recent merges (up to
30 days), the verified feedback/owner headers, priority label, current
observed head SHA, GitHub review rounds and ready/draft conversion events.
The latest review and its reviewed SHA are separate from the latest head.
The displayed review state is evidence from reviews, not branch protection,
merge permission, or the GitHub review decision computed by branch rules.

The existing Git Workflow inventory is shared and cached (five minutes, or
the signed webhook reconciliation policy). Review and timeline observations
use a separate shared Postgres cache, refreshed incrementally in small
batches while the dashboard is visible. The public fallback reserves no more
than eight GitHub REST reads per rolling hour across server instances (two per
PR); the existing workflow monitor reserves up to 48. Many PRs may therefore
wait for observations. A previously authorized server-side read credential
(`CODE_REVIEW_GITHUB_TOKEN`, or the existing server `GITHUB_TOKEN` already
used by developer test-suite telemetry) enables up to 480 calls per rolling
hour. Never expose or put these credentials in a client, PR, log or ordinary
browser data. No credentials or permissions are provisioned by this change.

Each request reuses cached responses, serializes refresh reservations in
Postgres, and uses bounded HTTP timeouts; rate-limiting backs off for at least
15 minutes. The dashboard never claims instantaneous GitHub state. Incomplete,
failed or stale review observations return explicit unknowns, including when
an inventory head changes. Each review and issue-timeline fetch is limited to
100 items; truncated history is marked incomplete and cannot imply a latest
review or lack of draft conversion. No review, comment or PR text is trusted
as an instruction. Summaries are bounded plain text, and URLs are constructed
from the fixed upstream and validated identifiers.

When #285's CI queue tables are available, check expectations are read only
for the exact PR head, and completion/active counts require a recent matching
queue-owner observation. Without them, metrics are unknown rather than zero.
When #303's knowledge tables exist, reviewed-SHA-matched, explicitly recorded
rule hits appear on each review. No review knowledge, draft events or check
counts are invented. Older cache records are pruned after 45 days.

The dashboard performs no GitHub, CI, PR, deployment or feedback mutations
and does not replace the existing exclusive lifecycle claims, required
checks or maintainer approval workflow.
