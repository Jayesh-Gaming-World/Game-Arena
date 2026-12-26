# Game Arena development workflow

Follow these eight steps for each feature, fix or other repository change.
For work already underway, resume at the last verified step. Questions and
status checks alone do not start a new task.

1. **Track the work.** Find the matching Game Arena feedback report or create
   one with the requested behavior and acceptance criteria. Mark it
   `in_progress`, verify the status and record its ID before making changes.
   Reuse the same report through revisions.
2. **Start from current upstream main.** Fetch `upstream/main` and create a
   dedicated branch, preferably in a separate worktree. Preserve local edits,
   secrets and the default server. Commit locally and retain the branch
   through review.
3. **Test and preview in isolation.** Follow the testing requirements below.
   For app changes, build an isolated Docker Compose preview with a separate
   database volume and a free loopback port. Replace the default port mapping
   so the preview never binds port 8000. The default local app runs on the
   single shared port `http://localhost:8000` for everyone; do not move it
   to another port. Verify `/api/version` against the
   branch commit and exercise the changed behavior. Share the preview URL,
   test results and gaps. Rebuild after revisions. For documentation-only
   changes, check the rendered instructions and links.
4. **Proceed when asked to ship.** When the requester asks to ship or
   implement the work, move straight to implementation and swarm across
   independent tasks, then push and open the PR without waiting for a
   separate manual plan approval. Otherwise, wait for the requester's
   approval before pushing, opening a PR or requesting review. Approval
   covers only the reviewed changes.
5. **Open the upstream PR.** Other bots and external collaborators push the
   branch to their personal fork and open a cross-fork PR targeting upstream
   `main`. This fork requirement does not apply to `jayeshVenkat`'s own
   bots, which push branches directly to `Jayesh-Gaming-World/Game-Arena`
   and open the PR from that branch. Include the feedback ID, change summary
   and test results. Verify the PR URL, base, head and diff. Record the link
   in the work log and keep feedback `in_progress` while the PR is open.
6. **Verify the merge and mark feedback fixed.** Other bots and external
   collaborators must not merge their own PRs. This restriction does not
   apply to `jayeshVenkat`'s own bots, whose PRs are merged by the
   repository's auto-merge workflow (see CI and auto-merge below). Wait
   for GitHub to confirm the PR merged into upstream `main`. Approval,
   passing CI and closing an unmerged PR do not qualify. Record the PR URL
   and implementation on the report, set it to `fixed` and verify the status.
7. **Sync in order.** Fetch the latest upstream `main` and verify it contains
   the merge. Fast-forward the fork's `main`; `jayeshVenkat`'s own bots,
   which have no fork, skip this part. In the local main worktree,
   confirm `main` is checked out before running `git pull --ff-only origin main`.
   Verify all three revisions match. Stop and report divergence or conflicts.
   Never force-push or discard local work.
8. **Rebuild, visually verify and close.** Run `bash tools/rebuild.sh` from
   updated local `main`. Check Docker health and verify that
   `http://localhost:8000/api/version` matches the synced revision. Open the
   merged build at `http://localhost:8000/` and visually check the affected
   screens and interactions at the relevant desktop and mobile sizes. For
   documentation changes, inspect the rendered merged document. Only after
   verification passes, mark feedback `closed`, confirm the status and
   report the PR, revision and results. Retire only this task's preview.

If any step is blocked, report the blocker and the last verified step.
Keep merged feedback `fixed` while visual verification is pending or fails.
Resume from there when the blocker is resolved.

## Testing requirements

Every behavior change must include automated tests in the same pull request.
Cover every affected layer below. Explain any inapplicable coverage in the PR.
Keep existing tests running and include new suites in pull request CI.

- **Regression tests.** Reproduce each bug with a failing test before fixing it.
  Verify the fix passes. For new features cover the expected path, boundary
  conditions and failure or recovery behavior.
- **API tests.** Exercise changed endpoints against the real application and a
  disposable database. Verify success, validation, authorization, error
  responses and persisted state where applicable. Browser fixtures alone
  cannot establish API behavior.
- **Viewport tests.** Check changed layouts on desktop and narrow phones.
  Include short or landscape viewports for responsive or fullscreen changes.
  Assert controls remain visible, reachable and free of overlap or clipping.
- **Browser tests.** Exercise changed interactions in the exported app with
  Playwright using real mouse, keyboard and touch input. For dismissible dialogs,
  check the close control, outside click and tap, Escape, inside interaction,
  scrolling and preservation of drafts and game state.
- **Visual tests.** Add repeatable screenshot comparisons for visual changes at
  the affected sizes. Use deterministic data, stabilize animations and inspect
  differences before updating any baseline. Preserve failure images in CI.

## CI and auto-merge

The auto-merge policy currently blocks a merge only when `security`,
`game-performance` or `watchdog` fails. `Dialog regressions` and
`two-players` are currently non-blocking because they have pre-existing
failures on `main`. Still run and investigate them as described in
[browser CI](docs/ci.md); once their failures on `main` are fixed, they can
become blocking again.

Use synthetic test data and isolated services. Never send test feedback to
production. Run applicable tests and type checks locally and report the commands,
results and any gaps. See [browser CI](docs/ci.md) for the local dialog checks.
