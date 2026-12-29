# Feature ownership and test-selection audit

Feedback #320 adds an **advisory** manifest, not another CI execution mechanism.
The existing `tools/ci-affected-checks.mjs` selector remains the runtime source
of truth. Do not use the manifest's proposed scope to skip checks or mark a PR
ready. All existing mandatory, selected PR and full post-merge checks remain.

## Inspect the current declarations

```sh
node tools/ci-feature-ownership.mjs --audit
node --test tools/ci-feature-ownership.test.mjs
```

`tools/ci-feature-ownership.json` records known feature ownership, feature input
dependencies, browser check names, backend and Node test paths, and selected
HTTP route-to-test evidence. It includes every command in the current Lobby
browser manifest and the direct startup and multiplayer browser commands.
A browser command maps to its logical suite: multiple Hardcore shards still
belong to one check family, and `dialogs.browser.mjs` belongs to both lobby
checks.

The audit verifies the referenced paths exist, route evidence appears in its
declared backend test files, suite names agree with the execution manifest, and
the workflow-only browser commands agree with the declarations. It rejects
overlapping path ownership, missing input features, dependency cycles, missing
backend test evidence, and unknown suites. A directory path must end in `/`,
which supports nested packages without accidentally matching a sibling name.

The initial feature inventory is intentionally partial. Unmapped files are not
assumed safe: they trigger a full-scope recommendation. A route reference is
evidence of declared test ownership, not proof of branch/statement coverage.
Feature input edges are explicit declarations, not a replacement for source
import analysis.

## Compare a changed-file set

```sh
git diff --name-only upstream/main...HEAD |
  node tools/ci-feature-ownership.mjs --files-from -
```

The report contains the current selector's result (`baseline`), the feature
graph's advisory recommendation (`proposal`), and `safeCoverage`, the union of
both. It also lists tests and checks added by the union and estimates Lobby
matrix runner time from the current suite scheduling hints. Those estimates
are not measured wall-clock times and exclude other jobs.

Examples:

- `backend/app/dev_ac_reload.py` explicitly owns
  `backend/tests/test_dev_ac_reload.py`, including its route-only test evidence.
- `tools/hyperpuck-comfort.browser.mjs` explicitly owns `Hyper Puck UI`.
- A change in the feedback feature also examines dependent workflow-monitor,
  review-knowledge, CI queue and MCP control features.
- Shared core, unknown/unsafe paths, malformed declarations, main pushes and
  manual runs are conservatively full-scope.
- A manifest recommendation never subtracts a baseline-selected check, test,
  full-coverage sentinel or required web build.

Before a future change may use ownership declarations to reduce runtime CI,
confirm the dependency-coverage repair has merged, compare proposed scopes
against the actual changed imports and route tests, and verify representative
PRs and full main/manual runs. Keep the full-scope fallback on missing or
ambiguous ownership; never treat an absent mapping as zero tests.
