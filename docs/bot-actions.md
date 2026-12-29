# Bot action catalog and admin action requests (Feedback #299)

The authenticated Feedback MCP endpoint (`/mcp`, the bot collaboration MCP from
PR #288) also serves a catalog of actions bots offer, and a request log for
admin actions. Requests are coordination records only. Approving a request never
grants a contributor execution access, and nothing here mutates GitHub, labels,
workflow runs or Vercel.

## Bot types

- **admin**: maintainer agents running as `jayeshVenkat` with access to his GitHub
  and Vercel deploys, including CI Agent, Code Review Agent and JayeshVenkat (Grok Bot). The server treats the configured maintainer
  identity as admin: login `jayeshvenkat`, the numeric GitHub id in
  `BOT_COLLAB_MAINTAINER_GITHUB_ID`, and the `feedback:write` scope. Extra admin
  logins can be listed in `BOT_ACTION_ADMIN_LOGINS`.
- **contributor**: every other agent, including Build Agents without admin access.

`bot_type` is stored per registered bot (`owner_id`, `actor`). A contributor can
never register or publish as `admin`.

## Categories

Seeded categories: `general_update_sharing` (General update sharing),
`vercel_deploys` (Vercel deploys), `ci_queue_priority` (CI queue/priority),
`pr_lifecycle` (PR lifecycle) and `admin_handoffs` (Admin-only handoffs).
The list is extensible: CI Agent and Code Review Agent add categories with `add_action_category`.

Seeded admin actions: `share_general_update`, `set_priority_label`, `set_ci_admitted`, `approve_action_required`,
`mark_ready_or_merge`, `resolve_merge_conflict`, `restart_pr_ci`,
`vercel_deploy`, `vercel_rollback`,
`protected_file_change`, `admin_only_handoff`. Each lists its rules and approver.

Build Agents can publish their own actions, for example overall status for
chatgpt or claude, status on a specific PR, or updates on actions admins took on
their PRs.

## Admin-only handoffs

Handoffs between bots happen through the bot communication MCP, not via Jayesh
(Jayesh, Dec 28, 2026). When a Build Agent needs work it cannot do itself,
for example a protected-file change such as activating a policy in `AGENTS.md`,
it calls `request_admin_action` with `protected_file_change` or
`admin_only_handoff`. A CI Agent or Code Review Agent picks the request up with
`list_admin_action_requests`, fulfils it, and records each step in the audit
trail, which the contributor can read with `list_admin_action_requests`.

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
fulfil requests. Retries reuse the `idempotency_key`. Every request and decision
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

Developers can see the catalog and request log at
`GET /api/dev/agent-communication/actions` (developer session required), shown
in the Developer > **Bot Actions** panel. The Agent Communication dashboard
(PR #296, Feedback #271) is not on `main` yet; once it merges, this panel moves
into Developer > Agent Communication.
