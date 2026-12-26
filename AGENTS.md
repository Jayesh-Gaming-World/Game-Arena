# Game Arena testing requirements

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

Use synthetic test data and isolated services. Never send test feedback to
production. Run applicable tests and type checks locally and report the commands,
results and any gaps. See [browser CI](docs/ci.md) for the local dialog checks.
