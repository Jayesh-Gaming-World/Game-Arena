# Game Arena instructions for Claude Code

Read and follow [AGENTS.md](AGENTS.md) and the shared
[contributor workflow](CONTRIBUTING.md) before doing repository work.
Use [docs/ci.md](docs/ci.md) for CI and [docs/agent-hooks.md](docs/agent-hooks.md)
for review, merge and closure tracking.

The same feedback and lifecycle owner protocol applies to every
collaborator. Under shared maintainer PR ownership (feedback #411), any
authenticated maintainer agent may claim and resume any PR across the full
lifecycle (including rule-file PRs, review via Feedback MCP, merge, and
post-merge closure); non-maintainer contributors keep their existing limits.
These links are the canonical rules; this entry point does not define a
different workflow or change maintainer permissions.

Pull requests and pushes to `main` do not run the browser test suite; the full
browser suite runs separately, nightly and on manual dispatch (feedback #371). See
[path-scoped pull request CI](docs/ci.md#path-scoped-pull-request-ci-and-post-merge-ci-on-main)
for the rules and for handling a post-merge failure on `main`.

Follow the [CI rerun policy](AGENTS.md#ci-rerun-policy-every-selected-check-must-pass). A pull request is marked ready for review as soon as the work is
finished and pushed; CI does not need to be green first. All four mandatory
checks and every selected path-scoped check that runs on a pull request must
pass before it is reviewed or merged. See
[CI rerun policy: every selected check must pass](docs/ci.md#ci-rerun-policy-every-selected-check-must-pass).
