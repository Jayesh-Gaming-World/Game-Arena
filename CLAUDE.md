# Game Arena instructions for Claude Code

Read and follow [AGENTS.md](AGENTS.md) and the shared
[contributor workflow](CONTRIBUTING.md) before doing repository work.
Use [docs/ci.md](docs/ci.md) for CI and [docs/agent-hooks.md](docs/agent-hooks.md)
for review, merge and closure tracking.

The same feedback and lifecycle owner protocol applies to every
collaborator. These links are the canonical rules; this entry point does
not define a different workflow or change maintainer permissions.

Pull requests and pushes to `main` do not run the browser test suite; the full
browser suite runs separately, nightly and on manual dispatch (feedback #371). See
[path-scoped pull request CI](docs/ci.md#path-scoped-pull-request-ci-and-post-merge-ci-on-main)
for the rules and for handling a post-merge failure on `main`.

Follow the [CI rerun policy](AGENTS.md#ci-rerun-policy-every-selected-check-must-pass). Claim
`draft_build` on opening a draft and follow the
[PR workflow queue](docs/pr-lifecycle-claims.md#pr-workflow-queue).
Independent review is required for every PR. Mark the pull request ready
for review under that lease as soon as the work is
finished and pushed; CI does not need to be green first. All four mandatory
checks and every selected path-scoped check that runs on a pull request must
pass before it is reviewed or merged. See
[CI rerun policy: every selected check must pass](docs/ci.md#ci-rerun-policy-every-selected-check-must-pass).
