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
| `POST /mcp`, `GET /mcp`, `DELETE /mcp` | GitHub OAuth bearer token | Feedback MCP (JSON-RPC). Tools: `who_am_i`, `list_feedback`, `create_feedback`, `triage_feedback`, `close_feedback`. |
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

- **`DEV_MODE_EMAILS`**: comma-separated, verified sign-in emails of trusted
  active team members. Only these accounts get **Developer UI** access
  (feedback triage, Private Contributors management, game controls).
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
pushes. A `gate-fail-fast` watcher cancels the rest of that run if a mandatory
check fails (feedback #317). Pushes to `main` run the full backend and Node
suite, and also the `production-alias` job after `plan` and `ci-admission`.
That job waits for the pushed commit's deployment, checks the production alias
and runs the guarded rollback after three production startup failures
(feedback #371). The separate `.github/workflows/browser-tests.yml` runs the
full browser suite nightly and on manual dispatch: `resolve-ref`, its own
`plan`, `browser-build`, the Lobby startup browser matrix
(`needs: [resolve-ref, plan, browser-build]`), the `browser` startup check,
Multiplayer and preview. It runs at most 4 Lobby browser checks at once, does
not need `ci-admission`, and never rolls back production. Up to 5 pull requests
are admitted, each using at most 5 concurrent jobs (feedback #316). `ci-admission` is green with admitted yes/no: it reads the
live labels and outputs `admitted`, and every heavy job runs only when
`needs.ci-admission.outputs.admitted == 'true'`. Check that output's summary
before treating a pull request as green. Opening, reopening or pushing to a pull request, or adding or removing `ci:admitted`, cancels that pull request's older run, but pushes to `main` are never canceled (feedback #305). Marking a pull request ready starts no CI, and other label changes start no jobs and cancel nothing (feedback #315). See
[mandatory-first CI](ci.md#mandatory-first-ci-and-the-dynamic-browser-matrix).

**No reruns.** Failed GitHub Actions jobs are never retried or rerun, including
test failures, flakes and infrastructure failures, on the mandatory checks or
on the path-scoped browser checks. Do not ask anyone to rerun a failed job.
See the [CI rerun policy](../AGENTS.md#ci-rerun-policy-every-selected-check-must-pass).
Inspect the failed job log, fix
the pull request or merge current `main` into the branch once an unrelated fix lands there,
and push a new commit so a clean run starts. All four mandatory checks and
every selected path-scoped check that runs on the pull request must pass
before it is reviewed or merged. Also run the [default-branch review and merge gate](ci.md#protected-enforce-rules-job-feedback-249); once on `main`, a missing or unsuccessful trusted `enforce-rules-guard` result blocks review and merge. See
[CI rerun policy: every selected check must pass](ci.md#ci-rerun-policy-every-selected-check-must-pass).

**Fail-fast cancellation on mandatory failure (feedback #260).** The helper
is available for integration through a separate maintainer workflow change.
Automatic cancellation by this helper starts only after that workflow change.
Once integrated, each of the
four mandatory jobs ends with a step that runs only when
`if: failure() && github.event_name == 'pull_request' && github.event.action != 'edited'`. It logs which
mandatory check failed and schedules
`tools/cancel-pr-run-on-mandatory-failure.mjs`, which waits for the failed job
to record its `failure` conclusion and then cancels the rest of that pull
request's Lobby startup run plus the sibling `two-players` and `preview` runs
of the same pull request and head, freeing runners so the failure can be fixed
immediately. The helper matches workflow file paths and the pull request number,
and leaves Priority lane, `workflow_run`, and other pull requests' runs alone.
The workflow grants `actions: write` for this. The four mandatory jobs also grant `issues: write` to post one pull request comment per head SHA explaining the failure and how to fix it. Title or body edits
(`edited`) never cancel anything, because an edit re-runs only
`enforce-rules` and cancelling could stop an earlier run for the same head.
Pushes to `main` are never cancelled, `enforce-rules` is unchanged, and fork pull requests (read-only
token, HTTP 403) log a clear message and exit 0 with `continue-on-error: true`.
To reuse it, copy that step into each required job, using the configuration in
`tools/cancel-pr-run-proposed-workflow.json`, and copy the helper.

Pull requests and pushes to `main` do not run the browser test suite (feedback #371);
the full browser suite runs in `.github/workflows/browser-tests.yml`, nightly
and on manual dispatch. If a Browser tests run on `main` fails, it opens or
updates a GitHub issue and notifies CI Agent. If a post-merge run on `main` fails,
open a high-priority fix pull request or revert the merge, and keep the related
feedback unclosed until merged `main` is verified. See
[path-scoped pull request CI](ci.md#path-scoped-pull-request-ci-and-post-merge-ci-on-main).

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
   mark the PR **ready for review** the first time with no claim and no CI
   wait. CI admits ready PRs first. If a check fails or the PR
   conflicts with `main`, CI removes `ci:admitted` and converts it to
   draft. The author then acquires `address_ci_failures` with `claim_pr_job`
   (`job_type: "address_ci_failures"`) before fixing it, pushes and marks it
   ready again with `begin_pr_action` (`action: "mark_ready"`). Follow the [CI rerun policy](../AGENTS.md#ci-rerun-policy-every-selected-check-must-pass)
   and never push empty commits.
5. **Review.** Once `enforce-rules`, `security`, `game-performance`,
   `watchdog` and every selected path-scoped check pass on the latest head,
   Code review acquires `pr_review` with `claim_pr_job` (`job_type: "pr_review"`)
   and reviews the diff, tests and quality. Also run the [default-branch review and merge gate](ci.md#protected-enforce-rules-job-feedback-249); once on `main`, a missing or unsuccessful trusted `enforce-rules-guard` result blocks review and merge. CI merges only when the review is
   satisfactory; otherwise CI sends the PR back to draft with comments, returning it to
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
   what to fix, and convert the PR to draft. The author acquires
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

| Variable | Purpose |
| --- | --- |
| `DATABASE_URL` | Neon Postgres connection string. |
| `DEV_MODE_EMAILS` | Comma-separated verified emails with Developer UI access. |
| `DEV_AC_RELOAD_EMAILS` | Subset of developers allowed to use Developer > Reload AC. |
| `GOOGLE_CLIENT_ID` | Google sign-in client ID. |
| `FACEBOOK_APP_ID`, `FACEBOOK_APP_SECRET` | Facebook sign-in app credentials. |
| `GITHUB_MCP_CLIENT_ID`, `GITHUB_MCP_CLIENT_SECRET` | GitHub OAuth App for the Feedback MCP. |
| `FEEDBACK_MCP_TOKEN_SECRET` | Signs MCP access tokens (at least 32 random characters). |
| `FEEDBACK_MCP_WRITERS`, `FEEDBACK_MCP_READERS` | GitHub logins with MCP write or read-only access. |
| `FEEDBACK_MCP_PUBLIC_ORIGIN` | Optional fixed OAuth issuer origin (`<production-url>`). |
| `FEEDBACK_READ_TOKEN`, `FEEDBACK_REVIEW_TOKEN` | Separate REST credentials for private feedback reads and reviewer actions. |
| `CRON_SECRET` | Protects the retention cleanup cron endpoint. |
| `ARENA_LOCAL_DEV` | Local development only (`1` enables Swagger/OpenAPI and Metro CORS). Never set in production. |
| `TEST_DATABASE_URL` | Disposable local/CI test database; never a shared database. |

`VERCEL`, `VERCEL_ENV`, `VERCEL_GIT_COMMIT_SHA` and `VERCEL_DEPLOYMENT_ID`
are set by Vercel automatically.

Agent-side secrets (not Vercel): the webhook secret `<WEBHOOK_SECRET>` and the
fine-grained push token `<PUSH_TOKEN_ENV_VAR>`.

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
6. Set `DEV_MODE_EMAILS` for trusted team members only, and seed the owner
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
    draft PR, mark it ready after local testing with no claim and no CI wait,
   wait for the checks, confirm the webhook review and merge, mark it `fixed`, verify merged `main` on desktop and mobile
    web, then mark it `closed`.
14. Copy this playbook into the new repository and adjust project-specific
    names (checks, URLs, ports).

## Test Suites Dashboard (CI Telemetry)

To reuse Game Arena's **Developer → Test Suites** dashboard (static test catalog, Postgres suite/test-case telemetry, non-blocking JUnit/Node CI reporters, and GitHub Actions sync), follow the [CI Test Suites Dashboard guide](ci-test-suites-dashboard.md).
