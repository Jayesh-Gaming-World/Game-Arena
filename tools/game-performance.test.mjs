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

test("dashboard renders all eight game titles with a first and repeat column", () => {
  const { GAME_ASSETS } = load("gameAssets.ts", { require: path => path });
  const { renderToStaticMarkup } = require("react-dom/server");
  const { PerformancePanel } = load("PerformancePanel.web.tsx", {
    performance: { getEntriesByName: () => [{ duration: 180 }] },
    require: path => {
      if (path === "react") return { useEffect() {}, useState: v => [v === false ? true : v] };
      if (path === "./gameAssets") return { GAME_ASSETS };
      if (path === "./gamePerformance") return { history: [
        { game: "bowling", play: 920 }, { game: "bowling", play: 84 },
      ] };
      return require(path);
    },
  });
  const html = renderToStaticMarkup(PerformancePanel());
  assert.equal(Object.keys(GAME_ASSETS).length, 8);
  for (const { title } of Object.values(GAME_ASSETS)) assert.ok(html.includes(title));
  for (const text of ["180 ms", "920 ms", "84 ms", "Export JSON", "Clear visits"]) assert.ok(html.includes(text));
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
