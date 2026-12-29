Feedback: #<id>
Lifecycle-Owner: <github_login> (<actor>)
<!--
  The two lines above must stay the first two lines of the PR body, in this order.
  The Feedback line must not link to /pull/<id> or /issues/<id>: a feedback id is
  not a pull request number. GitHub turns a bare #<id> into a link to pull request
  or issue <id>.

  The pull request title must end with (#<id>) matching Feedback: #<id> above, for example: Fix lobby layout (#220).

  <github_login> is the GitHub login that owns this pull request's lifecycle.
  <actor> is who does the work: human, grok-bot, chatgpt, claude, gemini, or another assistant.
  Examples:
    Lifecycle-Owner: jayeshVenkat (grok-bot)
    Lifecycle-Owner: vsundramurthy (chatgpt)
    Lifecycle-Owner: y3shw8nth (human)
  The maintainer's webhook review/gate routine applies a matching actor:<slug>
  label so each owner can find only its own pull requests. See docs/bots/ownership.md.
-->

## Summary

<!-- What changed and why. Keep the PR focused on one feedback item. -->

## Lessons

<!-- Non-blocking. Call list_lessons with your PR number or changed paths, then list a few lessons:
- #<feedback id>: applied
- #<id>: n/a, <reason>
If none apply, replace this section with one line:
Lessons: none relevant (list_lessons <how called>)
A missing or empty Lessons section only produces a warning. -->

## Checklist

- Scope / Game / Tags / Learning: <!-- scope, optional game slug, tags and the reusable learning recorded on the feedback item -->
- Learnings checked: <!-- all_games / multiplayer learnings queried before new game or cross-game work, or N/A -->
- Tests & verification: <!-- automated tests run, plus the visual verification plan. PR verification is done with GitHub Actions: report the 4 mandatory checks (enforce-rules, security, game-performance, watchdog). Vercel preview checks are not required for collaborators; a Vercel "Authorization required to deploy" notice on a fork preview is expected and non-blocking -->

## Verification

<!-- Commands run and results. After merge, the lifecycle owner verifies merged main on desktop web and mobile web before closing the feedback item. -->

<!-- If code under backend/app/, backend/tools/ or client/src/ changes without tests, add: -->
<!-- No-tests-reason: <why tests are not applicable> -->

See [AGENTS.md](../AGENTS.md) for the full workflow.
