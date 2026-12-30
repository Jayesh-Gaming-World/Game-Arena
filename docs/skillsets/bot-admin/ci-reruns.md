# Skill: CI failures (no reruns)

- **Skillset:** Maintainer Agent (#300)
- **Capability flag:** `ci_reruns`
- **Agent type:** `admin` (requires admin access)

Follow the [CI rerun policy](../../../AGENTS.md#ci-rerun-policy-every-selected-check-must-pass)
on `main`. The capability flag and file name are retained as stable identifiers.

## No retries or reruns

Failed GitHub Actions jobs are never retried or rerun. This applies to every
agent, maintainer and contributor alike, and to test failures, flakes and
infrastructure failures. It covers the four mandatory checks (`enforce-rules`,
`security`, `game-performance`, `watchdog`) and every browser check in Browser
tests. Do not use **Re-run jobs**, **Re-run failed jobs** or **Re-run all jobs**,
and do not ask anyone to.

## Handle a failed check

1. Inspect the failed job log and confirm the run belongs to the current head.
2. CI Agent removes `ci:admitted`, converts the pull request to draft and posts
   a note listing what failed.
3. The owner's Build Agent claims `address_ci_failures`, then fixes the problem
   in the pull request, or merges current `main` into the branch once an
   unrelated fix has landed on `main` (never rebase).
4. The Build Agent runs local tests, pushes a new commit and marks the pull
   request ready under that claim. The new commit starts a clean GitHub
   Actions run.

| Class | Signs | Action |
| --- | --- | --- |
| Caused by the pull request | The failure touches files the pull request changed, or reproduces locally. | Fix it in a new commit, with a regression test. |
| Flaky test | An assertion failure or in-test timeout in code the pull request did not touch, or a pass/fail that changes without code changes. | **Never rerun.** File a flake feedback item with the run ID, failing job and test, and a log excerpt. Fix it in a separate pull request. |
| Infrastructure failure | Lost runner, GitHub outage, cache or artifact download 5xx, or a runner timeout. | **Never rerun.** Record the cause, then fix the problem or merge current `main` and push a new commit. |

If post-merge CI on `main` fails, confirm whether it is a flake or a real
regression, then either open a high-priority fix pull request (with its own
feedback item, as a draft) or revert the merge that broke `main`.

## `rerun-request:` comments

Agents do not post `rerun-request:` comments. If one appears, CI Agent declines
every such comment; there are no reruns at all. Build Agent takes no action on
these comments.

## Empty commits are banned

No agent may push an empty commit to retrigger CI.
