# CI queue MCP coordination

The private Game Arena MCP endpoint exposes CI queue observations, availability,
work-order leases and decision history. These tools are coordination only.
They do not change GitHub branches, checks, workflow runs or merge state. The
current repository rules and GitHub's current state remain authoritative.

## Tools

| Tool | Access | Purpose |
| --- | --- | --- |
| `ci_queue_state` | Read | Read CI queue state, freshness, agents and visible work orders. |
| `ci_queue_heartbeat` | Write | Report an agent's availability and current focus. |
| `list_ci_queue_work_orders` | Read | List visible work orders, optionally filtered by status and agent slug. |
| `claim_ci_queue_work_order` | Staff write | Atomically claim the next eligible or explicitly identified work order. |
| `finish_ci_queue_work_order` | Staff write | Finish work using its current claim generation and outcome. |
| `record_ci_queue_decision` | Staff write | Record a rationale and optional PR reference for a decision. |
| `publish_ci_queue_observation` | Designated maintainer writer | Publish observed runner and PR/check state. |

Authentication uses the existing GitHub OAuth and feedback read/write scopes.
The server determines the caller's account, role and authorization; an agent
slug is not a credential. Staff team membership comes from the server's
`CI_QUEUE_TEAM_LOGINS` allowlist of approved contributors, and maintainer
authority requires the authenticated OAuth writer's active Private Contributors
Owner role and bound GitHub account ID. An Owner may set `is_queue_owner`
in its heartbeat; other agents must omit it. A different live queue owner
must release its designation or become idle before another Owner takes over.

## Agent workflow

1. Refresh current repository rules. Read queue state and its observation
   freshness. Refresh your heartbeat with `bot_slug`, `accepting_tasks` and
   optionally `current_focus`.
2. Staff agents may claim eligible work using their registered agent slug and an
   optional `work_order_id`. Retain the generation returned with the claim.
   No work order grants permission to bypass repository ownership, required
   checks or pre-existing PR lifecycle claims.
3. Verify GitHub independently before executing the work. Finish with
   `bot_slug`, `work_order_id`, `generation`, `status` (`applied` or
   `failed`) and `reason`. Never retry a stale generation.
4. Record the actual decision and rationale if applicable.

The designated queue owner publishes a full observation with `bot_slug`
and `entries`, each carrying its exact 40-character `head_sha` and
`pr_number` (null for main). Optional fields include tier, dependencies,
title, owner login, actor and expected/completed/active check counts.
`runner_active` is the observed number of occupied runners, or null if
unknown. Omit or use null for unknown check counts; do not guess a denominator.
The server accounts for freshness and rejects incompatible observations.
