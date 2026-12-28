# Authenticated priority lane restart (feedback #298)

The priority label and ready-for-review signal remains in
[`priority-lane.yml`](../.github/workflows/priority-lane.yml).
The three main CI workflows do not listen to label events. The signal has
no checkout or write credentials; the
[`priority-lane-coordinate.yml`](../.github/workflows/priority-lane-coordinate.yml)
`workflow_run` coordinator executes the default-branch commit only, checks
GitHub's actual PR and label-event identity, and serializes mutations. It
does not read PR artifacts or execute PR code.

GitHub documents that reopened pull requests triggered by the built-in
`GITHUB_TOKEN` create runs requiring manual approval. To get a fresh
`pull_request` run in the intended concurrency lane, the coordinator
uses a **distinct GitHub App installation token** to close and reopen the
specific open draft, at its verified exact head. It never uses the failed-job
retry API. It only cancels old runs captured before a successful reopen, so a
failed restart cannot cancel the existing checks. A ready-for-review PR
already starts its new checks and does not need a restart.

## Maintainer configuration (not done by this PR)

Use a maintainer-approved GitHub App, installed only on the intended
repository. Configure the GitHub Actions environment
`priority-lane-restart` with an allowed deployment branch restriction
for the protected default branch and **no PR-branch deployments**.
Use environment-scoped credentials, not repository secrets accessible from
arbitrary same-repository PR workflows.

- Environment variable `PRIORITY_LANE_APP_ID`: the approved App's ID.
- Environment secret `PRIORITY_LANE_APP_PRIVATE_KEY`: the approved App's
  private key (do not put it in commits, reports or chat).

The token creation action obtains a short-lived installation token for the
current repository with pull-requests write permission only. App permission
approval, installation, environment configuration and credential management
are performed by the maintainer, not collaborator bots. The coordinator
will not fall back to the workflow token or a personal access token.
Existing repository fork workflow-approval settings continue to apply.

Without a configured usable App credential, the coordinator leaves draft
CI in its existing state: no automatic priority restart or preemption.
Existing priority lane selection still applies to newly started runs.
The legacy PR-side gate/preempt hooks defer to the trusted coordinator.
A yielded draft's authenticated audit marker and current exact SHA are
checked before resume, including all latest CI workflow outcomes. A failed
or incomplete job inventory blocks restart. Uncertain external outcomes
are reserved and require reconciliation, rather than blind retries.
The coordinator does not mark checks passed or PRs ready.

## Verification on merged main

Using a real approved draft with an exact current SHA, have the maintainer
apply a priority label. Verify the new Lobby startup, Multiplayer browser
and Isolated Game Arena preview runs start on that SHA with real jobs, not
`action_required` due to a workflow-token reopen. Confirm the superseded
runs alone are cancelled and unrelated labels cause no restart. Exercise
healthy yielded draft resume after a critical PR finishes, and verify that
a previously failed test is not restarted. If the App or another approval
policy prevents the runs from starting, stop and record the reason; do not
bypass required checks.

Reference: [GitHub — Triggering a workflow](https://docs.github.com/en/actions/how-tos/write-workflows/choose-when-workflows-run/trigger-a-workflow).
