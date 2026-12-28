# Lobby and dialog checks

The Lobby startup workflow runs on pull requests and pushes to main. Its two
local checks build the candidate web app and use isolated Chromium contexts
with synthetic guest data. API requests are intercepted. The backend workflow
separately tests real endpoints against disposable Postgres.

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
   ready once the four required checks pass and the change is verified.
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
