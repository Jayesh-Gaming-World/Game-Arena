# Developer → Agent Skillset (V1)

**Developer → Agent Skillset** is a Developer-only portal that shows which skills are assigned to each agent/actor and whether that agent actually has the access required to execute each skill.

It is web-only and lazy-loaded from the Developer menu, so players never download it. Every API route is gated by `require_developer`: `401` without a session and `403` for signed-in accounts that are not allowlisted developers.

## What it shows

- **KPI cards:** Total Skills, Tracked Agents, Ready Assignments, and Access Gaps (partial + blocked assignments). The cards are clickable filters.
- **Agent Assignments (default tab):** one row per agent (`<GitHub login> / <actor>`) with its assigned skills as pills colored by execution readiness:
  - **Ready**: every required capability is granted.
  - **Partial**: nothing is missing, but at least one required capability is unknown (for example, not attested yet).
  - **Blocked**: at least one required capability is missing.
  Expanding an agent opens a drawer with each skill's capability checklist, labelled **Runtime** (checked live) or **Attested** (confirmed by a developer), the exact missing access, and a remediation hint. The drawer also has one-click Assign / Unassign and inline toggles for admin-attested capabilities (unknown → granted → missing → unknown).
- **Skills Catalog:** every skill with its category, description, required capability badges, and assigned / ready / partial / blocked counts, plus a New / Edit / Delete skill panel.
- Filters: Agent, Readiness, Category, and Search.

## Data model (Neon Postgres)

Created and seeded idempotently at startup by `init_agent_skillset()` from `backend/app/schema_registry.py` as part of database initialization. Read paths never run DDL.

| Table | Key | Columns |
| --- | --- | --- |
| `agent_skills` | `id` (slug) | `name`, `description`, `category` (`ci_cd`, `pr_review`, `verification`, `collaboration`, `operations`), `required_capabilities` (JSONB array), `portable`, `created_at`, `updated_at` |
| `agent_skill_assignments` | (`bot_key`, `skill_id`) | `assigned_by`, `assigned_at`, `enabled`. Unassigning sets `enabled = FALSE`, so the default seed never re-enables it. |
| `agent_capability_grants` | (`bot_key`, `capability_key`) | `status` (`granted`, `missing`, `unknown`), `source` (`admin_attested`), `notes`, `updated_by`, `updated_at` |

`bot_key` is `<github_login_lower>/<actor>`, for example `jayeshvenkat/grok-bot`.

Default seeded skills:

| Skill | Required capabilities |
| --- | --- |
| `separate-pr-per-feedback` | `approved_contributor`, `feedback_mcp`, `github_pr_write` |
| `pr-review-auto-merge` | `approved_contributor`, `github_pr_write`, `feedback_mcp`, `maintainer_review_role` |
| `post-merge-visual-verification` | `approved_contributor`, `feedback_mcp`, `browser_visual_verify` |
| `github-runner-queue-management` | `approved_contributor`, `github_actions_write`, `github_pr_write` |
| `bot-collaboration-inquiries` | `approved_contributor`, `bot_collab_mcp` |
| `require-feedback-item-for-all-work` | `approved_contributor`, `feedback_mcp` |

`jayeshvenkat/grok-bot` starts with these six skills assigned.

## Agent discovery

Agents are discovered from:

- known active actors (`jayeshvenkat/grok-bot`);
- `approved_contributors` (an approved account with no observed actor appears as `<login>/unspecified`);
- `pr_lifecycle_jobs` (`owner_login`, `actor`);
- `bot_collaboration_requests` (`requester_login`, `actor`);
- `feedback` and `private_feedback` actor slugs, when the reporter or fixer name ends in `(GitHub)`;
- any agent that has an assignment or capability attestation.

Missing tables are skipped, so the portal still loads on a fresh database.

## Access evaluation

| Capability | Provenance | How it is evaluated |
| --- | --- | --- |
| `approved_contributor` | Runtime | Active row in `approved_contributors`. Revoked → missing; not listed → unknown. |
| `feedback_mcp` | Runtime | Same approved-contributor gate that guards Feedback MCP. |
| `bot_collab_mcp` | Runtime | Approved contributor **and** at least one active Owner role in `approved_contributors`. |
| `maintainer_review_role` | Runtime | The account is the active owner in `approved_contributors`. |
| `github_pr_write` | Admin-attested | `agent_capability_grants`; unknown until a developer attests it. |
| `github_actions_write` | Admin-attested | `agent_capability_grants`. |
| `browser_visual_verify` | Admin-attested | `agent_capability_grants`. |

Custom capability keys added to a skill are treated as admin-attested.

The portal never stores or returns tokens, secrets, or credential values. It only records a status and who attested it.

## API

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/api/dev/agent-skillset` | Summary, capabilities, skills with counts, and agents with assignments and readiness. |
| POST | `/api/dev/agent-skillset/skills` | Create a skill (`409` if the id exists). |
| PATCH | `/api/dev/agent-skillset/skills/{skill_id}` | Edit a skill. |
| DELETE | `/api/dev/agent-skillset/skills/{skill_id}` | Delete a skill and its assignments. A deleted default skill is re-seeded on the next startup. |
| PUT | `/api/dev/agent-skillset/assignments` | `{ bot_key, skill_id, enabled }` assigns or unassigns. |
| PUT | `/api/dev/agent-skillset/capabilities` | `{ bot_key, capability_key, status, notes? }` attests an admin-attested capability. Runtime capabilities return `422`. |

Every write returns the refreshed overview.

## Files

- Backend: `backend/app/dev_agent_skillset.py`, wired in `backend/app/dev_control_routes.py` (API routes) and `backend/app/schema_registry.py` (database tables and seed).
- Frontend: `client/src/dev/AgentSkillsetPage.web.tsx`, `AgentSkillsetPage.tsx` (native stub), `agentSkillset.css`, `agentSkillsetModel.ts`, `agentSkillsetApi.ts`, and the **Agent Skillset** entry in `DeveloperTools.tsx`.
- Tests: `backend/tests/test_dev_agent_skillset.py` and `tools/agent-skillset.browser.mjs` (desktop 1280×800, mobile 390×844, landscape 844×390), run by the Browser tests workflow.

## Maintainer Agent skillset

See the [Maintainer Agent skillset](skillsets/bot-admin/README.md).

## Reusing this on another project

1. Copy the backend module and create the three tables at startup, not on reads.
2. Seed the skills that project actually uses, with their required capability keys.
3. Map each capability to either a runtime check (database or environment config) or an admin attestation.
4. Gate every route with the project's developer-only dependency, and keep secrets out of responses.
5. Lazy-load the page from the developer menu and add a browser suite for desktop, mobile portrait, and mobile landscape that asserts no header overlap and no horizontal overflow.

## Skillsets and agent types (#301)

Skillset bundles are JSON manifests in `backend/app/agent_skillsets/`, one file per
bundle. `GET /api/dev/agent-skillset` returns them as `skillsets`, each with
`bot_type` (`admin` or `contributor`), its skills, and the `capabilities`
flags agents declare, plus `bot_types`. Each skill in a bundle is also seeded
into `agent_skills` (the Skills Catalog) without assigning it to any agent.

The [Contributor Agent skillset](skillsets/contributor-bot/README.md)
(`backend/app/agent_skillsets/contributor-bot.json`) is the first bundle.

Additional routes: `GET /api/dev/agent-skillset/skillsets` lists every bundle,
and `GET /api/dev/agent-skillset/skillsets/{skillset_id}` returns one bundle
(`404` if unknown). Both are developer only.
