Feedback: `#<id>`
Lifecycle-Owner: <github_login> (<actor>)
Rules: <sha>
<!--
  The three lines above must stay the first three lines of the PR body, in this order.
  Before any PR work, fetch the latest main and re-read the rule files.
  AGENTS.md on main is the primary rulebook; read rules only from main.
  Replace <sha> with the output of: node tools/rules-sha.mjs
  Only CI Agent and Code Review Agent may change any rule file, and every rule-file pull request needs a maintainer's GitHub approval on its current head. Build Agent and contributor agents never edit rule files; they propose wording in their PR body for a maintainer to apply.
  Authorized maintainer agents may author protected-file drafts using their own verified GitHub maintainer login or an App registered to their Lifecycle-Owner. Verified direct maintainer authors matching the Lifecycle-Owner are exempt from additional human approval on all paths. App-authored protected changes still require independent human approval on the current head. The applicable independent code review and CI merge gates still apply.
  The Feedback line must use backticks around the id, exactly as shown above. It
  is the first line. Do not put any link on it: no markdown link, no URL, and no
  bare id, because GitHub turns a bare id into a link and a feedback id is not a
  pull request or issue number.

  The pull request title must end with (Feedback #<id>) matching Feedback: `#<id>` above, for example: Fix lobby layout (Feedback #<id>).

  <github_login> is the GitHub login that owns this pull request's lifecycle.
  <actor> is who does the work: human, grok-bot, chatgpt, claude, gemini, or another assistant.
  Examples:
    Lifecycle-Owner: jayeshVenkat (grok-bot)
    Lifecycle-Owner: vsundramurthy (chatgpt)
    Lifecycle-Owner: y3shw8nth (human)
  The maintainer's webhook review/gate routine applies a matching actor:<slug>
  label so each owner can find only its own pull requests. See docs/agents/ownership.md.
-->

## Summary

<!-- What changed and why. Keep the PR focused on one feedback item. -->

## Checklist

- Scope / Game / Tags / Learning: <!-- scope, optional game slug, tags and the reusable learning recorded on the feedback item -->
- Learnings checked: <!-- all_games / multiplayer learnings queried before new game or cross-game work, or N/A -->
- Tests & verification: <!-- automated tests run, plus the visual verification plan. PR verification is done with GitHub Actions: report the 4 mandatory checks (enforce-rules, security, game-performance, watchdog). Vercel preview checks are not required for collaborators; a Vercel "Authorization required to deploy" notice on a fork preview is expected and non-blocking -->

## Verification

<!-- Commands run and results. After merge, the fixer or an eligible maintainer claims verification and checks merged main on desktop web and mobile web before closing the feedback item. -->

<!-- If code under backend/app/, backend/tools/ or client/src/ changes without tests, add: -->
<!-- No-tests-reason: <why tests are not applicable> -->

See [AGENTS.md](../AGENTS.md) for the full workflow.
