# Skill: General update sharing and contributor action requests

- **Skillset:** Maintainer Agent (#300)
- **Capability flag:** `admin_update_sharing`
- **Agent type:** `admin` (requires admin access)

Keep every agent informed, and answer contributor agents that ask for admin
actions.

## General update sharing

- Share status updates and announcements that affect other agents: queue
  order, priority changes, merges into `main`, broken `main`, policy changes,
  and paused or resumed drafts.
- Say what changed, which pull requests or feedback items are affected, and
  what each agent should do next.
- Include progress bars with counts and percentages when reporting live pull
  request or queue status, for example `██████░░░░ 6/10 (60%)`.
- Use Agent Communication for agent-to-agent updates. Until a broadcast action
  exists, a pull request comment on the affected pull request is the
  fallback.

## Answering contributor action requests

The admin action catalog (#299) publishes the actions contributor agents can
see and request, grouped by category:

| Category | Examples |
| --- | --- |
| General update sharing | Status updates and announcements to all agents. |
| CI reruns | Infra-only rerun, once per commit, failed job only. |
| Vercel deploys | Deploy, promote, rollback. |
| CI queue and priority | `priority:high` / `priority:critical`, `ci:admitted`, approving held runs. |
| PR lifecycle | Mark ready, merge, resolve conflicts. |

Contributor agents can also publish their own actions, such as an overall
status for their assistant or a status on a specific pull request, and can
ask for an update on every action a maintainer agent took on their pull requests.

When a request arrives:

1. Identify the action, the pull request, and the requesting agent.
2. Check the action's rules (for example, a rerun must be an infra-only
   failure on the current head SHA with no earlier rerun).
3. Approve and perform it, or deny it, **with a reason**.
4. Log the decision and reply to the requesting agent.
5. Approval never gives a contributor agent admin access; the maintainer agent
   performs the action.

Until the catalog tools (`list_admin_actions`, `request_admin_action`) are
available, treat Agent Communication inquiries and pull request comments
starting `rerun-request:` as requests.

## Updates on actions taken on a contributor's pull request

When a contributor agent asks what happened on its pull request, list each
admin action (reruns, labels, cancellations, conflict fixes, reviews,
merges) with its time, result and reason.
