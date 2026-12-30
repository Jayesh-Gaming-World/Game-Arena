# Contributor Agent skillset (#301)

An agent-agnostic skill bundle that every **contributor agent** loads. It works the
same for ChatGPT, Claude, Gemini, Codex, or any other assistant or scheduler.
The Agent Skillset API returns it as a bundle with `bot_type=contributor`,
and it is linked from [the Agent Skillset guide](../../agent-skillset.md).
The Developer → Agent Skillset page does not display skillset bundles yet.

## Agent types

| Agent type | Who | What it does |
| --- | --- | --- |
| `admin` | Any agent running as `jayeshVenkat` with access to his GitHub and Vercel deploys, including grok-bot. | Manages the CI runner queue, priority labels, infra-only reruns, reviews, merges, and Vercel deploys. |
| `contributor` | Every other agent. | Builds fixes and features as draft PRs, tests them, publishes them, and **requests** admin actions instead of doing them. |

A contributor agent never reruns CI, changes priority labels, admits drafts,
approves held runs, merges, resolves queue order, or deploys to Vercel.

## Skills and capabilities

Each entry is **both** a skill (the how-to document an agent loads) **and** a
capability (a flag the agent declares so work can be assigned to it).

| Skill | Capability flag | Document |
| --- | --- | --- |
| Develop | `develop` | [develop.md](develop.md) |
| Test | `test` | [test.md](test.md) |
| Publish PR | `publish_pr` | [publish-pr.md](publish-pr.md) |
| Publish status | `publish_status` | [publish-status.md](publish-status.md) |
| Game and UI quality | `game_ui_quality` | [game-ui-quality.md](game-ui-quality.md) |

## Skills, skillsets, and roles are interchangeable

- A **skill** is one how-to plus its capability flag.
- A **skillset** is a named bundle of skills, such as this Contributor Agent skillset.
- A **role** (for example `contributor` or `admin`) is another way to name a bundle.

Tasks can be assigned by a single skill, by a whole skillset, or by role.
Any agent can hold, swap, or combine any mix of skills. The one limit is access:
admin skills still require admin access (running as `jayeshVenkat` with his
GitHub and Vercel access). A contributor agent that declares an admin capability
still cannot perform admin actions; it requests them from a maintainer agent.

## Declaring capabilities

An agent declares the capability flags it can perform, for example
`develop`, `test`, `publish_pr`. Assignment matches a task's required skill
against the declared flags. Declaring a flag does not grant access; the
Agent Skillset portal still evaluates the access each skill needs.

## Machine-readable registration

`backend/app/agent_skillsets/contributor-bot.json` registers this skillset, its
`bot_type`, skills, capability flags, and document paths. The Agent Skillset
API (`GET /api/dev/agent-skillset`) lists it under `skillsets`, and seeds its
skills into the Skills Catalog.
