import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
const require = createRequire(new URL("../client/package.json", import.meta.url));
const ts = require("typescript");

function load(file, globals = {}) {
  const source = readFileSync(new URL("../client/src/" + file, import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source, { fileName: file, compilerOptions: {
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX,
  }});
  const exports = {};
  runInNewContext(outputText, { exports, require, ...globals });
  return exports;
}

test("developer game section renders every game with first and repeat times", () => {
  const { GAME_ASSETS } = load("gameAssets.ts", { require: path => path });
  const { renderToStaticMarkup } = require("react-dom/server");
  const { GamePerformanceSection } = load("dev/GamePerformanceSection.tsx", {
    require: path => {
      if (path === "react") return { useState: v => [v] };
      if (path === "../gameAssets") return { GAME_ASSETS };
      return require(path);
    },
  });
  const visits = [
    { game: "bowling", play: 920 }, { game: "bowling", play: 84 },
    { game: "pool", play: 320 }, { game: "pool", play: 28 },
  ];
  const html = renderToStaticMarkup(GamePerformanceSection({ visits, onClear() {} }));
  for (const kind of ["sunken", "ember", "skybound", "archive"]) assert.ok(GAME_ASSETS[kind]);
  assert.ok(html.includes(`2 / ${Object.keys(GAME_ASSETS).length}`));
  for (const { title } of Object.values(GAME_ASSETS)) assert.ok(html.includes(title));
  for (const text of ["920 ms", "84 ms", "320 ms", "28 ms", "First", "Repeat", "Clear visits"]) assert.ok(html.includes(text));
  assert.ok(!html.includes("Export JSON"), "the consolidated parent owns the only export");
});

test("Settings never loads a dashboard and only a server-authorized developer opens Performance", () => {
  const app = readFileSync(new URL("../client/App.tsx", import.meta.url), "utf8");
  const tools = readFileSync(new URL("../client/src/dev/DeveloperTools.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(app, /PerformancePanel|arena-performance/);
  assert.match(app, /const isDeveloper = Platform\.OS === "web" && Boolean\(profile\?\.is_dev\)/);
  assert.match(app, /\{isDeveloper && developerOpen && \(/);
  assert.match(tools, /id: "startup", label: "Performance"/);
  assert.match(tools, /lazy\(\(\) => import\("\.\/StartupPerformancePage"\)/);
});

test("one developer export contains startup and current game visits; clearing visits keeps startup", async () => {
  const history = [{ game: "pool", play: 42, quality: "low" }];
  const startup = { navigation: "Reload", htmlDelivery: "Cache / local response", lobbyPaint: 180,
    htmlFirstByte: 3, htmlEnd: 12, firstPaint: 100, catalogSettled: 151, catalogReady: 150,
    catalogLatency: 40, serviceWait: 0, authSettled: 160, walletSettled: 250 };
  let snapshot, exported, downloaded, revoked, interval, cleaned;
  const { StartupPerformancePage } = load("dev/StartupPerformancePage.web.tsx", {
    performance: { getEntriesByName: () => [{ duration: 117.6 }] },
    window: { location: { origin: "https://fixture.test" } },
    document: { hidden: false, createElement: tag => {
      assert.equal(tag, "a");
      return { click() { downloaded = this.download; } };
    } },
    URL: { createObjectURL(blob) { exported = blob; return "blob:fixture"; }, revokeObjectURL(url) { revoked = url; } },
    Blob, setTimeout: cb => cb(), setInterval: cb => { interval = cb; return 77; },
    clearInterval: id => { cleaned = id; },
    require(path) {
      if (path === "react") return { useState: init => [init(), next => snapshot = next], useEffect: cb => { globalCleanup = cb(); } };
      if (path === "react-native") return { Modal: ({ children }) => children };
      if (path === "../PanelHeader") return { PanelHeader: ({ children }) => children };
      if (path === "./startupMetrics") return { readStartupMetrics: () => startup };
      if (path === "../gamePerformance") return { history };
      if (path === "./GamePerformanceSection") return { GamePerformanceSection: () => null };
      if (path.endsWith(".css")) return {};
      return require(path);
    },
  });
  let globalCleanup;
  const element = StartupPerformancePage({ onBack() {}, onClose() {} });
  function find(node, predicate) {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) { for (const part of node) { const result = find(part, predicate); if (result) return result; } }
    else {
      if (predicate(node)) return node;
      return find(node.props?.children, predicate);
    }
  }
  const button = find(element, node => node.type === "button" && node.props.children === "Export JSON");
  assert.ok(button);
  button.props.onClick();
  const json = JSON.parse(await exported.text());
  assert.equal(downloaded, "arena-performance.json");
  assert.equal(revoked, "blob:fixture");
  assert.deepEqual(json.startup, startup);
  assert.equal(json.lobby, 118);
  assert.deepEqual(json.visits, history);
  const section = find(element, node => typeof node.props?.onClear === "function");
  assert.ok(section);
  section.props.onClear();
  assert.equal(history.length, 0);
  assert.equal(snapshot.startup.lobbyPaint, 180);
  assert.equal(snapshot.visits.length, 0);
  interval();
  assert.equal(snapshot.startup.lobbyPaint, 180);
  globalCleanup();
  assert.equal(cleaned, 77);
});

test("first visits survive bounded history, duplicate readiness and late match starts", () => {
  const stats = load("gamePerformance.ts", { window: {}, performance: { now: () => 100 } });
  stats.selectGame("Fast Hoops");
  const run = stats.beginRun("basketball", "Fast Hoops", "high", 125);
  stats.finishRun(run, 350);
  stats.finishRun(run, 390);
  assert.equal(run.play, 250);
  assert.equal(stats.history.length, 1);
  for (let i = 1; i <= 24; i++) stats.finishRun(stats.beginRun("basketball", "Fast Hoops", "high", 0), i);
  assert.equal(stats.history.length, 20);
  assert.equal(stats.history[0], run);
  assert.equal(stats.history.at(-1).play, 24);
  const cricket = stats.beginRun("cricket", "Cricket Smash", "low", 200);
  cricket.matchStart = 12000;
  stats.finishRun(cricket, 12450);
  assert.equal(cricket.play, 450);
});

test("frame sample excludes hidden intervals and ends after ten seconds", () => {
  const stats = load("gamePerformance.ts");
  const run = stats.beginRun("turbo", "Turbo Rush", "medium", 0);
  stats.frame(run, 0, true);
  stats.finishRun(run, 10);
  stats.frame(run, 20, true);
  stats.frame(run, 36, true);
  stats.frame(run, 80, true);
  stats.frame(run, 90, false);
  stats.frame(run, 10000, true);
  assert.equal(run.elapsed, 60);
  assert.equal(run.slow, 1);
  for (let i = 1; i <= 800; i++) stats.frame(run, 10000 + i * 20, true);
  assert.equal(run.elapsed, 10000);
  assert.equal(run.frames, 499);
});

test("static and worker transfer counts exclude APIs, older requests and late completions", () => {
  const window = new EventTarget();
  const location = new URL("https://example.org/");
  const stats = load("gamePerformance.ts", {
    window, document: new EventTarget(), location, URL,
    PerformanceObserver: class {
      observe() {}
      takeRecords() {
        return ["/assets/a", "/api/profile", "/_expo/b", "/assets/old", "https://other.test/assets/c"]
          .map((name,i) => ({ name, startTime: i === 3 ? 1 : 10, transferSize: 50 }));
      }
      disconnect() {}
    },
  });
  const run = stats.beginRun("galaxy", "Galaxy Blitz", "high", 5);
  const monitor = stats.observeLoad(run);
  const send = () => window.dispatchEvent(new CustomEvent("arena:model", {detail: {start: 15, bytes: 75, ms: 12}}));
  send();
  monitor.stopLoading();
  send();
  monitor.close();
  assert.equal(run.bytes, 175);
  assert.equal(run.decode, 12);
  assert.equal(run.packs, 1);
});

test("club visits capture the lazy load and count only visible, moving board paints", () => {
  let now = 0;
  const document = new EventTarget();
  const environment = { window: new EventTarget(), document, performance: { now: () => now } };
  const stats = load("gamePerformance.ts", environment);
  const paints = new Map();
  let id = 0;
  const paint = time => {
    now = time;
    const callbacks = [...paints.values()];
    paints.clear();
    for (const cb of callbacks) cb(time);
  };
  const { GAME_ASSETS } = load("gameAssets.ts", { require: path => path });
  // Campaigns and Hyper Puck V2 also skip downloads, but only club boards use this hook.
  for (const kind of ["pool", "spin", "arrow", "golf"]) {
    const { title, svg } = GAME_ASSETS[kind];
    assert.equal(svg, true);
    let mounted = false, index, close;
    const refs = [];
    stats.selectGame(title);
    const run = stats.beginRun(kind, title, "medium", now + 1);
    const gate = {
      sceneReady() { stats.finishRun(run, now); },
      frame(moving = true) { stats.frame(run, now, moving && !document.hidden); },
    };
    const { useClubPerformance } = load("club/useClubPerformance.ts", {
      ...environment,
      requestAnimationFrame(cb) { paints.set(++id, cb); return id; },
      cancelAnimationFrame(key) { paints.delete(key); },
      require(path) {
        if (path === "react-native") return { Platform: { OS: "web" } };
        if (path === "../gameGateContext") return { GameGateContext: {} };
        assert.equal(path, "react");
        return {
          useContext: () => gate,
          useRef: initial => refs[index++] ??= { current: initial },
          useLayoutEffect(callback, deps) {
            if (!deps) callback();
            else if (!mounted) close = callback();
          },
        };
      },
    });
    function render(moving) {
      index = 0;
      useClubPerformance(moving);
      mounted = true;
    }
    now += 3200;
    render(false);
    paint(now + 20);
    assert.equal(stats.history.at(-1), run);
    assert.equal(run.game, kind);
    assert.equal(run.quality, "medium");

    assert.equal(run.play, 3220);
    render(true);
    paint(now + 100);
    render(true);
    render(true);
    assert.equal(paints.size, 1);
    paint(now + 16);
    render(false);
    render(true);
    paint(now + 9000);
    render(true);
    document.hidden = true;
    document.dispatchEvent(new Event("visibilitychange"));
    paint(now + 200);
    document.hidden = false;
    render(true);
    paint(now + 50);
    render(true);
    paint(now + 40);
    assert.equal(run.elapsed, 56);
    assert.equal(run.frames, 2);
    assert.equal(run.slow, 1);
    render(true);
    close();
    assert.equal(paints.size, 0);
  }
  assert.equal(stats.history.length, 4);
});

// Match the High-only MSAA policy already used by Fast Hoops. Exercise the
// rendered Canvas props for each quality; the browser additionally checks the
// actual WebGL context, not a machine-specific frame-rate threshold.
test("Turbo Rush reserves web stage MSAA for High at every quality", () => {
  for (const quality of ["medium", "low", "high"]) {
    const Canvas = () => null;
    const jsx = (type, props) => ({ type, props });
    const { TurboStage } = load("TurboStage.web.tsx", {
      require: id => {
        if (id === "./ArenaCanvas") return { Canvas };
        if (id === "./graphicsQuality") return { useCanvasQuality: () => ({}), useGraphicsQuality: () => ({ high: quality === "high" }) };
        if (id === "./club/arenaDuel") return { useDuel: () => null };
        if (id === "./gameSessionContext") return { useGameSessionVisible: () => true };
        if (id === "react") return { useContext: () => null, useEffect() {}, useState: v => [v, () => {}] };
        if (id === "react-native") return { StyleSheet: { create: styles => styles } };
        if (id === "react/jsx-runtime") return { jsx, jsxs: jsx };
        return {};
      },
    });
    const canvas = TurboStage({ game: { phase: "ready" }, input: {}, paused: false });
    assert.equal(canvas.type, Canvas);
    assert.equal(canvas.props.gl.antialias, quality === "high", quality);
  }
});
