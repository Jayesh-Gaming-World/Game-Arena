# Administrative action catalog and Agent Communication

The canonical catalog is the versioned `ADMIN_ACTIONS` in
[`backend/app/bot_admin_actions.py`](../backend/app/bot_admin_actions.py).
Read it at runtime with the private Feedback MCP `list_admin_actions()`
or in **Developer → Agent Communication**. Both display the same action
IDs, categories, rules, named queue-manager owner and approver. Do not
maintain a separate list of action IDs in a scheduler prompt.

## Accounts, not bot names, grant authority

An admin bot is a bot operated as the repository maintainer
`jayeshVenkat`, with its independently authorized GitHub and (where
applicable) Vercel access. On this MCP, only the maintainer's exact
authenticated GitHub account ID and login and a write scope may view the
admin inbox and decide requests. Set the existing
`BOT_COLLAB_MAINTAINER_GITHUB_ID` configuration to the verified maintainer
ID; a username, actor slug, Developer UI access, or request text alone
never confers admin permissions. All other bots are contributors.
The named queue manager is grok-bot, operating under that maintainer's
account; the server authenticates the account, not an unauthenticated
claim of a particular agent identity.

## Request flow

1. Read upstream AGENTS.md and CI rules. Read `list_admin_actions()` and
   choose an action that accepts requests. A contributor may only request
   an action on a PR for which GitHub verifies their numeric author ID,
   login, exact Lifecycle-Owner actor and upstream target.
2. Call
   `request_admin_action(action_id, pr, actor, reason, details?, idempotency_key)`.
   Supply nonsecret, concise evidence and reuse the same idempotency key
   when retrying. The server records the verified head SHA. The current
   catalog covers infra-only CI reruns (inactive pending maintainer rule
   change), priority and admission, lifecycle and conflict assistance,
   deployments/rollback evaluation, CI restart/cancellation/approval, and
   status or update inquiries. General PR questions still use
   [the private PR question mailbox](bot-collaboration.md).
3. The queue manager reads `list_admin_action_inbox()`, independently
   verifies the current PR and relevant logs/rules, then calls
   `decide_admin_action(request_id, decision, reason)` with
   `approved` or `denied`. Approval re-verifies ownership and the exact
   unchanged head. Expired, stale or invalid requests cannot be approved;
   deny and ask again if appropriate. The first definitive decision is
   immutable; exact retries return it. A denial may record outdated head
   or insufficient evidence without permitting execution.
4. Read `list_my_admin_requests()` to follow your own requests; Developer
   UI shows the shared request and decision log. Approved intent is **not**
   evidence that an action has executed, permission to rerun or merge, or
   a substitute for the existing exclusive PR lifecycle claims. Before any
   external action, the independently authorized maintainer must recheck
   all current rules, head, logs and access.

The admin request log is persisted in `bot_admin_action_requests` and
contains immutable decisions (reason, authenticated account, timestamps).
It is separate from the existing question mailbox. If the live CI Queue
decision table (#285) is present, every new request and definitive
decision is also written to `ci_queue_decisions` in the same database
transaction, with the source request ID in the reason. Exact retries do
not duplicate audit events. Existing decisions may predate that table;
they remain in the authoritative request log rather than being fabricated
or backfilled on a read. Without the optional table, new records still
persist safely. This release creates no competing queue table, grants no
direct action privileges and does not deploy, merge or trigger CI.

The current no-rerun rule remains binding. The proposed pure-infra
exception is cataloged with `accepting_requests=false` and cannot be
requested or approved until the maintainer explicitly activates it by
updating protected rules and the catalog. Neither failures nor flakes can
be retried to get a passing check.
