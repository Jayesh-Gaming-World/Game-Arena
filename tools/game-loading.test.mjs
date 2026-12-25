import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

const ts = createRequire(new URL("../client/package.json", import.meta.url))("typescript");

function load(name, modules, globals = {}) {
  const source = readFileSync(new URL("../client/src/" + name, import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source, {
    fileName: name,
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  });
  const exports = {};
  runInNewContext(outputText, {
    exports, ...globals,
    require(path) {
      if (path.startsWith("../assets/")) return { __esModule: true, default: path };
      assert.ok(path in modules, path);
      return modules[path];
    },
  });
  return exports;
}

test("tile previews warm code only, selection loads the scene once", async () => {
  const events = {}, code = [], models = [];
  let timer;
  const game = load("preloadGames.ts", {
    "expo-asset": { Asset: { loadAsync: async () => {} } },
    "react-native": { Platform: { OS: "web" } },
    "./gameScreens": { warmGameCode: key => code.push(key) },
    "./graphicsQuality": { isLowQualityMode: () => false },
    "./loadCourtModel": { preloadCourtModel: async model => models.push(model) },
  }, {
    window: {}, navigator: {},
    document: { addEventListener: (name, fn) => { events[name] = fn; } },
    setTimeout: fn => { timer = fn; },
    clearTimeout: () => { timer = undefined; },
  });
  game.installGamePreloading();
  const target = { closest: () => ({ id: "arena-tile-bullseye" }) };
  events.pointermove({ target, pointerType: "mouse" });
  timer();
  events.pointerleave();
  events.focusin({ target });
  timer();
  events.pointerdown({ target, pointerType: "touch" });
  events.touchstart?.({ target });
  await new Promise(setImmediate);
  assert.deepEqual(code, ["bullseye", "bullseye"]);
  assert.deepEqual(models, []);
  events.click({ target });
  events.click({ target });
  await new Promise(setImmediate);
  assert.equal(models.filter(path => path.endsWith("/bullseye-scene.glb")).length, 1);
});

test("Data Saver caps resolution and shadows, then restores game settings", () => {
  let low = false;
  const { Canvas } = load("ArenaCanvas.tsx", {
    "react/jsx-runtime": { jsx: (_, props) => props },
    "@react-three/fiber": { Canvas: "canvas" },
    "./graphicsQuality": { useGraphicsQuality: () => ({ low }) },
  });
  const props = { dpr: [1, 2], shadows: "percentage" };
  assert.equal(Canvas(props).shadows, "percentage");
  low = true;
  assert.equal(Canvas(props).dpr, 1);
  assert.equal(Canvas(props).shadows, false);
  low = false;
  assert.equal(Canvas(props).dpr, props.dpr);
  assert.equal(Canvas(props).shadows, "percentage");
});
