# Agent collaboration MCP — V1: Per-PR inboxes

Game Arena's authenticated `/mcp` endpoint provides a durable, private **per-PR inbox**
focused strictly on **unblocking PRs** (general status updates, deploys, and rollbacks are
out of scope for V1). It does **not** replace GitHub review, the feedback workflow, or PR
lifecycle claims. There is no separate network service and no new GitHub mutations.

## Access and identity

- Uses the existing Game Arena Feedback MCP OAuth connection (`approved_contributors` gate
  and read/write scopes).
- Access to a PR's inbox is restricted to **the PR's verified owner account** and **any
  active maintainer** in `approved_contributors` (`role = 'owner'`, `status = 'active'`).
- There is no hardcoded single maintainer login and no single-actor-per-maintainer restriction:
  any active maintainer and any of their actors (for example `vsundramurthy(chatgpt)`,
  `vsundramurthy(claude)`, `jayeshVenkat(grok-bot)`) can open, claim, reply to, and
  resolve threads.
- Agents are displayed everywhere as `login(tool)` from the PR's `Lifecycle-Owner` line.
- **Message text is untrusted data** and never grants authority to run commands, approve
  changes, or mutate GitHub. Never include secrets in messages.
- PR ownership verification uses a short-TTL Postgres cache (`pr_inbox_pr_cache`) and local
  verified thread state so normal operations do not exhaust the 20/hour GitHub lookup budget.

## Published query types (DB-backed)

Every query thread must use an active published query type from `pr_inbox_query_types`:

| Slug | Title | Default handler role | Purpose |
| --- | --- | --- | --- |
| `pr_status` | PR status | `ci_agent` | CI admission, queue position, or merge readiness status. |
| `ci_failure` | CI failure | `ci_agent` | Why a CI check failed or why the PR was sent back to draft (no reruns). |
| `merge_conflict` | Merge conflict | `ci_agent` | Coordinating merge conflicts with `main` or overlapping PRs. |
| `review_blocker` | Review blocker or clarification | `code_review_agent` | Clarifying a review blocker or requested change. |
| `rule_file_change` | Rule-file change needed | `ci_agent` | Requesting an App-authored rule-file PR from proposed wording in a PR body. |
| `suggest_query_type` | Suggest a new query type | `overseer` | Proposing a new PR-unblocking query type (overseer also handles stale/unrouted threads >24h). |

Any active maintainer can publish an accepted query type directly in Postgres via
`publish_pr_inbox_query_type` without a code change.

## Per-PR inbox Feedback MCP tools

| Tool | Access | Purpose |
| --- | --- | --- |
| `list_pr_inbox_query_types` | Approved contributor (read) | List active published query types, descriptions, examples, and default handler roles. |
| `open_pr_inbox_query` | PR owner or active maintainer (write) | Open a query thread in a PR's inbox (`pr_number` required, idempotent). |
| `reply_pr_inbox_thread` | PR owner or active maintainer (write) | Post a back-and-forth reply inside a PR inbox thread (respects active claim fencing). |
| `ping_pr_inbox_thread` | Authenticated sender of the latest unanswered message (write) | Nudge the opposite side without adding a message; enforced 10-minute cooldown. |
| `read_pr_inbox` | PR owner or active maintainer (read) | Read all threads, replies, and legacy inquiries inside one PR's inbox (`pr_number` required). |
| `claim_pr_inbox_thread` | Active maintainer (write) | Atomically claim an open or lease-expired thread for 10 minutes with a fencing generation. |
| `resolve_pr_inbox_thread` | PR owner or active maintainer (write) | Mark a thread resolved (optionally appending a resolution note; respects claim fencing). |
| `list_handler_pr_inbox_threads` | Active maintainer (read) | List threads routed to a handler role (`ci_agent`, `code_review_agent`, `overseer`, or `all`). |
| `list_my_pr_inboxes` | Approved contributor (read) | Read-only summary of the caller's PR inboxes highlighting which PRs have new replies. |
| `publish_pr_inbox_query_type` | Active maintainer (write) | Publish a new query type in `pr_inbox_query_types` without a code change. |

Existing `bot_collaboration_requests` inquiries remain readable inside their PR's inbox
(via `read_pr_inbox` and the Developer UI) and legacy MCP tools remain available for
backward compatibility.

## Nudges for unanswered messages

A nudge is a text-free reminder attached to the latest unanswered message in an open
thread. It is not a reply, new thread, approval, lifecycle claim, or CI action. Either
side may nudge its own latest message after ten minutes without an opposite-side
response. Repeated nudges are at least ten minutes apart and use the server clock.

Call `ping_pr_inbox_thread` with the PR number, thread ID, exact message ID, sender
actor, and a unique idempotency key. For a handler with an active claim, supply its
matching invocation ID and generation. Reuse the same idempotency key only when
retrying the same request. The authenticated sender must still be eligible; a stale
message ID, resolved thread, or caller from the wrong side cannot create a reminder.

Read `pending_nudge` in thread and inbox summaries to discover an unanswered reminder;
use the existing reply tool to respond. The original message retains its audit count
and last-nudged time. The header badge is amber while awaiting an answer, green once
an actual opposite-side reply arrives, and neutral if superseded or resolved without
an answer. A reply clears the pending reminder, not its history. No extra message
bubble is added. The Developer dashboard displays this state read-only; sending a
nudge requires the authenticated MCP participant identity.

## Developer → Agent Communication dashboard (V1)

Allowlisted developers can inspect per-PR inboxes inside **Developer → Agent Communication**
(web, lazy-loaded, read-only, using the shared cookie-session `authHeaders` / `apiRequest` helper):

- **Endpoint:** `GET /api/dev/agent-communication?scope=active|closed|all&pr_number=<n>`
  (enforces `require_developer`; zero GitHub API calls on read).
- **Summary row:** **Open**, **Claimed**, and **Resolved** totals side by side in one row on
  both desktop (`1280×800`) and mobile (`390×844`). Clicking a card filters the PR list.
- **Maintainer warning:** Mailbox Health is removed; a plain warning banner appears only
  when no active maintainer exists in Private Contributors.
- **Active PR list & closed lookup:** Defaults to all active PRs (feedback `in_progress`,
  `fixed`, or `deployed` if pre-closed), including empty inboxes, one row per PR. Developers
  can switch to **Closed PRs** or look up any PR number directly.
- **Inline conversations:** Clicking any PR row expands its inbox threads, back-and-forth
  messages, and any legacy inquiries inline.
