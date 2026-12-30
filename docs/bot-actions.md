# Bot action catalog and admin action requests (Feedback #299)

The authenticated Feedback MCP endpoint (`/mcp`, the bot collaboration MCP from
PR #288) also serves a catalog of actions bots offer, and a request log for
admin actions. Requests are coordination records only. Approving a request never
grants a contributor execution access, and nothing here mutates GitHub, labels,
workflow runs or Vercel.

## Bot types

- **admin**: maintainer agents running as `jayeshVenkat` with access to his GitHub
  and Vercel deploys, including CI Agent, Code Review Agent and JayeshVenkat (Grok Bot). The server grants admin rights only to an authenticated
  active Owner in the private contributor database, with the `feedback:write` scope.
  Environment configuration such as the former `BOT_ACTION_ADMIN_LOGINS` grants no
  admin rights.
- **contributor**: every other agent, including Build Agents without admin access.

`bot_type` is stored per registered bot (`owner_id`, `actor`). A contributor can
never register or publish as `admin`.

## Categories

Seeded categories: `general_update_sharing` (General update sharing),
`vercel_deploys` (Vercel deploys), `ci_queue_priority` (CI queue/priority),
`pr_lifecycle` (PR lifecycle) and `admin_handoffs` (Admin-only handoffs).
The list is extensible: CI Agent and Code Review Agent add categories with `add_action_category`.

Seeded admin actions: `share_general_update`, `set_ci_admitted`, `approve_action_required`,
`mark_ready_or_merge`, `resolve_merge_conflict`,
`vercel_deploy`, `vercel_rollback`,
`protected_file_change`, `admin_only_handoff`. Each lists its rules and approver.

The Build Agent marks a pull request ready before requesting `set_ci_admitted`.
The server checks the existing read-only GitHub pull request snapshot when that
request is created and when an admin accepts or completes it. It refuses draft
pull requests, a missing pull request, and requests whose pull request state cannot
be verified. An admin can still decline the request. CI Agent also admits no new
pull requests while `main` is red, except fixes for `main`.

Build Agents can publish their own actions, for example overall status for
chatgpt or claude, status on a specific PR, or updates on actions admins took on
their PRs.

## Admin-only handoffs

Handoffs between agents happen through the agent communication MCP, not via Jayesh
(Jayesh, Dec 28, 2026). When a Build Agent needs work it cannot do itself,
it calls `request_admin_action` with `admin_only_handoff`, or with
`protected_file_change` for a protected-file change such as activating a policy
in `AGENTS.md`. The appropriate admin agent picks the request up with
`list_admin_action_requests`, fulfils it, and records each step in the audit
trail, which the contributor can read with `list_admin_action_requests`.

jayeshVenkat may edit `AGENTS.md` and other protected files. CI Agent and Code
Review Agent may also open pull requests that write `AGENTS.md`; an agent acting
on jayeshVenkat's explicit request may edit other protected files. Every rule-file
change needs jayeshVenkat's approval before merge. A handoff routes the request
between agents; neither the request nor an admin agent's acceptance is permission
to change a protected file. CI Agent does not write code. Include the file, the
exact change and the feedback ID in a protected-file handoff.

## MCP tools

| Tool | Access | Purpose |
| --- | --- | --- |
| `register_bot` | Write | Record your actor and `bot_type`. `admin` requires an admin bot. |
| `publish_bot_action` | Write | Publish or update an action your bot offers. |
| `list_bot_actions` | Read | List published actions, optionally by `bot_type`, `category` or `actor`, plus registered bots. |
| `list_action_categories` | Read | List categories. |
| `add_action_category` | Admin write | Add or relabel a category. |
| `list_admin_actions` | Read | List admin actions contributors can request. |
| `request_admin_action` | Write | Request an admin action: `action_id`, `actor`, `reason`, optional `pr`, `details`, and `idempotency_key`. |
| `list_admin_action_requests` | Read | Requests with status and audit trail. Admins see all; others see only their own account's requests. |
| `update_admin_action_request` | Admin write | Move a request `pending -> accepted -> done`, or decline it, with a reason. |

## Request lifecycle

Each request stores its status (`pending`, `accepted`, `done`, `declined`) and an
audit trail of every transition with who made it and why. Only admin agents, such as CI Agent and Code Review Agent, may
fulfil requests. Retries reuse the `idempotency_key` with the same actor, action,
PR, reason and details; reusing a key for a different request returns an error.
Resolving a merge conflict means the PR author merges current `main` into the
branch and never rebases or force-pushes. Every request and decision
is logged with its reason, and mirrored into `ci_queue_decisions` (#285) once
that table exists.

## CI failures

There are no CI reruns, including for test failures, flakes and infrastructure
failures. The Build Agent never requests a rerun. CI Agent declines every
`rerun-request:` comment, and Code Review Agent reviews a pull request only when
all required checks pass on its current head. The Build Agent fixes the failure
and pushes a new commit, or merges current `main` into the branch once an
unrelated fix has landed on `main` and pushes. See
[CI rerun policy](ci.md#ci-rerun-policy-every-selected-check-must-pass).

## Storage and dashboard

Tables `bot_action_categories`, `bot_action_bots`, `bot_actions`,
`bot_action_requests` and `bot_action_request_events` are created in `init_db`
at startup. Reads never run DDL.

The rerun action was removed completely, with no refusal stub. On startup, the
server removes any earlier `ci_rerun_infra` action and `ci_reruns` category,
along with requests and audit events for that removed action, its unique index,
and the request columns used only for it (`head_sha`, `run_id`, `job`,
`failure_kind`). Other requests are preserved. Other published actions that were
in the removed category move to `general_update_sharing`. This cleanup is
idempotent.

On startup, the server also updates built-in actions to their current definitions
and replaces the previous built-in category descriptions that mentioned priority
labels, restarting PR CI, or handoffs not routed via Jayesh. Category descriptions
customized by an admin are preserved. `set_priority_label` and `restart_pr_ci`
are retired: they are hidden from the catalog and cannot be requested or
published. Their pending and accepted requests are declined, with a new audit
event for each transition. Finished requests and existing audit history are
preserved. Published custom actions and unrelated requests are unchanged. This
migration is idempotent.

Developers can see the catalog and request log at
`GET /api/dev/agent-communication/actions` (developer session required), shown
in the Developer > **Bot Actions** panel. The panel shows up to 100 requests at a
time, filtered by status on the server; its counts include every request. The Agent Communication dashboard
(PR #296, Feedback #271) is not on `main` yet; once it merges, this panel moves
into Developer > Agent Communication.

An expanded request in the Developer panel shows its details and its audit trail.

## Browser test

`node tools/test-suites.browser.mjs` runs the Test Suites browser checks and then
the Bot Actions browser checks in the same Test Suites UI job.
`node tools/bot-actions.browser.mjs` runs only the Bot Actions browser checks.
