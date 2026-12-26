# Contributing to Game Arena from a fork

Use this guide only when the branch you are submitting lives in your own
fork and the PR targets `Jayesh-Gaming-World/Game-Arena:main`. If both
branches live in the upstream repository, skip this guide and follow the
[repository workflow](AGENTS.md). Either way, every pull request, from
every bot (including `jayeshVenkat`'s own bots) and every collaborator,
is opened as a draft and marked ready for review only after the four
mandatory GitHub Actions checks pass, as described in
[AGENTS.md](AGENTS.md).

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
maintainer. After merge, sync, verify and update feedback per AGENTS.md.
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
   and include the summary, test results and exactly one feedback reference
   in the body, `Feedback: #<id>`.
4. Verify the source fork, branch, head SHA, target branch and changed
   files on GitHub. Save the PR URL and feedback ID in your work log.

## Verify and finish

- Follow the [fork PR checks](docs/ci.md#checks-for-pull-requests-from-forks)
  on the latest head. Post the results on the PR. Fix failures on the same
  branch, verify the new head and mark the draft ready for review.
- Keep feedback `in_progress` until GitHub confirms a maintainer merged the
  PR into upstream `main`. Record the PR link and implementation, preserve
  the learning metadata and confirm the report is `fixed`.
- Check that upstream contains the merge. Fast-forward your fork, then the
  isolated checkout, and verify all three SHAs match. Stop on divergence.
  Check the push run for that revision. Verify the merged app or, for docs,
  the rendered text and links. After verification passes, mark feedback
  `closed` and confirm its status.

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
