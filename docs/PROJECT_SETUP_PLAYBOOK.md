# Project setup playbook

This playbook describes how Game Arena is built, governed and automated, so
that a new project can be set up the same way. It is written for people and
for any AI coding assistant (Claude, ChatGPT, Gemini, Maintainer Agent, Codex or
another assistant). Every assistant and every person follows the same rules.

It is grounded in the files on `main` of
[`Jayesh-Gaming-World/Game-Arena`](https://github.com/Jayesh-Gaming-World/Game-Arena).
When this playbook and a rule file disagree, the rule files win:
[AGENTS.md](../AGENTS.md), [CONTRIBUTING.md](../CONTRIBUTING.md),
[docs/feedback-mcp.md](feedback-mcp.md), [docs/ci.md](ci.md) and
[docs/agent-hooks.md](agent-hooks.md).

Placeholders such as `<ENV_VAR_NAME>`, `<YOUR_WEBHOOK_URL>`,
`<owner>/<repo>` and `<production-url>` stand for values you supply.
Never commit or paste real secrets, tokens, webhook URLs or personal email
addresses into the repository, pull requests, feedback items or chat.

## Contents

1. [Stack and architecture overview](#1-stack-and-architecture-overview)
2. [Neon Postgres and Feedback MCP setup](#2-neon-postgres-and-feedback-mcp-setup)
3. [Private Contributors governance (public vs. private repo)](#3-private-contributors-governance-public-vs-private-repo)
4. [GitHub Actions CI and PR governance](#4-github-actions-ci-and-pr-governance)
5. [Multi-human and multi-AI PR lifecycle contract](#5-multi-human-and-multi-ai-pr-lifecycle-contract)
6. [Automated PR review and auto-merge webhook agent](#6-automated-pr-review-and-auto-merge-webhook-agent)
7. [Vercel Pro and environment configuration](#7-vercel-pro-and-environment-configuration)
8. [Local development (Docker) and cloud execution](#8-local-development-docker-and-cloud-execution)
9. [Quick-start bootstrap checklist](#9-quick-start-bootstrap-checklist)

## 1. Stack and architecture overview

| Piece | Role in Game Arena |
| --- | --- |
| GitHub repository | Source of truth for code, rules (`AGENTS.md`, `CONTRIBUTING.md`) and CI (`.github/workflows/`). Pull requests target `main`. |
| Neon Postgres | Stores application data, the feedback tables and the `approved_contributors` allowlist. Connected through `DATABASE_URL`. |
| Vercel (Pro) | Hosts the FastAPI backend and the exported web app. Only `main` is deployed automatically (see [section 7](#7-vercel-pro-and-environment-configuration)). |
| Feedback MCP | Remote MCP server at `<production-url>/mcp` with GitHub OAuth. Lets approved contributors' assistants read, file, triage and close feedback without database credentials. |
| GitHub Actions | Required pull request verification: `enforce-rules`, `security`, `game-performance` and `watchdog`. |
| Review and auto-merge agent | A maintainer agent started by a GitHub `pull_request` webhook. It reviews non-draft pull requests and merges only when satisfied. Its review/gate routine also auto-closes pull requests from unapproved or revoked authors and syncs `actor:<slug>` labels from the `Lifecycle-Owner` line. |
| Cloud execution box (optional) | A persistent Linux machine where agents clone the repo, run tests, push branches and resolve merge conflicts while the owner's laptop is closed. |

Game Arena itself is a FastAPI backend (`backend/app/`) that serves an Expo
web build (`client/`) from `web/`. A new project can use a different
application stack; the governance pieces below do not depend on it.

## 2. Neon Postgres and Feedback MCP setup

### 2.1 Database

1. Create a Neon project and database. Copy the pooled connection string into
   the Vercel environment variable `DATABASE_URL` (Production). Never commit it.
2. The backend creates and migrates its tables idempotently on startup
   (`CREATE TABLE IF NOT EXISTS` and `ALTER TABLE ... ADD COLUMN IF NOT EXISTS`),
   so a fresh database needs no separate migration tool.

### 2.2 Feedback tables

Feedback is defined in `backend/tools/feedback.py`. There are two tables with
the same shape: `feedback` (public/guest reports) and `private_feedback`
(restricted reports, created with `LIKE feedback`).

| Column | Purpose |
| --- | --- |
| `id SERIAL PRIMARY KEY` | Feedback ID referenced as `` Feedback: `#<id>` `` in pull requests. |
| `kind`, `message`, `platform`, `source` | Report type, text, platform (`web`, `android`, `ios`) and origin (`arena`, `game`, `mcp`). |
| `reporter` | Who filed the report, written as `<name> (<Provider>)`. |
| `status` | `open`, `in_progress`, `fixed`, `deployed` or `closed`. |
| `priority` | `P0` to `P3` (default `P2`). |
| `pr_details`, `implementation` | Pull request link/merge commit and a short summary of what was done. |
| `client_build`, `server_build`, `reported_game` | Build and game of origin. |
| `scope` | `all_games`, `multiplayer`, `arena_shell` or `single_game`. |
| `game` | Structured game slug, e.g. `fast_hoops`. |
| `tags TEXT[]` | Short lowercase tags. |
| `learning` | One reusable design or engineering rule. |
| `fixer`, `in_progress_at` | Who marked the report in progress, and when (UTC). |
| `created_at` | Creation time. |

Separate `reporter_actor` and `fixer_actor` columns (which AI actor or human
filed and fixed a report) are planned in feedback #186 and are **not** on
`main` yet. Until they exist, the actor is recorded in the pull request's
`Lifecycle-Owner` line and `actor:*` label. When they are added, use the same
kebab-case actor slugs.

**Reporter formatting.** Write the reporter with the account provider in
parentheses, for example `jayeshVenkat (GitHub)` or `<Name> (Google)`.
`create_feedback` adds `(GitHub)` automatically when no provider is given.
Accepted tags are `(Google)`, `(Facebook)`, `(GitHub)` and `(Apple)`.

### 2.3 Approved contributors table

Defined in `backend/app/contributors.py`:

```sql
CREATE TABLE IF NOT EXISTS approved_contributors (
    id SERIAL PRIMARY KEY,
    github_login TEXT NOT NULL,
    github_login_lower TEXT NOT NULL UNIQUE,
    display_name TEXT,
    role TEXT NOT NULL DEFAULT 'contributor' CHECK (role IN ('owner', 'contributor')),
    auto_merge_enabled BOOLEAN NOT NULL DEFAULT TRUE,
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'revoked')),
    note TEXT,
    added_by TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    revoked_at TIMESTAMPTZ
);
```

The table is seeded with the owner (`role = 'owner'`) and the initial
contributors. The owner row cannot be revoked or demoted.

### 2.4 API endpoints

| Endpoint | Access | Purpose |
| --- | --- | --- |
| `POST /mcp`, `GET /mcp`, `DELETE /mcp` | GitHub OAuth bearer token | Feedback MCP (JSON-RPC). Tools: `who_am_i`, `list_feedback`, `list_lessons`, `create_feedback`, `triage_feedback`, `close_feedback`. |
| `GET /.well-known/oauth-protected-resource`, `GET /.well-known/oauth-authorization-server`, `/oauth/*` | Public OAuth flow | MCP OAuth discovery, registration, GitHub sign-in and token exchange (`backend/app/mcp_oauth.py`). |
| `POST /api/feedback`, `POST /api/feedback/private` | App clients | Players file feedback. |
| `GET /api/feedback`, `GET /api/feedback/mine`, `GET /api/feedback/private` | App / `FEEDBACK_READ_TOKEN` for private reads | Read feedback. |
| `POST /api/feedback/{id}/triage`, `POST /api/feedback/{id}/close` | `FEEDBACK_REVIEW_TOKEN` | Reviewer REST triage and close. |
| `GET /feedback`, `PATCH /feedback/{id}` | Developer session | Developer UI feedback list and edits. |
| `GET /api/contributors/approved` | Public, read-only, `no-store` | Active approved contributors: `github_login`, `role`, `auto_merge_enabled`, `updated_at`. |
| `GET /api/dev/contributors`, `POST /api/dev/contributors`, `PATCH /api/dev/contributors/{github_login}` | Developer session (`require_developer`) | List all contributors (including revoked), add or reactivate, update role, `auto_merge_enabled`, note, or revoke/restore. |

### 2.5 Feedback MCP OAuth setup

Follow [docs/feedback-mcp.md](feedback-mcp.md#setup-once):

1. Create a GitHub OAuth App with homepage `<production-url>` and callback
   `<production-url>/oauth/github/callback`.
2. Set `GITHUB_MCP_CLIENT_ID`, `GITHUB_MCP_CLIENT_SECRET`,
   `FEEDBACK_MCP_TOKEN_SECRET` (at least 32 random characters),
   `FEEDBACK_MCP_WRITERS`, `FEEDBACK_MCP_READERS` and optionally
   `FEEDBACK_MCP_PUBLIC_ORIGIN` in Vercel, then redeploy.
3. Each assistant adds `<production-url>/mcp` as a custom MCP server with
   OAuth and signs in with GitHub.

In addition to the writer/reader lists, `/mcp` checks that the signed-in
GitHub login has an `active` row in `approved_contributors`; otherwise it
returns `403` with `contributor_revoked`.

### 2.6 Developer UI access vs. Private Contributors

These are two separate lists and must stay separate:

- **Developer UI** accepts verified Google addresses in either external `DEV_MASTER_EMAILS`
  or encrypted `DEV_MODE_EMAILS`. Addresses are case insensitive and duplicates count once.
  Set at least one master externally before rollout. Keep the old list through the first
  encrypted import. Verify master sign-in and the imported list, then retire the old
  environment copy. Only masters can read and change the list in Dev Secrets. Clearing it
  preserves master access. Removing a master requires an external change and redeploy.
  Remove the address from both lists to revoke all developer access.
- **`approved_contributors`**: GitHub logins allowed to **open pull requests
  and use the Feedback MCP**. Being an approved Private Contributor never
  grants Developer UI access.

## 3. Private Contributors governance (public vs. private repo)

### While the repository is public

- The single source of truth is Neon Postgres, served read-only by
  `GET /api/contributors/approved`.
- Do **not** add a duplicate allowlist file to git (for example
  `.github/approved-contributors.json`). A file in a public repo can drift
  from the database and can be edited by a pull request.
- The maintainer manages the list in the Developer UI under **Private
  Contributors** (`client/src/dev/PrivateContributorsPage.web.tsx`):
  add a GitHub login, revoke or restore it, and toggle
  **Allow auto-merge once CI checks pass** (`auto_merge_enabled`).
- Revoking a contributor blocks their Feedback MCP access (`403`), and the
  maintainer's webhook review/gate routine closes their newly opened or
  reopened pull requests and refuses to merge them.

### Once the repository goes private

Private repositories already restrict who can push or open pull requests, so
access can move to **GitHub Collaborators** (repository Settings →
Collaborators). Keep `approved_contributors` for Feedback MCP access and for
the per-contributor `auto_merge_enabled` setting unless you deliberately
retire it, and update the gate and webhook to read the collaborator list.
Document the switch in `AGENTS.md` and `CONTRIBUTING.md` in its own feedback
item and pull request.

## 4. GitHub Actions CI and PR governance

| Check (job name) | Workflow file | What it does |
| --- | --- | --- |
| `enforce-rules` | `.github/workflows/lobby-smoke.yml` → `tools/check_pr_rules.mjs` | Requires exactly one feedback reference, a valid `Lifecycle-Owner: <github_login> (<actor>)` line, tests (or `No-tests-reason:`) for code changes, and blocks a protected rule file change unless a maintainer approved the current head (`AGENTS.md`, `docs/feedback-mcp.md`, `.github/CODEOWNERS`, `.github/workflows/enforce-rules.yml`, `.github/PULL_REQUEST_TEMPLATE.md`, `tools/check_pr_rules.mjs`, `tools/maintainer_approvers.mjs`, `tools/maintainer-approvers.json`, `tools/review_verdict.mjs`, `.github/workflows/lobby-smoke.yml`, `.github/workflows/enforce-rules-review.yml`). |
| `security` | `.github/workflows/lobby-smoke.yml` | Builds the web app, runs backend tests against disposable Postgres 16 and runs `node --test tools/*.test.mjs`. |
| `game-performance` | `.github/workflows/lobby-smoke.yml` | Type-checks the client and runs loading/performance Node tests. A new project substitutes its own performance gate. |
| `watchdog` | `.github/workflows/lobby-smoke.yml` | Runs startup and rollback Node tests. |

Other jobs (`Lobby smoke`, `Dialog regressions`, the UI jobs, `preview` in
`.github/workflows/isolated-preview.yml`, `two-players` in
`.github/workflows/multiplayer-browser.yml`) add coverage. Since feedback #371
they run only in `.github/workflows/browser-tests.yml`, nightly or on manual
dispatch, not on pull requests or pushes. Every selected
path-scoped check that runs on a pull request must pass before the pull
request is merged.

The four **mandatory** checks are `enforce-rules`, `security`,
`game-performance` and `watchdog`.

**Mandatory-first CI (feedback #237).** `.github/workflows/lobby-smoke.yml`
runs `plan`, `ci-admission` and the four mandatory checks on pull requests and
pushes. A mandatory failure leaves the run red while the other checks finish. Pushes to `main` run the full backend and Node
suite, and also the `production-alias` job after `plan` and `ci-admission`.
That job waits for the pushed commit's deployment, checks the production alias
and runs the guarded rollback after three production startup failures
(feedback #371). The separate `.github/workflows/browser-tests.yml` runs the
full browser suite nightly and on manual dispatch: `resolve-ref`, its own
`plan`, `browser-build`, the Lobby startup browser matrix
(`needs: [resolve-ref, plan, browser-build]`), the `browser` startup check,
Multiplayer and preview. It runs at most 4 Lobby browser checks at once, does
not need `ci-admission`, and never rolls back production. The CI admission label and gate are removed (feedback #402).
Ready (non-draft) pull requests run CI on open, push and ready-for-review; draft
pull requests run no CI. `ci-admission` stays as an always-green check that reads
no labels. Opening, reopening, pushing to or marking ready a pull request cancels that pull request's older run, but pushes to `main` are never canceled. Label changes start no jobs and cancel nothing. See
[mandatory-first CI](ci.md#mandatory-first-ci-and-the-dynamic-browser-matrix).

**No reruns.** Failed GitHub Actions jobs are never retried or rerun, including
test failures, flakes and infrastructure failures, on the mandatory checks or
on the path-scoped browser checks. Do not ask anyone to rerun a failed job.
See the [CI rerun policy](../AGENTS.md#ci-rerun-policy-every-selected-check-must-pass).
Inspect the failed job log, fix
the pull request or merge current `main` into the branch once an unrelated fix lands there,
and push a new commit so a clean run starts. All four mandatory checks and
every selected path-scoped check that runs on the pull request must pass
before it is reviewed or merged. See
[CI rerun policy: every selected check must pass](ci.md#ci-rerun-policy-every-selected-check-must-pass).

**Mandatory failures.** Failed checks leave the PR run red while other selected checks finish. Review and merge require every selected check to pass on the current head.

**Parallel browser suites (feedback #254).** When a browser check spends most
of its time looping over independent viewports or scenarios, run those
scenarios concurrently inside the same job instead of adding jobs (which would
use more of the account's concurrent runners). Give each scenario its own
isolated browser context and its own mocked backend/session state, keep every
assertion and viewport, and use a small bounded pool (Game Arena uses
`tools/browser-suite-pool.mjs`, default 2 workers, configurable with
`BROWSER_SUITE_CONCURRENCY`, capped at 4). Keep concurrency low on 4-vCPU
runners when scenarios measure animation or rendering timing with software
WebGL, make the pool run every scenario after a failure, and unit-test the
pool. See [Parallel browser suites](ci.md#parallel-browser-suites).

The contributor gate is not a GitHub Actions check: the maintainer's webhook review/gate routine enforces it
before merge (see below).

### Contributor gate in the webhook review/gate routine

The contributor gate runs in the maintainer's GitHub webhook review/gate
routine (section 6), not in a GitHub Actions workflow:

- Trigger: `pull_request` webhook events, including `opened`, `reopened`,
  `edited` and `synchronize`, for draft and non-draft pull requests. No
  workflow checks out or runs pull request code.
- The routine reads the live allowlist from
  `GET /api/contributors/approved` (with retries).
- Unapproved or revoked author: the pull request is closed with a short
  notice and is never merged.
- Allowlist unreachable or unexpected shape: the routine fails closed. It
  does not merge and does not assume the author is approved.
- Approved author: the `<actor>` from `Lifecycle-Owner` becomes a kebab-case
  slug and exactly one `actor:<slug>` label is kept on the pull request.
- `enforce-rules` still validates `` Feedback: `#<id>` `` and
  `Lifecycle-Owner: <github_login> (<actor>)` in CI.

`tools/approved_contributor_gate.mjs` stays in the repository because
`tools/check_pr_rules.mjs` imports its `Lifecycle-Owner` parsing helpers, and
its decision helpers document the gate behavior.

### Public-repo `pull_request_target` policy

GitHub restricts `pull_request_target` on public repositories by default
unless the repository or organization Actions policy explicitly allows it.
A gate workflow that uses `pull_request_target` then ends with a startup
failure and never runs. Game Arena therefore does not use a
`pull_request_target` workflow: the webhook review/gate routine performs the
auto-close and `actor:*` labeling instead, and no Actions policy change is
needed. A new public project should do the same. Do not enable
`pull_request_target` just for this gate, because a future workflow could
accidentally run untrusted fork code with write permissions.

The review agent must always check the approved list itself before merging, so
a missed gate event can never let an unapproved pull request merge.

## 5. Multi-human and multi-AI PR lifecycle contract

The same contract applies to every person and every assistant.

1. **Feedback first.** Never start work without a feedback item. Find or
   create one (reporter `<name> (<Provider>)`), mark it `in_progress`, read
   it back and record its ID. Set `scope`, `game` (when relevant), `tags`
   and a one-sentence `learning`. Before new game or cross-game work, query
   `list_feedback(scope="all_games", has_learning=true)` and
   `list_feedback(scope="multiplayer", has_learning=true)`.
2. **One branch and one draft PR per feedback item.** Branch from current
   `main`, keep commits clean and meaningful, and open the pull request as a
   **draft** (`draft: true`). Never bundle several feedback items into one PR
   and never push directly to `main`.
3. **Required PR body lines** (pre-filled by
   [`.github/PULL_REQUEST_TEMPLATE.md`](../.github/PULL_REQUEST_TEMPLATE.md)):

   ```text
   Feedback: `#<id>`
   Lifecycle-Owner: <github_login> (<actor>)
   Rules: <sha>
   ```

   `<actor>` is `human`, `grok-bot`, `chatgpt`, `claude`, `gemini` or another
   assistant slug. `enforce-rules` fails when either is missing. The webhook
   review/gate routine applies the matching `actor:<slug>` label.
4. **Mark ready after local testing.** Finish, test locally and push, then
   mark the PR **ready for review** under `draft_build` without waiting for CI. Ready PRs run CI. For
   [Change Requested](pr-lifecycle-claims.md#change-requested), the Build
   Agent acquires `address_ci_failures` with `claim_pr_job`
   (`job_type: "address_ci_failures"`) on Ready or Draft. On Ready, reserve
   `convert_to_draft` and verify Draft before editing. Fix the full round
   of failures, conflicts and review feedback, test, push changes and mark it
   ready again with `begin_pr_action` (`action: "mark_ready"`). Follow the [CI rerun policy](../AGENTS.md#ci-rerun-policy-every-selected-check-must-pass)
   and never push empty commits.
5. **Review.** Once `enforce-rules`, `security`, `game-performance`,
   `watchdog` and every selected path-scoped check pass on the latest head,
   Code review acquires `pr_review` with `claim_pr_job` (`job_type: "pr_review"`)
   and reviews the diff, tests and quality. CI merges only when the review is
   satisfactory. Requested changes return the PR to
   stage 4 (Fix).
6. **After merge: `fixed`.** Record the PR URL and merge commit in
   `pr_details`, add an `implementation` summary, keep the learning metadata
   and set the feedback item to `fixed`.
7. **Verify merged `main`, then `closed`.** Acquire `post_merge_verification`
   with `claim_pr_job` (`job_type: "post_merge_verification"`). Sync `main` and confirm it
   contains the merge. For UI, layout or game changes, visually verify merged
   `main` on **desktop web (e.g. 1280×800)** and **mobile web (e.g. 390×844,
   plus landscape when relevant)**, from a local server on any free port or
   the live production site. For docs, backend or operations changes, inspect
   the rendered document and links or run an end-to-end check. Only then mark
   the feedback item `closed`. If verification fails, leave it `fixed`.

`ready_for_review` is a deprecated alias for the stage 4 `address_ci_failures` claim; the server still accepts it.

### Scheduler and multi-agent discovery

Agents and schedulers find their own work with the `actor:*` labels:

- **Open PRs:** `is:pr is:open author:<login> label:actor:<actor>`
- **Merged PRs:** `is:pr is:merged author:<login> label:actor:<actor>`, to
  find merged PRs whose linked feedback is still `fixed` and still needs
  post-merge verification and closure.
- **Verify before mutating:** before pushing, marking ready, or updating the
  feedback item, re-read the `Lifecycle-Owner:` line and confirm it still
  names `<login> (<actor>)`. Stop if a human or another owner took over.
- **Distinct actor slugs:** when one contributor runs several assistants or
  schedulers, give each a distinct kebab-case slug (for example
  `chatgpt-qe` and `chatgpt-dev`) so they never act on each other's PRs.
- To hand off a PR, edit the `Lifecycle-Owner` line and record the handoff in
  the PR conversation.

This discovery contract is also documented in `AGENTS.md` and
`CONTRIBUTING.md` under **Private Contributors and pull request ownership**.
The `actor:*` label is applied by the CI Agent's webhook review/gate
routine from the `Lifecycle-Owner` line. CI Agent also backfills unlabelled
open pull requests so discovery still works.

### 5.4 Pre-ready author workflow visibility (Git Workflow monitor)

To make in-flight agent work visible before a PR is marked ready without
cluttering the monitor or adding mandatory agent ceremony:

- **Automatic derivation (zero extra agent calls):** `Feedback` (`in_progress`),
  `Draft PR` (opened timestamp and branch), `Draft CI` (bounded, best-effort
  check-run counts for open draft PRs), fix/sync iterations (head SHA changes,
  review send-backs, or ready-claim rounds), and `Ready` promotion are derived
  automatically from Feedback, GitHub PR observations, and lifecycle claims.
- **Optional pre-PR phase updates:** agents may optionally pass
  `author_phase` (`implementing` or `local_verification`), `author_branch`,
  and `author_note` to `triage_feedback` while working locally before opening
  a draft PR. Omitting them never blocks human contributors or existing agents.
- **Uncluttered UI layout:** collapsed rows display at most one compact
  pre-ready summary pill (`Coding`, `Local check`, `Draft · CI 5/7`,
  `Fixing · pass 2`, `Ready`); the expandable details drawer groups the
  5-step pre-ready track separately from the 4-step post-ready track
  (`Review` → `Merge` → `Verify` → `Closed`) and keeps unreported optional
  steps muted.

## 6. Automated PR review and auto-merge webhook agent

### 6.1 Webhook

This contributor gate is distinct from the
[workflow queue webhook](agent-hooks.md#developer-git-workflow-live-monitor).
Every PR needs independent review and a separate CI merge claim. A
webhook delivery cannot supply a verdict or permission to merge.

1. In the repository, go to Settings → Webhooks → Add webhook.
2. Payload URL: `<YOUR_WEBHOOK_URL>` (the agent routine's webhook endpoint).
   Content type: `application/json`. Secret: `<WEBHOOK_SECRET>`, stored only
   in the agent's secret store and verified on every delivery.
3. Events: **Pull requests** only.
4. The agent acts only on these `pull_request` actions, and only when
   `pull_request.draft == false`:
   - `ready_for_review`
   - `synchronize` (re-review after new commits)
   - `opened` (when a PR is opened as non-draft)

   Draft PRs are not reviewed. The same routine also runs the contributor
   gate (section 4) on `opened`, `reopened`, `edited` and `synchronize`,
   including drafts: it checks the author against live
   `GET /api/contributors/approved`, closes pull requests from unapproved or
   revoked authors, and syncs the `actor:<slug>` label from the
   `Lifecycle-Owner` line.

### 6.2 Review flow

1. Read the PR again from GitHub (do not trust the payload alone). Confirm
   base `main`, non-draft, and the current head SHA.
2. **Contributor check:** fetch `GET /api/contributors/approved` with
   retries. If it is unreachable, fail closed: do not merge. If the author is
   not an active approved contributor, do not merge.
3. **Auto-merge flag:** if the author's `auto_merge_enabled` is `false`,
   review and comment, but leave the merge to the maintainer.
4. Wait until `enforce-rules`, `security`, `game-performance` and
   `watchdog`, and every selected path-scoped check that runs on the pull
   request, finish on the latest head.
   Any failure or missing mandatory or selected path-scoped check blocks the
   merge. Follow the [CI rerun policy](../AGENTS.md#ci-rerun-policy-every-selected-check-must-pass).
5. **Review rubric** (under `pr_review` acquired with `claim_pr_job`,
   `job_type: "pr_review"`):
   - The PR references exactly one feedback item and has a valid
     `Lifecycle-Owner` line.
   - The diff does what the feedback item asks, with no unrelated changes.
   - Tests cover the change; behavior changes include regression tests.
   - UI and game changes meet the visual quality bar and work on desktop and
     mobile web viewports.
   - No secrets, tokens or personal data are committed.
   - Docs and links are accurate.
6. If not satisfied, leave review comments or `REQUEST_CHANGES` explaining
   what to fix. Publish `change_requested`. The Build Agent acquires
   `address_ci_failures` with `claim_pr_job` before making changes.
7. If satisfied and all required checks pass, merge into `main`, resolving
   merge conflicts when needed. Then make sure the linked feedback item is
   `fixed` with `pr_details` and `implementation`.

### 6.3 Cloud git push and conflict resolution

The maintainer's agents can push branches and resolve conflicts from a cloud
machine with a fine-grained GitHub personal access token limited to this
repository, stored as an environment secret (in Game Arena:
`GAME_ARENA_GITHUB_PUSH_TOKEN`). Pass it only for the single command:

```bash
git -c http.extraheader="AUTHORIZATION: basic $(printf 'x-access-token:%s' "$<PUSH_TOKEN_ENV_VAR>" | base64 -w0)" push -u origin <branch>
```

- Never write the token to `.git/config`, a remote URL, a file, a log or a
  pull request. Never print it.
- Resolve conflicts on the PR branch by merging or rebasing current `main`,
  re-run the tests, then push and wait for the checks again.
- A fine-grained token may not be able to open pull requests or change PR
  state; use the GitHub connector or a GitHub App for creating PRs, marking
  them ready and merging.

## 7. Vercel Pro and environment configuration

### 7.1 Project settings

- Import the GitHub repository into Vercel. Game Arena builds with
  `npm run build` and serves the FastAPI app (see `Dockerfile` for the
  equivalent container build).
- `vercel.json` disables automatic deployments for every branch except
  `main`, so pull requests are verified by GitHub Actions and no preview
  builds or preview comments are created:

  ```json
  {
    "git": {
      "deploymentEnabled": {
        "*": false,
        "main": true
      }
    }
  }
  ```

  The same file sets cache headers and a daily retention cron
  (`/api/internal/cleanup-retention`).

### 7.2 Environment variables (names and purpose only)

This is the reference for learning what each environment variable does and where it is used.
It lists names only: never put actual values, especially secrets, in documentation or commits.
After changing an external Vercel variable, redeploy for the change to take effect.
Keep database settings, `DEV_SECRETS_MASTER_KEY`, `DEV_MASTER_EMAILS` and Vercel's
`CRON_SECRET` external. Give each environment its own backed-up, base64-encoded
32-byte key. Deploy with the existing variables present and check **Developer → Dev Secrets**
for **Imported** or **Override** before removing any application defaults. Startup skips
existing records. Rotate those values in Dev Secrets and coordinate credential changes
with any external senders. Settings marked **View only** still require external configuration.
Add a row here when code starts reading a new variable; `tools/environment-variables.test.mjs` checks this table.

Temporary workflow variables exist only during a GitHub Actions job and are not stored in repository settings.
Standard operating-system and runtime variables such as `PATH`, `HOME`, `TMPDIR`, `CI` and `NODE_ENV` are omitted.

| Name | What it's for | Where it's set | Files that read it | Where to get or regenerate it | Secret? |
| --- | --- | --- | --- | --- | --- |
| `DATABASE_URL` | Connection string for the main Postgres database, which stores games, accounts and feedback. | Auto-set by the Neon integration (Vercel Production); local only; GitHub Actions workflow (temporary disposable database) | [`.github/workflows/isolated-preview.yml`](../.github/workflows/isolated-preview.yml)<br>[`.github/workflows/multiplayer-browser.yml`](../.github/workflows/multiplayer-browser.yml)<br>[`backend/app/db.py`](../backend/app/db.py)<br>[`backend/tests/test_verify_restore.py`](../backend/tests/test_verify_restore.py)<br>[`backend/tools/verify_restore.py`](../backend/tools/verify_restore.py)<br>[`tools/check_db_guard.py`](../tools/check_db_guard.py)<br>[`tools/run-backend.sh`](../tools/run-backend.sh) | Neon console → Connect. Rotate the database role password in Neon, then sync the integration and redeploy. Locally, Docker Compose supplies its own database. | Yes |
| `DEV_MASTER_EMAILS` | Comma-separated verified Google emails with developer access and permission to manage the developer list. | Vercel Production | [`backend/app/auth.py`](../backend/app/auth.py) | Configure trusted recovery addresses externally and redeploy. | Private (personal data) |
| `DEV_MODE_EMAILS` | Additional verified Google developers. | Vercel Production bootstrap, then encrypted database | [`backend/app/auth.py`](../backend/app/auth.py) | Masters edit the imported list in Dev Secrets. | Private (personal data) |
| `DEV_MAINTAINER_GITHUB_IDS` | JSON object mapping lowercase verified developer emails to GitHub numeric IDs as strings. Only active maintainers with a matching pinned ID can close cancelled work as obsolete on the dashboard. Unset disables that dashboard action. MCP uses GitHub OAuth separately. | Vercel Production | [`backend/app/pr_obsolete.py`](../backend/app/pr_obsolete.py) | Verify both identities before adding a mapping. | Private (personal data) |
| `DEV_AC_RELOAD_EMAILS` | Comma-separated developers allowed to grant Arena Coins through Developer → Reload AC. Each must also be a developer. | Vercel Production | [`backend/app/auth.py`](../backend/app/auth.py) | Maintainer selects a subset of the Developer UI users and updates Vercel. | Private (personal data) |
| `GOOGLE_CLIENT_ID` | Identifies Game Arena when players sign in with Google. | Vercel Production | [`backend/app/auth.py`](../backend/app/auth.py) | Google Cloud Console → APIs & Services → Credentials → OAuth client. | No |
| `FACEBOOK_APP_ID` | Identifies Game Arena when players sign in with Facebook. | Vercel Production | [`backend/app/auth.py`](../backend/app/auth.py) | Meta for Developers → the app → App settings → Basic. | No |
| `FACEBOOK_APP_SECRET` | Proves to Facebook that the server is the registered app. | Vercel Production | [`backend/app/auth.py`](../backend/app/auth.py) | Meta for Developers → the app → App settings → Basic; reset the app secret there to rotate it. | Yes |
| `APPLE_CLIENT_ID` | Identifies Game Arena for Apple sign-in. Apple sign-in is disabled for the current release. | Vercel Production (optional; not currently set) | [`backend/app/auth.py`](../backend/app/auth.py) | Apple Developer account → Certificates, Identifiers & Profiles → Sign in with Apple. | No |
| `GITHUB_MCP_CLIENT_ID` | Identifies the GitHub OAuth App used to sign assistants in to the Feedback MCP. | Vercel Production | [`backend/app/mcp_oauth.py`](../backend/app/mcp_oauth.py) | GitHub Settings → Developer settings → OAuth Apps; see [section 2.5](#25-feedback-mcp-oauth-setup). | No |
| `GITHUB_MCP_CLIENT_SECRET` | Secret credential for the Feedback MCP's GitHub OAuth App. | Vercel Production | [`backend/app/mcp_oauth.py`](../backend/app/mcp_oauth.py) | GitHub Settings → Developer settings → OAuth Apps → Generate a new client secret. | Yes |
| `FEEDBACK_MCP_TOKEN_SECRET` | Signs the access tokens issued to Feedback MCP clients; requires at least 32 random characters. | Vercel Production | [`backend/app/mcp_oauth.py`](../backend/app/mcp_oauth.py) | Generate a separate random value with `openssl rand -hex 32`, then save it in the listed settings and redeploy. Changing it invalidates existing MCP tokens. | Yes |
| `FEEDBACK_MCP_WRITERS` | Comma-separated GitHub logins allowed to read and write through the Feedback MCP. | Vercel Production | [`backend/app/mcp_oauth.py`](../backend/app/mcp_oauth.py) | Maintainer updates the list of authorized GitHub logins in Vercel. | No |
| `FEEDBACK_MCP_READERS` | Comma-separated GitHub logins allowed only to read through the Feedback MCP. | Vercel Production (optional; not currently set) | [`backend/app/mcp_oauth.py`](../backend/app/mcp_oauth.py) | Maintainer updates the list of authorized GitHub logins in Vercel. | No |
| `FEEDBACK_MCP_PUBLIC_ORIGIN` | Optional fixed public address that the Feedback MCP uses as its OAuth issuer. | Vercel Production | [`backend/app/mcp_oauth.py`](../backend/app/mcp_oauth.py) | Use the production site's origin, without a trailing path. | No |
| `FEEDBACK_READ_TOKEN` | Allows private feedback to be read through the REST API. Must differ from `FEEDBACK_REVIEW_TOKEN`. | Vercel Production; agent-side; GitHub Actions secret in the separate private feedback repository (optional setup) | [`backend/app/feedback_access.py`](../backend/app/feedback_access.py) | Generate a separate random value with `openssl rand -hex 32`, then save it in the listed settings and redeploy. The two feedback tokens must never be the same. | Yes |
| `FEEDBACK_REVIEW_TOKEN` | Allows a reviewer to read and triage or close feedback through the REST API. | Vercel Production; agent-side | [`backend/app/feedback_access.py`](../backend/app/feedback_access.py) | Generate a separate random value with `openssl rand -hex 32`, then save it in the listed settings and redeploy. | Yes |
| `CRON_SECRET` | Protects the daily retention cleanup endpoint; Vercel sends it with each scheduled request. | Vercel Production (not currently set) | [`backend/app/retention_cron.py`](../backend/app/retention_cron.py) | Generate a separate random value with `openssl rand -hex 32`, then save it in the listed settings and redeploy. See [data retention](data-retention.md). | Yes |
| `RETENTION_CLOSED_REPORT_DAYS` | Optional number of days to keep closed private feedback reports before cleanup. The built-in default applies when unset. | Vercel Production (optional; not currently set) | [`backend/app/retention.py`](../backend/app/retention.py) | Maintainer chooses a positive whole number of days; see [data retention](data-retention.md). | No |
| `GIT_WORKFLOW_WEBHOOK_SECRET` | Verifies signed GitHub webhook deliveries that refresh the Developer Git Workflow monitor. | Vercel Production | [`backend/app/dev_git_workflow.py`](../backend/app/dev_git_workflow.py) | Generate a separate random value with `openssl rand -hex 32`, then save it in the listed settings and redeploy. Put the same secret in the matching GitHub repository webhook; see [agent hooks](agent-hooks.md#developer-git-workflow-live-monitor). | Yes |
| `MAINTAINER_APPS_CI_TOKEN` | Dedicated credential that allows CI to read the list of registered maintainer GitHub Apps. It grants nothing else. | Vercel Production | [`backend/app/maintainer_apps.py`](../backend/app/maintainer_apps.py) | Generate a separate random value with `openssl rand -hex 32`, then save it in the listed settings and redeploy. Give the same value only to the caller that needs this lookup. The endpoint stays unavailable until this is set. | Yes |
| `CI_QUEUE_TEAM_LOGINS` | Comma-separated approved GitHub logins that get team-member access to the CI queue. | Vercel Production (optional; not currently set) | [`backend/app/ci_queue.py`](../backend/app/ci_queue.py) | Maintainer chooses approved GitHub logins; see [CI queue](ci-queue-mcp.md). | No |
| `BOT_COLLAB_MAINTAINER_GITHUB_ID` | **Single-maintainer leftover.** Legacy numeric GitHub ID used only to backfill the original owner's account binding. It does not grant a role; maintainer roles now come from the contributors database. | Vercel Production | [`backend/app/contributors.py`](../backend/app/contributors.py) | No longer needed once the original owner's binding exists; other owners bind on their first authenticated use. Can be removed from Vercel after confirming that binding. | No |
| `PORT` | Network port on which the containerized API listens. | Vercel Production; local only | [`Dockerfile`](../Dockerfile) | Vercel project environment settings; the Docker image sets a default. Use a free host port, leaving port 8000 to the owner's checkout, when running an isolated preview. | No |
| `DATABASE_URL_UNPOOLED` | Direct Neon database connection string that bypasses the connection pool. **unused (Neon integration)**. | Auto-set by the Neon integration (Vercel Production) | None | Neon console → Connect. Rotate the database role password in Neon, then sync the integration and redeploy. | Yes |
| `PGHOST` | Neon database host name through the connection pool. **unused (Neon integration)**. | Auto-set by the Neon integration (Vercel Production) | None | Neon console → Connect. | No |
| `PGHOST_UNPOOLED` | Neon database host name for direct connections. **unused (Neon integration)**. | Auto-set by the Neon integration (Vercel Production) | None | Neon console → Connect. | No |
| `PGDATABASE` | Name of the Neon database. **unused (Neon integration)**. | Auto-set by the Neon integration (Vercel Production) | None | Neon console → Connect. | No |
| `PGUSER` | User name for connecting to Neon. **unused (Neon integration)**. | Auto-set by the Neon integration (Vercel Production) | None | Neon console → Roles. | No |
| `PGPASSWORD` | Password for connecting to Neon. **unused (Neon integration)**. | Auto-set by the Neon integration (Vercel Production) | None | Neon console → Connect. Rotate the database role password in Neon, then sync the integration and redeploy. | Yes |
| `POSTGRES_HOST` | Alternative copy of the Neon database host name. **unused (Neon integration)**. | Auto-set by the Neon integration (Vercel Production) | None | Neon console → Connect. | No |
| `POSTGRES_DATABASE` | Alternative copy of the Neon database name. **unused (Neon integration)**. | Auto-set by the Neon integration (Vercel Production) | None | Neon console → Connect. | No |
| `POSTGRES_USER` | User name for connecting to Postgres. **unused (Neon integration)** in production; the same name separately initializes disposable local and CI Postgres containers. | Auto-set by the Neon integration (Vercel Production); local only; GitHub Actions workflow (temporary) | [`.github/workflows/isolated-preview.yml`](../.github/workflows/isolated-preview.yml)<br>[`.github/workflows/lobby-smoke.yml`](../.github/workflows/lobby-smoke.yml)<br>[`.github/workflows/multiplayer-browser.yml`](../.github/workflows/multiplayer-browser.yml) | Neon console → Roles. Local and CI containers get their own disposable user from the listed files. | No |
| `POSTGRES_PASSWORD` | Password for connecting to Postgres. **unused (Neon integration)** in production; the same name separately initializes disposable local and CI Postgres containers. | Auto-set by the Neon integration (Vercel Production); local only; GitHub Actions workflow (temporary) | [`.github/workflows/isolated-preview.yml`](../.github/workflows/isolated-preview.yml)<br>[`.github/workflows/lobby-smoke.yml`](../.github/workflows/lobby-smoke.yml)<br>[`.github/workflows/multiplayer-browser.yml`](../.github/workflows/multiplayer-browser.yml) | Neon console → Connect. Rotate the database role password in Neon, then sync the integration and redeploy. Local and CI containers use separate disposable credentials. | Yes |
| `POSTGRES_URL` | Alternative copy of the pooled Neon connection string. **unused (Neon integration)**. | Auto-set by the Neon integration (Vercel Production) | None | Neon console → Connect. Rotate the database role password in Neon, then sync the integration and redeploy. | Yes |
| `POSTGRES_PRISMA_URL` | Neon connection string formatted for the Prisma database library. **unused (Neon integration)**. | Auto-set by the Neon integration (Vercel Production) | None | Neon console → Connect. Rotate the database role password in Neon, then sync the integration and redeploy. | Yes |
| `POSTGRES_URL_NON_POOLING` | Alternative copy of the direct Neon connection string. **unused (Neon integration)**. | Auto-set by the Neon integration (Vercel Production) | None | Neon console → Connect. Rotate the database role password in Neon, then sync the integration and redeploy. | Yes |
| `POSTGRES_URL_NO_SSL` | Neon connection string without SSL; avoid using it because the connection would not require encryption. **unused (Neon integration)**. | Auto-set by the Neon integration (Vercel Production) | None | Neon console → Connect. Rotate the database role password in Neon, then sync the integration and redeploy. | Yes |
| `AWS_ACCESS_KEY_ID` | Access key identifier for Neon's S3-compatible object storage. **unused (Neon integration)**. | Auto-set by the Neon integration (Vercel Production) | None | Neon console → the project's object storage credentials; regenerate there and sync the integration. | Yes |
| `AWS_SECRET_ACCESS_KEY` | Secret key for Neon's S3-compatible object storage. **unused (Neon integration)**. | Auto-set by the Neon integration (Vercel Production) | None | Neon console → the project's object storage credentials; regenerate there and sync the integration. | Yes |
| `AWS_ENDPOINT_URL_S3` | Service address for Neon's S3-compatible object storage. **unused (Neon integration)**. | Auto-set by the Neon integration (Vercel Production) | None | Neon console for the connected project; reconnect or sync the Neon integration in Vercel. | No |
| `AWS_REGION` | Region of Neon's S3-compatible object storage. **unused (Neon integration)**. | Auto-set by the Neon integration (Vercel Production) | None | Neon console for the connected project; reconnect or sync the Neon integration in Vercel. | No |
| `NEON_AI_GATEWAY_BASE_URL` | Service address for the Neon AI Gateway. **unused (Neon integration)**. | Auto-set by the Neon integration (Vercel Production) | None | Neon console for the connected project; reconnect or sync the Neon integration in Vercel. | No |
| `NEON_AI_GATEWAY_TOKEN` | Credential for calling the Neon AI Gateway. **unused (Neon integration)**. | Auto-set by the Neon integration (Vercel Production) | None | Neon console → AI Gateway settings; rotate the credential there and sync the integration. | Yes |
| `NEON_AUTH_BASE_URL` | Service address for Neon Auth. **unused (Neon integration)**. | Auto-set by the Neon integration (Vercel Production) | None | Neon console for the connected project; reconnect or sync the Neon integration in Vercel. | No |
| `NEON_AUTH_JWKS_URL` | Address that publishes the public keys used to verify Neon Auth tokens. **unused (Neon integration)**. | Auto-set by the Neon integration (Vercel Production) | None | Neon console for the connected project; reconnect or sync the Neon integration in Vercel. | No |
| `NEON_DATA_API_URL` | Service address for the Neon Data API. **unused (Neon integration)**. | Auto-set by the Neon integration (Vercel Production) | None | Neon console for the connected project; reconnect or sync the Neon integration in Vercel. | No |
| `NEON_PROJECT_ID` | Identifier of the connected Neon project. **unused (Neon integration)**. | Auto-set by the Neon integration (Vercel Production) | None | Neon console → Project settings. | No |
| `VITE_NEON_AUTH_URL` | Browser-facing Neon Auth address. Anything exposed to a browser build is public. **unused (Neon integration)**. | Auto-set by the Neon integration (Vercel Production) | None | Neon console for the connected project; reconnect or sync the Neon integration in Vercel. | No |
| `CI_TEST_METRICS_SECRET` | Authenticates uploads of CI test results to the Test Suites dashboard. | GitHub Actions secret; Vercel Production (not currently listed in Vercel Production) | [`.github/workflows/lobby-smoke.yml`](../.github/workflows/lobby-smoke.yml)<br>[`backend/app/dev_test_suites.py`](../backend/app/dev_test_suites.py)<br>[`tools/report-ci-test-suite.mjs`](../tools/report-ci-test-suite.mjs) | Generate a separate random value with `openssl rand -hex 32`, then save it in the listed settings and redeploy. Store the same value in GitHub Actions and Vercel; see [Test Suites dashboard](ci-test-suites-dashboard.md). | Yes |
| `GAME_ARENA_CI_METRICS_URL` | Base address of the Game Arena server that receives CI test results. | GitHub Actions variable | [`.github/workflows/lobby-smoke.yml`](../.github/workflows/lobby-smoke.yml)<br>[`tools/report-ci-test-suite.mjs`](../tools/report-ci-test-suite.mjs) | GitHub repository Settings → Secrets and variables → Actions → Variables. Use the server's public base address. | No |
| `CATALOG_APP_ID` | Identifies the GitHub App that commits the regenerated test catalog to main after each merge. | GitHub Actions secret | [`.github/workflows/test-catalog-post-merge.yml`](../.github/workflows/test-catalog-post-merge.yml) | GitHub Settings → Developer settings → GitHub Apps → game-arena-grok-bot; save its App ID as a GitHub Actions repository secret. | No |
| `CATALOG_APP_PRIVATE_KEY` | Allows the post-merge workflow to create a short-lived GitHub App token and commit the regenerated test catalog to main. | GitHub Actions secret | [`.github/workflows/test-catalog-post-merge.yml`](../.github/workflows/test-catalog-post-merge.yml) | GitHub Settings → Developer settings → GitHub Apps → game-arena-grok-bot → Private keys; generate a new key, replace the GitHub Actions secret, and delete the old key. | Yes |
| `BEFORE_SHA` | Previous commit of main, used to skip catalog regeneration when a push only changed the catalog. | GitHub Actions workflow (temporary) | [`.github/workflows/test-catalog-post-merge.yml`](../.github/workflows/test-catalog-post-merge.yml)<br>[`tools/regenerate-test-catalog-post-merge.sh`](../tools/regenerate-test-catalog-post-merge.sh) | Supplied automatically by GitHub Actions. | No |
| `VERIFIED_SHA` | Green main commit eligible for catalog publication. | GitHub Actions workflow (temporary) | [`.github/workflows/test-catalog-post-merge.yml`](../.github/workflows/test-catalog-post-merge.yml)<br>[`tools/regenerate-test-catalog-post-merge.sh`](../tools/regenerate-test-catalog-post-merge.sh) | Supplied automatically by GitHub Actions. | No |
| `VERIFIED_CATALOG` | Path to the generated and validated snapshot in the runner temporary directory. | GitHub Actions workflow (temporary) | [`.github/workflows/test-catalog-post-merge.yml`](../.github/workflows/test-catalog-post-merge.yml)<br>[`tools/regenerate-test-catalog-post-merge.sh`](../tools/regenerate-test-catalog-post-merge.sh) | Supplied automatically by GitHub Actions. | No |
| `BRANCH` | Remote branch read and updated by the post-merge test catalog job. | Local only; GitHub Actions workflow (optional override) | [`tools/regenerate-test-catalog-post-merge.sh`](../tools/regenerate-test-catalog-post-merge.sh) | Defaults to main; override only for a controlled run. | No |
| `REMOTE` | Git remote used by the post-merge test catalog job. | Local only; GitHub Actions workflow (optional override) | [`tools/regenerate-test-catalog-post-merge.sh`](../tools/regenerate-test-catalog-post-merge.sh) | Defaults to origin; override only for a controlled run. | No |
| `MAX_ATTEMPTS` | Maximum number of push attempts by the post-merge test catalog job. | Local only; GitHub Actions workflow (optional override) | [`tools/regenerate-test-catalog-post-merge.sh`](../tools/regenerate-test-catalog-post-merge.sh) | Uses the script's default unless overridden for a specific run. | No |
| `GIT_AUTHOR_NAME` | Author name recorded on commits made by the post-merge test catalog job. | Local only; GitHub Actions workflow (optional override) | [`tools/regenerate-test-catalog-post-merge.sh`](../tools/regenerate-test-catalog-post-merge.sh) | Defaults to the catalog GitHub App's name. | No |
| `GIT_AUTHOR_EMAIL` | Author email recorded on commits made by the post-merge test catalog job. | Local only; GitHub Actions workflow (optional override) | [`tools/regenerate-test-catalog-post-merge.sh`](../tools/regenerate-test-catalog-post-merge.sh) | Defaults to the catalog GitHub App's email address. | No |
| `VERCEL_ROLLBACK_TOKEN` | Allows CI to restore the previous verified Vercel deployment after repeated production startup failures. | GitHub Actions secret | [`.github/workflows/lobby-smoke.yml`](../.github/workflows/lobby-smoke.yml)<br>[`tools/rollback.mjs`](../tools/rollback.mjs) | Create or revoke a token in Vercel → Account Settings → Tokens, scoped to the project team; save it in GitHub repository Settings → Secrets and variables → Actions → Secrets. | Yes |
| `VERCEL_PROJECT_ID` | Identifies the Vercel project to roll back. | GitHub Actions variable | [`.github/workflows/lobby-smoke.yml`](../.github/workflows/lobby-smoke.yml)<br>[`tools/rollback.mjs`](../tools/rollback.mjs) | GitHub repository Settings → Secrets and variables → Actions → Variables. Copy the ID from Vercel Project Settings → General. | No |
| `VERCEL_TEAM_ID` | Identifies the Vercel team that owns the project. | GitHub Actions variable | [`.github/workflows/lobby-smoke.yml`](../.github/workflows/lobby-smoke.yml)<br>[`tools/rollback.mjs`](../tools/rollback.mjs) | GitHub repository Settings → Secrets and variables → Actions → Variables. Copy the ID from Vercel Team Settings. | No |
| `GROK_FAILFAST_WEBHOOK_SECRET` | Authenticates notifications sent to the agent when a heavy CI job fails. | GitHub Actions secret | [`.github/actions/notify-failure/action.yml`](../.github/actions/notify-failure/action.yml)<br>[`.github/workflows/browser-tests.yml`](../.github/workflows/browser-tests.yml)<br>[`.github/workflows/isolated-preview.yml`](../.github/workflows/isolated-preview.yml)<br>[`.github/workflows/multiplayer-browser.yml`](../.github/workflows/multiplayer-browser.yml) | Get or regenerate the receiving webhook's secret in the agent platform, update both sides, and save it in GitHub repository Settings → Secrets and variables → Actions → Secrets. | Yes |
| `GROK_READY_WEBHOOK_SECRET` | Authenticates the notification sent to the agent when a ready pull request's CI run passes. | GitHub Actions secret | [`.github/workflows/lobby-smoke.yml`](../.github/workflows/lobby-smoke.yml) | Get or regenerate the receiving webhook's secret in the agent platform, update both sides, and save it in GitHub repository Settings → Secrets and variables → Actions → Secrets. | Yes |
| `SECRET` | Temporary workflow copy of `GROK_FAILFAST_WEBHOOK_SECRET` or `GROK_READY_WEBHOOK_SECRET` used to send a notification. | GitHub Actions workflow (temporary) | [`.github/actions/notify-failure/action.yml`](../.github/actions/notify-failure/action.yml)<br>[`.github/workflows/browser-tests.yml`](../.github/workflows/browser-tests.yml)<br>[`.github/workflows/lobby-smoke.yml`](../.github/workflows/lobby-smoke.yml) | Rotate the corresponding GitHub Actions secret. | Yes |
| `CODE_REVIEW_GITHUB_TOKEN` | Optional server credential for the Developer Code Review dashboard’s read-only GitHub requests. The dashboard falls back to `GITHUB_TOKEN` if this variable is unset. | Vercel Production (optional); local server (optional) | [`backend/app/dev_code_review.py`](../backend/app/dev_code_review.py) | Use a credential authorized to read pull requests and check results for the upstream repository. | Yes |
| `DEV_SECRETS_MASTER_KEY` | Encrypts runtime overrides. Use a separate, stable base64-encoded random 32-byte key per environment. Keep outside the database and never commit it. | Server only | [Dev Secrets](../backend/app/dev_secrets.py) | Generate with a secret manager and back it up securely before editing settings. | Secret |
| `DEV_SECRETS_NEXT_KEY` | Temporary second key for master-only rotation. Use a new random 32-byte Base64 value. | Server only | [Dev Secrets](../backend/app/dev_secrets.py) | Stage alongside the existing master key and follow the rotation steps below. | Secret |
| `DEV_SECRETS_ENV` | Select local, production or preview on self-hosted servers. Defaults to local. Hosted Vercel environments use VERCEL_ENV instead. | Server only | [Dev Secrets](../backend/app/dev_secrets.py) | Set independently per deployment. | Non-secret |
| `GITHUB_TOKEN` | Token for calling the GitHub API. In workflows, GitHub creates a short-lived token automatically; the backend can use a token to read CI runs. | Auto-set by GitHub Actions; Vercel Production (optional; not currently set) | [`.github/workflows/browser-tests.yml`](../.github/workflows/browser-tests.yml)<br>[`.github/workflows/enforce-rules-review.yml`](../.github/workflows/enforce-rules-review.yml)<br>[`.github/workflows/lobby-smoke.yml`](../.github/workflows/lobby-smoke.yml)<br>[`.github/workflows/multiplayer-browser.yml`](../.github/workflows/multiplayer-browser.yml)<br>[`.github/workflows/pr-owner-labels.yml`](../.github/workflows/pr-owner-labels.yml)<br>[`backend/app/dev_test_suites.py`](../backend/app/dev_test_suites.py)<br>[`tools/ci-priority-lane.mjs`](../tools/ci-priority-lane.mjs)<br>[`tools/github-api-retry.mjs`](../tools/github-api-retry.mjs)<br>[`tools/maintainer-approval-label.mjs`](../tools/maintainer-approval-label.mjs)<br>[`tools/maintainer_approvers.mjs`](../tools/maintainer_approvers.mjs)<br>[`tools/pr-owner-labels.mjs`](../tools/pr-owner-labels.mjs)<br>[`tools/report-ci-test-suite.mjs`](../tools/report-ci-test-suite.mjs)<br>[`tools/rules-sha.mjs`](../tools/rules-sha.mjs) | GitHub Actions supplies its own token for each job. For the backend or local use, create a fine-grained GitHub token limited to this repository and revoke it in GitHub Settings → Developer settings. | Yes |
| `GH_TOKEN` | Token used by GitHub command-line and automation scripts; workflows pass GitHub's short-lived token under this name. | GitHub Actions workflow (temporary); agent-side; local only | [`.github/workflows/browser-tests.yml`](../.github/workflows/browser-tests.yml)<br>[`.github/workflows/enforce-rules-review.yml`](../.github/workflows/enforce-rules-review.yml)<br>[`.github/workflows/lobby-smoke.yml`](../.github/workflows/lobby-smoke.yml)<br>[`.github/workflows/multiplayer-browser.yml`](../.github/workflows/multiplayer-browser.yml)<br>[`tools/ci-find-candidate.mjs`](../tools/ci-find-candidate.mjs)<br>[`tools/ci-priority-lane.mjs`](../tools/ci-priority-lane.mjs)<br>[`tools/github-api-retry.mjs`](../tools/github-api-retry.mjs)<br>[`tools/maintainer_approvers.mjs`](../tools/maintainer_approvers.mjs)<br>[`tools/report-ci-test-suite.mjs`](../tools/report-ci-test-suite.mjs)<br>[`tools/rules-sha.mjs`](../tools/rules-sha.mjs) | Automatic in GitHub Actions. Locally, sign in with the GitHub CLI or pass a fine-grained token to a single command through the environment. | Yes |
| `GAME_ARENA_GITHUB_PUSH_TOKEN` | Fine-grained GitHub token that the maintainer's agents use to push branches and open pull requests as the maintainer. | Agent-side | None; used by agents when running Git and GitHub commands. | GitHub Settings → Developer settings → Personal access tokens → Fine-grained tokens; limit it to this repository, then replace the agent's stored secret and revoke the old token. See [section 6.3](#63-cloud-git-push-and-conflict-resolution). | Yes |
| `GAME_ARENA_MERGE_APP_ID` | App ID of the GitHub App `game-arena-vs-merge-bot` (6481788), used by the gated App merge and review workflows to mint a short-lived installation token. | GitHub Actions secret | [`.github/workflows/app-merge.yml`](../.github/workflows/app-merge.yml)<br>[`.github/workflows/app-review.yml`](../.github/workflows/app-review.yml) | A repo admin adds it in GitHub repository Settings → Secrets and variables → Actions → Secrets after the App merge workflow lands. | Yes |
| `GAME_ARENA_MERGE_APP_PRIVATE_KEY` | Private key (PEM) of the GitHub App `game-arena-vs-merge-bot`, used only inside the gated App merge and review workflows so agents never hold the key. | GitHub Actions secret | [`.github/workflows/app-merge.yml`](../.github/workflows/app-merge.yml)<br>[`.github/workflows/app-review.yml`](../.github/workflows/app-review.yml) | A repo admin generates the key in the App settings and adds it in GitHub repository Settings → Secrets and variables → Actions → Secrets. Rotate it in the App settings if exposed. | Yes |
| `DRIVING_ACTOR` | Maintainer agent actor that triggered the gated App merge or review, recorded for the independence check and audit. | GitHub Actions workflow (temporary) | [`.github/workflows/app-merge.yml`](../.github/workflows/app-merge.yml)<br>[`.github/workflows/app-review.yml`](../.github/workflows/app-review.yml) | Set by the `driving_actor` input of the `workflow_dispatch` run. | No |
| `FIXER_ACTOR` | Current fixer actor of the pull request being reviewed by the gated App review workflow, used to block a self-review through the App and to ignore an App review driven by that fixer. | GitHub Actions workflow (temporary) | [`.github/workflows/app-review.yml`](../.github/workflows/app-review.yml) | Set by the optional `fixer_actor` input of the `workflow_dispatch` run. | No |
| `FIXES_MAIN` | Confirmed repair of the failed main tip | GitHub Actions workflow (temporary) | [App merge](../.github/workflows/app-merge.yml) | Defaults to false | No |
| `GENERATION` | Current fenced MCP merge generation | GitHub Actions workflow (temporary) | [App merge](../.github/workflows/app-merge.yml) | MCP merge claim | Yes |
| `APP_SLUG` | Identity of the token issuer | GitHub Actions workflow (temporary) | [App merge](../.github/workflows/app-merge.yml) | GitHub App token action output | Yes |
| `INSTALLATION_ID` | Expected Game Arena installation identifier | GitHub Actions workflow (temporary) | [App merge](../.github/workflows/app-merge.yml) | GitHub App token action output | Yes |
| `REQUIRE_ACTION` | Requires a reserved merge action during live preflight | GitHub Actions workflow (temporary) | [App merge](../.github/workflows/app-merge.yml) | Derived from dry_run | Yes |
| `ACTIONS_ID_TOKEN_REQUEST_URL` | GitHub OIDC issuer URL | GitHub Actions workflow (temporary) | [App merge](../.github/workflows/app-merge.yml) | GitHub-hosted runner | Yes |
| `ACTIONS_ID_TOKEN_REQUEST_TOKEN` | Ephemeral bearer credential to obtain a workflow identity token. Never log it. | GitHub Actions workflow (temporary) | [App merge](../.github/workflows/app-merge.yml) | GitHub-hosted runner | Yes |
| `VERDICT` | Review verdict that the gated App review posts, `approved` or `changes_requested`. | GitHub Actions workflow (temporary) | [`.github/workflows/app-review.yml`](../.github/workflows/app-review.yml)<br>[`tools/app-review-gate.mjs`](../tools/app-review-gate.mjs) | Set by the `verdict` input of the `workflow_dispatch` run. | No |
| `REVIEW_BODY` | Review findings that the gated App review posts on the pull request. | GitHub Actions workflow (temporary) | [`.github/workflows/app-review.yml`](../.github/workflows/app-review.yml)<br>[`tools/app-review-gate.mjs`](../tools/app-review-gate.mjs) | Set by the `review_body` input of the `workflow_dispatch` run. | No |
| `GITHUB_TRIGGERING_ACTOR` | GitHub account that started the run, used to check that the App review driver belongs to that account. | Auto-set by GitHub Actions | [`tools/app-review-gate.mjs`](../tools/app-review-gate.mjs) | Supplied by GitHub Actions. | No |
| `<WEBHOOK_SECRET>` | Placeholder for the shared secret that the review/auto-merge agent uses to verify GitHub pull request webhook deliveries. The repository does not name a specific agent variable for it. | Agent-side | None; used by the agent outside this repository. | Generate a separate random value with `openssl rand -hex 32`, then save it in the listed settings. Store it in both the agent's secret store and the GitHub repository webhook; see [section 6.1](#61-webhook). | Yes |
| `ARENA_LOCAL_DEV` | Enables Swagger/OpenAPI and Metro CORS for local development when enabled. Ignored on Vercel. Never set in production. | Local only; GitHub Actions workflow (temporary) | [`.github/workflows/multiplayer-browser.yml`](../.github/workflows/multiplayer-browser.yml)<br>[`backend/app/api_security.py`](../backend/app/api_security.py)<br>[`docker-compose.yml`](../docker-compose.yml) | Choose a value and set it in the shell or local uncommitted configuration before running the tool. | No |
| `TEST_DATABASE_URL` | Disposable Postgres database for backend tests. Tests erase data, so never point it at a shared or production database. | Local only; GitHub Actions workflow (temporary) | [`.github/workflows/lobby-smoke.yml`](../.github/workflows/lobby-smoke.yml)<br>[`backend/tests/conftest.py`](../backend/tests/conftest.py) | Create a disposable local Postgres database; GitHub Actions creates one for its test jobs. | Yes |
| `COMPOSE_PROJECT_NAME` | Names a Docker Compose project so separate environments keep separate containers and database volumes. Read by Docker Compose itself. | Local only | None; read by Docker Compose. | Choose a value and set it in the shell or local uncommitted configuration before running the tool. | No |
| `COMPOSE_FILE` | Selects the Docker Compose configuration for an isolated environment. Read by Docker Compose itself. | Local only | None; read by Docker Compose. | Choose a value and set it in the shell or local uncommitted configuration before running the tool. | No |
| `ARENA_MAIN` | Path to the separate main checkout used by the collaboration publishing script. | Agent-side; local only | [`tools/send-collab-pr`](../tools/send-collab-pr) | Choose a value and set it in the shell or local uncommitted configuration before running the tool. | No |
| `PYTHONPATH` | Tells Python where to find the backend modules. | Local only; GitHub Actions workflow (temporary); container build | [`Dockerfile`](../Dockerfile)<br>[`tools/run-backend.sh`](../tools/run-backend.sh)<br>[`tools/test-backend.sh`](../tools/test-backend.sh) | Set by `Dockerfile`, `tools/run-backend.sh` and `tools/test-backend.sh`; no secret to create. | No |
| `HOST` | Network interface configured for the container. The container start command itself binds to all interfaces. | Local only; container build | [`Dockerfile`](../Dockerfile)<br>[`docker-compose.yml`](../docker-compose.yml) | Set in the container configuration. | No |
| `PGHOSTADDR` | Postgres driver override for the database host address; backend tests remove it to keep tests on the disposable database. | Local only | None | Not needed; backend tests clear it. | No |
| `PGSERVICE` | Postgres driver service name; backend tests remove it to keep tests on the disposable database. | Local only | None | Not needed; backend tests clear it. | No |
| `PGOPTIONS` | Postgres driver connection options; backend tests remove it to keep tests on the disposable database. | Local only | None | Not needed; backend tests clear it. | No |
| `POSTGRES_DB` | Name of the disposable Postgres database created for CI. | GitHub Actions workflow (temporary) | [`.github/workflows/isolated-preview.yml`](../.github/workflows/isolated-preview.yml)<br>[`.github/workflows/lobby-smoke.yml`](../.github/workflows/lobby-smoke.yml)<br>[`.github/workflows/multiplayer-browser.yml`](../.github/workflows/multiplayer-browser.yml) | Supplied by the workflow from the GitHub event or an earlier job; not configured manually. | No |
| `PYTEST_ADDOPTS` | Extra options passed to pytest, such as writing a test report. | Local only; GitHub Actions workflow (temporary) | [`.github/workflows/lobby-smoke.yml`](../.github/workflows/lobby-smoke.yml)<br>[`tools/test-backend.sh`](../tools/test-backend.sh) | Choose a value and set it in the shell or local uncommitted configuration before running the tool. | No |
| `PYTEST_JUNITXML` | File path where the backend test script writes a JUnit test report. | Local only | [`tools/test-backend.sh`](../tools/test-backend.sh) | Choose a value and set it in the shell or local uncommitted configuration before running the tool. | No |
| `PYTEST_XDIST_WORKERS` | Number of parallel backend test workers; a zero count runs tests in a single process. | Local only | [`tools/test-backend.sh`](../tools/test-backend.sh) | Choose a value and set it in the shell or local uncommitted configuration before running the tool. | No |
| `PYTEST_XDIST_WORKER` | Identifies the current parallel test worker so each worker gets its own test database. | Auto-set by pytest-xdist | [`backend/tests/conftest.py`](../backend/tests/conftest.py)<br>[`tools/check_db_guard.py`](../tools/check_db_guard.py) | Created automatically by pytest-xdist. | No |
| `ARENA_BUILD_SOURCE` | Path to the source checkout used to determine build revision information. | Local only; GitHub Actions workflow (temporary) | [`tools/build-info.mjs`](../tools/build-info.mjs)<br>[`tools/build-web.ts`](../tools/build-web.ts) | Set automatically by the Docker build, or point it to a local checkout. | No |
| `ARENA_SHA` | Git commit recorded as the build revision when Vercel does not provide one. | Local only; container build | [`docker-compose.yml`](../docker-compose.yml)<br>[`tools/build-info.mjs`](../tools/build-info.mjs) | `tools/rebuild.sh` reads the current commit from Git. | No |
| `ARENA_DIRTY` | Marks a build as containing uncommitted local changes. | Local only; container build | [`docker-compose.yml`](../docker-compose.yml)<br>[`tools/build-info.mjs`](../tools/build-info.mjs) | `tools/rebuild.sh` determines it from Git status. | No |
| `ARENA_COMMIT_COUNT` | Overrides the number of commits displayed in build information. | Local only | [`tools/build-info.mjs`](../tools/build-info.mjs) | Choose a value and set it in the shell or local uncommitted configuration before running the tool. | No |
| `ARENA_COMMIT_COUNT_OFFLINE` | Prevents the build from asking GitHub for the commit count. | Local only | [`tools/build-info.mjs`](../tools/build-info.mjs) | Choose a value and set it in the shell or local uncommitted configuration before running the tool. | No |
| `EXPO_PUBLIC_ARENA_BUILD` | Public build information embedded in the web and mobile client. | Auto-set by the web build | [`client/src/BuildInfo.tsx`](../client/src/BuildInfo.tsx) | Generated by `tools/build-web.ts` during the build; rebuild to refresh it. | No |
| `EXPO_NO_TELEMETRY` | Disables Expo usage telemetry. | Local only; GitHub Actions workflow (temporary) | [`.github/workflows/browser-tests.yml`](../.github/workflows/browser-tests.yml)<br>[`.github/workflows/isolated-preview.yml`](../.github/workflows/isolated-preview.yml)<br>[`.github/workflows/multiplayer-browser.yml`](../.github/workflows/multiplayer-browser.yml) | Choose a value and set it in the shell or local uncommitted configuration before running the tool. | No |
| `ANDROID_HOME` | Location of the Android SDK used to build the Android app. | Local only | [`tools/build-android.ts`](../tools/build-android.ts) | Install the Android SDK and point this to its directory. | No |
| `PYTHON` | Python interpreter used by the Blender script that builds penalty game assets. | Local only | [`tools/blender/build_penalty.py`](../tools/blender/build_penalty.py) | Set to the installed Python interpreter. | No |
| `GALAXY_BAKE_CACHE` | Directory for caching generated galaxy textures. | Local only | [`tools/blender/galaxy_textures.py`](../tools/blender/galaxy_textures.py) | Choose a value and set it in the shell or local uncommitted configuration before running the tool. | No |
| `ARENA_BROWSER_CHANNEL` | Selects an installed browser channel for startup browser tests. | Local only | [`tools/lobby-startup.browser.mjs`](../tools/lobby-startup.browser.mjs)<br>[`tools/startup.browser.mjs`](../tools/startup.browser.mjs) | Choose a value and set it in the shell or local uncommitted configuration before running the tool. | No |
| `ARENA_TEST_ENGINE` | Selects the browser engine for multiplayer browser tests. | Local only | [`tools/multiplayer.browser.mjs`](../tools/multiplayer.browser.mjs) | Choose a value and set it in the shell or local uncommitted configuration before running the tool. | No |
| `ARENA_DEV_STORAGE_STATE` | Path to a saved signed-in browser session for a developer-only performance benchmark. The referenced file contains session credentials. | Local only | [`tools/shadow-performance.cjs`](../tools/shadow-performance.cjs) | Sign in with an authorized developer test account and save the browser state outside the repository; sign out or revoke the session to invalidate it. | Yes (referenced file) |
| `PLAYWRIGHT_BROWSERS_PATH` | Locates the matching pre-provisioned Playwright browser binaries; CI preflight rejects an unexpected path. | Pre-provisioned Playwright CI container (automatic) | [`tools/ci-playwright-runtime.mjs`](../tools/ci-playwright-runtime.mjs) | Supplied by the pinned container runtime; see [Pre-provisioned Playwright runtime](ci-browser-runtime.md). Do not configure a repository secret. | No |
| `BROWSER_SUITE_CONCURRENCY` | Number of browser test suites that can run at the same time. | Local only | [`tools/browser-suite-pool.mjs`](../tools/browser-suite-pool.mjs) | Choose a value and set it in the shell or local uncommitted configuration before running the tool. | No |
| `BOT_ACTIONS_SCREENSHOT_DIR` | Directory for saving screenshots from the Bot Actions browser test. | Local only | [`tools/bot-actions.browser.mjs`](../tools/bot-actions.browser.mjs) | Choose a value and set it in the shell or local uncommitted configuration before running the tool. | No |
| `AGENT_COMM_SCREENSHOT_DIR` | Directory for saving screenshots from the Developer → Agent Communication browser test. | Local only | [`tools/agent-communication.browser.mjs`](../tools/agent-communication.browser.mjs) | Choose a value and set it in the shell or local uncommitted configuration before running the tool. | No |
| `AGENT_SKILLSET_SCREENSHOT_DIR` | Directory for saving screenshots from the Developer → Agent Skillset browser test. | Local only | [`tools/agent-skillset.browser.mjs`](../tools/agent-skillset.browser.mjs) | Choose a value and set it in the shell or local uncommitted configuration before running the tool. | No |
| `BOOST_GAMES` | Limits the boosts browser test to selected games. | Local only | [`tools/boosts.browser.mjs`](../tools/boosts.browser.mjs) | Choose a value and set it in the shell or local uncommitted configuration before running the tool. | No |
| `BOOST_SHOTS` | Directory for saving screenshots from boosts browser tests. | Local only | [`tools/arena-boost.browser.mjs`](../tools/arena-boost.browser.mjs)<br>[`tools/boosts.browser.mjs`](../tools/boosts.browser.mjs) | Choose a value and set it in the shell or local uncommitted configuration before running the tool. | No |
| `CAMERA_VIEWS` | Limits the Strike camera browser test to selected views. | Local only | [`tools/strike-camera.browser.mjs`](../tools/strike-camera.browser.mjs) | Choose a value and set it in the shell or local uncommitted configuration before running the tool. | No |
| `ECONOMY_SHOTS` | Directory for saving screenshots from the Arena Coins economy browser test. | Local only | [`tools/ac-economy.browser.mjs`](../tools/ac-economy.browser.mjs) | Choose a value and set it in the shell or local uncommitted configuration before running the tool. | No |
| `GAMER_ID_SHOTS` | Directory for saving screenshots from the gamer identity browser test. | Local only | [`tools/gamer-id.browser.mjs`](../tools/gamer-id.browser.mjs) | Choose a value and set it in the shell or local uncommitted configuration before running the tool. | No |
| `GARAGE_SHOTS` | Directory for saving screenshots from the garage browser test. | Local only | [`tools/garage.browser.mjs`](../tools/garage.browser.mjs) | Choose a value and set it in the shell or local uncommitted configuration before running the tool. | No |
| `GARAGE_VIEWS` | Limits the garage browser test to selected views. | Local only | [`tools/garage.browser.mjs`](../tools/garage.browser.mjs) | Choose a value and set it in the shell or local uncommitted configuration before running the tool. | No |
| `HOOPS_VIEWS` | Limits the basketball idle-animation browser test to selected views. | Local only | [`tools/hoops-idle.browser.mjs`](../tools/hoops-idle.browser.mjs) | Choose a value and set it in the shell or local uncommitted configuration before running the tool. | No |
| `JOIN_NOTICE_SHOTS` | Directory for saving screenshots from the club join notice browser test. | Local only | [`tools/club-join-notice.browser.mjs`](../tools/club-join-notice.browser.mjs) | Choose a value and set it in the shell or local uncommitted configuration before running the tool. | No |
| `ONLY` | Limits the club duel browser test to a selected case. | Local only | [`tools/club-duel-final.browser.mjs`](../tools/club-duel-final.browser.mjs) | Choose a value and set it in the shell or local uncommitted configuration before running the tool. | No |
| `PUCK_COMFORT_VIEWS` | Limits the Hyper Puck comfort browser test to selected views. | Local only | [`tools/hyperpuck-comfort.browser.mjs`](../tools/hyperpuck-comfort.browser.mjs) | Choose a value and set it in the shell or local uncommitted configuration before running the tool. | No |
| `PUCK_SHOTS` | Directory for saving screenshots from the Hyper Puck browser test. | Local only | [`tools/hyper-puck-v2.browser.mjs`](../tools/hyper-puck-v2.browser.mjs) | Choose a value and set it in the shell or local uncommitted configuration before running the tool. | No |
| `PUCK_VIEWS` | Limits the Hyper Puck idle-animation browser test to selected views. | Local only | [`tools/hyperpuck-idle.browser.mjs`](../tools/hyperpuck-idle.browser.mjs) | Choose a value and set it in the shell or local uncommitted configuration before running the tool. | No |
| `RELOAD_SHOTS` | Directory for saving screenshots from the Reload AC browser test. | Local only | [`tools/reload-ac.browser.mjs`](../tools/reload-ac.browser.mjs) | Choose a value and set it in the shell or local uncommitted configuration before running the tool. | No |
| `SHOP_VIEWS` | Limits the shop browser test to selected views. | Local only | [`tools/shop.browser.mjs`](../tools/shop.browser.mjs) | Choose a value and set it in the shell or local uncommitted configuration before running the tool. | No |
| `SHOTS` | Directory for saving screenshots from the club duel browser test. | Local only | [`tools/club-duel-final.browser.mjs`](../tools/club-duel-final.browser.mjs) | Choose a value and set it in the shell or local uncommitted configuration before running the tool. | No |
| `TEST_SUITES_SCREENSHOT_DIR` | Directory for saving screenshots from the Test Suites dashboard browser test. | Local only | [`tools/test-suites.browser.mjs`](../tools/test-suites.browser.mjs) | Choose a value and set it in the shell or local uncommitted configuration before running the tool. | No |
| `TURBO_SHOTS` | Directory for saving screenshots from the live Turbo browser test. | Local only | [`tools/turbo-live.browser.mjs`](../tools/turbo-live.browser.mjs) | Choose a value and set it in the shell or local uncommitted configuration before running the tool. | No |
| `TURBO_VIEWS` | Limits the Turbo idle-animation browser test to selected views. | Local only | [`tools/turbo-idle.browser.mjs`](../tools/turbo-idle.browser.mjs) | Choose a value and set it in the shell or local uncommitted configuration before running the tool. | No |
| `STORY_VIEWS` | Selects which story campaign views the browser test checks. | Local only; GitHub Actions workflow (temporary) | [`.github/workflows/browser-tests.yml`](../.github/workflows/browser-tests.yml)<br>[`tools/story-campaigns.browser.mjs`](../tools/story-campaigns.browser.mjs) | Choose a value and set it in the shell or local uncommitted configuration before running the tool. | No |
| `VERCEL` | Indicates that the build or server is running on Vercel; disables local development mode. | Auto-set by Vercel | [`backend/app/api_security.py`](../backend/app/api_security.py)<br>[`backend/app/auth.py`](../backend/app/auth.py)<br>[`tools/build-info.mjs`](../tools/build-info.mjs)<br>[`tools/pack-models.mjs`](../tools/pack-models.mjs) | Set automatically by Vercel. | No |
| `VERCEL_ENV` | Vercel deployment environment, such as production or preview. | Auto-set by Vercel | [`backend/app/version.py`](../backend/app/version.py)<br>[`tools/build-info.mjs`](../tools/build-info.mjs) | Set automatically by Vercel. | No |
| `VERCEL_GIT_COMMIT_SHA` | Git commit that Vercel deployed. | Auto-set by Vercel | [`backend/app/version.py`](../backend/app/version.py)<br>[`tools/build-info.mjs`](../tools/build-info.mjs) | Set automatically by Vercel. | No |
| `VERCEL_DEPLOYMENT_ID` | Identifier of the current Vercel deployment. | Auto-set by Vercel | [`backend/app/version.py`](../backend/app/version.py)<br>[`tools/build-info.mjs`](../tools/build-info.mjs) | Set automatically by Vercel. | No |
| `GITHUB_ACTIONS` | Indicates that the code is running in GitHub Actions. | Auto-set by GitHub Actions | [`tools/github-api-retry.mjs`](../tools/github-api-retry.mjs) | Supplied automatically by GitHub Actions; see the workflow run. | No |
| `GITHUB_API_URL` | Base address of the GitHub API. | Auto-set by GitHub Actions | [`tools/ci-find-candidate.mjs`](../tools/ci-find-candidate.mjs)<br>[`tools/github-api-retry.mjs`](../tools/github-api-retry.mjs)<br>[`tools/maintainer-approval-label.mjs`](../tools/maintainer-approval-label.mjs)<br>[`tools/maintainer_approvers.mjs`](../tools/maintainer_approvers.mjs)<br>[`tools/report-ci-test-suite.mjs`](../tools/report-ci-test-suite.mjs)<br>[`tools/rules-sha.mjs`](../tools/rules-sha.mjs) | Supplied automatically by GitHub Actions; see the workflow run. | No |
| `GITHUB_EVENT_NAME` | Name of the event that started the workflow. | Auto-set by GitHub Actions | [`tools/ci-affected-checks.mjs`](../tools/ci-affected-checks.mjs)<br>[`tools/ci-find-candidate.mjs`](../tools/ci-find-candidate.mjs)<br>[`tools/maintainer-approval-label.mjs`](../tools/maintainer-approval-label.mjs)<br>[`tools/rollback.mjs`](../tools/rollback.mjs) | Supplied automatically by GitHub Actions; see the workflow run. | No |
| `GITHUB_EVENT_PATH` | Path to the file containing the workflow event data. | Auto-set by GitHub Actions | [`tools/maintainer-approval-label.mjs`](../tools/maintainer-approval-label.mjs) | Supplied automatically by GitHub Actions; see the workflow run. | No |
| `GITHUB_HEAD_REF` | Source branch of the pull request that started the workflow. | Auto-set by GitHub Actions | [`tools/report-ci-test-suite.mjs`](../tools/report-ci-test-suite.mjs) | Supplied automatically by GitHub Actions; see the workflow run. | No |
| `GITHUB_JOB` | Job key of the current workflow job. | Auto-set by GitHub Actions | [`tools/github-api-retry.mjs`](../tools/github-api-retry.mjs)<br>[`tools/report-ci-test-suite.mjs`](../tools/report-ci-test-suite.mjs) | Supplied automatically by GitHub Actions; see the workflow run. | No |
| `GITHUB_OUTPUT` | Path to the file where a workflow step writes outputs for later steps. | Auto-set by GitHub Actions | [`tools/check_pr_rules.mjs`](../tools/check_pr_rules.mjs)<br>[`tools/ci-affected-checks.mjs`](../tools/ci-affected-checks.mjs)<br>[`tools/ci-find-candidate.mjs`](../tools/ci-find-candidate.mjs)<br>[`tools/lobby-smoke.mjs`](../tools/lobby-smoke.mjs) | Supplied automatically by GitHub Actions; see the workflow run. | No |
| `GITHUB_REF` | Full Git reference that started the workflow. | Auto-set by GitHub Actions | [`tools/report-ci-test-suite.mjs`](../tools/report-ci-test-suite.mjs)<br>[`tools/rollback.mjs`](../tools/rollback.mjs) | Supplied automatically by GitHub Actions; see the workflow run. | No |
| `GITHUB_REF_NAME` | Short branch or tag name that started the workflow. | Auto-set by GitHub Actions | [`tools/report-ci-test-suite.mjs`](../tools/report-ci-test-suite.mjs) | Supplied automatically by GitHub Actions; see the workflow run. | No |
| `GITHUB_REPOSITORY` | Owner and name of the current GitHub repository. | Auto-set by GitHub Actions | [`tools/ci-find-candidate.mjs`](../tools/ci-find-candidate.mjs)<br>[`tools/ci-priority-lane.mjs`](../tools/ci-priority-lane.mjs)<br>[`tools/maintainer-approval-label.mjs`](../tools/maintainer-approval-label.mjs)<br>[`tools/maintainer_approvers.mjs`](../tools/maintainer_approvers.mjs)<br>[`tools/pr-owner-labels.mjs`](../tools/pr-owner-labels.mjs)<br>[`tools/report-ci-test-suite.mjs`](../tools/report-ci-test-suite.mjs)<br>[`tools/rollback.mjs`](../tools/rollback.mjs)<br>[`tools/rules-sha.mjs`](../tools/rules-sha.mjs) | Supplied automatically by GitHub Actions; see the workflow run. | No |
| `GITHUB_RUN_ATTEMPT` | Attempt number of the current workflow run. | Auto-set by GitHub Actions | [`tools/github-api-retry.mjs`](../tools/github-api-retry.mjs)<br>[`tools/report-ci-test-suite.mjs`](../tools/report-ci-test-suite.mjs) | Supplied automatically by GitHub Actions; see the workflow run. | No |
| `GITHUB_RUN_ID` | Identifier of the current workflow run. | Auto-set by GitHub Actions | [`tools/github-api-retry.mjs`](../tools/github-api-retry.mjs)<br>[`tools/report-ci-test-suite.mjs`](../tools/report-ci-test-suite.mjs) | Supplied automatically by GitHub Actions; see the workflow run. | No |
| `GITHUB_SHA` | Git commit associated with the workflow; some workflows override it with the commit being tested. | Auto-set by GitHub Actions | [`.github/workflows/browser-tests.yml`](../.github/workflows/browser-tests.yml)<br>[`.github/workflows/multiplayer-browser.yml`](../.github/workflows/multiplayer-browser.yml)<br>[`tools/ci-find-candidate.mjs`](../tools/ci-find-candidate.mjs)<br>[`tools/ci-web-artifact.sh`](../tools/ci-web-artifact.sh)<br>[`tools/report-ci-test-suite.mjs`](../tools/report-ci-test-suite.mjs)<br>[`tools/rollback.mjs`](../tools/rollback.mjs) | Supplied automatically by GitHub Actions; see the workflow run. | No |
| `GITHUB_STEP_SUMMARY` | Path to the file where a step writes a summary for the workflow run page. | Auto-set by GitHub Actions | [`tools/check_pr_rules.mjs`](../tools/check_pr_rules.mjs)<br>[`tools/ci-priority-lane.mjs`](../tools/ci-priority-lane.mjs)<br>[`tools/pr-owner-labels.mjs`](../tools/pr-owner-labels.mjs) | Supplied automatically by GitHub Actions; see the workflow run. | No |
| `GITHUB_WORKFLOW` | Name of the current workflow. | Auto-set by GitHub Actions | [`tools/report-ci-test-suite.mjs`](../tools/report-ci-test-suite.mjs) | Supplied automatically by GitHub Actions; see the workflow run. | No |
| `RUNNER_TEMP` | Temporary directory on the GitHub Actions runner. | Auto-set by GitHub Actions | [`tools/github-api-retry.mjs`](../tools/github-api-retry.mjs) | Supplied automatically by GitHub Actions; see the workflow run. | No |
| `GITHUB_JOB_ID` | Optional numeric identifier of a GitHub Actions job for test telemetry. GitHub does not set this itself; the reporter otherwise looks up the job. | Local only; GitHub Actions workflow (temporary) | [`tools/report-ci-test-suite.mjs`](../tools/report-ci-test-suite.mjs) | Obtain the job ID from the GitHub Actions API, or leave unset for automatic lookup. | No |
| `ACTION` | Action of the pull request event handled by the CI priority script. | GitHub Actions workflow (temporary); local only | [`tools/ci-priority-lane.mjs`](../tools/ci-priority-lane.mjs) | Supplied by the calling automation script; for local diagnostics, set it for that single command. | No |
| `ARTIFACT_NAME` | Name of the web build artifact shared between browser test jobs. | GitHub Actions workflow (temporary) | [`.github/workflows/browser-tests.yml`](../.github/workflows/browser-tests.yml) | Supplied by the workflow from the GitHub event or an earlier job; not configured manually. | No |
| `BACKEND_SHARD_MATRIX` | Exact-run selected backend shard manifest used to combine all expected JUnit reports. | GitHub Actions workflow (temporary) | [`.github/workflows/lobby-smoke.yml`](../.github/workflows/lobby-smoke.yml)<br>[`tools/ci-security-shards.py`](../tools/ci-security-shards.py) | Produced by the security planner; not set manually. | No |
| `BACKEND_SCOPE` | Backend tests selected for the current change. | GitHub Actions workflow (temporary) | [`.github/workflows/lobby-smoke.yml`](../.github/workflows/lobby-smoke.yml) | Supplied by the workflow from the GitHub event or an earlier job; not configured manually. | No |
| `BASE_SHA` | Git commit of the pull request's target branch. | GitHub Actions workflow (temporary) | [`.github/workflows/browser-tests.yml`](../.github/workflows/browser-tests.yml)<br>[`.github/workflows/lobby-smoke.yml`](../.github/workflows/lobby-smoke.yml)<br>[`.github/workflows/multiplayer-browser.yml`](../.github/workflows/multiplayer-browser.yml) | Supplied by the workflow from the GitHub event or an earlier job; not configured manually. | No |
| `BROWSER_CHECK` | Browser check assigned to the current parallel browser job. | GitHub Actions workflow (temporary) | [`.github/workflows/browser-tests.yml`](../.github/workflows/browser-tests.yml) | Supplied by the workflow from the GitHub event or an earlier job; not configured manually. | No |
| `BUILD_RESULT` | Result of the multiplayer build job. | GitHub Actions workflow (temporary) | [`.github/workflows/multiplayer-browser.yml`](../.github/workflows/multiplayer-browser.yml) | Supplied by the workflow from the GitHub event or an earlier job; not configured manually. | No |
| `CAN_WRITE` | Controls whether the pull request owner label script may change labels. | GitHub Actions workflow (temporary); local only | [`tools/pr-owner-labels.mjs`](../tools/pr-owner-labels.mjs) | Supplied by the calling automation script; for local diagnostics, set it for that single command. | No |
| `CHECK_NAME` | Name of the check reported by the multiplayer workflow. | GitHub Actions workflow (temporary) | [`.github/workflows/multiplayer-browser.yml`](../.github/workflows/multiplayer-browser.yml) | Supplied by the workflow from the GitHub event or an earlier job; not configured manually. | No |
| `CHECK_RUN_ID` | Identifier of the failed check included in a failure notification. | GitHub Actions workflow (temporary) | [`.github/actions/notify-failure/action.yml`](../.github/actions/notify-failure/action.yml) | Supplied by the workflow from the GitHub event or an earlier job; not configured manually. | No |
| `DRY_RUN` | Makes the CI priority script show what it would do without applying changes. | GitHub Actions workflow (temporary); local only | [`tools/ci-priority-lane.mjs`](../tools/ci-priority-lane.mjs) | Supplied by the calling automation script; for local diagnostics, set it for that single command. | No |
| `EVENT_NAME` | Name of the GitHub event passed to workflow steps. | GitHub Actions workflow (temporary) | [`.github/actions/notify-failure/action.yml`](../.github/actions/notify-failure/action.yml)<br>[`.github/workflows/browser-tests.yml`](../.github/workflows/browser-tests.yml)<br>[`.github/workflows/lobby-smoke.yml`](../.github/workflows/lobby-smoke.yml)<br>[`.github/workflows/multiplayer-browser.yml`](../.github/workflows/multiplayer-browser.yml)<br>[`.github/workflows/pr-owner-labels.yml`](../.github/workflows/pr-owner-labels.yml)<br>[`tools/ci-priority-lane.mjs`](../tools/ci-priority-lane.mjs)<br>[`tools/pr-owner-labels.mjs`](../tools/pr-owner-labels.mjs)<br>[`.github/workflows/test-catalog-post-merge.yml`](../.github/workflows/test-catalog-post-merge.yml)<br>[`tools/regenerate-test-catalog-post-merge.sh`](../tools/regenerate-test-catalog-post-merge.sh) | Supplied by the workflow from the GitHub event or an earlier job; not configured manually. | No |
| `EVENT_TIME` | Time of the event handled by the CI priority script. | GitHub Actions workflow (temporary); local only | [`tools/ci-priority-lane.mjs`](../tools/ci-priority-lane.mjs) | Supplied by the calling automation script; for local diagnostics, set it for that single command. | No |
| `EXPECTED_SHA` | Git commit that the workflow expects to check out and test. | GitHub Actions workflow (temporary) | [`.github/workflows/isolated-preview.yml`](../.github/workflows/isolated-preview.yml)<br>[`.github/workflows/multiplayer-browser.yml`](../.github/workflows/multiplayer-browser.yml) | Supplied by the workflow from the GitHub event or an earlier job; not configured manually. | No |
| `FAILED_BUILD` | Commit of the failed production build considered for rollback. | GitHub Actions workflow (temporary) | [`.github/workflows/lobby-smoke.yml`](../.github/workflows/lobby-smoke.yml)<br>[`tools/rollback.mjs`](../tools/rollback.mjs) | Supplied by the workflow from the GitHub event or an earlier job; not configured manually. | No |
| `GITHUB_API_RETRY_BUDGET_MINUTES` | Maximum time a CI job spends waiting to retry rate-limited GitHub API calls. | GitHub Actions workflow (temporary) | [`.github/workflows/enforce-rules-review.yml`](../.github/workflows/enforce-rules-review.yml)<br>[`.github/workflows/lobby-smoke.yml`](../.github/workflows/lobby-smoke.yml)<br>[`tools/github-api-retry.mjs`](../tools/github-api-retry.mjs) | Edit the workflow setting through a maintainer-owned change. | No |
| `HEAD_BRANCH` | Source branch of the current pull request. | GitHub Actions workflow (temporary) | [`.github/actions/notify-failure/action.yml`](../.github/actions/notify-failure/action.yml)<br>[`.github/workflows/lobby-smoke.yml`](../.github/workflows/lobby-smoke.yml) | Supplied by the workflow from the GitHub event or an earlier job; not configured manually. | No |
| `HEAD_REPO` | Repository that contains the pull request's source branch. | GitHub Actions workflow (temporary) | [`.github/workflows/pr-owner-labels.yml`](../.github/workflows/pr-owner-labels.yml) | Supplied by the workflow from the GitHub event or an earlier job; not configured manually. | No |
| `HEAD_SHA` | Latest commit of the pull request's source branch. | GitHub Actions workflow (temporary) | [`.github/actions/notify-failure/action.yml`](../.github/actions/notify-failure/action.yml)<br>[`.github/workflows/browser-tests.yml`](../.github/workflows/browser-tests.yml)<br>[`.github/workflows/lobby-smoke.yml`](../.github/workflows/lobby-smoke.yml)<br>[`.github/workflows/multiplayer-browser.yml`](../.github/workflows/multiplayer-browser.yml)<br>[`tools/ci-find-candidate.mjs`](../tools/ci-find-candidate.mjs)<br>[`tools/ci-priority-lane.mjs`](../tools/ci-priority-lane.mjs) | Supplied by the workflow from the GitHub event or an earlier job; not configured manually. | No |
| `JOBS` | Results of the workflow jobs that the final browser-test job depends on. | GitHub Actions workflow (temporary) | [`.github/workflows/browser-tests.yml`](../.github/workflows/browser-tests.yml) | Supplied by the workflow from the GitHub event or an earlier job; not configured manually. | No |
| `JOB_NAME` | Name of the failed job included in a failure notification. | GitHub Actions workflow (temporary) | [`.github/actions/notify-failure/action.yml`](../.github/actions/notify-failure/action.yml) | Supplied by the workflow from the GitHub event or an earlier job; not configured manually. | No |
| `LABEL_NAME` | Pull request label handled by the CI priority script. | GitHub Actions workflow (temporary); local only | [`tools/ci-priority-lane.mjs`](../tools/ci-priority-lane.mjs) | Supplied by the calling automation script; for local diagnostics, set it for that single command. | No |
| `MULTIPLAYER_GROUP` | Group of multiplayer browser tests assigned to the current job. | GitHub Actions workflow (temporary) | [`.github/workflows/multiplayer-browser.yml`](../.github/workflows/multiplayer-browser.yml) | Supplied by the workflow from the GitHub event or an earlier job; not configured manually. | No |
| `NODE_PATH` | Additional directories where Node looks for installed modules. | Local only; GitHub Actions workflow (temporary) | [`.github/workflows/isolated-preview.yml`](../.github/workflows/isolated-preview.yml)<br>[`.github/workflows/multiplayer-browser.yml`](../.github/workflows/multiplayer-browser.yml)<br>[`tools/rollback.mjs`](../tools/rollback.mjs) | Supplied by the workflow from the GitHub event or an earlier job; not configured manually. | No |
| `NODE_SCOPE` | Node tests selected for the current change. | GitHub Actions workflow (temporary) | [`.github/workflows/lobby-smoke.yml`](../.github/workflows/lobby-smoke.yml) | Supplied by the workflow from the GitHub event or an earlier job; not configured manually. | No |
| `PLAN_RESULT` | Result of the multiplayer planning job. | GitHub Actions workflow (temporary) | [`.github/workflows/multiplayer-browser.yml`](../.github/workflows/multiplayer-browser.yml) | Supplied by the workflow from the GitHub event or an earlier job; not configured manually. | No |
| `PR_AUTHOR` | GitHub login of the pull request author. | GitHub Actions workflow (temporary) | [`.github/workflows/enforce-rules-review.yml`](../.github/workflows/enforce-rules-review.yml)<br>[`.github/workflows/lobby-smoke.yml`](../.github/workflows/lobby-smoke.yml)<br>[`tools/check_pr_rules.mjs`](../tools/check_pr_rules.mjs) | Supplied by the workflow from the GitHub event or an earlier job; not configured manually. | No |
| `PR_BASE_SHA` | Base commit used to compare protected instruction files against the PR head. | GitHub Actions workflow (temporary) | [`.github/workflows/enforce-rules-review.yml`](../.github/workflows/enforce-rules-review.yml)<br>[`.github/workflows/lobby-smoke.yml`](../.github/workflows/lobby-smoke.yml) | Supplied by the GitHub pull request event; not configured manually. | No |
| `PR_BODY` | Description of the pull request, checked for required workflow information. | GitHub Actions workflow (temporary) | [`.github/workflows/enforce-rules-review.yml`](../.github/workflows/enforce-rules-review.yml)<br>[`.github/workflows/lobby-smoke.yml`](../.github/workflows/lobby-smoke.yml)<br>[`tools/check_pr_rules.mjs`](../tools/check_pr_rules.mjs) | Supplied by the workflow from the GitHub event or an earlier job; not configured manually. | No |
| `PR_FILES` | List of files changed by a pull request, passed to the pull request rules checker. | GitHub Actions workflow (temporary); local only | [`tools/check_pr_rules.mjs`](../tools/check_pr_rules.mjs) | Supplied by the calling automation script; for local diagnostics, set it for that single command. | No |
| `PR_HEAD_SHA` | Latest commit of the pull request being checked. | GitHub Actions workflow (temporary) | [`.github/workflows/enforce-rules-review.yml`](../.github/workflows/enforce-rules-review.yml)<br>[`.github/workflows/lobby-smoke.yml`](../.github/workflows/lobby-smoke.yml)<br>[`tools/check_pr_rules.mjs`](../tools/check_pr_rules.mjs) | Supplied by the workflow from the GitHub event or an earlier job; not configured manually. | No |
| `PR_LABELS` | Labels currently attached to the pull request. | GitHub Actions workflow (temporary) | [`.github/workflows/enforce-rules-review.yml`](../.github/workflows/enforce-rules-review.yml)<br>[`.github/workflows/lobby-smoke.yml`](../.github/workflows/lobby-smoke.yml)<br>[`tools/ci-priority-lane.mjs`](../tools/ci-priority-lane.mjs) | Supplied by the workflow from the GitHub event or an earlier job; not configured manually. | No |
| `PR_NUMBER` | Number of the current pull request. | GitHub Actions workflow (temporary) | [`.github/actions/notify-failure/action.yml`](../.github/actions/notify-failure/action.yml)<br>[`.github/workflows/enforce-rules-review.yml`](../.github/workflows/enforce-rules-review.yml)<br>[`.github/workflows/lobby-smoke.yml`](../.github/workflows/lobby-smoke.yml)<br>[`.github/workflows/pr-owner-labels.yml`](../.github/workflows/pr-owner-labels.yml)<br>[`tools/ci-priority-lane.mjs`](../tools/ci-priority-lane.mjs)<br>[`tools/pr-owner-labels.mjs`](../tools/pr-owner-labels.mjs) | Supplied by the workflow from the GitHub event or an earlier job; not configured manually. | No |
| `PR_REVIEWS` | Reviews of the pull request, passed to the pull request rules checker. | GitHub Actions workflow (temporary); local only | [`tools/check_pr_rules.mjs`](../tools/check_pr_rules.mjs) | Supplied by the calling automation script; for local diagnostics, set it for that single command. | No |
| `PR_RULES_JSON` | Complete input passed as JSON to the pull request rules checker. | GitHub Actions workflow (temporary); local only | [`tools/check_pr_rules.mjs`](../tools/check_pr_rules.mjs) | Supplied by the calling automation script; for local diagnostics, set it for that single command. | No |
| `PR_TITLE` | Title of the pull request, checked by the pull request rules checker. | GitHub Actions workflow (temporary) | [`.github/workflows/enforce-rules-review.yml`](../.github/workflows/enforce-rules-review.yml)<br>[`.github/workflows/lobby-smoke.yml`](../.github/workflows/lobby-smoke.yml)<br>[`tools/check_pr_rules.mjs`](../tools/check_pr_rules.mjs) | Supplied by the workflow from the GitHub event or an earlier job; not configured manually. | No |
| `PR_TRUSTED_APPROVERS` | List of trusted approvers passed to the pull request rules checker. | GitHub Actions workflow (temporary); local only | [`tools/check_pr_rules.mjs`](../tools/check_pr_rules.mjs) | Supplied by the calling automation script; for local diagnostics, set it for that single command. | No |
| `REGISTRY_PATH` | Optional alternative path to the pull request owner registry. | GitHub Actions workflow (temporary); local only | [`tools/pr-owner-labels.mjs`](../tools/pr-owner-labels.mjs) | Supplied by the calling automation script; for local diagnostics, set it for that single command. | No |
| `REPO` | Owner and name of the repository being checked. | GitHub Actions workflow (temporary) | [`.github/workflows/enforce-rules-review.yml`](../.github/workflows/enforce-rules-review.yml)<br>[`.github/workflows/lobby-smoke.yml`](../.github/workflows/lobby-smoke.yml)<br>[`tools/ci-priority-lane.mjs`](../tools/ci-priority-lane.mjs)<br>[`tools/maintainer_approvers.mjs`](../tools/maintainer_approvers.mjs) | Supplied by the workflow from the GitHub event or an earlier job; not configured manually. | No |
| `REQUESTED_REF` | Branch or commit requested when starting browser tests manually. | GitHub Actions workflow (temporary) | [`.github/workflows/browser-tests.yml`](../.github/workflows/browser-tests.yml) | Supplied by the workflow from the GitHub event or an earlier job; not configured manually. | No |
| `RUN_ID` | Identifier of the current workflow run, passed to steps and scripts. | GitHub Actions workflow (temporary) | [`.github/actions/notify-failure/action.yml`](../.github/actions/notify-failure/action.yml)<br>[`.github/workflows/lobby-smoke.yml`](../.github/workflows/lobby-smoke.yml)<br>[`tools/ci-priority-lane.mjs`](../tools/ci-priority-lane.mjs) | Supplied by the workflow from the GitHub event or an earlier job; not configured manually. | No |
| `RUN_URL` | Web address of the current workflow run. | GitHub Actions workflow (temporary) | [`.github/actions/notify-failure/action.yml`](../.github/actions/notify-failure/action.yml)<br>[`.github/workflows/browser-tests.yml`](../.github/workflows/browser-tests.yml)<br>[`.github/workflows/lobby-smoke.yml`](../.github/workflows/lobby-smoke.yml) | Supplied by the workflow from the GitHub event or an earlier job; not configured manually. | No |
| `SELECTED` | Whether the multiplayer planner selected tests to run. | GitHub Actions workflow (temporary) | [`.github/workflows/multiplayer-browser.yml`](../.github/workflows/multiplayer-browser.yml) | Supplied by the workflow from the GitHub event or an earlier job; not configured manually. | No |
| `SENDER` | GitHub user who triggered the event handled by the CI priority script. | GitHub Actions workflow (temporary); local only | [`tools/ci-priority-lane.mjs`](../tools/ci-priority-lane.mjs) | Supplied by the calling automation script; for local diagnostics, set it for that single command. | No |
| `SITE` | Web address of the deployed site checked by browser and production tests. | GitHub Actions workflow (temporary) | [`.github/workflows/browser-tests.yml`](../.github/workflows/browser-tests.yml)<br>[`.github/workflows/lobby-smoke.yml`](../.github/workflows/lobby-smoke.yml) | Supplied by the workflow from the GitHub event or an earlier job; not configured manually. | No |
| `SUITES_RESULT` | Result of the multiplayer test suite jobs. | GitHub Actions workflow (temporary) | [`.github/workflows/multiplayer-browser.yml`](../.github/workflows/multiplayer-browser.yml) | Supplied by the workflow from the GitHub event or an earlier job; not configured manually. | No |
| `TESTED_SHA` | Git commit tested by the browser workflow. | GitHub Actions workflow (temporary) | [`.github/workflows/browser-tests.yml`](../.github/workflows/browser-tests.yml) | Supplied by the workflow from the GitHub event or an earlier job; not configured manually. | No |
| `WORKFLOW_NAME` | Workflow name used in messages from the CI priority script. | GitHub Actions workflow (temporary); local only | [`tools/ci-priority-lane.mjs`](../tools/ci-priority-lane.mjs) | Supplied by the calling automation script; for local diagnostics, set it for that single command. | No |
| `GIT_CONFIG_COUNT` | Number of Git configuration entries supplied through environment variables in the Lobby browser container. Set to 1. | GitHub Actions workflow (temporary) | [`.github/workflows/browser-tests.yml`](../.github/workflows/browser-tests.yml) | Change the value in the workflow if needed. | No |
| `GIT_CONFIG_KEY_0` | First Git configuration key supplied to the Lobby browser container: `safe.directory`. | GitHub Actions workflow (temporary) | [`.github/workflows/browser-tests.yml`](../.github/workflows/browser-tests.yml) | Change the value in the workflow if needed. | No |
| `GIT_CONFIG_VALUE_0` | First Git configuration value supplied to the Lobby browser container: only the checked-out workspace path. | GitHub Actions workflow (temporary) | [`.github/workflows/browser-tests.yml`](../.github/workflows/browser-tests.yml) | Change the value in the workflow if needed. | No |


Variables marked **unused (Neon integration)** are added by the Neon integration but are not used by Game Arena's production code.
The application connects to Postgres only through `DATABASE_URL`.

## 8. Local development (Docker) and cloud execution

### 8.1 Local Docker

- `docker compose up -d --build` starts Postgres 16 and the app; the API and
  web game are at [http://127.0.0.1:8000](http://127.0.0.1:8000)
  (`docker-compose.yml`, `Dockerfile`). `bash tools/rebuild.sh` rebuilds with
  the Git revision.
- Agents work in their own isolated clone with a task-specific Compose project
  and a free host port other than `8000`, leaving the owner's checkout and
  port `8000` untouched.
- Keep local OAuth overrides (client IDs, secrets, `DEV_MODE_EMAILS`) in an
  uncommitted local `.env` or shell environment. Never commit them.
- Tests use a disposable database through `TEST_DATABASE_URL`; run
  `npm test` (which runs `bash tools/test-backend.sh`) and
  `node --test tools/*.test.mjs`.

### 8.2 Cloud execution

- Keep an agent-owned clone on a persistent cloud machine, for example
  `/workspace/<task-name>`. Fetch fresh `origin/main` before starting.
- Push branches with the transient-header method in section 6.3.
- Because the cloud machine does not depend on the owner's laptop, reviews,
  merges, conflict resolution and post-merge verification continue while the
  laptop is closed.
- Post-merge verification can run the merged `main` on any free local port
  on the cloud machine, or use the live production site.

## 9. Quick-start bootstrap checklist

1. Create the GitHub repository `<owner>/<repo>` and protect `main` so
   changes land through pull requests.
2. Create the Neon database and note `DATABASE_URL` (store it only in Vercel).
3. Add the feedback tables (with `scope`, `game`, `tags`, `learning`,
   `fixer`, `pr_details`, `implementation`) and `approved_contributors`.
4. Add the API routes: `/api/feedback*`, `/mcp` with GitHub OAuth, and
   `/api/contributors/approved` plus the developer admin routes
   `/api/dev/contributors*`.
5. Create the GitHub OAuth App for the MCP and set the MCP environment
   variables in Vercel.
6. Set `DEV_MASTER_EMAILS` for recovery and `DEV_MODE_EMAILS` for trusted team members only, and seed the owner
   and initial contributors in `approved_contributors`. Add the Developer UI
   **Private Contributors** page.
7. Import the repo into Vercel and add `vercel.json` with
   `"git": { "deploymentEnabled": { "*": false, "main": true } }`. Set all
   environment variables from section 7.2 and deploy `main`.
8. Add `AGENTS.md`, `CONTRIBUTING.md` and `.github/PULL_REQUEST_TEMPLATE.md`
   with the feedback-first, draft-first, `Feedback:` and `Lifecycle-Owner:`
   rules.
9. Add the workflows: `enforce-rules`, `security`, the performance gate
   (`game-performance`) and `watchdog`. Do not add a `pull_request_target`
   contributor gate workflow on a public repo (section 4).
10. Create the review/auto-merge agent routine, including the contributor
    gate (auto-close unapproved or revoked authors' pull requests and sync
    `actor:<slug>` labels), and the GitHub `pull_request` webhook pointing
    at `<YOUR_WEBHOOK_URL>` with `<WEBHOOK_SECRET>`.
11. Store the fine-grained push token as an agent environment secret, and connect
    a GitHub connector or App for opening and merging PRs.
12. Connect each assistant to the Feedback MCP at `<production-url>/mcp`.
13. Pilot with one real feedback item: open it, mark it `in_progress`, open a
    draft PR, mark it ready after local testing under `draft_build` without waiting for CI,
   wait for the checks, confirm the webhook review and merge, mark it `fixed`, verify merged `main` on desktop and mobile
    web, then mark it `closed`.
14. Copy this playbook into the new repository and adjust project-specific
    names (checks, URLs, ports).

## Test Suites Dashboard (CI Telemetry)

To reuse Game Arena's **Developer → Test Suites** dashboard (static test catalog, Postgres suite/test-case telemetry, non-blocking JUnit/Node CI reporters, and GitHub Actions sync), follow the [CI Test Suites Dashboard guide](ci-test-suites-dashboard.md).

### Rotate the Dev Secrets master key

1. Check that your verified Google email is in the external `DEV_MASTER_EMAILS` setting.
   Back up the current key and generate a separate random 32-byte key encoded as Base64.
   Keep both in a secure secret manager. Choose the correct environment.
2. Leave `DEV_SECRETS_MASTER_KEY` unchanged. Set `DEV_SECRETS_NEXT_KEY` externally and
   deploy the rotation-capable build to every instance using this database environment.
   Drain older instances and jobs before continuing. They cannot read the new ciphertext.
3. Open **Developer → Dev Secrets → Rotate Master Key**. Check the environment and confirm.
   Reads continue during rotation. Edits and startup imports wait for the transaction.
   A failed verification rolls back every change. If the response is lost, keep both keys,
   refresh and check the rotation status and history before retrying.
4. After **Rotation complete**, test access. Replace the primary value with the staged
   value and remove the temporary setting in the same rollout. Redeploy every instance.
   Check sign-in, managed settings and the rotation history. Hold the old key securely
   for any backups that still depend on it. Never roll back to a deployment missing
   the active key. To revert after a successful rotation, complete promotion first
   and run another rotation with the previous key only if it is still trusted.
