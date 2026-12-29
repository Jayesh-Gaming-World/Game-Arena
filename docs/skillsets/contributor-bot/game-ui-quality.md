# Game and UI quality (capability: `game_ui_quality`)

Quality rules for contributor agents building games and UI.

- **Learnings first.** Before a new game or cross-game change, query
  `list_feedback(scope="all_games", has_learning=true)` and
  `list_feedback(scope="multiplayer", has_learning=true)` and apply the
  lessons from the start.
- **High visual quality.** Aim for the highest possible quality on games,
  backgrounds, home screens, and small buttons, with no room left for obvious
  upgrades. Take the time quality needs.
- **Every viewport.** Layouts must work on desktop web (1280×800) and mobile
  web (390×844), plus landscape and short viewports when relevant. Controls
  stay visible, reachable, and free of overlap or clipping.
- **Interactions.** Use real mouse, keyboard, and touch input in browser
  tests. For dismissible dialogs, check the close control, outside click and
  tap, Escape, inside interaction, scrolling, and that drafts and game state
  are preserved.
- **Performance.** Keep the bundle within budget and games smooth on mobile.
- **Regression tests.** Reproduce each bug with a failing test before fixing
  it, and keep existing suites running.
- **Record learnings.** On each feedback item set `scope`, optional `game`,
  lowercase `tags`, and a one-sentence reusable `learning`.
- **Verify after merge.** Visual verification of merged `main` on desktop and
  mobile happens before the feedback item is closed (see [Publish PR](publish-pr.md)).
