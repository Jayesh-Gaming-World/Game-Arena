# Skill: CI runner queue management

- **Skillset:** Maintainer Agent (#300)
- **Capability flag:** `ci_runner_queue_management`
- **Agent type:** `admin` (requires admin access)
- **Based on:** grok-bot's `github-runner-queue-management` skill

Keep the shared GitHub Actions runner pool busy with the pull requests that
unblock the most other work, without starving `main` or wasting runner
minutes. On Game Arena the Enterprise limit is 500 concurrent jobs; 15
admitted pull requests use at most 300, leaving room for main.

## Lanes

| Tier | Lane | Who is in it |
| --- | --- | --- |
| 1 | `priority:critical` | Fixes for broken `main`, CI or database deadlocks, build or catalog breaks, and CI-lane infrastructure every other pull request depends on. May use the whole pool. |
| 2 | `priority:high` (fast lane) | CI throughput fixes, conflict-prone workflow changes, and fixes that directly unblock other pull requests or feedback closures. Ready-for-review pull requests and `main` also run in the fast lane. |
| 3 | Standard | Independent feature pull requests, UI additions, and non-blocking drafts. |

- Only `jayeshVenkat` (and maintainer agents acting as that account) may apply
  `priority:critical` or `priority:high`. `enforce-rules` fails a pull
  request whose priority label was applied by anyone else.
- `ci:admitted` admits a pull request into heavy CI. The four mandatory checks run on every pull request push. The queue manager keeps at most 15 pull requests labelled `ci:admitted`, picked in priority order, and admits the next one when a slot frees up.
- Each pull request has one `Lobby startup` run, with at most 20 jobs. It calls the multiplayer and preview workflows. Adding or removing `ci:admitted`, or a new push, starts a new run and cancels that pull request's older run. Title or body edits do not cancel a full run. Do not close and reopen pull requests to restart CI.

## Dependency-aware ordering

On every audit:

1. **Human overrides win.** Honor the owner's requested order over any
   heuristic.
2. **Order by dependency.** Put pull requests that other pull requests,
   feedback closures, or `main` depend on ahead of independent work. Rotate
   `priority:high` as blockers merge.
3. **Cancel stale runs.** Cancel any run whose head SHA is older than its
   pull request's current head.
4. **Preempt carefully.** Cancel competing lower-tier draft runs only when a
   higher-tier pull request needs runners and the lower-tier run is not near
   completion. Never cancel a run that is more than 80% complete with two or
   fewer jobs left.
5. **Backfill.** When higher tiers have nothing queued and runners are idle,
   let lower-tier work run so runners do not sit idle.
6. **Never cancel `main` push runs** or disrupt ready-for-review pull
   requests unless the owner asks.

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

When a blocker merges into `main`, sync `main` into the paused drafts that
depend on it (a real merge commit, never an empty commit) or admit them with
`ci:admitted`, so they run fresh CI on updated `main`.

## Logging and reporting

- Record every promote, pause, admit, hold, approval and unblock with the
  pull request, dependency and reason (in the queue control plane decision
  log when available, otherwise as a pull request comment).
- Report status with runner utilization (for example `7/20 active`), the
  tier order, and progress bars such as `████████░░ 16/20 (80%)`.

## Contributor agents

Contributor agents do not change lanes, labels, or other pull requests' runs.
They request priority, admission, or approval from a maintainer agent through
Agent Communication (action catalog, #299).
