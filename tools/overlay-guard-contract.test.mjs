import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// Overlay guard contract: every overlay that can cover a game must be in the gameplay
// pause guard and the keyboard-input guard of every game, and closing an overlay must
// restore the earlier pause state (a game paused before the overlay opened stays paused,
// a running game resumes). There is no runtime overlay registry, so this file keeps the
// single explicit source list below and cross-checks it against the overlays App.tsx
// actually renders, so a new overlay added without guard coverage fails here.

const read = (p) => readFileSync(new URL(p, import.meta.url), "utf8");
const app = read("../client/App.tsx");

// App-shell overlays. "flag" is the identifier that must appear in the shell pause guard.
const APP_OVERLAYS = [
  { name: "Feedback", flag: "feedbackOpen" },
  { name: "Settings", flag: "settingsOpen" },
  { name: "How to Play", flag: "howToOpen" },
  { name: "Challenges", flag: "badgesOpen" },
  { name: "Leaderboard", flag: "leaderboardOpen" },
  { name: "Sign in", flag: "loginOpen" },
  { name: "Arena Currency info", flag: "acInfoOpen" },
  { name: "Arena Shop", flag: "shopOpen" },
  { name: "Developer tools", flag: "developerOpen" },
  { name: "Account deleted notice", flag: "accountDeletedNotice" },
  { name: "Leave game dialog", flag: "leaveRequest" },
  { name: "Queue panel", flag: "queueOpen" },
  { name: "Mobile menu", flag: "menuOpen" },
  { name: "Gamer ID dialog", flag: "gamerIdMode" },
  { name: "Parked match notice", flag: "parkedResult" },
  { name: "Online pause dialog", flag: "activeSharedPause" },
  { name: "Leave match confirmation", flag: "leaving" },
];

// Open-state that is not an overlay over a game, with the reason.
const NOT_GAME_OVERLAYS = {
  cookieSettingsOpen: "cookie prompt renders only on lobby-safe screens (tools/cookie-banner.test.mjs)",
  badgeNotice: "short status text, not an overlay",
  queuePanel: "raw queue panel state; the queueOpen overlay derived from it is listed",
  syncNotice: "short status text, not an overlay",
  resultOpen: "Fast Hoops end-of-session result, guarded separately in the Fast Hoops loop and keys",
  acTermsOpen: "terms view inside the Arena Currency info dialog",
};

// Every game: catalog slug, component source, and how it pauses and blocks keys.
// pause: regexes that must hold in the game source for play to stop while blocked.
// keys: regexes that must hold for the keyboard handler to ignore input while blocked.
const GAMES = [
  { slug: "basketball", file: null }, // Fast Hoops runs in App.tsx itself.
  { slug: "bullseye", file: "client/src/Bullseye.tsx",
    pause: [/const held = blocked \|\|/],
    keys: [/if \(blockedRef\.current \|\| tag === "INPUT"/],
    blockedRef: [/blockedRef\.current = held;/] },
  { slug: "galaxy-blitz", file: "client/src/GalaxyBlitz.tsx",
    pause: [/paused \|\| blocked/],
    keys: [/if \(blockedRef\.current \|\| target\?\.tagName === "INPUT"/],
    blockedRef: [/blockedRef\.current = blocked \|\|/], ownPause: "paused" },
  { slug: "turbo-rush", file: "client/src/TurboRush.tsx",
    pause: [/paused \|\| blocked/],
    keys: [/if \(blockedRef\.current \|\| target\?\.tagName === "INPUT"/],
    blockedRef: [/blockedRef\.current = blocked \|\|/], ownPause: "paused" },
  { slug: "penalty-kings", file: "client/src/penalty/PenaltyKings.tsx",
    pause: [/const held = blocked \|\|/],
    keys: [/if \(blockedRef\.current \|\| typing\(event\)\) return;/],
    blockedRef: [/blockedRef\.current = held;/] },
  { slug: "strike-zone", file: "client/src/bowling/StrikeZone.tsx",
    pause: [/const held=blocked\|\|reset;/, /const locked=.*blocked/],
    keys: [/if\(locked\|\|blocked\|\|/] },
  { slug: "cricket-smash", file: "client/src/cricket/CricketSmash.tsx",
    pause: [/const held=blocked\|\|/, /paused=\{held\}/],
    keys: [/if\(Platform\.OS!=="web"\|\|setup\|\|held\)return;/] },
  { slug: "hyper-puck", file: "client/src/hyperpuck/HyperPuck.tsx",
    pause: [/const paused = blocked \|\|/],
    keys: [/if \(pausedRef\.current \|\| typing\(event\.target\)/],
    blockedRef: [/pausedRef\.current = paused;/] },
  { slug: "hyper-puck-v2", file: "client/src/hyperpuck2/HyperPuckV2.web.tsx",
    pause: [/const paused = blocked \|\| !visible \|\| userPaused/],
    keys: [/typing\(event\.target\) \|\| blocked \|\| !visible \|\| panel\) return;/], ownPause: "userPaused" },
  { slug: "pool-masters", file: "client/src/club/Club.tsx", club: true },
  { slug: "spin-clash", file: "client/src/club/Club.tsx", club: true },
  { slug: "arrow-legends", file: "client/src/club/Club.tsx", club: true },
  { slug: "mini-golf-paradise", file: "client/src/club/Club.tsx", club: true },
  { slug: "sunken-signal", file: "client/src/story/SunkenSignal.tsx", story: true },
  { slug: "ember-circuit", file: "client/src/story/EmberCircuit.tsx", story: true },
  { slug: "skybound-courier", file: "client/src/story/SkyboundCourier.tsx", story: true, ownPause: "paused" },
  { slug: "echoes-archive", file: "client/src/story/EchoesArchive.tsx", story: true },
];

const CLUB = {
  pause: [/locked =\s*p\.blocked \|\| !!panel/],
  keys: [/if \(!m \|\| locked \|\| ended\) return;/],
};
const STORY = {
  pause: [/const active=visible&&!blocked&&foreground&&ready;/],
  keys: [/if\(!live\.current \|\| event\.defaultPrevented/],
};

// Overlays owned by one game. Each flag must be part of that game's own hold expression.
const GAME_OVERLAYS = [
  { file: "client/src/cricket/CricketSmash.tsx", hold: /const held=([^;]+);/, flags: ["help", "boardOpen", "challengesOpen", "showCard", "editing"] },
  { file: "client/src/penalty/PenaltyKings.tsx", hold: /const held = ([^;]+);/, flags: ["boardOpen", "challengesOpen"] },
  { file: "client/src/hyperpuck/HyperPuck.tsx", hold: /const paused = ([^;]+);/, flags: ["help", "boardOpen", "challengesOpen"] },
  { file: "client/src/hyperpuck2/HyperPuckV2.web.tsx", hold: /const paused = ([^;]+);/, flags: ["panel !== null"] },
  { file: "client/src/club/Club.tsx", hold: /locked =\s*([^;]+);/, flags: ["!!panel"] },
];

function statement(source, start) {
  const i = source.indexOf(start);
  assert.ok(i >= 0, "missing: " + start);
  return source.slice(i, source.indexOf(";", i) + 1);
}

const pausedGuard = statement(app, "const paused = ");
const shellBlocked = statement(app, "const blocked = !visible || paused;");

test("overlay guard: the source list names every game in the catalog", () => {
  const catalog = read("../client/src/gameCatalog.ts");
  const cards = catalog.slice(catalog.indexOf("export const ARENA_CARDS"), catalog.indexOf("export const GAME_ROUTES"));
  const slugs = [...cards.matchAll(/slug: "([^"]+)"/g)].map((m) => m[1]);
  assert.ok(slugs.length >= 17, "catalog lists the games");
  assert.deepEqual([...slugs].sort(), GAMES.map((g) => g.slug).sort(),
    "every catalog game must be listed in GAMES of this contract test");
});

test("overlay guard: every overlay App renders is in the source list", () => {
  const listed = new Set(APP_OVERLAYS.map((o) => o.flag));
  // Boolean/nullable UI state in App.tsx that looks like an overlay.
  const states = [...app.matchAll(/const \[(\w+), set\w+\] = useState(?:<[^>]*>)?\(/g)].map((m) => m[1]);
  const overlayLike = states.filter((n) => /(Open|Notice|Request|Panel)$/.test(n) || n === "leaving");
  for (const name of overlayLike) {
    assert.ok(listed.has(name) || name in NOT_GAME_OVERLAYS,
      "App.tsx state " + name + " looks like an overlay: add it to APP_OVERLAYS and the pause guard, or to NOT_GAME_OVERLAYS with a reason");
  }
  for (const derived of ["settingsOpen", "queueOpen", "gamerIdMode", "activeSharedPause"]) {
    assert.ok(listed.has(derived), derived + " listed");
  }
  // Every <Modal> in App.tsx is conditioned on a listed overlay (directly or through a wrapper).
  const modals = [...app.matchAll(/<Modal\b([^>]*)>/g)].map((m) => m[1]);
  assert.ok(modals.length >= 6, "App renders modal overlays");
  for (const attrs of modals) {
    const visible = attrs.match(/visible=\{([^}]*(?:\{[^}]*\}[^}]*)*)\}/);
    if (!visible) continue; // conditioned by an enclosing {flag && (...)} wrapper, checked below
    const ids = visible[1].match(/[A-Za-z_]\w*/g) ?? [];
    assert.ok(ids.some((id) => listed.has(id)), "Modal visible={" + visible[1] + "} is not a listed overlay");
  }
  for (const m of app.matchAll(/\{(\w+) && \(\s*<Modal visible transparent/g)) {
    assert.ok(listed.has(m[1]), "conditional Modal on " + m[1] + " is not a listed overlay");
  }
  for (const [component, flag] of [["LeaveGameDialog", "leaveRequest"], ["ParkedMatchNotice", "parkedResult"],
    ["OnlinePauseDialog", "activeSharedPause"], ["GamerIdDialog", "gamerIdMode"], ["DeveloperTools", "developerOpen"],
    ["ArenaShop", "shopOpen"], ["SettingsPanel", "settingsOpen"]]) {
    assert.ok(app.includes("<" + component), component + " is rendered");
    assert.ok(listed.has(flag), component + " overlay listed");
  }
});

test("overlay guard: every registered overlay is in the gameplay pause guard", () => {
  for (const overlay of APP_OVERLAYS) {
    assert.match(pausedGuard, new RegExp("(^|[\\s|!(])" + overlay.flag + "\\b"),
      overlay.name + " (" + overlay.flag + ") is missing from the shell pause guard: " + pausedGuard.trim());
  }
  assert.equal(shellBlocked.trim(), "const blocked = !visible || paused;");
});

test("overlay guard: the loading screen blocks every game", () => {
  // Club games share one GameGate and story campaigns share one, so count gates, not games.
  const gates = (app.match(/<GameGate\b/g) ?? []).length;
  const passed = (app.match(/blocked=\{loading \|\| blocked(\s*\|\|\s*!authReady)?\}/g) ?? []).length;
  assert.ok(gates >= 11, "App renders the game loading gates");
  assert.equal(passed, gates - 1, "every GameGate except Fast Hoops passes loading into blocked");
  assert.match(app, /onLoadingChange=\{loading => \{ setCourtLoading\(loading\);/);
  // Fast Hoops: loading stops its loop and keys.
  assert.match(statement(app, "if (screen !== \"game\" || hoopsReady"), /courtLoading/);
});

test("overlay guard: every game receives the shell pause guard through blocked", () => {
  for (const game of GAMES) {
    if (game.slug === "basketball") {
      assert.match(app, /disabled=\{hoopsHeld \|\| blocked\}/, "Fast Hoops shoot button honours blocked");
      continue;
    }
  }
  // blocked flows unchanged from renderGameScroll into each game component.
  const scroll = app.slice(app.indexOf("function renderGameScroll("), app.indexOf("<GameGate key=\"basketball\""));
  for (const component of ["Club", "HyperPuck", "HyperPuckV2", "PenaltyKings", "CricketSmash", "Story", "Bullseye", "TurboRush", "StrikeZone", "GalaxyBlitz"]) {
    const at = scroll.search(new RegExp("<" + component + "\\b"));
    assert.ok(at >= 0, component + " is rendered in renderGameScroll");
    const element = scroll.slice(at, scroll.indexOf("/>", at));
    assert.match(element, /blocked=\{loading \|\| blocked(\s*\|\|\s*!authReady)?\}/, component + " gets blocked={loading || blocked}");
  }
});

test("overlay guard: every game pauses play and ignores keyboard input while blocked", () => {
  for (const game of GAMES) {
    if (game.slug === "basketball") {
      const loop = statement(app, "if (screen !== \"game\" || hoopsReady");
      assert.match(loop, /\|\| paused \|\|/, "Fast Hoops loop stops while paused");
      const key = statement(app, "if (hoopsReady || courtLoading || hoopsHeld || paused");
      assert.match(key, /\|\| paused \|\|/, "Fast Hoops keyboard ignores input while paused");
      assert.match(app, /courtLoading \|\| paused,\s*\);/, "Fast Hoops Space start/replay honours paused");
      continue;
    }
    const source = read("../" + (game.story ? "client/src/story/StoryStage.tsx" : game.file));
    const spec = game.club ? CLUB : game.story ? STORY : game;
    for (const re of spec.pause) assert.match(source, re, game.slug + " pauses play while blocked: " + re);
    for (const re of spec.keys) assert.match(source, re, game.slug + " keyboard ignores input while blocked: " + re);
    for (const re of spec.blockedRef ?? []) assert.match(source, re, game.slug + " keyboard ref tracks blocked: " + re);
  }
  const story = read("../client/src/story/StoryStage.tsx");
  assert.match(story, /const live=useRef\(active\);live\.current=active;/);
  for (const game of GAMES.filter((g) => g.story)) {
    assert.match(read("../" + game.file), /<StoryStage [^>]*blocked=\{blocked(\|\||\})/, game.slug + " passes blocked to StoryStage");
  }
});

test("overlay guard: overlays owned by one game hold that game's play", () => {
  for (const entry of GAME_OVERLAYS) {
    const source = read("../" + entry.file);
    const hold = source.match(entry.hold)?.[1];
    assert.ok(hold, entry.file + " has a hold expression");
    assert.match(hold, /\bblocked\b/, entry.file + " hold includes the shell blocked prop");
    for (const flag of entry.flags) {
      assert.ok(hold.includes(flag), entry.file + " overlay " + flag + " is missing from its hold: " + hold);
    }
    // Any new in-game overlay state must be added to this list.
    const local = [...source.matchAll(/const \[(\w+), set\w+\]\s*=\s*useState(?:<[^>]*>)?\(/g)].map((m) => m[1])
      .filter((n) => /^(help|boardOpen|challengesOpen|showCard|editing|panel)$/.test(n));
    for (const n of local) {
      assert.ok(entry.flags.some((f) => f.includes(n)), entry.file + " in-game overlay " + n + " is not in GAME_OVERLAYS");
    }
  }
});

// Model of the guard contract: shell overlays freeze play without touching the game's own pause.
function frozen({ blocked, ownPaused = false }) {
  return blocked || ownPaused;
}

test("overlay guard: closing an overlay restores the earlier pause state", () => {
  // The shell guard is a pure OR of overlay flags, so it drops exactly when the last overlay closes.
  const terms = pausedGuard.replace("const paused = ", "").replace(/;$/, "").split("||").map((t) => t.trim());
  for (const term of terms) {
    assert.match(term, /^!{0,2}[A-Za-z_]\w*$/, "pause guard term is a plain overlay flag: " + term);
  }
  // Evaluate the real guard expression for every overlay, open and then closed.
  const names = [...new Set(terms.map((t) => t.replace(/^!+/, "")))];
  const evaluate = (values) => Function(...names, "return (" + pausedGuard.replace("const paused = ", "").replace(/;$/, "") + ");")(
    ...names.map((n) => values[n] ?? (terms.includes("!" + n) ? true : false)));
  assert.equal(evaluate({}), false, "no overlay: play runs");
  for (const overlay of APP_OVERLAYS) {
    const key = overlay.flag;
    const openValue = terms.includes("!!" + key) ? true : true;
    assert.equal(evaluate({ [key]: openValue }), true, overlay.name + " open pauses play");
    assert.equal(evaluate({ [key]: false }), false, overlay.name + " closed lets a running game resume");
  }

  // Earlier pause state lives in the game, not in the shell guard, so it survives the overlay.
  for (const game of GAMES.filter((g) => g.ownPause)) {
    const source = read("../" + game.file);
    const setter = "set" + game.ownPause[0].toUpperCase() + game.ownPause.slice(1);
    // No effect keyed on blocked may clear or overwrite the game's own pause.
    const effects = [...source.matchAll(/useEffect\(\(\) => \{((?:(?!useEffect)[\s\S])*?)\}, \[([^\]]*)\]\);/g)];
    for (const m of effects) {
      if (/\bblocked\b/.test(m[2])) {
        assert.ok(!m[1].includes(setter + "("),
          game.slug + " must not change its own pause when blocked changes: " + m[1].trim());
      }
    }
    assert.doesNotMatch(source, new RegExp(game.ownPause + "\\s*=\\s*blocked\\s*;"), game.slug + " own pause is not overwritten by blocked");
  }
  // Games combine their own pause with blocked by OR.
  assert.match(read("../client/src/TurboRush.tsx"), /paused \|\| blocked/);
  assert.match(read("../client/src/GalaxyBlitz.tsx"), /paused \|\| blocked/);
  assert.match(read("../client/src/hyperpuck2/HyperPuckV2.web.tsx"), /blocked \|\| !visible \|\| userPaused/);
  assert.match(read("../client/src/story/SkyboundCourier.tsx"), /blocked=\{blocked\|\|!launched\|\|paused\}/);
  // Parked (paused) games stay parked: a game that is not visible is always blocked.
  assert.equal(shellBlocked.trim(), "const blocked = !visible || paused;");

  for (const ownPaused of [false, true]) {
    const before = frozen({ blocked: false, ownPaused });
    const during = frozen({ blocked: true, ownPaused });
    const after = frozen({ blocked: false, ownPaused });
    assert.equal(during, true, "overlay open freezes play");
    assert.equal(after, before, "closing restores the earlier state");
    assert.equal(after, ownPaused, ownPaused ? "paused game stays paused" : "running game resumes");
  }
});
