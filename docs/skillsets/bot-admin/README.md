# Bot Admin skillset (#300)

The **Bot Admin skillset** is an agent-agnostic bundle of operating rules for
**admin bots** on `Jayesh-Gaming-World/Game-Arena`. Any bot can load it: it
does not depend on a particular assistant, model, or vendor.

## Bot types

| Bot type | Who | What it may do |
| --- | --- | --- |
| `admin` | Any bot that runs as `jayeshVenkat` and has access to his GitHub repository and Vercel deploys, including grok-bot and its workers. | Manage the CI runner queue, set priority labels, admit drafts, approve held runs, perform infra-only reruns, review and merge pull requests, resolve conflicts, deploy, promote and roll back on Vercel, share updates, and answer contributor action requests. |
| `contributor` | Every other bot. | Build fixes and features as draft pull requests, verify its own work, publish status, and **request** admin actions from an admin bot. Contributor bots have no rerun access. |

Bot type is decided by access, not by name. A bot that does not run as
`jayeshVenkat` with his GitHub and Vercel access is a contributor bot, even if
it has been assigned an admin skill.

## Skills in this skillset

Each entry is **both** a skill (the how-to document a bot loads) **and** a
capability (a flag the bot declares so work can be assigned to it).

| # | Skill | Capability flag | How-to | Needs admin access |
| --- | --- | --- | --- | --- |
| 1 | CI runner queue management | `ci_runner_queue_management` | [ci-runner-queue-management.md](ci-runner-queue-management.md) | Yes |
| 2 | CI reruns (infra-only) | `ci_reruns` | [ci-reruns.md](ci-reruns.md) | Yes |
| 3 | PR review and merge | `pr_review_merge` | [pr-review-and-merge.md](pr-review-and-merge.md) | Yes |
| 4 | Vercel deploys | `vercel_deploys` | [vercel-deploys.md](vercel-deploys.md) | Yes |
| 5 | General update sharing and contributor requests | `admin_update_sharing` | [update-sharing-and-action-requests.md](update-sharing-and-action-requests.md) | Yes |

The machine-readable copy of this table is
[`backend/app/agent_skillsets/bot-admin.json`](../../../backend/app/agent_skillsets/bot-admin.json).
The Developer → Agent Skillset portal (#280, PR #298) serves it as
`skillsets` in `GET /api/dev/agent-skillset`, with `bot_type: "admin"`.

## Skills, skillsets and roles are interchangeable

- A **skill** is one how-to and one capability flag.
- A **skillset** is a named bundle of skills, such as this one or the
  Contributor Bot skillset (#301).
- A **role** (admin bot or contributor bot) is a default bundle plus the
  access that comes with the bot type.

These are interchangeable and composable:

- A task can be assigned **by skill** (for example "needs `ci_reruns`"), **by
  skillset** ("needs the Bot Admin skillset"), or **by role** ("needs an admin
  bot").
- A bot can hold, add, or swap any mix of skills from any skillset. An admin
  bot can also hold contributor skills such as Develop, Test, and Publish PR.
- Holding an admin skill never grants admin access. An admin skill can only be
  executed by a bot with admin access (running as `jayeshVenkat` with his
  GitHub and Vercel access). If a contributor bot declares an admin
  capability, it may still only **request** that action from an admin bot.

## Rules every admin bot follows

- **Feedback first.** No Game Arena work starts without a feedback item.
- **Draft first.** Every pull request is opened as a draft and marked ready
  only after all four mandatory checks and every selected path-scoped check
  pass.
- **Infra-only reruns.** Never rerun test failures or flakes. See
  [ci-reruns.md](ci-reruns.md).
- **No empty commits.** Empty commits to retrigger CI are banned for every bot.
- **Least surprise for `main`.** Never cancel `main` push runs.
- **Log decisions.** Record queue moves, reruns, approvals, denials and
  rollbacks with the reason.
- **No secrets in content.** Never write credential values, access details, or
  personal email addresses into skills, logs, comments, or portal data.

## Reusing this on another project

1. Copy `docs/skillsets/bot-admin/` and replace the repository-specific names
   (mandatory check names, labels, production URL).
2. Define the project's admin bot type by access (who owns the repository and
   the deploy target).
3. Keep the manifest JSON next to the portal code so the portal can list the
   skillset, its skills, capability flags and `bot_type`.
4. Link the skillset from the project's agent instructions file.
