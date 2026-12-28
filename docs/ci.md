# Lobby and dialog checks

The Lobby startup workflow runs on pull requests and pushes to main. The two
checks below build the candidate web app and use isolated Chromium contexts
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
`isolated-preview.yml` (`preview`) is unchanged. `multiplayer-browser.yml`
(`two-players`) stays separate because a job cannot wait for jobs in another
workflow; it still decides path scoping inside its own job and reports
success when it is not needed.

**Order.**

1. `plan`, `enforce-rules`, `security`, `game-performance` and `watchdog`
   start together, in parallel. `plan` checks out the full history, installs
   nothing and runs `tools/ci-affected-checks.mjs --plan` once, so it
   finishes in seconds.
2. `plan` writes `matrix` (JSON `{"include": [...]}` with only the Lobby
   startup checks this run needs), `has_suites` (`true` or `false`) and
   `browser` (`true` or `false`). Pushes to `main` and manual runs plan the
   full suite. Any planning error plans the full suite.
3. The Lobby startup matrix (`needs: [plan, enforce-rules, security,
   game-performance, watchdog]`) starts only after `plan` succeeds and all
   four mandatory checks pass. A pull request that fails a mandatory check
   never starts a browser suite. On pushes to `main`, `enforce-rules` is
   skipped, which does not block the matrix.
4. When no Lobby startup check is needed (for example a documentation-only
   pull request), `has_suites` is `false` and the matrix job is skipped, so
   GitHub Actions never receives an empty matrix. The `browser` startup check
   is skipped the same way when `plan` reports `browser=false`.

**Runner budget.** The matrix uses `strategy.max-parallel: 6` with
`fail-fast: false`, so one full-suite run uses at most 6 runners for browser
checks and leaves slots for the mandatory checks of other pull requests.
Browser checks that path scoping does not select are left out of the matrix,
so they never queue and never boot a runner. They no longer appear as
successful checks that skipped themselves; the `plan` log lists the selected
checks and the reason.

**Post-merge CI on main.** Every push to `main` and every manual run still
executes the full browser suite after the mandatory checks pass. No workflow
cancels superseded runs, so every post-merge `main` run finishes and
regressions stay visible.

To reuse this on another project, keep the mandatory jobs and the browser
matrix in one workflow, add a `plan` job that outputs a matrix of the checks
the change needs plus a `has_suites` flag, gate the matrix on
`needs: [plan, <mandatory jobs>]` with `has_suites == 'true'`, and set
`max-parallel` below the account's concurrent runner limit.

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
names the selected checks and the reason. The `two-players` check still starts
and finishes with success when it is not needed: it logs
`Skipping two-players: ...` and exits 0.

## Fail-fast cancellation when a mandatory check fails

Feedback #260 stops a pull request run as soon as one of the four mandatory
checks (`enforce-rules`, `security`, `game-performance`, `watchdog`) fails,
so the remaining runners are freed and the failure can be fixed right away.

**How it works.** Each mandatory job in `.github/workflows/lobby-smoke.yml`
ends with the same step:

```yaml
      - name: Cancel the pull request run after security fails
        if: failure() && github.event_name == 'pull_request'
        continue-on-error: true
        env:
          GITHUB_TOKEN: ${{ github.token }}
          MANDATORY_CHECK: security
          PR_HEAD_SHA: ${{ github.event.pull_request.head.sha }}
        run: node tools/cancel-pr-run-on-mandatory-failure.mjs --schedule || true
```

1. The step runs only when the job has failed and only on `pull_request`
   events. Pushes to `main` and manual runs never cancel anything, so every
   post-merge `main` run still finishes and regressions stay visible.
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
4. The workflow grants `actions: write` (alongside `contents: read` and
   `pull-requests: read`) so `GITHUB_TOKEN` can cancel runs.

**Fork pull requests.** `GITHUB_TOKEN` is read-only for pull requests from
forks, so the cancel call answers HTTP 403. The helper logs
`HTTP 403: GITHUB_TOKEN cannot cancel runs (fork pull requests get a read-only token)`
and exits 0; the step also uses `continue-on-error: true`. The failed
mandatory check keeps its `failure` conclusion and the sibling jobs simply
run to completion, as before.

**What stays the same.** `enforce-rules` and its rules are unchanged. Failed
jobs are still never rerun: fix the pull request or merge current `main`
after an unrelated fix lands, and push a new commit. Cancelled sibling checks
are not passes, so the pull request stays in draft until a later push passes
every check.

To reuse this on another project, add the same `if: failure() &&
github.event_name == 'pull_request'` step with `continue-on-error: true` as
the last step of each required job, grant `actions: write`, and copy
`tools/cancel-pr-run-on-mandatory-failure.mjs`. Keep the wait for the failed
job to complete before cancelling, keep the event check inside the helper so
pushes to the default branch are never cancelled, and keep the helper exiting
0 on 401/403 so fork pull requests are not affected.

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
| Arena Shop UI | `node tools/shop.browser.mjs` |
| Fast Hoops UI | `node tools/fast-hoops.browser.mjs` |
| Fast Hoops idle UI | `node tools/hoops-idle.browser.mjs` |
| Arena Boosts UI | `node tools/boosts.browser.mjs`<br>`node tools/arena-boost.browser.mjs`<br>`node tools/reload-ac.browser.mjs`<br>`node tools/gamer-id.browser.mjs`<br>`node tools/ac-economy.browser.mjs` |
| Hyper Puck UI | `node tools/hyperpuck-idle.browser.mjs`<br>`node tools/hyperpuck-comfort.browser.mjs` |
| Hyper Puck V2 UI | `node tools/hyper-puck-v2.browser.mjs` |
| Strike Zone UI | `node tools/strike-camera.browser.mjs` |
| Turbo Rush UI | `node tools/turbo-idle.browser.mjs`<br>`node tools/garage.browser.mjs` |
| Turbo Tracks UI | `node tools/turbo-tracks.browser.mjs` |
| Hardcore UI | `node tools/hardcore.browser.mjs` |
| Story campaigns UI | `node tools/story-campaigns.browser.mjs` |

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
