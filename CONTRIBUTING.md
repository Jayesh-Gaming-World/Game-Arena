# Contributing to Game Arena from a fork

Use this guide only when the branch you are submitting lives in your own
fork and the PR targets `Jayesh-Gaming-World/Game-Arena:main`. If both
branches live in the upstream repository, skip this guide and follow the
[repository workflow](AGENTS.md).

## Connect your accounts once

1. **Fork Game Arena.** Open [Game Arena](https://github.com/Jayesh-Gaming-World/Game-Arena)
   and choose **Fork**, or reuse your existing fork. Keep the repository name
   `Game-Arena`. Your work goes to a branch in `<your-login>/Game-Arena`.
2. **Connect GitHub in Codex.** Sign in with the account that owns the fork.
   Authorize the GitHub connector for your fork. Ask Codex to confirm the
   signed-in GitHub login and list the available branch, commit and PR
   operations without making changes. If you only see search and read
   operations, check that your workspace permits GitHub writes in Codex.
3. **Connect Game Arena Feedback.** Follow the [connection steps](docs/feedback-mcp.md#connect)
   to add `https://game-arena-live.vercel.app/mcp` with GitHub OAuth.
   Run `who_am_i` and check your username and `writer` role. If you have
   read-only access, ask a maintainer for feedback writer access. GitHub
   repository permissions and feedback roles are separate.

Use your own authorization for both connections. Keep tokens, secrets and
private player messages out of prompts, logs and PRs.

## Start your first task

Replace the placeholders and paste this into Codex for a task you want
implemented. Use the first real draft to verify PR access.

```text
Implement Game Arena feedback #<id> using my fork <your-login>/Game-Arena.
Read upstream AGENTS.md, CONTRIBUTING.md and docs/ci.md. Use the GitHub
connector for GitHub operations. Verify my identity, feedback status and
any existing branch or PR. Resume existing work when available.
Use an isolated checkout and leave my regular checkout and port 8000 alone.
Run applicable tests. Open or reuse a draft from my fork to upstream main,
verify the diff and report Actions results on the PR. Mark it ready after
verification.
Leave merging to a maintainer. After merge, sync, verify and update feedback.
```

## Open the draft

1. Find or create one report for the task. Confirm `in_progress` and record
   its ID, scope, tags and reusable learning. Follow the
   [learning lookup rules](docs/feedback-mcp.md#reusable-learnings) for new
   games and cross-game work.
2. For a new branch, read the latest upstream `main` commit SHA. Use it as
   the starting point in the isolated checkout and on your fork. Test the
   change as described in [AGENTS.md](AGENTS.md). Commit the tested files
   and push the task branch to your fork through the connector. Before each
   update, check the remote branch tip. Stop if it moved unexpectedly.
   Never force-push.
3. Use the [PR template](.github/PULL_REQUEST_TEMPLATE.md). Include exactly
   one feedback reference in the body, `Feedback: #<id>`, with the summary
   and test results. For the connector's `create_pull_request` operation,
   use these values.

| Field | Value |
| --- | --- |
| `repository_full_name` | `Jayesh-Gaming-World/Game-Arena` |
| `head` | `<your-login>:<task-branch>` |
| `base` | `main` |
| `draft` | `true` |
| `maintainer_can_modify` | `false` |

Keep fork secret access disabled. Read the new PR back and verify the fork,
branch, head SHA, base and changed files. Save the PR URL and feedback ID
in your work log. The first draft confirms access to open upstream PRs.
[PR #135](https://github.com/Jayesh-Gaming-World/Game-Arena/pull/135)
shows a successful cross-fork draft that was closed unmerged.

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
  the rendered text and links. Mark feedback `closed` and confirm its status only after verification
  passes.

## If the draft does not open

Search upstream for the exact head `<your-login>:<task-branch>` and base
`main` before retrying. Reuse an existing PR. If a closed PR turns up,
check whether it merged before taking further action.

- **403 or missing repository.** Verify the connected account, fork selection
  and any required organization approvals. The upstream repository may be
  absent from your installation list even when a cross-fork PR is allowed.
  Record the failed operation and resume on the same branch after access
  is restored. Do not share a personal token or use a saved browser session.
- **422 with “No commits between”.** Compare the fork branch with upstream
  `main`. Check the branch name, whether your commit was pushed and whether
  it already merged. Retry only when there is new work to submit.
