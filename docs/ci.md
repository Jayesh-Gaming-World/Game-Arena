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

## GitHub-first development

Use this route when requested or when a local checkout cannot run the app.
The branch and Actions run provide isolation. Leave the developer's checkout
and running services alone.

1. Claim one feedback report and verify `in_progress`. Check for an existing
   branch or PR for that ID before starting. Read upstream `main` and create
   the task branch from that exact SHA in the contributor's fork. Use the
   upstream tree as the base for the commit. Recheck the parent before
   advancing the branch and stop on unexpected changes.
2. For an implementation request, open a draft PR against upstream `main`
   with the feedback ID, acceptance criteria and test plan. Verify its head,
   base and changed files. Record the URL in the work log. A branch push
   alone does not start the upstream PR checks.
3. Match the Actions runs to the latest PR head. Inspect the jobs, logs
   and artifacts for each applicable workflow. Fix regressions on the same
   branch, then check the new head. If a maintainer must authorize a run,
   report that blocker. An absent check is not a pass.
4. Review the preview evidence below and test the specific change. Include
   links to the matching run and any accessible hosted preview in the PR.
   Document remaining gaps. Mark the PR ready when the change is verified
   and required checks pass. External contributors leave merging to a maintainer.
5. Verify GitHub reports the PR merged and that upstream `main` contains
   the merge. Record the implementation and PR on the report as `fixed`.
   Fast-forward the fork only if its previous tip is still an ancestor.
   Recheck both tips. Use the push run at the synced upstream revision
   to verify the merged change before closing the report. Keep it `fixed`
   if verification is pending or fails.

### Preview evidence

[Isolated Game Arena preview](../.github/workflows/isolated-preview.yml)
runs for PRs targeting `main` and pushes to `main`. It checks out the
PR head or pushed commit, builds the export, and serves it from FastAPI on
runner loopback with a disposable PostgreSQL database. It checks health,
readiness, the API revision and the HTML build ID. Chromium opens and
closes feedback without submitting anything on desktop and phone.

Open the run's **Artifacts** section and select `preview-<sha>-<attempt>`.
Successful runs include `verified.json` and lobby and feedback screenshots
for both viewports. Failed runs may contain partial screenshots. Artifacts
expire after five days. The loopback server ends with the job.

This smoke test covers the lobby. Add scenario-specific checks for changed
behavior. Verify any separate hosted preview's revision before using it.
A successful deployment alone does not establish backend or browser behavior.
