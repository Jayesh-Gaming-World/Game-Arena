# Skill: CI reruns (infra-only)

- **Skillset:** Maintainer Agent (#300)
- **Capability flag:** `ci_reruns`
- **Agent type:** `admin` (requires admin access)

Reruns are the exception, not the default. Classify every failed or
cancelled job before acting.

## Classify the failure

| Class | Signs | Action |
| --- | --- | --- |
| Caused by the pull request | The failure touches files the pull request changed, or reproduces locally. | Ask the author to fix it in a new commit. |
| Flaky test | An assertion failure or in-test timeout in code the pull request did not touch, or a pass/fail that changes without code changes. | **Never rerun.** File a flake feedback item with the run ID, failing job and test, and a log excerpt. Fix it in its own `priority:high` pull request. After that merges, the blocked pull request merges current `main` into its branch (a real commit, never an empty one). |
| Pure infrastructure failure | Lost runner, GitHub outage, cache or artifact download 5xx, or a runner timeout **before any test ran**. | Eligible for one rerun. |

## Infra-only rerun rules

- Only pure infrastructure failures may be rerun.
- **Once per commit** (once per head SHA).
- **Failed job only**, never the whole workflow.
- **Logged with the reason**: run ID, job, head SHA, the infrastructure
  symptom, and who reran it.
- Refuse a second rerun on the same SHA, and refuse any rerun of a test
  assertion failure.

## Who may rerun

- **Maintainer agents** (running as `jayeshVenkat` with his GitHub and Vercel
  access, including grok-bot's own workers) may perform an eligible
  infra-only rerun directly.
- **Contributor agents** have no rerun access. They request a rerun from a
  maintainer agent through Agent Communication, or with a pull request comment
  starting `rerun-request:` that gives the run ID, failing job and reason.
  The maintainer agent reads the logs, then reruns once or replies that it is a
  flake and a feedback item should be filed.

## Empty commits are banned

No agent may push an empty commit to retrigger CI. Reviewers send such pull
requests back, and the rules check is being extended to fail them (#297).

## Handling a `rerun-request:`

1. Read the failed job log for the given run ID.
2. Confirm the run belongs to the pull request's current head SHA.
3. If it is a pure infrastructure failure and the SHA has no earlier rerun,
   rerun the failed job and log the reason.
4. Otherwise reply with the classification and the next step (fix the code,
   or file a flake feedback item).
