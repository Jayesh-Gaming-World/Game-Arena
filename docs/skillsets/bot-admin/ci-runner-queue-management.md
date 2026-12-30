# Skill: CI runner queue management

- **Skillset:** Maintainer Agent (#300)
- **Capability flag:** `ci_runner_queue_management`
- **Agent type:** `admin` (requires admin access)

CI Agent manages the CI queue. Follow
[CI Agent](../../agents/maintainer/ci.md) and
[Admission with `ci:admitted`](../../ci.md#admission-with-ciadmitted-5-pull-requests-at-a-time)
on `main`.

## Admission

- Only CI Agent adds `ci:admitted`, and only to **ready** pull requests.
  Drafts are never admitted.
- CI Agent keeps up to 5 admitted pull requests running at once. A green
  admitted pull request waiting for review does not count toward the 5.
- CI Agent admits every eligible pull request when a slot is free. It admits
  fixes for `main` first, then the safest picks. The queue decides only which
  pull request is admitted next.
- CI Agent never uses priority labels. The former priority lanes were removed.
- While `main` is red, CI Agent admits no new pull requests except pull
  requests that fix the `main` failure. When `main` is red, the maintainer
  agents ask for a high-priority fix or revert; this does not use a priority
  label.
- CI Agent skips conflicting pull requests with a note, converts every open
  pull request that conflicts with `main` to draft, removes `ci:admitted`, and
  cancels its runs.
- When an admitted pull request merges, closes, fails or is waiting on its
  author, CI Agent removes `ci:admitted` and admits the next eligible pull
  request.

## Checks and concurrency

- `plan` and the four mandatory checks run on every pull request push, admitted
  or not. Review and merge use a successful **admitted** run on the current
  head. A green check on a run that was not admitted is not enough.
- Marking a pull request ready does not trigger Lobby startup.
- Adding or removing `ci:admitted`, or a new push, starts a new Lobby startup
  run. A new push cancels that pull request's older run. Title or body edits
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
