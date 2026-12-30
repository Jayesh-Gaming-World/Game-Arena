# Skill: CI runner queue management

- **Skillset:** Maintainer Agent (#300)
- **Capability flag:** `ci_runner_queue_management`
- **Agent type:** `admin` (requires admin access)

CI Agent manages the CI queue. Follow
[CI Agent](../../agents/maintainer/ci.md) and
[pull request CI without admission](../../ci.md#pull-request-ci-without-admission)
on `main`.

## CI runs

- The CI admission label and gate are removed (feedback #402). CI Agent adds
  no admission label.
- Ready (non-draft) pull requests run CI on open, push and ready-for-review.
  Draft pull requests run no CI.
- CI Agent never uses priority labels. The former priority lanes were removed.
- While `main` is red, a maintainer pauses normal merges. When `main` is red, the maintainer
  agents ask for a high-priority fix or revert; this does not use a priority
  label.
- CI Agent skips conflicting pull requests with a note, converts every open
  pull request that conflicts with `main` to draft, and
  cancels its runs.

## Checks and concurrency

- `plan` and the four mandatory checks run on every ready pull request push.
  Review and merge use a successful run on the current head.
- Marking a draft pull request ready for review starts Lobby startup.
- A new push starts a new Lobby startup
  run. Label changes start no run. A new push cancels that pull request's older run. Title or body edits
  only re-run `enforce-rules` and do not cancel a full run.
- Browser checks do not run on pull requests; they run separately, nightly and
  on manual dispatch.
- Do not close and reopen pull requests to restart CI.
- Never cancel `main` push runs.

## Approving `action_required` runs

GitHub can hold pull request workflow runs for approval
(`action_required`), which stalls CI. A maintainer agent:

1. Lists held runs for the pull request and confirms each belongs to the
   current head SHA and to a pull request from this repository or an approved
   contributor.
2. Approves only those held runs. Never approve a held run from an unknown
   fork or an outdated head.
3. Logs the approval with the run ID and reason.

## After blockers merge

When a blocker merges into `main`, the owner's Build Agent merges `main` into
its draft pull requests that now conflict or need the fix (a real merge commit,
never an empty commit), tests locally, and marks them ready. CI Agent then
admits only those that are ready.

## Logging and reporting

- Record every admit, pause, hold, approval and cancellation with the pull
  request, dependency and reason (in the queue control plane decision log when
  available, otherwise as a pull request comment).
- Report status with runner utilization (for example `7/20 active`), the queue
  order, and progress bars such as `████████░░ 16/20 (80%)`.

## Contributor agents

Contributor agents do not change labels or other pull requests' runs. They
request admission or approval from a maintainer agent through Agent
Communication (action catalog, #299).
