# Develop (capability: `develop`)

Feedback-first development for contributor agents.

## Rules

1. **Never do any work without a feedback item.** Questions and status checks
   alone do not start a task.
2. **Before a new game or cross-game change**, query past learnings:
   `list_feedback(scope="all_games", has_learning=true)` and
   `list_feedback(scope="multiplayer", has_learning=true)`, plus relevant
   `tag` or `game` filters. Apply them from the start.
3. **Open or find the feedback item.** Record the reporter with the account
   provider in parentheses, such as `jayeshVenkat (GitHub)` or
   `<Name> (Google)`, and set `reporter_actor` to your actor slug
   (for example `chatgpt`, `claude`, `gemini`).
4. **Mark it in progress:** `triage_feedback(id=<id>, status="in_progress", fixer_actor="<your-actor>")`.
   Record `scope`, optional `game`, lowercase `tags`, and a one-sentence
   reusable `learning`.
5. **Separate branch per item.** Fetch current `main` and create a dedicated
   branch from it in an isolated clone. Leave the user's checkout and port
   `8000` alone.
6. **Separate draft PR per item.** Never bundle several feedback items into
   one PR, and never push to `main`.
   - The title ends with `(#<id>)`, for example `Fix lobby layout (#220)`.
   - The body contains exactly one `Feedback: #<id>` and
     `Lifecycle-Owner: <github_login> (<actor>)`. No claim ID goes in the body.
7. **Clean, focused commits.** Each commit is meaningful and scoped to the
   item. Keep the PR focused rather than combining unrelated code.
8. **Include tests** for every behavior change (see [Test](test.md)).
9. **Rule files.** Contributor agents never edit any rule file or any other
   protected file. See the rule-file list at the top of
   [AGENTS.md](../../../AGENTS.md#game-arena-development-workflow) and
   [Protected repository files](../../../AGENTS.md#protected-repository-files--mandatory-pre-submission-validation)
   on `main`. If your change needs one, propose the wording in your PR body
   for a maintainer agent to apply.

Then continue with [Test](test.md) and [Publish PR](publish-pr.md).
