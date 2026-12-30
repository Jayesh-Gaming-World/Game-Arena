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

Follow the [CI rerun policy](AGENTS.md#ci-rerun-policy-every-selected-check-must-pass). All four mandatory checks and
every selected path-scoped check that runs on a pull request must pass
before it is marked ready for review or merged. See
[CI rerun policy: every selected check must pass](docs/ci.md#ci-rerun-policy-every-selected-check-must-pass). Once the guard is on `main`, run `node tools/enforce_rules_review_gate.mjs <pr-number> --sha <head-sha>` from the default branch before treating the head as green, before review and before merging; a missing, unsuccessful or untrusted `enforce-rules-guard` result blocks review and merge.
