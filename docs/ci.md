# Lobby and dialog checks

The Lobby startup workflow runs on pull requests and pushes to main. The two
checks below reuse the candidate web app built by security and use isolated Chromium contexts
with synthetic guest data. API requests are intercepted. The `security` job in the same workflow
separately tests real endpoints against disposable Postgres. For the other
browser checks, see [Every browser check](#every-browser-check).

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
process runs per CPU available to the single `security` runner (4 on
`ubuntu-latest`). `pytest-xdist` is pinned in `backend/requirements.txt`,
which the script already installs.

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

## Mandatory-first CI and the dynamic browser matrix

Feedback #237 (Option B) puts the four mandatory checks ahead of the browser
suites and stops skipped browser checks from using runners.

**One workflow.** `.github/workflows/lobby-smoke.yml` (Lobby startup) now runs
`plan`, `enforce-rules`, `security`, `game-performance`, `watchdog`, the
Lobby startup browser matrix and the `browser` startup check. The separate
`enforce-rules.yml` and `backend-security.yml` files were removed so those
checks do not run twice. Every check keeps its exact name, so branch rules,
review routines and contributor tooling keep working. `enforce-rules` runs
only on pull requests, including `edited` events, so fixing a title or body
re-runs it; a title or body edit re-runs only `enforce-rules`. `security`
runs on pull requests and pushes, as before, and not on manual runs.
`isolated-preview.yml` (`preview`) still builds the exact PR head and verifies
both viewports independently. `multiplayer-browser.yml` stays separate;
a lightweight planner selects multiplayer work before any database container
starts, a build job produces one candidate artifact and four disposable-server
shards run with at most three runners. The original `two-players` check
aggregates the selected work and fails closed if any shard is missing or fails.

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
3. The Lobby startup matrix waits for `plan`, all four mandatory checks,
   and the manual-build result (skipped for PR/push). It starts only after
   `plan` succeeds and the mandatory checks pass. A pull request that fails a mandatory check
   never starts a browser suite. On pushes to `main`, `enforce-rules` is
   skipped, which does not block the matrix.
4. When no Lobby startup check is needed (for example a documentation-only
   pull request), `has_suites` is `false` and the matrix job is skipped, so
   GitHub Actions never receives an empty matrix. The `browser` startup check
   is skipped the same way when `plan` reports `browser=false`.

**Runner budget.** The Lobby matrix `max-parallel` depends on the priority
lane (feedback #272): 20 for a `priority:critical` draft, 10 for a
`priority:high` draft, a ready-for-review pull request, `main` and manual
runs, and 4 for a standard draft. `fail-fast: false` still applies.
Browser checks that path scoping does not select are left out of the matrix,
Browser checks that path scoping does not select are left out of the matrix,
so they never queue and never boot a runner. They no longer appear as
successful checks that skipped themselves; the `plan` log lists the selected
checks and the reason. The manifest orders longer estimated jobs first;
Hardcore expands into four disjoint jobs (layout, desktop, phone and
landscape), preserving all 19 scenarios and the original primary check name.

**Post-merge CI on main.** Every push to `main` and every manual run still
executes the full browser suite after the mandatory checks pass. No workflow
cancels superseded runs, so every post-merge `main` run finishes and
regressions stay visible.

To reuse this on another project, keep the mandatory jobs and the browser
matrix in one workflow, add a `plan` job that outputs a matrix of the checks
the change needs plus a `has_suites` flag, gate the matrix on
`needs: [plan, <mandatory jobs>]` with `has_suites == 'true'`, and set
`max-parallel` below the account's concurrent runner limit.


## Priority lanes (`priority:critical` and `priority:high`)

GitHub-hosted runners have no native priority queue. On the Free plan the
account runs at most 20 jobs at once, and queued jobs start roughly in the
order they were queued. Feedback #272 adds three lanes so a blocker pull
request can take the runners it needs.

| Tier | Who | Concurrency group | Lobby `max-parallel` | Preempted? |
| --- | --- | --- | --- | --- |
| 1 | Draft pull request labeled `priority:critical` | Own group per pull request | 20 | Never |
| 2 | Draft labeled `priority:high`, every ready-for-review pull request, pushes to `main`, manual runs | Own group per pull request, or one group per run on `main` | 10 | A `priority:high` draft yields only while a tier 1 run is active. Ready-for-review pull requests and `main` are never preempted. |
| 3 | Standard draft with neither priority label | Two shared slots, `draft-slot-0` and `draft-slot-1`, with `queue: max` | 4 | Yields while a tier 1 run is active. |

Only `jayeshVenkat` may apply `priority:critical` or `priority:high`.
`enforce-rules` reads the pull request's issue events, follows pagination,
and uses the last `labeled` event for each priority label that is still on
the pull request. If anyone else applied it, `enforce-rules` fails and says
to remove the label or ask `jayeshVenkat` to apply it.

**Live promotion.** A run's concurrency group and `max-parallel` are fixed
when the run starts, so adding a label cannot move an existing run into
another lane. The main CI workflows (`lobby-smoke.yml`,
`multiplayer-browser.yml` and `isolated-preview.yml`) do **not** listen to
`labeled`. They run on `opened`, `synchronize`, `reopened` and
`ready_for_review` (Lobby startup also runs on `edited`). Adding
`documentation`, `actor:*` or any other label therefore never starts those
workflows and never creates skipped checks that replace the real check list.

Only `priority-lane.yml` listens to `labeled`. Its jobs are named `promote`
and `coordinate`, which are not required checks. The `promote` job runs only
when the added label is `priority:critical` or `priority:high`. If
`jayeshVenkat` applied the label to a draft, it cancels older queued or
in-progress CI runs of that same pull request and head SHA, then closes and
reopens the draft. The `reopened` event starts a fresh `pull_request` run
whose payload includes the new labels, so that run uses the priority lane.
Marking a draft ready for review already starts a fast-lane run, so that
event only cancels the older draft-lane runs of the same pull request.
Those older runs are the active runs created before the `ready_for_review`
transition. The Lobby startup, Multiplayer browser and Isolated Game Arena
preview runs started by that same event are created together with the
`promote` run, so promotion leaves them alone and does not restart them.
Promotion never uses the rerun API.

**Preemption and resume.** When a `priority:critical` draft starts, it
cancels healthy in-flight runs of `priority:high` drafts and standard
drafts. It never cancels `main`, ready-for-review pull requests, or another
`priority:critical` pull request. Each cancelled run is recorded with a
pull request comment containing `[yielded-to-priority:critical]`. A draft
that starts while tier 1 is active cancels itself in `plan` after recording
the same marker, so it does not take a runner.

When a CI workflow run completes, `Priority lane` resumes yielded drafts if
no `priority:critical` run is still active. It resumes a draft only when the
yielded run was cancelled, none of its jobs failed, the pull request is
still an open draft at the same head SHA, and no newer run exists for that
head. Resume closes and reopens the draft, which starts a fresh
`pull_request` run. Failed jobs are never rerun. A run that failed is left
failed.

`queue: max` lets several standard drafts wait in a slot instead of
cancelling the previously pending run. It cannot be combined with
`cancel-in-progress: true`. These workflows set `cancel-in-progress: false`,
and pushes to `main` use a unique group per run, so `main` is never
cancelled by a newer run.

Fork pull requests receive a read-only `GITHUB_TOKEN` on `pull_request`, so
their own jobs cannot cancel runs. After this workflow is on `main`, the
`workflow_run` job in `Priority lane` uses the default-branch token to
cancel superseded runs and to preempt lower-tier drafts for a fork
`priority:critical` pull request. A superseded run is an older active run
of the same CI workflow for the same pull request and head SHA; promotion
does not rename runs, so unrelated labels cannot create skipped checks and
the newer run is identified by workflow and run id.

To reuse this on another project, add the two labels, put the lane
expression in workflow-level `concurrency` with `queue: max` and
`cancel-in-progress: false`, scale `strategy.max-parallel` with the same
expression, keep `labeled` off the main CI workflows so unrelated labels never create skipped checks, enforce
the maintainer on the last `labeled` event, and resume only cancelled runs
that recorded a yield marker and had no failed job.

## Shared build artifacts and browser shards

Feedback #255 removes redundant Expo exports on selected Lobby browser runners.
For PR and push workflows, `security` still runs the complete web build,
chunk-budget checks and backend/Node tests; its successful artifact is
published under the exact candidate revision and workflow attempt. Manual
runs use `manual-browser-build` because security is skipped by design.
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

## Path-scoped pull request CI and full post-merge CI on main

Pull requests run only the browser checks that cover the files they change.
Every push to `main` and every manual (`workflow_dispatch`) run executes the
**full** browser suite: every Lobby startup check, the `browser` startup check
and the `two-players` Multiplayer browser check.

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

## Fail-fast cancellation when a mandatory check fails

Feedback #260 stops a pull request run as soon as one of the four mandatory
checks (`enforce-rules`, `security`, `game-performance`, `watchdog`) fails,
so the remaining runners are freed and the failure can be fixed right away.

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
   still finishes and regressions stay visible.
2. The step logs which mandatory check failed and that the remaining sibling
   jobs in the pull request run are being cancelled. It starts a detached
   worker (`--worker`) and exits 0.
3. The worker waits until the failed mandatory job itself has completed, so
   cancelling the run cannot turn that job's `failure` conclusion into
   `cancelled`. It then calls
   `POST /repos/{owner}/{repo}/actions/runs/{run_id}/cancel` for the Lobby
   startup run, which stops the other mandatory checks, `plan` and any
   browser jobs still running, and for the sibling `two-players`
   (`multiplayer-browser.yml`) and `preview` (`isolated-preview.yml`) runs
   that are still queued or in progress for the same pull request head.

   The helper verifies the current run is a Lobby startup run and cancels only
   that Lobby startup run. It identifies sibling workflows by their file paths
   and selects runs whose `event` is `pull_request`, whose head SHA matches,
   and whose `pull_requests` list contains this pull request's number
   (`PR_NUMBER`). It never cancels Priority lane runs (including `promote`,
   which can close and reopen a pull request), `workflow_run` runs, pushes to
   `main`, manual runs, or runs for a different pull request sharing the same
   head SHA. A run with no associated pull request is left alone. GitHub does
   not list associated pull requests for fork runs, so those runs finish on
   their own.
4. The workflow grants `actions: write` (alongside `contents: read` and
   `pull-requests: read`) so `GITHUB_TOKEN` can cancel runs.

**Author notification.** After cancelling at least one run, the worker posts
one conversation comment on the pull request through
`POST /repos/{owner}/{repo}/issues/{issue_number}/comments`. Its first line is
`<!-- ci-stopped:{head_sha} -->`. The comment names the failed mandatory check,
links to that job's log, and says the remaining CI runs were cancelled to free
runners. It tells the author not to rerun a test failure, but to fix the problem
and push a new commit (no empty commits); the queue manager starts CI on the new
head when a slot frees. The worker checks all existing comment pages and posts
only once per head SHA. If mandatory checks fail concurrently on different
runners, the earliest workflow comment is kept. Comment errors are logged and do
not change the failed job's result.

The four mandatory jobs each declare `issues: write` for this notification.
The `plan` job also declares it because priority-lane handling already posts
comments there. The workflow default is `issues: read`, so other jobs cannot
write comments.

**Title or body edits.** `lobby-smoke.yml` also runs on `pull_request`
`edited`, but an edit re-runs only `enforce-rules`; `plan`, `security`,
`game-performance`, `watchdog` and the browser suites are skipped. If
`enforce-rules` fails on an edit while an earlier `opened`,
`synchronize` or `reopened` run for the same head is still going,
cancelling would stop that earlier Lobby startup run and its sibling
`two-players` and `preview` runs, and fixing the title or body would not
rerun them. So the step also requires `github.event.action != 'edited'`,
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
are not passes, so the pull request stays in draft until a later push passes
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

### No reruns: every selected check must pass

These rules apply to every contributor: Claude, ChatGPT, Gemini, Grok Bot,
every other assistant or scheduler, and human contributors.

- **No retries or reruns.** Failed GitHub Actions jobs are never retried or
  rerun, neither the four mandatory checks nor the path-scoped browser
  checks. Do not use **Re-run jobs**, **Re-run failed jobs** or **Re-run all
  jobs**, and do not ask anyone to.
- **All selected checks must pass.** Before claiming `ready_for_review`,
  marking a pull request ready for review, or merging it, all four mandatory
  checks **and** every selected path-scoped check that runs on that pull
  request must pass on the latest head. A Lobby startup browser check that
  path scoping does not select is left out of the dynamic matrix, so it never
  starts and does not appear on the pull request; that omission is not a
  missing check. `two-players` runs in its own workflow and still starts when
  it is not needed: it logs `Skipping two-players` and exits 0, which counts
  as a pass. A failed or pending selected check, or a selected check that
  should have run but is missing, blocks ready for review and merge, even
  when the four mandatory checks passed.
- **Action on failure.** Do not wait for a maintainer to click
  **Re-run failed jobs**. Inspect the failed job log. Fix any problem in the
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

Because a pull request may run only some browser checks, the full suite on
`main` is the final gate. If a post-merge run on `main` fails, confirm whether
it is a flake or a real regression, then either open a high-priority fix pull
request (with its own feedback item, as a draft, following the usual rules) or
revert the merge that broke `main`. The related feedback stays `fixed` and is
not closed until merged `main` passes the full suite and post-merge
verification. This applies to every contributor: Claude, ChatGPT, Gemini,
Grok Bot and human contributors.

## Checks for pull requests from forks

For a [PR from a personal fork](../CONTRIBUTING.md), open the upstream PR's
**Checks** tab or ask your assistant to list runs for the latest PR head
SHA. If GitHub shows **Awaiting approval**, ask a maintainer to review and
approve the run. A Vercel preview authorization notice does not block review.

1. Check `enforce-rules`, `security`, `game-performance` and `watchdog`.
   Report each result and a link to its run on the PR. Inspect other jobs
   for regressions, including the lobby and dialog tests.
2. Match the [isolated preview](#isolated-preview-in-github-actions) to the
   head SHA. Other PR jobs can check out GitHub's temporary merge commit.
   Use the preview logs and artifacts to verify the branch build. Exercise
   the changed behavior separately. For docs, check rendered text and links.
3. After a new push, repeat these checks on the new head. Mark the draft
   ready once the four required checks and every selected path-scoped check
   that runs on the pull request pass and the change is verified. If a check
   fails, do not rerun it: inspect the log, fix the pull request or merge
   current `main` after an unrelated fix lands there, and push a new commit.
   See [No reruns: every selected check must pass](#no-reruns-every-selected-check-must-pass).
   The same draft-first rule applies to every pull request, including
   pull requests opened directly in the upstream repository by
   `jayeshVenkat`'s own bots; see [AGENTS.md](../AGENTS.md).
4. After the pull request is marked ready for review, the always-on
   maintainer review checks the diff, tests and quality. Address any
   requested changes on the same branch; the checks and the re-review run
   again on the new head. The pull request is merged only when the reviewer
   is satisfied. See
   [Roles & Responsibilities](../CONTRIBUTING.md#roles--responsibilities-maintainer-vs-collaborators).

## Unattended cloud PR lifecycle

Run the capability check at the start of each pass. Read upstream
[AGENTS.md](../AGENTS.md) and this guide through the GitHub connector.
Confirm GitHub can read the PR, exact branch tips and Actions jobs, and that
the feedback connector can read the linked report. For builds and browser
checks, use GitHub Actions and disposable cloud resources. The worker
operates independently of Venkat’s Mac, local checkout, port 8000 and
personal browser session.

Resume only work assigned to the recorded lifecycle owner. Reconcile the PR
and feedback with the private checkpoint before writing, and defer writes
if another worker is active. Record the repository, PR, feedback ID, owner,
exact head and base SHAs, merge SHA when available, results and links, and
the next action. Checkpoint before yielding while checks run or verification
is blocked.

Re-read the PR, branch tip and feedback before each applicable write. Use
the expected tip for a non-force branch update. After an uncertain write,
read back before retrying. Retry transient errors with bounded backoff.
If the revision moves, reconcile against the new revision before proceeding.
Keep a draft until the required jobs and applicable verification pass, and
leave merging to the maintainer. After a confirmed merge, follow the
[sync and verification steps](../AGENTS.md#game-arena-development-workflow)
before closing feedback. See the [bot hooks guide](bot-hooks.md) for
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

- Open the draft with one `Feedback: #<id>` reference and the correct
  `Lifecycle-Owner: <github_login> (<actor>)` header. Confirm the webhook
  leaves the approved author's PR open and applies exactly one
  `actor:<actor>` label without manual intervention.
- Verify the PR appears in
  `is:pr is:open author:<login> label:actor:<actor>` and re-read its
  ownership header. If the label is missing or inconsistent, record the
  PR and observed metadata for the maintainer; do not claim a passed
  gate or adopt another actor's work.
- Confirm the lifecycle worker discovers the same PR, checks the latest
  head and required Actions, and marks it ready only after verification.
  Record the actual worker execution and check results; a scheduled task
  merely starting does not prove follow-up.
- After maintainer merge, verify the PR is discoverable through
  `is:pr is:merged author:<login> label:actor:<actor>`, then complete
  [the repository's merge, sync and feedback verification steps](../AGENTS.md#game-arena-development-workflow).
  A successful positive-path check does not prove that an unapproved
  contributor would be rejected; test that separately in an authorized
  isolated environment.

## Run locally

Use Node 22.15 or newer in a disposable checkout. The export replaces the
generated web directory. From the repository root, run

```sh
npm ci --prefix client --ignore-scripts
node --experimental-strip-types tools/build-web.ts
npm run build:models
browser_dir=$(mktemp -d)
npm install --prefix "$browser_dir" --ignore-scripts playwright@1.56.1
"$browser_dir/node_modules/.bin/playwright" install --only-shell chromium
export NODE_PATH="$browser_dir/node_modules"
node tools/dialogs.browser.mjs --smoke
node tools/dialogs.browser.mjs
```

### Every browser check

Each command below reproduces one GitHub Actions check. Run them from the
repository root after the setup above, in the same shell so `NODE_PATH` is
set. When a check has several commands, CI runs them in order and stops at
the first failure.

These **Lobby startup** checks need no server. They load the exported app
from `web/` and answer API requests with synthetic data.

| Check | Command |
| --- | --- |
| Lobby smoke | `node tools/dialogs.browser.mjs --smoke` |
| Lobby startup performance | `node tools/lobby-startup.browser.mjs` |
| Dialog regressions | `node tools/dialogs.browser.mjs` |
| Account Info UI | `node tools/account-info.browser.mjs` |
| Active Players UI | `node tools/active-players.browser.mjs` |
| Git Workflow UI | `node tools/git-workflow.browser.mjs` |
| Test Suites UI | `node tools/test-suites.browser.mjs` |
| Arena Shop UI | `node tools/shop.browser.mjs` |
| Fast Hoops UI | `node tools/fast-hoops.browser.mjs` |
| Fast Hoops idle UI | `node tools/hoops-idle.browser.mjs` |
| Arena Boosts UI | `node tools/boosts.browser.mjs`<br>`node tools/arena-boost.browser.mjs`<br>`node tools/reload-ac.browser.mjs`<br>`node tools/gamer-id.browser.mjs`<br>`node tools/ac-economy.browser.mjs` |
| Hyper Puck UI | `node tools/hyperpuck-idle.browser.mjs`<br>`node tools/hyperpuck-comfort.browser.mjs` |
| Hyper Puck V2 UI | `node tools/hyper-puck-v2.browser.mjs` |
| Strike Zone UI | `node tools/strike-camera.browser.mjs` |
| Turbo Rush UI | `node tools/turbo-idle.browser.mjs`<br>`node tools/garage.browser.mjs` |
| Turbo Tracks UI | `node tools/turbo-tracks.browser.mjs` |
| Hardcore UI | `node tools/hardcore.browser.mjs --shard=layout` |
| Hardcore UI - desktop | `node tools/hardcore.browser.mjs --shard=desktop` |
| Hardcore UI - phone | `node tools/hardcore.browser.mjs --shard=phone` |
| Hardcore UI - landscape | `node tools/hardcore.browser.mjs --shard=landscape` |
| Story campaigns UI | `node tools/story-campaigns.browser.mjs` |

To reproduce all Hardcore cases in their original order, run `node tools/hardcore.browser.mjs` with no shard flag. For any named Lobby test, `node tools/ci-browser-suites.mjs --check '<check name>'` also runs the exact allowlisted command(s).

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

The **browser** check runs `node tools/startup.browser.mjs`, which needs
neither a server nor the export.

The **two-players** check in the Multiplayer browser workflow needs a local
game server with a disposable PostgreSQL database. With that database running
and Python 3.12 available, install the backend and start the server on a free
loopback port:

```sh
python -m pip install -r backend/requirements.txt
DATABASE_URL=postgres://<user>:<password>@127.0.0.1:<port>/arena_test \
  ARENA_LOCAL_DEV=1 python -m uvicorn app.main:app \
  --app-dir backend --host 127.0.0.1 --port 8046
```

Then, in the shell with `NODE_PATH` set, pass the server's address to each test.
They create synthetic guests and matches, so never point them at a shared
server. They refuse port 8000 and any address that is not loopback.

```sh
node tools/multiplayer.browser.mjs http://127.0.0.1:8046
node tools/club-join-notice.browser.mjs http://127.0.0.1:8046
node tools/club-duel-final.browser.mjs http://127.0.0.1:8046
node tools/turbo-live.browser.mjs http://127.0.0.1:8046
```

For the parallel multiplayer groups, use `--ci-group=layouts` or
`--ci-group=interactions` with `node tools/multiplayer.browser.mjs http://127.0.0.1:8046`;
the unfiltered command above still covers both groups. The interactions shard
also runs Club join notice; Club duel final and Turbo Live each run in their own
job. For local parallel reproduction, use a separate server and disposable
database for every group.

On failure, inspect the reported viewport and step and the matching
`failure-*.png` files. GitHub Actions retains these images for five days.
Reproduce on the affected revision and investigate before taking release action.

## Isolated preview in GitHub Actions

The [isolated preview workflow](../.github/workflows/isolated-preview.yml)
runs on pull requests targeting `main` and on pushes to `main`. It checks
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
