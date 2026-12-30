import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { clubLayout, matchBars } from "../client/src/club/layout.ts";

const ts = createRequire(new URL("../client/package.json", import.meta.url))(
  "typescript",
);
const read = (file) =>
  readFileSync(new URL("../client/" + file, import.meta.url), "utf8");
const noop = () => {};
const jsx = (type, props) => ({ type, props });
const size = { width: 844, height: 390 };
function load(fileName, dependencies = {}, globals = {}) {
  const source =
    read(fileName) + (fileName === "App.tsx" ? "\nexport {Arena};" : "");
  const { outputText } = ts.transpileModule(source, {
    fileName,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  });
  const boosts = { useBoosts: () => ({ used: {}, pending: null, message: "", balance: null, newRun() {}, buy() {} }), BoostWalletContext: { Provider: "boost-wallet" } };
  const modules = {
    "./boosts/useBoosts": boosts, "../boosts/useBoosts": boosts, "./src/boosts/useBoosts": boosts,
    "react/jsx-runtime": { jsx, jsxs: jsx },
    "react-native": {
      Platform: { OS: "web", select: (obj) => obj.web },
      StyleSheet: { create: (x) => x },
      useWindowDimensions: () => size,
    },
    ...dependencies,
  };
  const exports = {};
  runInNewContext(outputText, {
    exports,
    require: (id) => modules[id] ?? {},
    ...globals,
  });
  return exports;
}
const winter = load("src/WinterArena.tsx");
const duel = load("src/club/arenaDuel.ts");

test("the lobby only reserves a queue row where the corner controls need it", () => {
  for (const [width, height] of [
    [320, 568],
    [390, 844],
    [568, 320],
    [667, 375],
    [844, 390],
    [1024, 768],
  ]) {
    const { contentTop } = winter.winterArenaLayout(width, height);
    const bars = matchBars(width, true, false, contentTop);
    assert.ok(bars.top + bars.height <= contentTop + bars.lobbySpace);
    if (width < 980) assert.ok(bars.top >= contentTop);
    assert.equal(matchBars(width, false, false, contentTop).lobbySpace, 0);
  }
});

test("score and queues share one landscape row, and the controls fit at both sizes", () => {
  const css = read("src/arenaTiles.css");
  assert.match(
    css,
    /--game-height: calc\(var\(--viewport-height\) - var\(--match-bars, 0px\)\)/,
  );
  assert.doesNotMatch(css, /calc\(100d?vh -/);
  const [, floor, reserve] = css
    .match(/--play-height: max\((\d+)px, calc\(var\(--game-height\) - (\d+)px/)
    .map(Number);
  const full = Number(
    css.match(
      /#game-max-basketball > #game-body[^}]+var\(--game-height\) - (\d+)px/,
    )[1],
  );
  for (const [width, height] of [
    [568, 320],
    [667, 375],
    [844, 390],
    [932, 430],
  ]) {
    const bars = matchBars(width, true, true);
    assert.equal(bars.height, 46);
    assert.ok(bars.beside);
    const available = height - bars.height;
    assert.ok(4 + 44 + 6 + Math.max(floor, available - reserve) <= available);
    assert.ok(12 + (available - full) + 12 <= available);
    assert.equal(matchBars(height, true, true).height, 86);
  }
});

test("all four club panels leave the standard gap below the navigation buttons", () => {
  const { Club } = load("src/club/Club.tsx", {
    react: {
      useState: (initial) => [initial, noop],
      useRef: (current) => ({ current }),
      useEffect: noop,
    },
    "../gameSessionContext": {
      useGameSessionVisible: () => true,
      useGameSessionOwnsOnline: () => true,
      useGameSession: noop,
    },
    "../GameTabs": { GameTabs: "tabs" },
    "../hyperpuck/sound": { hyperPuckSounds: noop },
    "./useClubPerformance": { useClubPerformance: noop },
    "./duel": { useQueues: () => [], pending: noop },
    "./layout": { clubLayout },
  });
  for (const kind of ["pool", "spin", "arrow", "golf"]) {
    const { props } = Club({ kind, card: { slug: kind } });
    assert.equal(props.children[0].type, "tabs");
    assert.equal(props.style?.gap ?? 0, 10, kind + " navigation gap");
    assert.equal(props.nativeID, "club-base");
  }
  const landscape = read("src/arenaTiles.css").split(
    "@media (orientation: landscape) and (max-height: 500px) {",
  ).at(-1);
  assert.match(landscape, /#hyperpuck-base[^{}]*#club-base[^{}]*\{\s*gap: 6px/);
});

test("club setup and countdown share the desktop play layout before the frame mounts", () => {
  const css = read("src/arenaTiles.css");
  const desktop = css.split("@media (min-width: 981px) and (min-height: 501px) {")[1].split("@media")[0];
  for (const [target, declaration] of [
    ["> :first-child", "max-width: 100%"],
    ["#arena-game-title", "text-align: center"],
    ["#arena-nav", "justify-content: center"],
  ]) {
    const rule = desktop.split("}").find((block) =>
      block.split("{")[0].trim().endsWith(target) && block.includes(declaration));
    assert.ok(rule?.includes("#club-base"), target + " should include the pre-game club panel");
    assert.ok(rule.includes("#game-max-club"), target + " should exclude maximized play");
  }
});

test("club playfields, instructions and touch rows fit normal and maximized screens", () => {
  for (const [width, height] of [
    [320, 568],
    [390, 844],
    [568, 320],
    [667, 375],
    [844, 390],
    [768, 1024],
    [1024, 768],
    [1280, 720],
    [1440, 900],
  ]) {
    for (const full of [false, true])
      for (const queued of [false, true]) {
        for (const [kind, rows] of Object.entries({
          pool: 3,
          spin: 2,
          golf: 2,
          arrow: 1,
        })) {
          const { wide, fieldWidth, tight } = clubLayout(
            width,
            height,
            full,
            queued,
            kind,
          );
          const usable = height - (queued ? 46 : 0);
          const frame = full
            ? 12
            : width <= 640 || height <= 500
              ? 76
              : width >= 981
                ? 146
                : 184;
          const controls = wide ? 0 : 14 + 24 + 34 + (rows + 1) * 6 + rows * 44;
          const description = [kind, width, height, full, queued].join(" ");
          assert.ok(
            fieldWidth >= 140 && fieldWidth + (wide ? 250 : 8) <= width,
            description,
          );
          assert.ok(
            Math.ceil((fieldWidth * 500) / 360) + controls + frame <= usable,
            description,
          );
          if (tight)
            assert.ok(
              4 + 18 + 32 + (rows + 1) * 2 + rows * 44 + frame <= usable,
              description,
            );
        }
      }
  }
});

function find(node, key) {
  if (node?.type === key || node?.props?.nativeID === key) return node.props;
  for (const child of [node?.props?.children].flat(Infinity)) {
    if (child?.props) {
      const result = find(child, key);
      if (result) return result;
    }
  }
}

test("opening queues blocks play and accepting a new match closes them across all modes", async () => {
  const state = [],
    queues = [{ game: "cricket", phase: "waiting" }];
  const win = new EventTarget();
  let index,
    effects,
    shots = 0;
  function useState(value) {
    const i = index++;
    if (!(i in state)) state[i] = typeof value === "function" ? value() : value;
    return [
      state[i],
      (v) => {
        state[i] = typeof v === "function" ? v(state[i]) : v;
      },
    ];
  }
  const { Arena } = load(
    "App.tsx",
    {
      react: {
        useState,
        useRef: (current) => useState({ current })[0],
        useEffect: (fn) => effects.push(fn),
        useCallback: (fn) => fn,
        lazy: noop,
      },
      "./src/startupTiming": { ...load("src/startupTiming.ts"), afterPaint: noop, markStartup: noop },
      "./src/graphicsQuality": { useGraphicsQuality: () => ({}) },
      "./src/freeThrow": {
        createPractice: () => ({}),
        startPractice: noop,
        releaseShot: () => shots++,
      },
      "./src/api": { defaultApiBase: noop, resolveApiBase: (base) => base, feedbackCharacterCount: () => ({}) },
      "./src/storage": { loadPreferences: async () => ({ name: "Guest", apiBase: "https://arena.test" }) },
      "./src/session": { loadSessionToken: async () => null },
      "./src/guest": { loadOrCreateGuestId: async () => "queue-test-guest" },
      "./src/auth": { completeWebRedirectSignIn: async () => null },
      "./src/wallet": { walletHeaders: noop },
      "./src/BuildInfo": { useBuildInfo: noop },
      "./src/GameGate": { GameGate: "gate" },
      "./src/gameCatalog": load("src/gameCatalog.ts", { "./club/arenaDuel": duel }),
      "./src/gameAvailability": {
        initialGameLink: () => null,
        useGameAvailability: (_apiBase, slugs) => ({ games: Object.fromEntries(slugs.map(slug => [slug, "active"])) }),
        replaceGameLink: noop,
      },
      "./src/gameAvailabilityModel": { isPlayableGame: (status) => status === "active" || status === "archived" },
      "./src/gameSessionContext": { GameSessionSlot: "game-slot" },
      "./src/GameSessionControls": { RESUME_ROW_HEIGHT: 58 },
      "./src/pausedTray": { PAUSED_TRAY_PADDING: 6, pausedTray: () => ({ clearance: 0, cardWidth: 0 }) },
      "./src/GameTabs": { OpponentAction: {}, MobileMenuContext: {} },
      "./src/useSpacebarStartReplay": { useSpacebarStartReplay: noop },
      "./src/club/duel": {
        useQueues: () => queues,
        pending: (q) => q.phase === "waiting",
      },
      "./src/club/layout": { matchBars },
      "./src/club/arenaDuel": duel,
      "./src/club/QueueBadge": { QueueBadge: "queue" },
      "./src/hyperpuck/onlineStore": {
        useOnlineSession: () => ({ phase: "idle" }),
        getOnlineSession: () => ({ phase: "idle" }),
      },
      "./src/hyperpuck/QueueOverlay": { HyperPuckQueueOverlay: "puck", HyperPuckQueuePill: "pill", QUEUE_PILL_ROW: 44, useQueuePillActive: () => false },
      "./src/WinterArena": winter,
    },
    { window: win, HTMLElement: class {} },
  );
  function render() {
    index = 0;
    effects = [];
    return Arena({ signOut: noop });
  }
  let stopped = false;
  find(render(), "match-bars").onKeyDown({
    stopPropagation: () => {
      stopped = true;
    },
  });
  assert.ok(stopped);
  for (const game of [
    ...Object.keys(duel.SCREENS),
    "pool_masters",
    "spin_clash",
    "arrow_legends",
    "mini_golf_paradise",
    "hyper_puck",
  ]) {
    state.length = 0;
    queues.length = 1;
    queues[0].game = game === "cricket" ? "basketball" : "cricket";
    find(render(), "queue").setOpen(true);
    assert.ok(find(render(), "queue").open);
    if (game === "hyper_puck") find(render(), "puck").onReturn();
    else {
      queues.push({
        game,
        room: game,
        phase: "live",
        online: game in duel.SCREENS ? { live: true, ready: noop } : undefined,
      });
      render();
      effects.find((fn) => fn.toString().includes("duelIndex"))();
    }
    const view = render();
    assert.equal(find(view, "queue").open, false, game);
    const header = Object.assign({}, ...find(view, "match-bars").style);
    assert.equal(header.height, 46, game);
    assert.equal(
      Object.assign({}, ...view.props.style)["--match-bars"],
      header.height + "px",
      game,
    );
    if (game === "basketball") {
      find(view, "gate").onLoadingChange(false);
      function pressSpace() {
        render();
        const cleanup = effects.find((fn) =>
          fn.toString().includes("onKeyDown"),
        )();
        win.dispatchEvent(
          Object.assign(new Event("keydown"), { code: "Space" }),
        );
        cleanup();
      }
      pressSpace();
      assert.equal(shots, 1);
      find(render(), "queue").setOpen(true);
      pressSpace();
      assert.equal(shots, 1);
    } else {
      const blocked = () =>
        find(render(), "gate").children(false).props.blocked;
      if (["penalty", "cricket", "hyper_puck"].includes(game)) {
        // Durable progress needs a player identity before play can start.
        assert.equal(blocked(), true, game + " before guest restore");
        effects.find((fn) => fn.toString().includes("loadPreferences"))();
        await new Promise((resolve) => setImmediate(resolve));
      }
      assert.equal(blocked(), false, game);
      find(render(), "queue").setOpen(true);
      assert.equal(blocked(), true, game);
    }
  }
});

test("a chosen match collapses other invitations until the next arrival", () => {
  const queues = [
    { game: "spin_clash", phase: "ready" },
    { game: "pool_masters", phase: "accepted" },
  ];
  const state = [];
  let index, changed;
  const { QueueBadge } = load("src/club/QueueBadge.tsx", {
    react: {
      useState(value) {
        const i = index++;
        if (!(i in state)) state[i] = value;
        return [
          state[i],
          (v) => {
            changed ||= state[i] !== v;
            state[i] = v;
          },
        ];
      },
    },
    "react-native": {
      View: "view",
      Pressable: "button",
      Text: "text",
      Modal: "modal",
      ScrollView: "scroll",
      StyleSheet: { create: (x) => x },
      useWindowDimensions: () => size,
    },
    "./duel": { useQueues: () => queues, pending: (q) => !q.room },
    "./belowHeader": { useBelowHeader: () => [null, 40] },
    "../hyperpuck/onlineStore": { useOnlineSession: () => ({ phase: "idle" }) },
  });
  function render(open = false) {
    let result;
    for (let pass = 0; pass < 5; pass++) {
      changed = false;
      index = 0;
      result = QueueBadge({ title: (game) => game, open, setOpen: noop });
      if (!changed) return result.props.children;
    }
    assert.fail("unstable queue state");
  }
  assert.ok(render()[1]);
  Object.assign(queues[1], { phase: "live", room: "pool" });
  const [badge, stack] = render();
  assert.equal(stack, false);
  assert.match(badge.props.accessibilityLabel, /1 ready/);
  assert.equal(render(true)[2].props.visible, true);
  queues.push({ game: "cricket", phase: "ready" });
  assert.equal(render()[1], false, "arrivals cannot cover the field");
  assert.match(
    render()[0].props.accessibilityLabel,
    /2 ready, spin_clash, cricket/,
  );
  queues.pop();
  queues[0].phase = "waiting";
  render();
  queues[0].phase = "ready";
  assert.match(render()[0].props.accessibilityLabel, /1 ready, spin_clash/);
  queues.pop();
  assert.ok(render()[1]);
  render()[1].props.children[1].props.onPress();
  assert.equal(render()[1], false);
});
