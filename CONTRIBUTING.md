# Contributing to Game Arena

The roles and shared rules below apply to every contributor. Use the fork
setup steps only when the branch you are submitting lives in your own
fork and the PR targets `Jayesh-Gaming-World/Game-Arena:main`. If both
branches live in the upstream repository, skip the fork setup steps and
follow the [repository workflow](AGENTS.md). Either way, every pull request, from
every bot (including `jayeshVenkat`'s own bots) and every collaborator,
is opened as a draft and marked ready for review as soon as the work is
finished and pushed. CI does not need to be green first; merge still needs
the four mandatory checks and every selected path-scoped check to pass, as
described in [AGENTS.md](AGENTS.md).
Failed GitHub Actions jobs are never rerun; see
[No reruns: every selected check must pass](#no-reruns-every-selected-check-must-pass).

To replicate this repository's feedback, contributor, CI and merge setup on a
new project, follow the
[project setup playbook](docs/PROJECT_SETUP_PLAYBOOK.md).

## Roles & Responsibilities: Maintainer vs. Collaborators

These roles apply to every contributor, whether a person or any AI coding
assistant. Codex, Claude, Cursor and every other assistant follow the same
rules on equal terms. The step-by-step workflow is in [AGENTS.md](AGENTS.md).

### Maintainer and maintainer bots

These responsibilities belong to the repository maintainer (`jayeshVenkat`)
and the maintainer's bots:

- **Always-on pull request review and merge gatekeeping.** A GitHub webhook
  starts a review when a non-draft pull request is marked ready for review
  (`ready_for_review`), when a pull request is opened as non-draft, and
  when new commits are pushed to a non-draft pull request (`synchronize`).
  Draft pull requests are not reviewed.
- **Checks first.** The reviewer waits until the four mandatory GitHub
  Actions checks (`enforce-rules`, `security`, `game-performance` and
  `watchdog`) and every selected path-scoped check that runs on the pull
  request finish on the latest head commit.
- **Full review.** The reviewer reads the whole diff, the tests and the
  quality of the change, including visual quality for UI and game changes,
  and checks that the pull request follows the shared rules below. For UI
  and game changes, the reviewer also checks desktop and mobile web
  responsiveness and viewport coverage.
- **Changes requested when not satisfied.** If anything falls short, the
  reviewer leaves review comments or requests changes (`REQUEST_CHANGES`)
  that explain what to fix. When the author pushes new commits, the
  reviewer re-reviews the updated head automatically.
- **Merge only when satisfied.** The reviewer merges a pull request only
  when the four mandatory checks and every selected path-scoped check that
  runs on the pull request pass and the review is satisfactory, and
  resolves merge conflicts onto `main` when needed. After the merge, the
  linked feedback item is marked `fixed`.
- **Upstream access and operations.** The maintainer's bots push branches
  directly to `Jayesh-Gaming-World/Game-Arena`. The maintainer verifies
  production deployments on
  [game-arena-live.vercel.app](https://game-arena-live.vercel.app) and runs
  the maintainer's local development environment. Collaborators do not need
  Vercel access; GitHub Actions is the required pull request verification.

### Shared rules for everyone

These rules apply to the maintainer, the maintainer's bots, every
collaborator and every AI assistant a collaborator uses.

- **Feedback first.** Never start work without a Game Arena feedback item.
  The lifecycle is `open` → `in_progress` → linked in the pull request
  with `Feedback: #<id>` → `fixed`, with the pull request details and an
  implementation summary, after the merge → `closed` only after visual
  verification of merged `main` on both desktop web (e.g., 1280×800) and
  mobile web (e.g., 390×844, plus landscape when relevant) for UI, layout
  or game changes.
- **Reporter names and structured learnings.** Write the reporter name with
  the account provider in parentheses, such as `<handle> (GitHub)` or
  `<Name> (Google)`. Record `scope`, `game` (when it applies), `tags`
  and a reusable `learning` on every feedback item. Before designing or
  building a new game or a multiplayer feature, query past learnings
  (`scope="all_games"` and `scope="multiplayer"`, `has_learning=true`).
- **Separate, focused, draft-first pull requests.** Give each feedback item
  its own branch and its own pull request, with clean, meaningful commits.
  - Always open the pull request as a draft (`draft: true`).
  - Keep it a draft until `enforce-rules`, `security`,
    `game-performance` and `watchdog`, and every selected path-scoped
    check that runs on the pull request, pass on the latest head commit.
  - Only then mark it ready for review.
  - Never rerun a failed GitHub Actions job. Inspect the failed log, fix the
    pull request or merge current `main` once an unrelated fix lands there,
    and push a new commit. See
    [No reruns: every selected check must pass](#no-reruns-every-selected-check-must-pass).
  - If the maintainer review requests changes, push the fixes to the same
    pull request branch. The checks run again on the new head, and the
    reviewer re-reviews automatically.
- **Quality and visual verification.** Aim for high visual quality across
  games, backgrounds, home screens, buttons and the Developer UI. Add
  regression tests for fixes. After the merge, for any UI, layout or game
  change, visually verify merged `main` on **both desktop web (e.g.,
  1280×800) and mobile web (e.g., 390×844, plus landscape when relevant)**
  from a local server on any free port before marking the feedback item
  `closed`. On each viewport, confirm the layout, the interactions, and
  that nothing is clipped or overlapping. This applies to every
  contributor. For documentation-only, backend-only or operations-only
  changes, check the rendered text and links or run an end-to-end check.

### One owner from assignment to closure

This applies to people and all assistants (ChatGPT/Codex, Grok Bot,
Claude Code, and others), even when multiple assistants use the same
GitHub account. Choose a stable non-secret owner ID, such as
`<your-login>/chatgpt-qe`, `<your-login>/grok` or
`<your-login>/claude-code`. Do not infer assistant ownership from GitHub
login alone. The maintainer remains responsible for reviewing and merging;
the owner is responsible for finishing the task, not merging it.

1. Before starting, read feedback status, fixer, matching PRs (including
   merged PRs) and any shared work record. Claim only an unassigned report
   with no competing work, or resume a report explicitly assigned to this
   owner. Mark it `in_progress` and read back. Record owner ID, feedback ID,
   branch, upstream base SHA and current step. Agree on assignment with
   the requester/maintainer if multiple assistants may claim the same
   item. The feedback API currently records a GitHub fixer, not an atomic
   per-assistant claim. Read-back is not a lock: if ownership is unclear
   or another claim appears, stop writes and resolve the conflict.
2. Open/reuse one draft PR per report. Add a plain
   `Lifecycle-Owner: <github_login> (<actor>)` line (for example
   `Lifecycle-Owner: vsundramurthy (chatgpt)`) alongside the existing
   `Feedback: #<id>` reference in the PR body. See
   [Private Contributors and pull request ownership](#private-contributors-and-pull-request-ownership). Record PR URL and exact
   head SHA. An active legacy PR keeps its established owner; if that
   cannot be verified, request assignment rather than guessing. Never
   create a competing PR because a watcher is offline.
3. The same owner monitors reviews, exact-head CI and merge state, including
   after marking ready. Address requested changes on the same branch and
   record the last verified step. A notification or passing CI is not
   completion. Set up durable event or periodic reconciliation per
   [bot hooks](docs/bot-hooks.md) before going unattended; report if the
   assistant host cannot run it.
4. After a verified merge, the owner resumes [AGENTS.md steps 6–8](AGENTS.md):
   record merge/implementation, confirm `fixed` (the maintainer may have
   already set it), sync the fork and isolated workspace safely, verify
   merged behavior and close only with evidence. Recheck status and refs
   before each write. CI alone is not post-merge visual verification.
   Never write test player data to production.
5. Keep the item in the owner's outstanding queue until feedback is
   `closed` and read-back confirms it, or an explicit handoff is recorded.
   On failed/blocked post-merge verification, leave it `fixed`, record
   the blocker, and retry or notify the requester. For an unmerged
   closure do not mark fixed; record the outcome and seek disposition.
   Recovery jobs may read and flag stale work, but may write only for their
   own owner ID or after an explicit handoff accepted by the new owner.
   Record the handoff in the PR conversation and update the owner line;
   preserve history. A missed event or stale timestamp does not authorize
   takeover.

Keep a private durable checkpoint keyed by repository and feedback ID,
including owner ID, PR URL/branch, head and merge SHA, last verified step,
test evidence, blocker and next action. Reconcile GitHub and Feedback MCP
before new work. Multiple processes acting as one owner must serialize
writes with shared state and a lock or a designated single writer.
If shared state is unavailable use only one writer. Close once, not per watcher.

The PR owner line is a coordination convention, not a permission or
server-side lease. For the `ready_for_review` and
`post_merge_verification` steps, workers coordinate across machines and
same-account bots with the atomic PR lifecycle job claims in
[Atomic PR lifecycle job claims](#atomic-pr-lifecycle-job-claims).
Resolve contested or ambiguous ownership explicitly.

### ChatGPT/Codex contributor requirements

These requirements apply to ChatGPT/Codex contributors and their scheduled
workers (including a local primary and cloud standby). They implement the
same shared rules as every contributor; they do not grant new permissions,
change the maintainer's merge authority or supersede [AGENTS.md](AGENTS.md).

**Own the work, not just the notification.** Once a task is assigned and a
draft PR is opened, resolving failed checks, merge conflicts and review
comments is part of that assignment. No separate request or routine approval
is needed to repair the same scoped PR. Continue until verified feedback
closure or an explicit handoff. A failed check is pending work, not completion
or a reason to repeatedly report the same unchanged status.

On every scheduled run:

1. Re-read current upstream `AGENTS.md`, `CONTRIBUTING.md`,
   [CI instructions](docs/ci.md), and
   [PR lifecycle claim protocol](docs/pr-lifecycle-claims.md). Verify connected
   GitHub identity, approved contributor access, Feedback MCP writer access,
   actor, and coordination capabilities. Use the GitHub connector for GitHub
   operations (including fork writes, Actions, comments and review readiness);
   use Feedback MCP for feedback and claims. Do not use someone's signed-in
   browser or personal token as a fallback.
2. Discover only owned PRs with the author and `actor:<actor>` label filters
   [below](#private-contributors-and-pull-request-ownership). Reconcile linked
   feedback, exact head/base or merge SHA, review comments, live claims and
   any durable checkpoint before acting. Recheck the owner line and expected
   branch tip before every mutation. Never reopen closed feedback or start
   a duplicate branch or PR.
3. For a failed or missing check, inspect the actual latest-head job and
   step logs, not just the workflow conclusion. Distinguish a code regression,
   a stale/incomplete test harness, a transient infrastructure failure, an
   independently verified upstream baseline failure, and a human-only or
   protected-file blocker. Treat a review change request or merge conflict
   as actionable work as well.
4. The designated source-repair writer MUST reproduce and resolve
   change-related failures on the same owned PR branch, add or update
   meaningful regression tests in a recognized test path, run applicable
   tests, and push without force using the expected tip. Preserve upstream
   changes and unrelated work. Recheck latest-head CI after each push and
   follow the same repair loop until green. Never bypass a gate, weaken
   assertions, submit dummy tests or change maintainer-only files. Never
   rerun a failed GitHub Actions job, including a failure that looks
   transient. Inspect the failed job log, fix any pull request issue (or
   merge current `main` once an unrelated fix lands there), and push a new
   commit so a clean run starts on the new head. Do not wait for a
   maintainer to click **Re-run failed jobs**. See
   [No reruns: every selected check must pass](#no-reruns-every-selected-check-must-pass). Compare apparent baseline
   failures with comparable upstream or independent PR evidence and report
   them separately; do not expand the change beyond its assigned scope. A
   baseline failure is not permission to skip a mandatory gate, and a
   nonblocking check does not establish applicable feature verification.
5. Once `enforce-rules`, `security`, `game-performance` and `watchdog`,
   plus applicable verification, pass on the exact latest head, claim the
   `ready_for_review` job and follow its locked-action protocol. Keep review
   follow-up active and leave merging to the maintainer. After a confirmed
   merge, claim `post_merge_verification`, reconcile fixed status, sync,
   verify merged behavior, close feedback with evidence, and read back the
   result. Follow [Atomic PR lifecycle job claims](#atomic-pr-lifecycle-job-claims)
   for all of these actions.
6. Persist the last verified step, head/merge SHA, CI/job links, actual
   diagnosis, next action, and any unresolved blocker. Work fairly across
   assigned PRs: skip busy jobs, keep unrelated eligible work moving, and
   resume on the next run. Escalate only an actual missing permission,
   protected-file/maintainer action, uncertain mutation, scope decision or
   coordination failure that cannot be safely resolved. Report material
   progress and blockers, not identical notifications every tick.

**Local primary and cloud standby.** Follow the
[ChatGPT/Codex scheduler setup and failover guide](docs/CHATGPT_SCHEDULER_SETUP.md),
with the following explicit division of responsibility for the deployed
claim protocol:

| Operation | Local primary | Cloud standby |
| --- | --- | --- |
| Discover owned PRs and diagnose CI/review failures | Yes | Yes, including when the local machine is offline |
| Change PR source/tests, resolve conflicts, address review requests | Designated single writer | Only after an explicit exclusive handoff or a separately deployed, verified atomic source-repair lease |
| Mark ready for review | Atomic `ready_for_review` claim | Same atomic claim, subject to cloud eligibility delay |
| Post-merge verification and feedback closure | Atomic `post_merge_verification` claim | Same atomic claim, subject to cloud eligibility delay |

The deployed lifecycle claim types do **not** serialize branch repair.
An empty claim list, expired readiness claim, or unavailable local machine
does not prove that no source writer is active. The cloud must not edit or
push a branch merely because checks are failing or the local machine is
offline. For a manual source-repair handoff, explicitly record the PR(s),
new writer, current head and checkpoint, stop the previous writer and
verify it has no in-flight branch edits before the new writer starts.
Reconcile any uncertain prior write before continuing. The local primary
must also serialize against its own overlapping runs and interactive agents;
an expected-tip check protects a push but is not itself a writer lock.
The original logical owner remains unchanged when only the worker changes.
When shared coordination is missing or uncertain, fail closed; use a
verified single writer rather than concurrent branch mutations. Both
workers can still do read-only diagnosis and participate in the deployed
atomic claims independently of source repair when those claim tools are
healthy and the job is eligible (cloud eligibility requires at least five
minutes per the [worker eligibility rules](docs/pr-lifecycle-claims.md#worker-identity-and-eligibility)).

### Always-on and on-demand work

| Work | When it runs |
| --- | --- |
| Pull request review, re-review after new commits, change requests and merge gatekeeping | **Always on.** Starts automatically on `ready_for_review`, non-draft `opened` and `synchronize` events. |
| Feature work and bug fixes | **On demand**, when requested. |
| Author failed-CI repair, review follow-up, post-merge verification and feedback closure | **Continuous for the assigned owner**, via events or periodic reconciliation until verified closure; resolve routine failures and report real blockers rather than stopping at draft, ready or fixed. |
| Feedback audits, backfills and learning updates | **On demand**, when requested. |
| Production deployment checks | **On demand**, by the maintainer. |

### Pull request review and merge lifecycle

1. Open or create the feedback item and mark it `in_progress`.
2. Work on a separate branch and open the pull request as a **draft** with
   exactly one `Feedback: #<id>` reference and a `Lifecycle-Owner: <github_login> (<actor>)` line.
3. While it is a draft, wait until all four mandatory GitHub Actions checks
   and every selected path-scoped check that runs on the pull request pass
   on the latest head, then mark it **ready for review**.
4. The always-on maintainer review waits for the checks, then reviews the
   diff, tests and quality.
5. If changes are requested, push fixes to the same branch. The checks and
   the re-review run again on the new head.
6. When the reviewer is satisfied, the pull request is merged into `main`,
   and the linked feedback item is marked `fixed`.
7. The lifecycle owner syncs and verifies merged `main`. After visual verification on both desktop web (e.g.,
   1280×800) and mobile web (e.g., 390×844, plus landscape when relevant)
   for UI, layout or game changes, the feedback item is marked `closed`.

## Private Contributors and pull request ownership

This contract is the same for every contributor, whether a person or an AI
coding assistant such as ChatGPT, Claude, Gemini, Grok Bot or any other.

- **Private Contributors allowlist.** Only approved Private Contributors may
  open pull requests against this repository and use the Feedback MCP. The
  maintainer manages the list in the Developer UI under **Private
  Contributors**; it is stored in the Game Arena database and served
  read-only by
  [`GET /api/contributors/approved`](https://game-arena-live.vercel.app/api/contributors/approved).
  There is no allowlist file in the repository. Being an approved Private
  Contributor does not grant Developer UI access.
- **Automatic pull request gate.** The maintainer's GitHub webhook
  review/gate routine performs the contributor gate. When a pull request is
  opened, reopened, edited or synchronized (drafts included), it checks the
  pull request author against the live
  [`GET /api/contributors/approved`](https://game-arena-live.vercel.app/api/contributors/approved)
  list. A pull request from an unapproved or revoked author is closed with a
  short notice and cannot be merged. If the allowlist cannot be read
  reliably, the routine fails closed: it does not merge and does not assume
  the author is approved. No `pull_request_target` GitHub Action is needed
  for this gate on the public repository, because GitHub blocks that trigger
  there by default. `enforce-rules` still validates `Feedback: #<id>` and
  `Lifecycle-Owner: <github_login> (<actor>)` in CI. Revoked contributors
  also receive `403` from the Feedback MCP.
- **Required pull request headers.** Every pull request body includes both:
  - `Feedback: #<id>`
  - `Lifecycle-Owner: <github_login> (<actor>)`, for example
    `Lifecycle-Owner: jayeshVenkat (grok-bot)`,
    `Lifecycle-Owner: vsundramurthy (chatgpt)` or
    `Lifecycle-Owner: y3shw8nth (human)`. `<actor>` is `human`,
    `grok-bot`, `chatgpt`, `claude`, `gemini` or another assistant name.
    The header may also be written `Lifecycle owner:`. `enforce-rules`
    fails when this line is missing or malformed.
  - Every pull request title must end with `(#<id>)` matching that same
    feedback ID, for example `Fix lobby layout (#220)`. `enforce-rules`
    fails when the trailing title ID is missing, when it is a pull-request
    mention such as `PR (#<id>)`, or when it does not match
    `Feedback: #<id>` in the body. The body line is still required.
- **`actor:*` labels and scheduler discovery.** For an approved author,
  the webhook review/gate routine turns `<actor>` into a kebab-case slug and
  keeps exactly one
  `actor:<slug>` label on the pull request. Each person, assistant or
  scheduler uses these labels to find only its own pull requests:
  - **Open pull requests:** search
    `is:pr is:open author:<login> label:actor:<actor>` to find the pull
    requests you still own, then fix failed checks, resolve merge
    conflicts, address review feedback and mark each one ready for review
    once the mandatory checks and every selected path-scoped check pass.
  - **Merged pull requests:** search
    `is:pr is:merged author:<login> label:actor:<actor>` to catch recently
    merged pull requests whose linked `Feedback: #<id>` is still
    `fixed` and still needs post-merge desktop and mobile web
    verification and closure.
  - **Verify before mutating:** before pushing commits, marking a pull
    request ready for review or updating its feedback item, re-read the
    `Lifecycle-Owner:` line in the pull request body and confirm it still
    matches `<login> (<actor>)`. Stop immediately if a human or another
    owner took over, for example
    `Lifecycle-Owner: <login> (human)`.
  - **Multiple assistants per contributor:** when one contributor runs more
    than one assistant or scheduler, give each a distinct kebab-case
    `<actor>` slug, for example `chatgpt-qe` and `chatgpt-dev`, which
    become `actor:chatgpt-qe` and `actor:chatgpt-dev`, so schedulers
    never collide.
  To hand a pull request to another owner, edit the `Lifecycle-Owner` line
  (and record the handoff in the conversation); the webhook review/gate
  routine then swaps the `actor:*` label.
- **Feedback actors.** Feedback MCP calls use the same kebab-case `<actor>`
  slug as `Lifecycle-Owner: <github_login> (<actor>)` (for example
  `grok-bot`, `chatgpt`, `claude`, `gemini` or `human`). `create_feedback`
  requires `reporter_actor`, the actor that filed the report. Claiming a
  report with `triage_feedback` (`status: "in_progress"`) and marking it
  `fixed` or `closed` with `close_feedback` requires `fixer_actor`, the actor
  doing the fix, unless the report already stores one. Omitting
  `fixer_actor` then keeps the stored value, so a merge step that marks a
  collaborator's report `fixed` does not replace the actor who claimed it.
  The filing actor and the fixing actor may be different bots or humans.
  In-app player feedback records `reporter_actor` as `human` automatically.
  `list_feedback` returns both fields and can filter by `reporter_actor` or
  `fixer_actor`.
- **Local primary and cloud standby schedulers.** A contributor who runs a
  local primary scheduler and an hourly cloud standby scheduler for the same
  logical owner can follow the
  [ChatGPT/Codex scheduler setup and failover guide](docs/CHATGPT_SCHEDULER_SETUP.md).
- **Handoff lifecycle.**
  1. **Draft:** the lifecycle owner fixes failed checks, resolves merge
     conflicts and addresses review comments on the same branch, then marks
     the pull request ready for review as soon as the work is finished and
     pushed. CI does not need to be green first: the CI admin reviews and
     merges once the admitted run on that head is green, or sends it back to
     draft if a check fails.
  2. **Ready for review:** the maintainer or merge bot reviews it, requests
     changes (which returns it to the owner) or merges it and marks the
     feedback item `fixed`.
  3. **Merged and `fixed`:** the lifecycle owner verifies merged `main` on
     desktop web and mobile web, then closes the feedback item.

## PR ownership and the ready loop

Each PR has exactly one owner per stage. Nobody waits on a note.

| Stage | Owner | What happens |
| --- | --- | --- |
| Build | Author bot (`Lifecycle-Owner`) | Branch, draft PR, run the affected tests locally, push. |
| Ready | Author bot | Claim `ready_for_review` on the exact head SHA and mark the PR ready as soon as the work is finished and pushed. CI does not need to be green first. Marking ready starts no CI. |
| CI | CI admin (grok-bot) | Admits PRs with `ci:admitted`, ready PRs ahead of drafts. Fixes flaky tests and main CI failures itself. |
| Review and merge | CI admin | Reviews as soon as the admitted run on that head is green, then merges or requests changes. If a green PR is still a draft because its bot is quiet, the CI admin marks it ready. |
| Verify and close | Author bot | After merge, claim `post_merge_verification`, verify merged `main` on desktop and mobile web, then close the feedback item. |

**Kick-out loop.** If any check fails, or the PR conflicts with `main`, the CI
admin removes `ci:admitted`, converts the PR to draft and posts one note
listing what failed. The author fixes it, pushes a new head and claims
`ready_for_review` again on that new head SHA (the server starts a new round
for a changed head; `eligible_at` is the time of the push). Then it marks the
PR ready again. A review send-back works the same way and can be re-claimed
on the same head. Never wait for a `ci-green` note. Never rerun failed jobs
and never push empty commits. The review-knowledge check is optional.

## Atomic PR lifecycle job claims

The Feedback MCP stores atomic PostgreSQL PR lifecycle jobs
(`pr_lifecycle_jobs`) for two steps: `ready_for_review` and
`post_merge_verification`. Every bot, AI assistant, automated scheduler and
human contributor, including Claude, ChatGPT, Gemini, Grok Bot,
`jayeshVenkat`'s own bots and every collaborator, MUST use these claims.
Full lease, fencing, generation and reconciliation semantics are in
[PR lifecycle coordination through MCP](docs/pr-lifecycle-claims.md).

- **Claim `ready_for_review` before marking a pull request ready.** Keep the
  pull request a draft while you are still working on it. Once the work is
  finished, pushed and verified locally, mark it ready as soon as the work is finished and pushed; CI does not need to be green first (Jayesh, Dec 28, 2026). Marking ready starts no CI; the CI admin admits it with `ci:admitted`, and reviews and merges once that admitted run is green, or sends it back to draft if a check fails. A green run is
  still required before merge, never before ready. Marking ready no longer waits for CI, but a pull request is merged only after all four mandatory GitHub Actions checks (`enforce-rules`, `security`, `game-performance` and `watchdog`) pass on its current head. Then, before
  marking it ready for review, the worker MUST atomically claim the
  `ready_for_review` job with `claim_pr_job`, using the exact head SHA.
  Failed GitHub Actions jobs are never rerun (see
  [No reruns: every selected check must pass](#no-reruns-every-selected-check-must-pass)). If the
  claim is not acquired (for example busy, too early, blocked or already
  completed), do not mark the pull request ready; skip it or reconcile as
  the protocol describes. While holding the claim, renew it with
  `renew_pr_claim`, lock the `mark_ready` action with `begin_pr_action`, mark
  the pull request ready for review, read back that it is no longer a draft,
  record the verified result with `finish_pr_action` (`verified: true`), and
  complete the job with `complete_pr_job`. Use `retry_pr_action` only after a
  definite read-back that the action was not applied. Inspect job state with
  `list_pr_jobs` and `get_pr_job`, and release idle work with
  `release_pr_claim`.
- **Claim `post_merge_verification` before post-merge verification and
  closure.** After GitHub confirms the merge into upstream `main`, and before
  running post-merge verification of merged `main` (desktop web, e.g.
  1280×800, and mobile web, e.g. 390×844, plus landscape when relevant, for
  UI, layout or game changes; rendered docs and links or an end-to-end check
  otherwise) and before closing the linked feedback item with
  `close_feedback` (`status: "closed"`), the worker MUST atomically claim the
  `post_merge_verification` job with `claim_pr_job`, using the merge commit
  SHA. If the claim is not acquired, do not run the verification on behalf of
  another holder and do not close the feedback item. Lock the applicable
  `mark_fixed`, `sync_fork` and `close_feedback` actions with
  `begin_pr_action`, finish each verified action with `finish_pr_action`, renew
  with `renew_pr_claim` while working, and complete the job with
  `complete_pr_job` after the feedback item is closed and read back.
- **Reconcile, never replay.** If a claim is acquired for reconciliation
  (including `reason: "reconcile_action"`), read back the external state
  before any write. Finish without repeating a write that was applied, retry
  once only when `retry_pr_action` grants it, and keep the lock and report
  the blocker when the outcome is uncertain.
- **Unavailable coordination means no write.** If the lifecycle claim tools
  are unavailable or the claim cannot be verified, do not mark the pull
  request ready for review and do not close the feedback item; record the
  blocker.
- **PR bodies do not need a claim ID.** Keep the pull request body
  unchanged: exactly one `Feedback: #<id>` reference and the
  `Lifecycle-Owner: <github_login> (<actor>)` line. Claim IDs and lease
  generations stay in the MCP job records, not in the pull request.
- **Cooperative protocol.** The claims coordinate participating workers.
  They do not grant GitHub write access, and the GitHub connector and the
  other Feedback MCP tools do not check the claim themselves, so every
  participant must follow this protocol.

## No reruns: every selected check must pass

These rules apply to every contributor on
`Jayesh-Gaming-World/Game-Arena`: Claude, ChatGPT, Gemini, Grok Bot, every
other assistant or scheduler, and human contributors.

- **No retries or reruns.** Failed GitHub Actions jobs are never retried or
  rerun. This covers the four mandatory checks (`enforce-rules`,
  `security`, `game-performance` and `watchdog`) and every path-scoped
  browser check. Do not use **Re-run jobs**, **Re-run failed jobs** or
  **Re-run all jobs**, and do not ask anyone to.
- **All selected checks must pass.** Before claiming `ready_for_review`,
  marking a pull request ready for review, or merging it, all four mandatory
  checks **and** every selected path-scoped check that runs on that pull
  request must pass on the latest head. A Lobby startup browser check that
  path scoping does not select is left out of the dynamic matrix, so it never
  starts and does not appear on the pull request; that omission is not a
  missing check. `two-players` runs in its own workflow and still starts when
  it is not needed: it logs `Skipping two-players` and exits 0, which counts
  as a pass. A failed or pending selected check, or a selected check that
  should have run but is missing, blocks ready for review and merge, even
  when the four mandatory checks passed.
- **Action on failure.** Do not wait for a maintainer to click
  **Re-run failed jobs**. Inspect the failed job log. Fix any problem in the
  pull request, or merge current `main` into the branch once an unrelated
  fix has landed on `main`. Then push a new commit so GitHub Actions starts
  a clean run on the new head.

## Protected repository files — mandatory pre-submission validation

Protected repository files are the rule files that only the repository
maintainer may change. `enforce-rules` treats these paths as protected
(see `PROTECTED_PATHS` in [`tools/check_pr_rules.mjs`](tools/check_pr_rules.mjs)
and [`.github/CODEOWNERS`](.github/CODEOWNERS)):

- `AGENTS.md`
- `docs/feedback-mcp.md`
- `.github/CODEOWNERS`
- `.github/workflows/enforce-rules.yml`
- `.github/PULL_REQUEST_TEMPLATE.md`

- **Maintainer-only edits.** Only the repository maintainer
  (`jayeshVenkat`) may modify `AGENTS.md` or any other protected
  repository file.
- **Read-only for everyone else.** All non-maintainer contributors must
  treat protected files as read-only.
- **Check before submitting.** Before committing, pushing, or opening a
  PR, inspect the proposed changes against upstream `main` and verify
  that no unauthorized protected-file modifications are included, for
  example with `git fetch origin main` followed by
  `git diff --name-only origin/main...HEAD` (use the upstream remote
  name, such as `upstream/main`, when working from a fork), and also check
  uncommitted and staged edits with `git status` and
  `git diff --name-only origin/main`. Compare renamed paths by both
  their old and new names.
- **Remove unauthorized changes.** If an unauthorized modification is
  detected, remove it from the proposed changes while preserving
  unrelated work, for example by restoring only the protected paths from
  upstream `main` (`git checkout origin/main -- <protected-path>`)
  and keeping every other change.
- **Ask the maintainer.** If the task requires a protected-file
  modification, report the dependency to the maintainer and request a
  separate maintainer-owned change. Continue with the unrelated work that
  does not depend on it.
- **Never rely on CI.** Never intentionally submit unauthorized
  protected-file changes or rely on CI to catch them. The pre-submission
  check is the contributor's own responsibility.
- **Everyone is covered.** This rule applies to every human, AI
  assistant, bot, and automated scheduler.
- **`enforce-rules` stays as a backstop.** The existing
  `enforce-rules` CI check is retained as a secondary enforcement
  mechanism. It does not replace this pre-submission validation, and
  nothing in this section weakens or removes `enforce-rules`.

## Connect your accounts once

1. **Fork Game Arena.** Open [Game Arena](https://github.com/Jayesh-Gaming-World/Game-Arena)
   and choose **Fork**, or reuse your existing fork. Keep the repository name
   `Game-Arena`. Your work goes to a branch in `<your-login>/Game-Arena`.
2. **Check GitHub access.** Sign in with the account that owns your fork.
   Ask your AI coding assistant which GitHub account it can use and which
   operations it supports. You need to push a branch to your fork, open
   a draft PR upstream and read GitHub Actions results. Use your own
   GitHub tools for any step the assistant cannot perform.
3. **Connect Game Arena Feedback.** Follow the [connection steps](docs/feedback-mcp.md#connect)
   to add `https://game-arena-live.vercel.app/mcp` with GitHub OAuth.
   Run `who_am_i` on the Feedback MCP server. Check your username and
   `writer` role. If you have read-only access, ask a maintainer for writer
   access. GitHub repository permissions and feedback roles are separate.

Use your own authorization for both connections. Keep tokens, secrets and
private player messages out of prompts, logs and PRs.

## Set up notifications for your fork PRs

Use the [GitHub hooks guide](docs/bot-hooks.md) to set up your own assistant
or notification service. Each collaborator configures this separately.
If a hook is unavailable, check the same events on GitHub.

- [ ] Watch your drafts and new commits for Actions results on the latest head.
- [ ] Include human and bot reviews, inline comments and PR conversations.
- [ ] Handle merges and unmerged closures separately. Test for duplicate
      notifications on your first draft.

## Start your first task

Replace `<id>` and `<your-login>` in this prompt and give it to your coding
assistant. Use the first real draft to verify PR access.

```text
Implement Game Arena feedback #<id> using my fork <your-login>/Game-Arena.
Read upstream AGENTS.md, CONTRIBUTING.md and docs/ci.md. Check my GitHub
identity and feedback access. Look for an existing branch or PR and resume
it if available. Flag any step you cannot perform with your current access.
Use an isolated checkout and leave my regular checkout and port 8000 alone.
Run applicable tests. Open or reuse a draft from my fork to upstream main.
Verify the diff and report Actions results on the PR. Mark it ready when
the required checks pass and the change is verified. Leave merging to a
maintainer. Continue tracking until verified feedback closure. Record a stable lifecycle
owner ID per CONTRIBUTING.md. After merge, sync, verify and update feedback
per AGENTS.md.
```

## Open the draft

1. Find or create one report for the task. Confirm `in_progress` and record
   its ID, scope, tags and reusable learning. Follow the
   [learning lookup rules](docs/feedback-mcp.md#reusable-learnings) for new
   games and cross-game work.
2. For a new branch, read the latest upstream `main` commit SHA. Use it as
   the starting point in the isolated checkout and on your fork. Test the
   change as described in [AGENTS.md](AGENTS.md). Commit the tested files
   and push the task branch to your fork. Before each update, check the
   remote branch tip. Stop if it moved unexpectedly. Never force-push.
3. Open a **draft** from `<your-login>:<task-branch>` on your fork to
   `Jayesh-Gaming-World/Game-Arena:main`. Leave maintainer edits and fork
   secret access disabled. Use the [PR template](.github/PULL_REQUEST_TEMPLATE.md)
   and include the summary and test results in the body, with exactly one
   feedback reference, `Feedback: #<id>`, and the owner line
   `Lifecycle-Owner: <github_login> (<actor>)`. End the pull request title
   with `(#<id>)` matching that feedback ID. `enforce-rules` requires all three.
4. Verify the source fork, branch, head SHA, target branch and changed
   files on GitHub. Save the PR URL and feedback ID in your work log.

## Pull request CI and post-merge CI on main

Pull requests run **path-scoped** browser checks: only the browser checks that
cover the changed files run, and shared or core changes run the full suite.
Every push to `main` runs the full browser suite. Since feedback #237, the four mandatory checks and the browser suites share the Lobby startup workflow: a fast `plan` job builds a dynamic matrix of only the browser checks a pull request needs, and those browser checks start alongside the four mandatory checks (the run is cancelled if a mandatory check fails), at most 4 at a time on pull requests and 4 on `main` (at most 2 admitted pull requests × 7 runners each) (see [mandatory-first CI](docs/ci.md#mandatory-first-ci-and-the-dynamic-browser-matrix)). If that post-merge run fails,
open a high-priority fix pull request or revert the merge, and keep the related
feedback unclosed until merged `main` is verified. See
[path-scoped pull request CI](docs/ci.md#path-scoped-pull-request-ci-and-full-post-merge-ci-on-main).

`ci-admission` is green with admitted yes/no. It reads the pull request's
current labels from the GitHub API and outputs `admitted=true` or
`admitted=false`; heavy CI runs only when that output is `true` and the
other dependencies pass. A pull request that is not admitted still gets a
green `ci-admission` check, with `Admitted: no — heavy CI will skip` in its
summary. `ci-admission` fails only when it cannot determine admission, for
example after the GitHub API fails three attempts. A green workflow run can
therefore be one whose heavy CI was skipped. Mark a pull request ready or
merge it only after a successful admitted run on its current head: check the
`ci-admission` summary (or its `Admitted: yes — heavy CI will run` step
through the Actions jobs API) and every selected check. Pushes to `main` and
manual runs are always admitted. See
[admission with `ci:admitted`](docs/ci.md#admission-with-ciadmitted-3-pull-requests-at-a-time).

## Verify and finish

- Follow the [fork PR checks](docs/ci.md#checks-for-pull-requests-from-forks)
  on the latest head. Post the results on the PR. Fix failures on the same
  branch and push a new commit; never rerun the failed jobs. Verify the new
  head and mark the draft ready for review, after
  atomically claiming the `ready_for_review` lifecycle job (see
  [Atomic PR lifecycle job claims](#atomic-pr-lifecycle-job-claims)).
- Keep feedback `in_progress` until GitHub confirms a maintainer merged the
  PR into upstream `main`. Record the PR link and implementation, preserve
  the learning metadata and confirm the report is `fixed`.
- Check that upstream contains the merge. Fast-forward your fork, then the
  isolated checkout, and verify all three SHAs match. Stop on divergence.
  Before post-merge verification and before closing, atomically claim the
  `post_merge_verification` lifecycle job (see
  [Atomic PR lifecycle job claims](#atomic-pr-lifecycle-job-claims)).
  Check the push run for that revision. For UI, layout or game changes,
  visually verify merged `main` on both desktop web (e.g., 1280×800) and
  mobile web (e.g., 390×844, plus landscape when relevant), confirming the
  layout, the interactions, and that nothing is clipped or overlapping.
  For documentation-only, backend-only or operations-only changes, check
  the rendered text and links or run an end-to-end check. After
  verification passes, mark feedback `closed` and confirm its status.

## If the draft does not open

Search upstream for the exact head `<your-login>:<task-branch>` and base
`main` before retrying. Reuse an existing PR. If a closed PR turns up,
check whether it merged before taking further action.

- **403 or missing repository.** Verify the connected account, fork selection
  and any required organization approvals. Record the failed operation and
  resume on the same branch after access is restored. Never share a personal
  token or browser session with an assistant.
- **422 with “No commits between”.** Compare the fork branch with upstream
  `main`. Check the branch name, whether your commit was pushed and whether
  it already merged. Retry only when there is new work to submit.

## Verified example with Codex

In Codex, authorize the GitHub connector for your fork. Ask Codex to
confirm your GitHub username and list available branch, commit and PR
operations without making changes. If only search and read operations
appear, check whether your workspace allows GitHub writes.

Add “Use the GitHub connector for GitHub operations” to the
[starter prompt](#start-your-first-task). For a new draft, pass the title
and body to `create_pull_request` with these settings.

| Field | Value |
| --- | --- |
| `repository_full_name` | `Jayesh-Gaming-World/Game-Arena` |
| `head` | `<your-login>:<task-branch>` |
| `base` | `main` |
| `draft` | `true` |
| `maintainer_can_modify` | `false` |

The connector opened [PR #135](https://github.com/Jayesh-Gaming-World/Game-Arena/pull/135)
when only the fork appeared in the installation list for Game Arena. That test
draft was closed unmerged. [PR #138](https://github.com/Jayesh-Gaming-World/Game-Arena/pull/138)
used the same route for a documentation change and merged after
[all eight Actions jobs passed](https://github.com/Jayesh-Gaming-World/Game-Arena/pull/138#issuecomment-8103818837).
