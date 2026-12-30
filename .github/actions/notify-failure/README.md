# CI failure callback

This composite action (feedback #313) notifies grok-bot as soon as a heavy CI
job fails on a pull request, so the queue manager can remove `ci:admitted` and
admit the next pull request without waiting for the rest of the run.

## Setup, also reusable in other projects

1. Create a repository Actions secret named `GROK_FAILFAST_WEBHOOK_SECRET`
   containing the receiving routine's bearer secret. To reuse this action in
   another project, change the destination URL in `action.yml`.
2. Check out the repository in the job, then add this as the job's final step:

```yaml
- name: Notify grok-bot of CI failure
  if: failure() && github.event_name == 'pull_request'
  continue-on-error: true
  uses: ./.github/actions/notify-failure
  with:
    secret: ${{ secrets.GROK_FAILFAST_WEBHOOK_SECRET }}
    job-name: browser
```

   Set `job-name` to the display name GitHub shows for the job. For a job in a
   reusable workflow, include the caller prefix, for example `preview / preview`.
3. When using a reusable workflow, declare `GROK_FAILFAST_WEBHOOK_SECRET` as an
   optional secret under `on.workflow_call.secrets`, and pass that secret from
   the caller job.

## How it triggers

- Only admitted pull requests run the heavy jobs: Lobby UI shards, `browser`,
  the multiplayer jobs and `preview`. Each sends a callback when one of its
  steps fails. Passing jobs, main pushes, manual runs and cheap checks send
  nothing from these per-job steps. The separate final `notify-browser-failure`
  job in `.github/workflows/browser-tests.yml` sends one callback to the same
  webhook when a scheduled or dispatched Browser tests run on `main` fails.
- The final multiplayer aggregator, `multiplayer / two-players`, checks out
  only this action when it fails. It also reports failures from earlier
  multiplayer jobs, including jobs that timed out or lost their runner, so it
  can send a second callback for the same run.
- The callback is a JSON representation of a completed `workflow_job` event
  with `source: actions-callback`, sent with `X-GitHub-Event: workflow_job`.
  It uses the pull request's head commit, not the temporary merge commit.
- Fork pull requests do not receive secrets, so the action exits silently.
- A delivery error never changes the job result. The scheduled queue check
  remains the backup for missed callbacks.
