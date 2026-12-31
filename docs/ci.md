# Lobby and dialog checks

**[Maintainer-owned releases](pr-lifecycle-claims.md#maintainer-owned-releases).**
A verified maintainer with CI and Merge roles may handle their own PR through
production verification. In either review mode, `reserve_maintainer_merge`
replaces the separate CI Agent and Code Review Agent handoffs for that PR.
Tests and the protected-file approval policy still apply.
The standard handoffs below remain mandatory for all contributor PRs.

The two checks below run in the separate Browser tests workflow
(`browser-tests.yml`), not in pull request or push CI (feedback #371). See
[Browser tests run separately](#browser-tests-run-separately). They reuse the
candidate web app built by `browser-build` and use isolated Chromium contexts
with synthetic guest data. API requests are intercepted. The `security` job in
the Lobby startup workflow separately tests real endpoints against disposable Postgres. For the other
browser checks, see [Every browser check](ci-commands.md#every-browser-check).

- **Lobby smoke** checks all 12 tiles and opens and closes feedback on desktop.
- **Dialog regressions** checks desktop (1280 × 800) and touch-enabled phone
  (390 × 844) layouts. It checks close controls, outside clicks and taps,
  Escape, scroll gestures, and visual stability of the close control. It reopens
  feedback to check the draft and category, and checks the chosen match length
  after dismissing in-game panels.

The checks run independently. A failure in one leaves the other running.
To gate only on smoke, require **Lobby smoke** in the main branch ruleset
after the first run. Required checks are configured in GitHub settings.
Neither local check deploys the app or initiates a rollback.

## Parallel backend tests in `security`

Feedback #250 speeds up the mandatory `security` check without adding runners
or renaming it. `tools/test-backend.sh` runs the backend suite with
`pytest-xdist` (`python3 -m pytest -q -n auto --dist load`), so one worker
process runs per CPU available to each backend runner (4 on
`ubuntu-latest`). `pytest-xdist` is pinned in `backend/requirements.txt`,
which the script already installs.

Feedback #399 retains the required check name `security` as a fail-closed
aggregate. `security-prepare` selects tests, runs the database guard, and
publishes the exact-run web artifact once. `security-backend` uses at most two
independent runners, each with its own disposable PostgreSQL service and its
own xdist workers. The planner partitions selected test files without overlap,
using measured per-file testcase duration estimates. An unknown selection
widens to the full backend inventory; new files receive a conservative estimate.
`security-node` runs the selected Node tests and catalog validation concurrently
with the shards. The final `security` job requires every selected shard and the
Node job to pass, combines the exact-run JUnit artifacts for one backend
telemetry report, and verifies cache-header coverage. Missing or unexpected
reports fail the gate. Empty backend scope is allowed only when no web tests
are required. Main and manual runs retain the entire suite.

The measured baseline was 8m48s on main (run 52719860137; 404s pytest,
38s Node, ~37s web build). The initial timing snapshot comes from the isolated
1,518-test run on commit d18740e8. Re-measure main and a scoped PR after the
change, including queue wait, slowest shard, aggregation, and total runner
minutes. A faster critical path is the goal; the estimate is not a benchmark.
If the extra runners hurt overall throughput, revert the sharding change
without reducing coverage.

**Per-worker database isolation.** Tests truncate tables, so parallel workers
must never share a database. `backend/tests/conftest.py` still accepts only
the disposable local `TEST_DATABASE_URL` ending in `/arena_test`. When
pytest-xdist sets `PYTEST_XDIST_WORKER` (`gw0`, `gw1`, ...), the worker
connects to that validated base database, creates `arena_test_<worker>` on
the same server if it does not exist (serialized with an advisory lock), and
points `DATABASE_URL` at `arena_test_<worker>` before any application code is
imported. Each worker's tests call `init_db()` on their own database, so
truncation, DDL and locks never cross workers. Subprocess-based tests inherit
the worker's `DATABASE_URL`. Without xdist, `PYTEST_XDIST_WORKER` is unset and
the suite uses `arena_test` exactly as before. The preflight
`python3 backend/tests/conftest.py` runs before dependencies are installed and
without a worker id, so it never imports `psycopg`.

**Reuse on another project.**

1. Pin `pytest-xdist` next to `pytest` in the test requirements.
2. In the earliest test bootstrap (pytest `conftest.py` loaded before app
   imports), validate the disposable base database URL as before.
3. If `PYTEST_XDIST_WORKER` is set, accept only a strict worker id pattern,
   create `<base_db>_<worker>` on the same server, and rewrite only the
   database name of the validated URL.
4. Run `pytest -n auto` in the existing CI job; keep the job name and runner
   count unchanged.
5. Keep a single-process path (`PYTEST_XDIST_WORKERS=0 bash
   tools/test-backend.sh`) for debugging, and test the guard without database
   dependencies (`python3 tools/check_db_guard.py`).

## Browser tests run separately

Feedback #371: browser tests took about 35 minutes, so they no longer run in
pull request or push CI. Every other test still runs there.

- **Pull request and push CI** is `.github/workflows/lobby-smoke.yml` (Lobby
  startup). It runs `plan`, `ci-admission`, `enforce-rules`, `security`
  (backend pytest and `node --test tools/*.test.mjs`), `game-performance`,
  `watchdog`, the `gate-fail-fast` watchers and `notify-green`. It runs no
  browser test suite: the Lobby startup matrix, the `browser` startup
  check, `manual-browser-build`, the Multiplayer browser suites,
  `two-players` and the isolated `preview` are not part of it.
- **Production check on every push to `main`.** Lobby startup runs the
  lightweight `production-alias` job on pushes to `main` only, after `plan`
  and `ci-admission`, as the previous production check did. It checks out the
  commit, sets up Node 22 and installs Playwright with Chromium; it builds
  nothing. It waits for the production deployment of that commit and checks the
  production alias with `tools/lobby-smoke.mjs`. After three production
  startup failures it runs the guarded rollback, `tools/rollback.mjs`, under
  the same conditions as before. It uses the `lobby-deploy` concurrency group
  on `main`, so a newer push can supersede an older production check.
- **Browser tests** are `.github/workflows/browser-tests.yml`. It runs the
  full browser suite: `resolve-ref`, `plan`, `browser-build`, the Lobby
  startup matrix, the `browser` startup check, and the called
  `multiplayer-browser.yml` (Multiplayer suites and `two-players`) and
  `isolated-preview.yml` (`preview`) workflows.
- It runs on a nightly schedule at 10:00 UTC and on manual dispatch. It is
  not a required check, is not part of pull request CI, and posts
  no `notify-green` callback. It uses its own
  concurrency group, `browser-tests`, and never cancels a run.
- A pull request is reviewed and merged on the checks that run on it: the
  four mandatory checks (`enforce-rules`, `security`, `game-performance` and
  `watchdog`) and `plan` / `ci-admission`. A missing browser check on a pull
  request is expected, not a missing check.
- The separate Browser tests workflow also repeats the production alias check
  in its `browser` job when the tested revision is `main`. `resolve-ref`
  normalizes the input: an empty input on `main`, `main`, `refs/heads/main`,
  and the full or abbreviated SHA of the current `main` commit all match.
  This extra check never rolls back production, and its job concurrency group
  is separate from the `lobby-deploy` group.
- **Failure notification.** When a scheduled or dispatched Browser tests run
  on `main` has a failed job, the final `notify-browser-failure` job opens a
  GitHub issue titled "Browser tests failed on main" for CI Agent, or comments
  on that issue if it is still open. It also sends one callback to the existing
  CI failure webhook (`GROK_FAILFAST_WEBHOOK_SECRET`). Successful and cancelled
  runs, and runs that test another revision, send nothing. This notification
  does not change pull request CI.

For manual dispatch commands, see [Run the browser tests manually](ci-commands.md#run-the-browser-tests-manually).

## Mandatory-first CI and the dynamic browser matrix

Feedback #237 (Option B) puts the four mandatory checks ahead of the browser
suites and stops skipped browser checks from using runners.

**Workflows.** `.github/workflows/lobby-smoke.yml` (Lobby startup) is the only
workflow that runs on `pull_request` events (feedback #305). It runs `plan`,
`ci-admission`, `enforce-rules`, `security`, `game-performance` and `watchdog`.
Since feedback #371, `.github/workflows/browser-tests.yml` runs the Lobby
startup browser matrix and the `browser` startup check, and calls
`multiplayer-browser.yml` and `isolated-preview.yml` as reusable
`workflow_call` workflows. Those two files have
no triggers of their own. Every check keeps its exact name inside the called
workflows, but GitHub prefixes called jobs with the caller job name, so they
appear as `multiplayer / two-players`, `multiplayer / Multiplayer / layouts`
and `preview / preview`. `enforce-rules` runs only on pull requests, including
`edited` events, so fixing a title or body re-runs it; a title or body edit
re-runs only `enforce-rules`. Lobby startup does not run on pull request
review events. When a pull request review is submitted or dismissed, the
separate workflow `.github/workflows/enforce-rules-review.yml` runs its only
job, `enforce-rules`, in its own concurrency group. It checks out the base
commit and uses the same checker, approver config and exit-3 behavior as
Lobby startup, and it defines no `security`, `game-performance`, `watchdog`,
`notify-green` or `gate-fail-fast` job, so a review event never replaces
those checks with skipped results.
## Protected-file approval policy

**GitHub ruleset dependency.** Native required code-owner review can still
block a PR even when the repository checker grants an exemption. A repository
administrator must separately align the GitHub ruleset with this policy before
such PRs can merge without a human review. Keep contributor and safeguard
protections enforced. This change does not configure a direct-main bypass.

The protected-file approval policy distinguishes verified maintainer authors
from contributors. Verified maintainers may change ordinary protected code
and workflows without a separate human approval. The checker permits only
recognized safe edits to agent instructions without human approval. Currently
these are exact allowlisted spelling corrections in plain prose, such as
`teh` to `the`, with unchanged file structure. Other edits need approval.
Unclassified agent-instruction changes and changes to CODEOWNERS, trusted
approvers, or approval and merge enforcement code and workflows require an
independent eligible human maintainer's `APPROVED`
review on the current head. Contributor protected-file changes retain the
existing approval requirement. Contributor protections remain in force.
Missing or ambiguous identity or diff evidence
cannot establish an exemption.

The human approver must be a different principal from the verified author
and Lifecycle-Owner. An older head, bot approval or another identity for the
same principal does not count. Agents must never submit reviews through a
human maintainer's account or token. Required CI, independent review and
GitHub branch protections remain in force. The checker uses trusted
configuration from `main`. The separate `.github/workflows/enforce-rules-review.yml` workflow starts
`enforce-rules` on review submissions and dismissals without replacing other checks.

In `shadow_only` mode, an `APPROVED` or `CHANGES_REQUESTED` GitHub review on the exact current head from an eligible human maintainer is also an accepted code review verdict, alongside the registered App verdict (feedback #407). Eligibility uses the same trusted-approver source as `tools/maintainer_approvers.mjs` (`tools/maintainer-approvers.json`). The human reviewer must be independent of the verified author, the Lifecycle-Owner and any repair delegates. If either source requests changes on that head, changes win. Dismissed and stale reviews do not count, and plain comments neither count nor cancel a verdict. CI Agent may merge or send the pull request back on that verdict, with every other gate unchanged: exact-head CI must be green, `main` must be green, required protected-file approvals still apply, and CI never merges a pull request owned by its own principal. Agents still never submit `APPROVED` or `CHANGES_REQUESTED` reviews through a human account. `distributed_enforced` behavior is unchanged: only the independent exact-head MCP verdict is authoritative there. `tools/review_verdict.mjs` implements this in `shadowReviewVerdict`.
An App approval never counts where the protected-file policy requires
human maintainer approval. Maintainers must not give agents tokens that can
submit reviews as them.
Maintainers are the accounts with the maintainer role in the
private contributor table. Workflows cannot read that table, so CI decides
who counts as a maintainer approver from GitHub, using the single config
`tools/maintainer-approvers.json` (by default, a reviewer with admin or
maintain permission on this repository). GitHub maintainer access must be
kept in sync with the maintainer role in that table. Required native code-owner
review stays in place: CODEOWNERS lists both existing eligible maintainer
accounts on protected paths, so the other human code owner can approve an
exact-head PR. Keep that roster aligned with verified active maintainers and
GitHub permissions. An authorized CI Agent
or Code Review Agent may author a protected-file PR using its verified
maintainer login or optional registered App. Apply the protected-file
approval policy above and the independent policy-specific code review gate. `security` runs on pull requests, pushes and
manual Lobby startup runs.

**Maintainer approval label.** Automation adds `needs-maintainer-approval` when a pull request requires independent human approval and has no eligible current-head `APPROVED` review. It removes the label automatically once that approval lands on the head, and any new push puts the label back until the new head is approved. Agents never remove the label by hand; only the automation does. Fork pull request runs are read-only; pushes to `main`, manual runs and a scheduled run every 30 minutes reconcile all open pull requests, including forks, from the default branch.

**Order.**

1. `plan`, `enforce-rules`, `security`, `game-performance` and `watchdog`
   start together, in parallel. `plan` checks out the full history, installs
   nothing and runs `tools/ci-affected-checks.mjs --plan` once, so it
   finishes in seconds.
2. `plan` writes `matrix` (JSON `{"include": [...]}` with only the Lobby
   startup checks this run needs), `has_suites` (`true` or `false`) and
   `browser` (`true` or `false`). Pushes to `main` and manual runs plan the
   full suite. A changed-file planning error plans the full suite; if the
   suite manifest itself cannot load, the plan fails and blocks review.
   In Lobby startup these outputs no longer start browser jobs.
3. If any mandatory check fails, its `gate-fail-fast` watcher cancels the
   rest of that same run.
4. In Browser tests, `resolve-ref` picks the revision, `plan` plans the full
   suite, and `browser-build` builds the shared web output. The Lobby startup
   matrix waits for `browser-build`, and each Lobby shard then waits for the
   shared web build that `browser-build` publishes.

**Runner budget.** The budget plans for up to 5 pull request runs at once
and allows at most 5 concurrent jobs for each pull request run. Since
feedback #371, neither pull requests nor pushes to `main` run browser jobs.
GitHub Free allows 20 concurrent hosted jobs for the account; a GitHub
Enterprise Cloud trial does not raise that limit.

Worst-case concurrent jobs for one run:

| Workflow | Jobs that can run together | Pull request | `main` / manual |
| --- | --- | --- | --- |
| Lobby startup | `plan`, `enforce-rules` (pull requests only), `security-prepare`, `game-performance` and `watchdog`. `ci-admission` replaces `plan`; after prepare, admission, game-performance and watchdog finish, at most two backend shards and one Node job run, then `security` aggregates. On `main`, `production-alias` replaces `ci-admission`. | 5 | 4 |
| **Total** | | **5** | **4** |

During the initial phase, `plan`, `enforce-rules`, `security-prepare`,
`game-performance` and `watchdog` start together. The shard phase waits for
prepare, `ci-admission`, game-performance and watchdog to finish; two backend jobs
and one Node job can then coexist with at most one enforce-rules or production
alias job. `ci-admission` starts after
`plan` finishes, even if `plan` failed, which keeps the run at no more than 5 jobs. On
`ci-admission` is always green and calls no API. A failure watcher starts only after the job it watches fails.

With up to 5 pull request runs going, the planned load is 5 × 5 = 25
jobs. At most 20 of them run at once on the account, and the remaining jobs wait
in GitHub's queue. `main` runs, the mandatory checks that run on every pull
request push and the separate Browser tests also share these
20 slots.

The separate Browser tests workflow keeps its own caps: the Lobby matrix
`max-parallel` is 4 and the Multiplayer matrix `max-parallel` is 2. One Browser
tests run uses at most 8 concurrent jobs: 4 Lobby shards plus the `browser`
startup check (5), 2 of the 4 Multiplayer shards (`turbo-live`, `layouts`,
`interactions`, `club-duel-final`) and 1 Isolated Game Arena preview. All 23
Lobby startup checks (including three Story views) and all 4 Multiplayer shards
are retained, and `fail-fast: false` still applies.

To resize this for another plan or project, check the jobs in each workflow,
count how many can run together, and multiply by the number of pull
request runs. Set each browser matrix's `max-parallel`, keep the shard count
unchanged, and update `tools/ci-admission.test.mjs`, which checks both budgets.

Browser checks that path scoping does not select are left out of the matrix,
so they never queue and never boot a runner. They no longer appear as
successful checks that skipped themselves; the `plan` log lists the selected
checks and the reason. The manifest orders longer estimated jobs first;
Hardcore expands into four disjoint jobs (layout, desktop, phone and
landscape), preserving all 19 scenarios and the original primary check name.

**Post-merge CI on main.** Every push to `main` runs the backend and Node
tests and the mandatory checks, but no browser suite (feedback #371). The full
browser suite runs nightly and on manual dispatch in Browser tests. A Browser
tests run is capped at 8 concurrent jobs (4 Lobby shards, `browser`,
2 Multiplayer shards and `preview`). No workflow cancels superseded runs on
`main`, so every post-merge `main` run finishes and regressions stay visible.

To reuse this on another project, keep the mandatory jobs and the browser
matrix in one workflow, add a `plan` job that outputs a matrix of the checks
the change needs plus a `has_suites` flag, gate the matrix on
`needs: [plan]` with `has_suites == 'true'`, cancel the run when a mandatory
job fails, and set
`max-parallel` below the account's concurrent runner limit.


## Pull request CI without admission

Feedback #402 removes the CI admission label and the admission gate completely,
because adding that label started a duplicate full CI run even after a run had
passed on the same head.

**Stale Rules line on any open PR.** An authorized CI Agent may replace an existing, well-formed but outdated `Rules: <sha>` line in the description of any open pull request, including a pull request owned by another owner, whether it is a draft or ready for review, with the current rules commit on `main` (`node tools/rules-sha.mjs`). It changes nothing else in the description, pushes no commit, and does not change the `Lifecycle-Owner` or ownership. A missing or malformed Rules line is left to the Lifecycle-Owner. This description-only edit does not make the CI Agent a repair delegate and does not disqualify it from reviewing or merging that pull request; every other review and merge gate is unchanged.

- Ready (non-draft) pull requests run Lobby startup on `opened`,
  `synchronize`, `reopened` and `ready_for_review`.
- Draft pull requests run no CI. Every Lobby startup job on a pull request
  requires `github.event.pull_request.draft == false`, so a draft's jobs are
  skipped until it is marked ready for review.
- Lobby startup no longer runs on `labeled` or `unlabeled`, so no label
  change starts, reruns or cancels CI.
- `plan` and the four mandatory checks (`enforce-rules`, `security`,
  `game-performance`, `watchdog`) run on every ready pull request.
- The `ci-admission` job stays as an always-green check, so a required check
  named `ci-admission` never waits on a check that no longer runs. It reads no
  labels and calls no API. `security-backend`, `security-node` and
  `production-alias` still wait for it to succeed.
- Before merging a pull request, find a successful Lobby startup run on the
  current head and check that every selected check passed.
- **While `main` is red:** a maintainer pauses normal merges, so all runners go
  to getting `main` green again. Runs already going keep running. Normal
  merges resume once the latest push run on `main` is green.

**Concurrency.** Pull request runs for `opened`, `synchronize`, `reopened`
and `ready_for_review` use the group `lobby-pr-<number>`
with `cancel-in-progress` enabled, so a new push cancels that pull request's
older run. `edited` only re-runs `enforce-rules` and uses a separate group per
run with `cancel-in-progress` disabled, so it neither cancels a full run nor
replaces a pending one. Pushes
to `main` and manual runs use `lobby-run-<run_id>`, one group per run, and
never cancel each other. `queue: max` is not used.

**Priority lane removed.** `priority-lane.yml` is deleted, along with its
close/reopen promotion, preemption and resume. `tools/ci-priority-lane.mjs`
stays only because `enforce-rules` still calls its `check-labels` command,
which checks that any `priority:critical` or `priority:high` label was applied
by `jayeshVenkat`.

To reuse this on another project, run the cheap checks on every pull request,
gate the heavy jobs on an admission label, add a gate job that reads the label
live and skips heavy jobs through an output while the label is missing, call secondary workflows with `workflow_call` from the main
workflow, give each pull request one concurrency group with cancel-in-progress
for pull request events only, and size `max-parallel` so one pull request stays
within its runner budget.

## GitHub API rate limits in CI

Feedback #305 keeps GitHub API rate limits from failing CI jobs as if the
author broke something. `tools/github-api-retry.mjs` retries HTTP 429 and
rate-limit or secondary-limit HTTP 403 responses. It honors `Retry-After`,
then `x-ratelimit-reset`, and otherwise uses exponential backoff with jitter,
for up to about 12 minutes. Other errors fail at once. If the limit is still
in place after the budget, the job fails with `infra: GitHub API rate limit`,
which marks an infrastructure failure rather than an author failure.

CLI calls share one cumulative waiting budget across paginated requests and all
steps in the same GitHub Actions job (feedback #307). `enforce-rules` sets
`GITHUB_API_RETRY_BUDGET_MINUTES` to 8 minutes and its job timeout to 12 minutes,
leaving 4 minutes for normal work and for reporting the infrastructure failure.
Every job using the helper must have a timeout greater than its retry budget.

`enforce-rules` lists pull request files through this helper instead of
`gh api`. The priority label check reads the labels from the event payload and
only calls the API for issue events when a priority label is present.

## Shared build artifacts and browser shards

Feedback #255 removes redundant Expo exports on selected Lobby browser runners.
In Lobby startup, `security-prepare` runs the web build when the changed files
need it and publishes the artifact under the exact candidate revision and
workflow attempt. Backend and Node runners reuse that artifact without
rebuilding; `security` is the aggregate gate.
In Browser tests, `browser-build` builds the shared web output once
(feedback #371).
Every Lobby matrix job verifies the artifact SHA-256, clean build revision and
HTML build ID before running its allowlisted command from
`tools/ci-browser-suites.mjs`. No mutable cross-revision web-output cache is
used. The exact PR-head isolated preview and the separate multiplayer
workflow still build independently, because PR merge-ref and branch-head
evidence must not be confused. The multiplayer build is reused by its own
four shards, each with a distinct disposable Postgres service and loopback server.

The backend suite retains the xdist databases described above. JUnit results
from the complete pytest run prove that all cache-header cases passed without
a duplicate invocation, and the 25 slowest test durations are logged for
future fixture optimization. The fixture schema setup is intentionally kept
unchanged to avoid masking migrations or resetting shared test data incorrectly.
Pip, npm and versioned Playwright browser caches reduce repeated downloads;
browser runners still install the pinned Playwright and pngjs tools and OS dependencies.

All existing commands and assertions remain in the test inventory.
Logical path selection expands every selected suite to all its shards.
The original Hardcore name identifies its layout shard, with three named
viewport shards that must also pass; the original unsharded command remains
available locally. Multiplayer `two-players` succeeds only if the planner
explicitly skipped the work or the build and every selected group succeeded.
Do not run concurrent 3D software renderers inside one runner: separate jobs
avoid frame-clock contention. Lobby stays capped at six concurrent jobs;
multiplayer stays capped at three.

Benchmark using elapsed time from first mandatory job to last selected
check, plus per-job wall time and summed runner time. PR #274's previous full
run 52297977126 took 24m20s from first planner/mandatory start to final
Hardcore completion; compare against the full candidate run rather than
claiming a speedup from a skipped path-scoped suite. Backend parallelism
from #250 and separate browser-script optimizations from #254 are independent.

## Path-scoped pull request CI and post-merge CI on main

Pull requests and pushes to `main` no longer run the browser test suite
(feedback #371). Pushes to `main` still run the `production-alias` job, which
checks production and performs the guarded rollback. The path selection below still decides which backend and Node
tests `security` runs, and `plan` still reports which browser checks a change
would select. Browser tests always run the **full** browser suite: every Lobby
startup check, the `browser` startup check and the `two-players` Multiplayer
browser check.

On a pull request, the `plan` job checks out the full history and runs
`tools/ci-affected-checks.mjs --plan` with the pull request base and head
(`git diff --name-only --no-renames <base>...<head>`). The helper decides
which checks are needed:

- **Game-only changes** (for example `client/src/Court*.tsx` for Fast Hoops,
  `client/src/bowling/`, `client/src/club/`, `client/src/hyperpuck*/`, a game's
  models or lobby card, or that game's dedicated browser test) run that game's
  browser checks, plus the cross-game checks that exercise it (Arena Boosts,
  Hardcore, Arena Shop, lobby dialogs or two-players where relevant).
- **Documentation-only changes** (`docs/**`, `*.md`) and Node unit test changes
  (`tools/*.test.mjs`) skip the browser suites. `security` still runs
  `node --test tools/*.test.mjs`, including `tools/ci-guide.test.mjs`.
- **Feature-scoped developer backend changes** run their own browser checks:
  the generated `backend/app/test_suites_catalog.json` and `dev_test_suites`
  run Test Suites UI; `dev_git_workflow` runs Git Workflow UI;
  `ci_queue` and `review_knowledge` run all developer page checks; `dev_agent_skillset` and
  `backend/app/agent_skillsets/**` run Agent Skillset UI when that suite exists,
  otherwise the developer page checks.
- **Backend changes** to developer, feedback or PR lifecycle endpoints run the
  Active Players and Git Workflow checks. Game backend changes (Club, Hyper
  Puck, garage, penalty, boosts, account) run the matching checks. Shared
  gameplay, auth, lobby or database backend files run the full suite. The
  `security` job runs the backend tests on every pull request.
- **Developer pages, account info, shop, boosts and lobby art** run their own
  checks.
- **Shared or core changes** (`client/App.tsx`, `client/src/GameFrame.tsx`,
  shared components, hooks, styles and utilities, `package.json`,
  `client/package.json`, lockfiles, `.github/workflows/**`, shared `tools/**`
  build or browser harness files, `tools/ci-affected-checks.mjs`) run the full
  browser suite before merge. Any path the helper does not recognise, and any
  error while listing changed files, also runs the full suite.

The four mandatory checks (`enforce-rules`, `security`, `game-performance`
and `watchdog`) always run in full on every pull request. A Lobby startup
check that path scoping does not need is left out of the dynamic matrix, so it
never starts a runner and does not appear in the checks list. The `plan` log
names the selected checks and the reason. The `two-players` aggregate check still reports success when path scoping
explicitly selects no multiplayer work; it does not start a database or
browser runner.

<a id="agent-types"></a>

### Admin and contributor agent types

The admin and contributor names map onto the three
[agent types](../AGENTS.md#agent-types). They do not define a separate set of
powers.

- **admin**: an agent running one of the maintainer-only roles,
  [CI](agents/maintainer/ci.md) or [Code review](agents/maintainer/code-review.md).
  Admin agents follow those role rules. The CI role manages the CI queue and
  declines every `rerun-request:` (no reruns at all). The Code review role
  reviews a ready pull request whose current head is all green.
- **contributor**: an agent running the
  [Build](../CONTRIBUTING.md#build-maintainers-and-contributors) role, which
  maintainers and contributors can both run. Contributor agents build fixes and
  features and never request reruns. All contributor agents are Build Agents. A Build Agent never changes a PR while it is ready for review; it works only on draft PRs.

Maintainer-only CI and Code review work stays with those roles, as described
in the agent type docs.

<a id="no-reruns-every-selected-check-must-pass"></a>

### CI rerun policy: every selected check must pass

These rules apply to every contributor: Claude, ChatGPT, Gemini, Maintainer Agent,
every other assistant or scheduler, and human contributors.

- **No retries or reruns.** Failed GitHub Actions jobs are never retried or
  rerun, including test failures, flakes and infrastructure failures. This
  covers the four mandatory checks (`enforce-rules`, `security`,
  `game-performance` and `watchdog`) and every browser check in Browser tests.
  Do not use **Re-run jobs**, **Re-run failed jobs** or **Re-run all jobs**,
  and do not ask anyone to.
- **No empty commits.** Empty commits to retrigger CI are banned.
- **All selected checks must pass.** Before reviewing or merging a pull request, all four mandatory
  checks (`enforce-rules`, `security`, `game-performance` and `watchdog`)
  **and** every selected path-scoped check that runs on that pull request
  must pass on the latest head. Browser checks do not run on pull requests
  (feedback #371), so a missing browser check does not block review or merge.
  A failed or pending selected check, or a selected check that
  should have run but is missing, blocks review and merge, even
  when the four mandatory checks passed.
- **Action on failure.** Inspect the failed job log. Fix any problem in the
  pull request, or merge current `main` into the branch once an unrelated
  fix has landed on `main`. Then push a new commit so GitHub Actions starts
  a clean run on the new head.

See which checks a change would run:

```sh
printf 'client/src/Court.tsx\n' | node tools/ci-affected-checks.mjs --event pull_request --files-from -
printf 'client/src/Court.tsx\n' | node tools/ci-affected-checks.mjs --plan --event pull_request --files-from -
node --test tools/ci-affected-checks.test.mjs
```

### When post-merge CI on main fails

Because pull requests no longer run browser checks, the nightly Browser tests
run on `main` is where browser regressions show up. If a post-merge run on `main` fails, confirm whether
it is a flake or a real regression, then either open a high-priority fix pull
request (with its own feedback item, as a draft, following the usual rules) or
revert the merge that broke `main`. The related feedback stays `fixed` and is
not closed until merged `main` passes the full suite and post-merge
verification. This applies to every contributor: Claude, ChatGPT, Gemini,
Maintainer Agent and human contributors.

## Post-merge test catalog

`backend/app/test_suites_catalog.json` is generated by
`node tools/generate-test-catalog.mjs`. When pull requests committed it,
almost every merge to `main` changed it and made the other open pull
requests conflict (feedback #379). Now only the post-merge job owns it.

- **Post-merge job.** `.github/workflows/test-catalog-post-merge.yml` runs on
  every push to `main` and on manual dispatch. Runs share the concurrency
  group `test-catalog-main` and never cancel each other. The job checks out
  the latest `main`, runs the generator and commits
  `chore: regenerate test catalog [catalog-bot]` only when the file changed.
  If `main` moves during the push, it fetches `main` again and regenerates
  from scratch; it never merges. It skips a push whose head is its own
  catalog commit, or that changed only the catalog, so it never loops.
- **Pull requests.** Never commit `backend/app/test_suites_catalog.json`.
  `enforce-rules` fails a pull request whose diff changes it, including a
  rename. The `security` check still runs
  `node tools/check-test-catalog.mjs` on every run, which generates the
  catalog to a temporary file and checks that it is valid, so broken suite
  definitions still fail. The committed catalog is not compared with the
  generator output on pull requests, and the Node test
  `tools/test-suites-catalog.test.mjs` checks the generator's fresh output
  instead, so a catalog that lags `main` until the job commits does not fail
  `main`.
- **Transition.** An open pull request that already changed the catalog
  merges current `main` and takes `main`'s version:
  `git checkout origin/main -- backend/app/test_suites_catalog.json`.
- **Setup a maintainer must do once.** The default-branch ruleset requires
  changes to `main` through a pull request, so the job pushes with a token of
  the GitHub App `game-arena-grok-bot`. A maintainer adds the repository
  secrets `CATALOG_APP_ID` (the App ID) and `CATALOG_APP_PRIVATE_KEY` (an App
  private key), and adds the App as a bypass actor with mode **Always** on
  the ruleset "Rule files need code-owner review". Until the secrets exist,
  the job ends with a warning and commits nothing, so `main` does not go red.
  If the secrets exist but the App cannot bypass the ruleset, the push is
  rejected and the job fails.
- **Production.** Vercel deploys only `main`, and the backend reads the
  committed file, which stays in the repository. Between a merge and the
  job's commit, the Test Suites dashboard can briefly list the catalog from
  before that merge.

## Fail-fast cancellation when a mandatory check fails

Feedback #260 stops a pull request run as soon as one of the four mandatory
checks (`enforce-rules`, `security`, `game-performance`, `watchdog`) fails,
so the remaining runners are freed and the failure can be fixed right away.
This works alongside the existing `gate-fail-fast` watchers, which cancel the
rest of the same Lobby startup run when a mandatory check fails.

**How it works.** Each mandatory job in `.github/workflows/lobby-smoke.yml`
ends with the same step:

```yaml
      - name: Cancel the pull request run after security fails
        if: failure() && github.event_name == 'pull_request' && github.event.action != 'edited'
        continue-on-error: true
        env:
          GITHUB_TOKEN: ${{ github.token }}
          MANDATORY_CHECK: security
          PR_HEAD_SHA: ${{ github.event.pull_request.head.sha }}
          PR_EVENT_ACTION: ${{ github.event.action }}
          PR_NUMBER: ${{ github.event.pull_request.number }}
        run: node tools/cancel-pr-run-on-mandatory-failure.mjs --schedule || true
```

1. The step runs only when the job has failed and only on `pull_request`
   events, and never on `edited` (title or body changes). Pushes to `main`
   and manual runs never cancel anything, so every post-merge `main` run
   still finishes and regressions stay visible. When `enforce-rules` fails
   only because it is waiting for a human maintainer approval
   (`approval_pending`), the step does not run and the other checks continue.
2. The step logs which mandatory check failed and that the remaining sibling
   jobs in the pull request run are being cancelled. It starts a detached
   worker (`--worker`) and exits 0.
3. The worker waits until the failed mandatory job itself has completed, so
   cancelling the run cannot turn that job's `failure` conclusion into
   `cancelled`. If that job completed with any conclusion other than
   `failure`, the worker cancels nothing. Otherwise it calls
   `POST /repos/{owner}/{repo}/actions/runs/{run_id}/cancel` for the Lobby
   startup run, which stops the other mandatory checks, `plan`,
   `ci-admission` and `notify-green` still running in it.

   The helper verifies the current run is a Lobby startup run and cancels only
   that Lobby startup run. It also looks for sibling runs of
   `multiplayer-browser.yml` (`two-players`) and `isolated-preview.yml`
   (`preview`), but since feedback #371 those workflows run only inside the
   nightly or manually dispatched Browser tests workflow, never on pull
   requests, so in practice only the Lobby startup run is cancelled. It
   identifies sibling workflows by their file paths
   and selects runs whose `event` is `pull_request`, whose head SHA matches,
   and whose `pull_requests` list contains this pull request's number
   (`PR_NUMBER`). It never cancels Priority lane runs (including `promote`,
   which can close and reopen a pull request), `workflow_run` runs, pushes to
   `main`, manual runs, scheduled Browser tests runs, or runs for a different
   pull request sharing the same head SHA. A run with no associated pull request is left alone. GitHub does
   not list associated pull requests for fork runs, so those runs finish on
   their own.
4. The workflow grants `actions: write` (alongside `contents: read` and
   `pull-requests: read`) so `GITHUB_TOKEN` can cancel runs.

**Author notification.** The worker posts one conversation comment on the
pull request through
`POST /repos/{owner}/{repo}/issues/{issue_number}/comments` when it cancelled
at least one run, or when the Lobby startup run had already been cancelled
(HTTP 409) after the same failure, for example by its `gate-fail-fast`
watcher. Its first line is
`<!-- ci-stopped:{head_sha} -->`. The comment names the failed mandatory check,
links to that job's log, and says the remaining CI runs were cancelled to free
runners. It tells the author not to rerun a test failure, but to fix the problem
and push a new commit (no empty commits); the queue manager starts CI on the new
head when a slot frees. The worker checks all existing comment pages and posts
only once per head SHA. If mandatory checks fail concurrently on different
runners, the earliest workflow comment is kept. Comment errors are logged and do
not change the failed job's result.

The four mandatory jobs each declare `issues: write` for this notification.
The `plan` job also declares `issues: write`. The workflow default is
`issues: read`, so other jobs cannot write comments.

**Title or body edits.** `lobby-smoke.yml` also runs on `pull_request`
`edited`, but an edit re-runs only `enforce-rules`; `plan`, `security`,
`game-performance`, `watchdog` and the other jobs are skipped. If
`enforce-rules` fails on an edit while an earlier `opened`,
`synchronize` or `reopened` run for the same head is still going,
cancelling would stop that earlier Lobby startup run, and fixing the title
or body would not rerun it. So the step also requires `github.event.action != 'edited'`,
and the helper independently skips cancellation when `PR_EVENT_ACTION`
(or the `action` in `GITHUB_EVENT_PATH`) is `edited`. The failed
`enforce-rules` check still reports its own failure.

**Fork pull requests.** `GITHUB_TOKEN` is read-only for pull requests from
forks, so the cancel call answers HTTP 403. The helper logs
`HTTP 403: GITHUB_TOKEN cannot cancel runs (fork pull requests get a read-only token)`
and exits 0; the step also uses `continue-on-error: true`. The failed
mandatory check keeps its `failure` conclusion and the sibling jobs simply
run to completion, as before.

For a fork pull request, the helper also tries to post a notification saying
which mandatory check failed and that it could not cancel the remaining runs.
If GitHub rejects reading or posting comments (HTTP 401 or 403), the helper logs
that the comment was skipped and exits 0. Fork cancellation rules are unchanged.

**What stays the same.** `enforce-rules` and its rules are unchanged. Failed
jobs are still never rerun: fix the pull request or merge current `main`
after an unrelated fix lands, and push a new commit. Cancelled sibling checks
are not passes, so the pull request cannot merge until a later push passes
every check.

To reuse this on another project, add the same `if: failure() &&
github.event_name == 'pull_request' && github.event.action != 'edited'` step with `continue-on-error: true` as
the last step of each required job, grant `actions: write` and `issues: write` on those jobs, and copy
`tools/cancel-pr-run-on-mandatory-failure.mjs`. Keep the wait for the failed
job to complete before cancelling, keep the event check inside the helper so
pushes to the default branch are never cancelled, and keep the helper exiting
0 on 401/403 so fork pull requests are not affected. Adapt `LOBBY_WORKFLOW`
and `SIBLING_WORKFLOWS` to that project's workflow files, and keep matching
runs by pull request number.

## Checks for pull requests from forks

For a [PR from a personal fork](../CONTRIBUTING.md), open the upstream PR's
**Checks** tab or ask your assistant to list runs for the latest PR head
SHA. If GitHub shows **Awaiting approval**, ask a maintainer to review and
approve the run. A Vercel preview authorization notice does not block review.

1. Check `enforce-rules`, `security`, `game-performance` and `watchdog`.
   Report each result and a link to its run on the PR.
2. Match the [isolated preview](#isolated-preview-in-github-actions) to the
   head SHA. Other PR jobs can check out GitHub's temporary merge commit.
   Use the preview logs and artifacts to verify the branch build. Exercise
   the changed behavior separately. For docs, check rendered text and links.
3. When the work is finished, tested locally and pushed, mark the draft
   ready for the first time directly, with no claim and no CI wait. The four
   required checks and every selected path-scoped check that runs on the
   pull request must pass on the latest head before merge. If a check fails,
   CI converts the pull request to draft. Follow the CI rerun policy: acquire
   `address_ci_failures` with `claim_pr_job` (`job_type: "address_ci_failures"`),
   inspect the log, fix the pull request or merge current `main` into the branch after an
   unrelated fix lands there, push a new commit, and mark it ready again
   under that `address_ci_failures` claim.
   See [CI rerun policy: every selected check must pass](#ci-rerun-policy-every-selected-check-must-pass).
   The same draft-first rule applies to every pull request, including
   pull requests opened directly in the upstream repository by
   `jayeshVenkat`'s own agents; see [AGENTS.md](../AGENTS.md).
4. Once every selected check passes on the current head, Code review acquires
   the [policy-specific review claim](../AGENTS.md#live-review-policy-and-worker-eligibility)
   and checks the
   diff, tests and quality. If it sends the pull request back to draft,
   acquire `address_ci_failures` with `claim_pr_job` before addressing the
   requested changes on the same branch, then mark it ready again. The pull request is merged only when the reviewer
   is satisfied. See
   [Roles & Responsibilities](../CONTRIBUTING.md#roles--responsibilities-maintainer-vs-collaborators).

`ready_for_review` is a deprecated alias for the stage 4 `address_ci_failures` claim; the server still accepts it.

## Unattended cloud PR lifecycle

Run the capability check at the start of each pass. Read upstream
[AGENTS.md](../AGENTS.md) and this guide through the GitHub connector.
Confirm GitHub can read the PR, exact branch tips and Actions jobs, and that
the feedback connector can read the linked report. For builds and browser
checks, use GitHub Actions and disposable cloud resources. The worker
operates independently of Venkat’s Mac, local checkout, port 8000 and
personal browser session.

For Build/Fix/post-merge work, resume only work assigned to the recorded lifecycle owner.
On each activation register presence and read `get_agent_management_policy`;
review and CI work require the effective assigned role, live authorization and
the [live review policy](../AGENTS.md#live-review-policy-and-worker-eligibility).
An existing worker with a conflicting fixed instruction must not execute this
work until its authorized scope is reconciled.

Reconcile the PR
and feedback with the private checkpoint before writing, and defer writes
if another worker is active. Record the repository, PR, feedback ID, owner,
exact head and base SHAs, merge SHA when available, results and links, and
the next action. Checkpoint before yielding while checks run or verification
is blocked.

Re-read the PR, branch tip and feedback before each applicable write. Use
the expected tip for a non-force branch update. After an uncertain write,
read back before retrying. Retry transient errors with bounded backoff.
If the revision moves, reconcile against the new revision before proceeding.
Mark a finished, locally tested pull request ready for the first time with no
claim and no CI wait. Acquire `address_ci_failures` with `claim_pr_job` before
fixing a pull request that was converted back to draft, and leave reviewing
(the policy-specific review claim) to Code review and merging to CI. After a confirmed merge, follow the
[sync and verification steps](../AGENTS.md#game-arena-development-workflow)
before closing feedback. See the [agent hooks guide](agent-hooks.md) for
missed-event reconciliation. For a local primary scheduler with an hourly
cloud standby scheduler, see the
[ChatGPT/Codex scheduler setup and failover guide](CHATGPT_SCHEDULER_SETUP.md).
For the narrower ready-for-review and post-merge jobs, use the
[PR lifecycle MCP claim protocol](pr-lifecycle-claims.md) once deployed and
validated. It provides per-PR claims and durable action locks, not GitHub
write authorization; both cooperating workers must use it before writing.

## Verify contributor webhook and lifecycle discovery

Use one approved contributor's real, scoped draft pull request as a
positive-path smoke check after a contributor-gate change. Do not create
fake player reports, change the approved list, or manually apply an actor
label to make the test pass.

- Open the draft with one `` Feedback: `#<id>` `` reference and the correct
  `Lifecycle-Owner: <github_login> (<actor>)` header. Confirm the webhook
  leaves the approved author's PR open and applies exactly one
  `actor:<actor>` label without manual intervention.
- Verify the PR appears in
  `is:pr is:open author:<login> label:actor:<actor>` and re-read its
  ownership header. If the label is missing or inconsistent, record the
  PR and observed metadata for the maintainer; do not claim a passed
  gate or adopt another actor's work.
- Confirm the lifecycle worker discovers the same PR and marks the finished,
  locally tested PR ready, and that the latest head and required Actions are
  verified before merge.
  Record the actual worker execution and check results; a scheduled task
  merely starting does not prove follow-up.
- After maintainer merge, verify the PR is discoverable through
  `is:pr is:merged author:<login> label:actor:<actor>`, then complete
  [the repository's merge, sync and feedback verification steps](../AGENTS.md#game-arena-development-workflow).
  A successful positive-path check does not prove that an unapproved
  contributor would be rejected; test that separately in an authorized
  isolated environment.

## Run locally

See [docs/ci-commands.md](ci-commands.md) for local setup and the browser command catalog; any agent may add new browser commands there.

### Parallel browser suites

Feedback #254 runs the independent scenarios inside the slowest browser
checks concurrently instead of one after another. `tools/browser-suite-pool.mjs`
exports `runScenarios(items, worker, concurrency)`, a bounded worker pool that
starts scenarios in order, keeps at most `concurrency` in flight, runs every
scenario even after one fails (so no coverage is lost) and rethrows the first
failure so the script still exits non-zero.

These scripts use it: `fast-hoops.browser.mjs`, `boosts.browser.mjs`,
`reload-ac.browser.mjs`, `gamer-id.browser.mjs`,
`turbo-idle.browser.mjs`, `garage.browser.mjs`,
`turbo-tracks.browser.mjs`, `hyperpuck-idle.browser.mjs`,
`hyperpuck-comfort.browser.mjs` and `hoops-idle.browser.mjs`. `arena-boost.browser.mjs` stays sequential:
under heavy CPU load its desktop view intermittently failed to close the
Arena Boost panel with Escape while another view ran beside it, so it keeps
the original one-view-at-a-time order. `ac-economy.browser.mjs` also stays
sequential: each of its views loads the Fast Hoops WebGL scene, and running
the views concurrently under SwiftShader on GitHub Actions starved
`#game-loading` past its 30s timeout. Each scenario
(a viewport, or a viewport and game pair) still opens its own Playwright
browser context with its own mocked wallet, session and API routes, and every
assertion and viewport check is unchanged. Scripts that one check runs in
sequence (for example the five Arena Boosts UI scripts) stay in sequence, so
at most one browser process runs per job.

**Concurrency guidance.** The default is 2 workers, which suits GitHub's
4-vCPU `ubuntu-latest` runner: the games draw with software WebGL
(SwiftShader), so too many simultaneous pages compete for CPU and can slow
animations that timing checks observe. Set `BROWSER_SUITE_CONCURRENCY=1` to
restore sequential execution when investigating a failure, or `3` on a larger
machine. Values are capped at 4, and invalid values fall back to 2. Unit tests
for the pool live in `tools/browser-suite-pool.test.mjs`.

On failure, inspect the reported viewport and step and the matching
`failure-*.png` files. GitHub Actions retains these images for five days.
Reproduce on the affected revision and investigate before taking release action.

## Isolated preview in GitHub Actions

The [isolated preview workflow](../.github/workflows/isolated-preview.yml)
runs only from the Browser tests workflow, nightly or on manual dispatch
(feedback #371). It checks
out the PR head or pushed commit, builds the web export and serves it on
the runner's loopback interface with FastAPI and a disposable PostgreSQL
database. The server stops when the job ends.

To verify a run, match its commit to the PR head or merged revision. Check
the logs for health, readiness and the expected API revision. The test
also compares the HTML build ID with the API build and rejects dirty builds.
Chromium opens and dismisses feedback by mouse on desktop and by touch on
a phone. It never submits feedback.

Under **Artifacts**, `preview-<sha>-<attempt>` contains `verified.json` and
screenshots of the lobby and open dialog at both sizes after a successful
run. Failed runs may have partial evidence. Artifacts expire after five days.

This smoke test supplements the [repository workflow](../AGENTS.md).
Follow its local checks, review rules and post-merge verification steps.
Test any affected game or interaction separately.

## Test Suites telemetry dashboard

Developer tools includes a **Test Suites** dashboard tracking per-suite and per-test pass/fail rates, queue and run durations, plain-English descriptions, and GitHub line links. See the [CI Test Suites Dashboard guide](ci-test-suites-dashboard.md) for the schema, ingest secret setup (`CI_TEST_METRICS_SECRET`), and reusable architecture.
