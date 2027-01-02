import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { runInNewContext } from "node:vm";

const require = createRequire(new URL("../client/package.json", import.meta.url));
const ts = require("typescript");
const source = file => readFileSync(new URL("../client/" + file, import.meta.url), "utf8");

function load(file) {
  const { outputText } = ts.transpileModule(source(file), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const exports = {};
  runInNewContext(outputText, { exports });
  return exports;
}

const model = load("src/dev/feedbackModel.ts");
// Values built inside the vm context have their own prototypes; compare them as plain data.
const plain = value => JSON.parse(JSON.stringify(value));
const row = (id, extra) => ({
  id, kind: "bug", priority: "P2", message: "Net floats", reporter: "Sam", platform: "web", source: "arena",
  status: "open", pr_details: null, implementation: null, client_build: null, server_build: null,
  created_at: `2026-12-${String(id).padStart(2, "0")} 08:00:00`, ...extra,
});
const rows = [
  row(1, { priority: "P3", status: "closed", message: "Ticket 2 again" }),
  row(2, { priority: "P0", pr_details: "PR 90", platform: "ios" }),
  row(3, { priority: "P1", status: "fixed", implementation: "Clamped the rim", source: null }),
];
const ids = filters => plain(model.filterFeedback(rows, { ...model.NO_FILTERS, ...filters }).map(r => r.id));

test("developer feedback search covers id, text, reporter, PR and implementation", () => {
  assert.deepEqual(ids({ q: "#2" }), [2]);
  assert.deepEqual(ids({ q: "2" }), [1, 2]);
  assert.deepEqual(ids({ q: "pr 90" }), [2]);
  assert.deepEqual(ids({ q: "RIM" }), [3]);
  assert.deepEqual(ids({ q: "sam" }), [1, 2, 3]);
});

test("developer feedback filters combine and P0P1 means both urgent levels", () => {
  assert.deepEqual(ids({ priority: "P0P1" }), [2, 3]);
  assert.deepEqual(ids({ priority: "P0P1", status: "open", platform: "ios" }), [2]);
  assert.equal(model.hasActiveFilters(model.NO_FILTERS), false);
  assert.equal(model.hasActiveFilters({ ...model.NO_FILTERS, kind: "bug" }), true);
});

test("developer feedback sorts by date, priority and status without mutating the list", () => {
  const order = key => plain(model.sortFeedback(rows, key).map(r => r.id));
  assert.deepEqual(order("newest"), [3, 2, 1]);
  assert.deepEqual(order("oldest"), [1, 2, 3]);
  assert.deepEqual(order("priority"), [2, 3, 1]);
  assert.deepEqual(order("status"), [2, 3, 1]);
  assert.deepEqual(plain(rows.map(r => r.id)), [1, 2, 3]);
  assert.deepEqual(plain(model.summarize(rows)), {
    total: 3, open: 1, in_progress: 0, fixed: 1, deployed: 0, follow_up: 0, closed: 1, urgent: 2,
  });
});

test("saving sends only changed fields and refuses an empty message or name", () => {
  const draft = model.toDraft(rows[1]);
  assert.deepEqual(plain(model.changedFields(rows[1], draft)), {});
  const patch = model.changedFields(rows[1], { ...draft, status: "fixed", pr_details: "" });
  assert.deepEqual(plain(patch), { status: "fixed", pr_details: "" });
  assert.equal(model.draftProblem(patch), "");
  assert.match(model.draftProblem({ message: "  " }), /Message/);
  assert.match(model.draftProblem({ reporter: "" }), /Reporter/);
});

test("server timestamps are read as UTC and stored values stay selectable", () => {
  assert.equal(model.parseServerTime("2026-12-26 08:09:50").toISOString(), "2026-12-26T08:09:50.000Z");
  assert.equal(model.parseServerTime("2026-12-26T08:09:50+00:00").toISOString(), "2026-12-26T08:09:50.000Z");
  assert.equal(model.parseServerTime("soon"), null);
  assert.deepEqual(plain(model.optionsWith(["web"], ["web", "tv", null])), ["web", "tv"]);
});

test("the Developer button is gated on is_dev and sits directly before arena feedback", () => {
  const app = source("App.tsx");
  assert.match(app, /const isDeveloper = Platform\.OS === "web" && Boolean\(profile\?\.is_dev\);/);
  assert.match(app, /\{isDeveloper && <DeveloperButton [^\n]*\/>\}\s*<Pressable\s+nativeID="arena-feedback-send"/);
  assert.match(app, /\{isDeveloper && developerOpen && \(\s*<DeveloperTools /);
});

const learned = [
  row(11, { scope: "all_games", tags: ["frame", "layout"], learning: "Use the same 3px gold frame on every play area." }),
  row(12, { scope: "multiplayer", game: "turbo_rush", tags: ["hud", "score"], learning: "Settle the result on the HUD score snapshot." }),
  row(13, { scope: "single_game", game: "cricket_smash", tags: ["copy"] }),
  row(14, {}),
];
const learnedIds = filters => plain(model.filterFeedback(learned, { ...model.NO_FILTERS, ...filters }).map(r => r.id));

test("developer feedback filters by scope, game, tag and learnings", () => {
  assert.deepEqual(learnedIds({ scope: "multiplayer" }), [12]);
  assert.deepEqual(learnedIds({ scope: "unset" }), [14]);
  assert.deepEqual(learnedIds({ game: "turbo_rush" }), [12]);
  assert.deepEqual(learnedIds({ tag: "hud" }), [12]);
  assert.deepEqual(learnedIds({ learning: "yes" }), [11, 12]);
  assert.deepEqual(learnedIds({ learning: "no" }), [13, 14]);
  assert.deepEqual(learnedIds({ q: "gold frame" }), [11]);
  assert.deepEqual(learnedIds({ q: "score" }), [12]);
  assert.equal(model.hasActiveFilters({ ...model.NO_FILTERS, learning: "yes" }), true);
});

test("captured game and learning game are searchable without changing the learning draft", () => {
  const contextRows = [row(15, { reported_game: "basketball", game: "pool_masters" }), row(16, { reported_game: "cricket-smash" }), row(17, {})];
  const matching = filters => plain(model.filterFeedback(contextRows, { ...model.NO_FILTERS, ...filters }).map(r => r.id));
  assert.deepEqual(matching({ q: "Fast Hoops" }), [15]);
  assert.deepEqual(matching({ q: "Cricket Smash" }), [16]);
  assert.deepEqual(matching({ game: "fast_hoops" }), [15]);
  assert.deepEqual(matching({ game: "pool_masters" }), [15]);
  assert.deepEqual(plain(model.knownFeedbackGames(contextRows)), ["cricket_smash", "fast_hoops", "pool_masters"]);
  assert.equal(model.toDraft(contextRows[0]).game, "pool_masters");
  // #148: Reported from is editable in the triage drawer, separately from the learning game.
  assert.equal(model.toDraft(contextRows[0]).reported_game, "basketball");
});

test("Reported from filter narrows by the captured game of origin (#149)", () => {
  const originRows = [
    row(31, { reported_game: "basketball", game: "pool_masters", status: "open" }),
    row(32, { reported_game: "turbo-rush", status: "fixed" }),
    row(33, { game: "fast_hoops", status: "open" }),
    row(34, { reported_game: null, status: "open" }),
  ];
  const pick = filters => plain(model.filterFeedback(originRows, { ...model.NO_FILTERS, ...filters }).map(r => r.id));
  assert.deepEqual(pick({}), [31, 32, 33, 34]);
  assert.deepEqual(pick({ reportedFrom: "basketball" }), [31]);
  assert.deepEqual(pick({ reportedFrom: "turbo-rush" }), [32]);
  // Only the captured game of origin counts; the learning game does not.
  assert.deepEqual(pick({ reportedFrom: "pool-masters" }), []);
  assert.deepEqual(pick({ game: "pool_masters" }), [31]);
  // "none" lists reports with no game of origin.
  assert.deepEqual(pick({ reportedFrom: "none" }), [33, 34]);
  // Combines with other filters and search.
  assert.deepEqual(pick({ reportedFrom: "none", status: "open", q: "net" }), [33, 34]);
  assert.deepEqual(pick({ reportedFrom: "basketball", status: "fixed" }), []);
  assert.equal(model.hasActiveFilters({ ...model.NO_FILTERS, reportedFrom: "none" }), true);
  assert.equal(model.NO_FILTERS.reportedFrom, "");
  // Every catalog game is offered, sorted by display name.
  assert.deepEqual(plain(model.reportedFromOptions([])).map(model.gameLabel), [
    "Arrow Legends", "Bullseye", "Cricket Smash", "Echoes of the Archive", "Ember Circuit", "Fast Hoops", "Galaxy Blitz", "Hyper Puck",
    "Mini Golf Paradise", "Penalty Kings", "Pool Masters", "Skybound Courier", "Spin Clash", "Strike Zone", "Sunken Signal", "Turbo Rush",
  ]);
  assert.ok(plain(model.reportedFromOptions([row(35, { reported_game: "legacy-game" })])).includes("legacy-game"));
  const page = source("src/dev/FeedbacksPage.web.tsx");
  assert.match(page, /<Select label="Reported from" all="All games" value=\{filters\.reportedFrom\}/);
  assert.match(page, /filters\.reportedFrom,/);
});

test("developer editor drafts and patches learning metadata", () => {
  const draft = plain(model.toDraft(learned[1]));
  assert.equal(draft.tags, "hud, score");
  assert.equal(draft.scope, "multiplayer");
  assert.equal(plain(model.toDraft(learned[3])).tags, "");
  const patch = plain(model.toApiPatch({ scope: "", game: "Fast Hoops", tags: "Mobile, HUD, mobile", learning: "  " }));
  assert.deepEqual(patch, { scope: null, game: "fast_hoops", tags: "mobile, hud", learning: null });
  assert.equal(model.draftProblem({ game: "fast hoops" }), "");
  assert.match(model.draftProblem({ game: "fast!" }), /slug/);
  assert.match(model.draftProblem({ tags: "bad!" }), /Tags/);
  assert.equal(model.scopeLabel("all_games"), "All games");
  assert.equal(model.gameLabel("mini_golf_paradise"), "Mini Golf Paradise");
});

test("developer feedback rows keep learnings collapsed behind an on-demand toggle (#91)", () => {
  const page = source("src/dev/FeedbacksPage.web.tsx");
  // List rows opt into the collapsible learning; the edit drawer keeps the full text.
  assert.match(page, /<LearningMeta row=\{row\} collapsible expanded=\{expandedLearnings\.has\(row\.id\)\}/);
  assert.match(page, /<section className="devfb-learnbox"[^>]*>\s*<LearningMeta row=\{row\} \/>/);
  assert.match(page, /const open = !collapsible \|\| expanded;/);
  assert.match(page, /\{learned && open \? \(/);
  // The toggle is a real button with aria-expanded and does not open the edit drawer.
  assert.match(page, /className="devfb-chip devfb-learntoggle"[\s\S]*?aria-expanded=\{expanded\}/);
  assert.match(page, /onClick=\{\(event\) => \{ event\.stopPropagation\(\); onToggle\?\.\(\); \}\}/);
  const css = source("src/dev/feedbacks.css");
  assert.match(css, /\.devfb-learntoggle \{/);
});

test("fixer filter, fixer search and in-progress age", () => {
  const fixerRows = [
    row(21, { status: "in_progress", fixer: "jayeshVenkat (GitHub)", in_progress_at: "2026-12-26 08:00:00" }),
    row(22, { status: "fixed", fixer: "vsundramurthy (GitHub)" }),
    row(23, { status: "in_progress" }),
  ];
  const pick = filters => plain(model.filterFeedback(fixerRows, { ...model.NO_FILTERS, ...filters }).map(r => r.id));
  assert.deepEqual(pick({ fixer: "jayeshVenkat (GitHub)" }), [21]);
  assert.deepEqual(pick({ fixer: "none" }), [23]);
  assert.deepEqual(pick({ status: "in_progress", fixer: "jayeshVenkat (GitHub)" }), [21]);
  assert.deepEqual(pick({ q: "sundram" }), [22]);
  assert.deepEqual(plain(model.knownFixers(fixerRows)), ["jayeshVenkat (GitHub)", "vsundramurthy (GitHub)"]);
  assert.equal(model.rowFixer(fixerRows[2]), "");
  const start = Date.parse("2026-12-26T08:00:00Z");
  assert.equal(model.inProgressFor(fixerRows[0], start + 30 * 1000), "just now");
  assert.equal(model.inProgressFor(fixerRows[0], start + 12 * 60000), "12m");
  assert.equal(model.inProgressFor(fixerRows[0], start + 5 * 3600000), "5h");
  assert.equal(model.inProgressFor(fixerRows[0], start + 72 * 3600000), "3d");
  assert.equal(model.inProgressFor(fixerRows[1], start + 5 * 3600000), "");
  assert.equal(model.inProgressFor({ ...fixerRows[0], in_progress_at: null }), "");
});

test("fixer drafts round-trip and clear with null", () => {
  const saved = row(24, { fixer: "Ada (Google)" });
  const draft = model.toDraft(saved);
  assert.equal(draft.fixer, "Ada (Google)");
  assert.deepEqual(plain(model.changedFields(saved, draft)), {});
  assert.deepEqual(plain(model.toApiPatch({ fixer: "  " })), { fixer: null });
  assert.deepEqual(plain(model.toApiPatch({ fixer: " Bob (GitHub) " })), { fixer: "Bob (GitHub)" });
  assert.equal(model.NO_FILTERS.fixer, "");
});

test("table Fixer text uses the same size, weight and line-height as the Reporter cell (#101)", () => {
  const css = source("src/dev/feedbacks.css");
  // The Reporter cell sets no typography of its own, so it renders with the table's inherited text.
  const reporter = css.match(/\.devfb-reporter \{([^}]*)\}/);
  assert.ok(reporter, "reporter cell rule exists");
  assert.doesNotMatch(reporter[1], /font/);
  // Table Fixer names, the unassigned state and the empty dash inherit that same text styling.
  const rule = css.match(/([^{}]*\.devfb td \.devfb-fixer-name[^{}]*)\{([^}]*)\}/);
  assert.ok(rule, "table fixer typography rule exists");
  for (const sel of [".devfb td .devfb-fixer-name", '.devfb td .devfb-fixer[data-unassigned="true"] .devfb-fixer-name', ".devfb td.devfb-fixer-cell .devfb-none"]) {
    assert.ok(rule[1].includes(sel), "covers " + sel);
  }
  for (const prop of ["font-size", "font-weight", "line-height", "letter-spacing"]) {
    assert.match(rule[2], new RegExp(prop + ":\\s*inherit"));
  }
  // The compact in-progress age pill keeps its own smaller styling.
  assert.match(css, /\.devfb-age \{[^}]*font-size: 11px/);
});

test("table Fixer names wrap like the Reporter column and the Fixer column stays compact (#103)", () => {
  const css = source("src/dev/feedbacks.css");
  const reporter = css.match(/\.devfb-reporter \{([^}]*)\}/);
  const cell = css.match(/\.devfb-fixer-cell \{([^}]*)\}/);
  assert.ok(reporter && cell, "reporter and fixer column rules exist");
  // Same compact column bounds as Reporter.
  for (const prop of ["min-width", "max-width"]) {
    const want = reporter[1].match(new RegExp(prop + ":\\s*([^;]+)"));
    const got = cell[1].match(new RegExp(prop + ":\\s*([^;]+)"));
    assert.ok(want && got, prop + " set on both columns");
    assert.equal(got[1].trim(), want[1].trim(), prop + " matches Reporter");
  }
  // The Fixer name is not forced onto one line or clipped with an ellipsis.
  const name = css.match(/\.devfb-fixer-name \{([^}]*)\}/);
  assert.ok(name, "fixer name rule exists");
  assert.doesNotMatch(name[1], /white-space:\s*nowrap/);
  assert.doesNotMatch(name[1], /text-overflow:\s*ellipsis/);
  assert.doesNotMatch(css, /\.devfb td [^{]*\.devfb-fixer-name[^{]*\{[^}]*white-space:\s*nowrap/);
  assert.match(name[1], /overflow-wrap:\s*break-word/);
  // The age pill may sit beside or beneath the wrapped name, and stays on one line itself.
  assert.match(css, /\.devfb-fixer \{[^}]*flex-wrap:\s*wrap/);
  assert.match(css, /\.devfb-age \{[^}]*white-space:\s*nowrap/);
});

test("Developer Feedback table has a dedicated Reported from column (#147) and the Message column no longer repeats it or shows Implementation notes (#150)", () => {
  const page = source("src/dev/FeedbacksPage.web.tsx");
  const headers = [...page.matchAll(/<th scope="col">([^<]*)<\/th>/g)].map(m => m[1]);
  assert.equal(headers[headers.indexOf("Message") + 1], "Reported from");
  // The Message cell keeps its text and learnings, without the redundant "Reported from" subtitle or Implementation notes line (#150).
  const message = page.match(/<td className="devfb-message">([\s\S]*?)<\/td>/);
  assert.ok(message, "message cell exists");
  assert.match(message[1], /<p>\{row\.message\}<\/p>/);
  assert.doesNotMatch(message[1], /Reported from/);
  assert.doesNotMatch(message[1], /reported_game/);
  assert.doesNotMatch(message[1], /Implementation notes/);
  assert.doesNotMatch(message[1], /row\.implementation/);
  // Implementation stays editable in the triage drawer.
  assert.match(page, /\{text\("implementation", "Implementation", \(limit\) => \(/);
  assert.match(message[1], /<LearningMeta row=\{row\} collapsible/);
  // The new column shows the captured game name, or a dash when the report has none.
  const cell = page.match(/<td className="devfb-reported-from">([\s\S]*?)<\/td>/);
  assert.ok(cell, "reported from cell exists");
  assert.match(cell[1], /row\.reported_game\s*\?\s*<span className="devfb-reported-game">\{gameLabel\(row\.reported_game\)\}<\/span>/);
  assert.match(cell[1], /:\s*<span className="devfb-none"[^>]*>—<\/span>/);
  const css = source("src/dev/feedbacks.css");
  assert.match(css, /\.devfb-reported-from \{/);
  assert.match(css, /\.devfb-reported-game \{/);
});

test("triage drawer edits Reported from separately from the learning Game (#148)", () => {
  assert.deepEqual(plain(model.DEV_REPORTED_GAMES), [
    "basketball", "bullseye", "galaxy-blitz", "turbo-rush", "penalty-kings", "strike-zone",
    "cricket-smash", "hyper-puck", "pool-masters", "spin-clash", "arrow-legends", "mini-golf-paradise",
    "sunken-signal", "ember-circuit", "skybound-courier", "echoes-archive",
  ]);
  assert.deepEqual(plain(model.DEV_REPORTED_GAMES.map(model.gameLabel)), [
    "Fast Hoops", "Bullseye", "Galaxy Blitz", "Turbo Rush", "Penalty Kings", "Strike Zone",
    "Cricket Smash", "Hyper Puck", "Pool Masters", "Spin Clash", "Arrow Legends", "Mini Golf Paradise",
    "Sunken Signal", "Ember Circuit", "Skybound Courier", "Echoes of the Archive",
  ]);
  assert.ok(model.EDITABLE_FIELDS.includes("reported_game"));

  // An older report with no game of origin starts on "Not set".
  const legacy = row(31, { game: "pool_masters" });
  const draft = model.toDraft(legacy);
  assert.equal(draft.reported_game, "");
  assert.deepEqual(plain(model.changedFields(legacy, draft)), {});

  // Choosing a game marks only reported_game as changed and sends the catalog slug.
  const picked = plain(model.changedFields(legacy, { ...draft, reported_game: "turbo-rush" }));
  assert.deepEqual(picked, { reported_game: "turbo-rush" });
  assert.deepEqual(plain(model.toApiPatch(picked)), { reported_game: "turbo-rush" });
  assert.equal(model.draftProblem(picked), "");

  // Changing or clearing a stored game; clearing sends null. The learning game is untouched.
  const filed = row(32, { reported_game: "basketball", game: "pool_masters" });
  const filedDraft = model.toDraft(filed);
  assert.deepEqual(plain(model.changedFields(filed, { ...filedDraft, reported_game: "cricket-smash" })),
    { reported_game: "cricket-smash" });
  const cleared = plain(model.changedFields(filed, { ...filedDraft, reported_game: "" }));
  assert.deepEqual(cleared, { reported_game: "" });
  assert.deepEqual(plain(model.toApiPatch(cleared)), { reported_game: null });
  assert.deepEqual(plain(model.toApiPatch({ reported_game: "  " })), { reported_game: null });
  assert.equal(model.toDraft(filed).game, "pool_masters");
  assert.deepEqual(plain(model.changedFields(filed, { ...filedDraft, game: "turbo_rush" })), { game: "turbo_rush" });

  // Only catalog slugs are accepted; the underscore learning slug is not a catalog slug.
  assert.match(model.draftProblem({ reported_game: "turbo_rush" }), /Reported from/);
  assert.match(model.draftProblem({ reported_game: "unknown-game" }), /Reported from/);

  const page = source("src/dev/FeedbacksPage.web.tsx");
  assert.match(page, /<Select label="Reported from" all="Not set" value=\{draft\.reported_game\}/);
  assert.match(page, /options=\{optionsWith\(DEV_REPORTED_GAMES,/);
  // The read-only Reported from metadata line is replaced by the dropdown.
  assert.doesNotMatch(page, /<dt>Reported from<\/dt>/);
  // Reusable learning -> Game stays the existing text input with suggestions.
  assert.match(page, /<input value=\{draft\.game\} maxLength=\{60\} list="devfb-games"/);
});

test("Message column keeps triage tags collapsed behind a Tags (N) toggle (#150)", () => {
  const page = source("src/dev/FeedbacksPage.web.tsx");
  // List rows get a tags toggle; the edit drawer keeps showing every chip.
  assert.match(page, /tagsExpanded=\{expandedTags\.has\(row\.id\)\} onToggleTags=\{\(\) => toggleTags\(row\.id\)\}/);
  assert.match(page, /<section className="devfb-learnbox"[^>]*>\s*<LearningMeta row=\{row\} \/>/);
  assert.match(page, /const tagsOpen = !collapsible \|\| tagsExpanded;/);
  assert.match(page, /\{collapsible && hasChips \? \(/);
  assert.match(page, /\{"Tags \(" \+ chipCount \+ "\)"\}/);
  assert.match(page, /className="devfb-chip devfb-learntoggle devfb-tagstoggle"[\s\S]*?aria-expanded=\{tagsExpanded\}/);
  assert.match(page, /\{hasChips && tagsOpen \? \(/);
  const css = source("src/dev/feedbacks.css");
  assert.match(css, /\.devfb-tagchips \{ display: contents; \}/);
});

test("reporter and fixer actor filters and badges (#186)", () => {
  const actorRows = [
    row(41, { reporter_actor: "grok-bot", fixer_actor: "claude", fixer: "jayeshVenkat (GitHub)" }),
    row(42, { reporter_actor: "human", fixer_actor: "grok-bot" }),
    row(43, { reporter_actor: null, fixer_actor: null }),
  ];
  const pick = filters => plain(model.filterFeedback(actorRows, { ...model.NO_FILTERS, ...filters }).map(r => r.id));
  assert.deepEqual(pick({ reporterActor: "grok-bot" }), [41]);
  assert.deepEqual(pick({ reporterActor: "human" }), [42]);
  assert.deepEqual(pick({ reporterActor: "none" }), [43]);
  assert.deepEqual(pick({ fixerActor: "claude" }), [41]);
  assert.deepEqual(pick({ fixerActor: "none" }), [43]);
  assert.deepEqual(pick({ reporterActor: "grok-bot", fixerActor: "claude" }), [41]);
  assert.deepEqual(plain(model.knownReporterActors(actorRows)), ["grok-bot", "human"]);
  assert.deepEqual(plain(model.knownFixerActors(actorRows)), ["claude", "grok-bot"]);
  assert.equal(model.rowReporterActor(actorRows[2]), "");
  assert.equal(model.hasActiveFilters({ ...model.NO_FILTERS, fixerActor: "claude" }), true);
  const page = source("src/dev/FeedbacksPage.web.tsx");
  assert.match(page, /<ActorChip actor=\{actor\} role="reporter" \/>/);
  assert.match(page, /<ActorChip actor=\{actor\} role="fixer" \/>/);
  assert.match(page, /label="Reporter actor"/);
  assert.match(page, /label="Fixer actor"/);
});

test("Feedbacks and Git Workflow switch directly while Back and Close remain independent", () => {
  const { outputText } = ts.transpileModule(source("src/dev/DeveloperTools.tsx"), {
    fileName: "DeveloperTools.tsx",
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  });
  const exports = {};
  let tool = "feedbacks";
  let closed = 0;
  let hook;
  const jsx = (type, props) => ({ type, props });
  const modules = {
    react: {
      lazy: loader => loader, useEffect() {},
      useState: initial => hook++ === 0 ? [tool, value => { tool = value; }] : [initial, () => {}],
    },
    "react/jsx-runtime": { jsx, jsxs: jsx },
    "react-native": { StyleSheet: { create: styles => styles }, useWindowDimensions: () => ({ width: 390 }) },
  };
  runInNewContext(outputText, { exports, require: name => modules[name] ?? {} });
  function render() {
    hook = 0;
    return exports.DeveloperTools({ apiBase: "/api", token: "fixture", onClose: () => closed++ }).props.children.props;
  }
  render().onGitWorkflow();
  assert.equal(tool, "git-workflow");
  assert.equal(render().token, "fixture");
  render().onFeedbacks();
  assert.equal(tool, "feedbacks");
  assert.equal(closed, 0);
  render().onClose();
  assert.equal(closed, 1);
  render().onBack();
  assert.equal(tool, null);
});

test("developer feedback opens on In progress and can still show every report (#215)", () => {
  const list = [row(1, { status: "open" }), row(2, { status: "in_progress" }), row(3, { status: "closed" })];
  const shown = filters => plain(model.filterFeedback(list, filters).map(item => item.id));
  assert.deepEqual(plain(model.DEFAULT_FILTERS), { ...plain(model.NO_FILTERS), status: "in_progress" });
  assert.deepEqual(shown(model.DEFAULT_FILTERS), [2]);
  assert.deepEqual(shown({ ...model.DEFAULT_FILTERS, status: "closed" }), [3]);
  assert.deepEqual(shown(model.NO_FILTERS), [1, 2, 3], "clearing filters shows all statuses");
  assert.match(source("src/dev/FeedbacksPage.web.tsx"), /useState<FeedbackFilters>\(DEFAULT_FILTERS\)/);
});

test("follow-up uses workflow state independently of status", () => {
  const data = [row(1, { status: "fixed", follow_up_required: true }), row(2, { status: "deployed" }), row(3, { status: "in_progress", follow_up_required: true })];
  const pick = filters => plain(model.filterFeedback(data, { ...model.NO_FILTERS, ...filters }).map(r => r.id));
  assert.deepEqual(pick({ followUp: "yes" }), [1, 3]);
  assert.deepEqual(pick({ followUp: "no" }), [2]);
  assert.deepEqual(pick({ followUp: "yes", status: "fixed" }), [1]);
  assert.equal(model.summarize(data).follow_up, 2);
  assert.equal(model.summarize(data).deployed, 1);
  assert.equal(model.toDraft(data[0]).status, "fixed");
  assert.ok(model.DEV_STATUSES.includes("deployed"));
});
