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

test("tile previews warm code only and leave model downloads to GameGate", async () => {
  const events = {}, code = [];
  let timer;
  const game = load("preloadGames.ts", {
    "react-native": { Platform: { OS: "web" } },
    "./gameScreens": { warmGameCode: key => code.push(key) },
    "./graphicsQuality": { isLowQualityMode: () => false },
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
  events.click({ target });
  assert.equal(timer, undefined);
  assert.equal(code.length, 2);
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
  assert.equal(Canvas({ ...props, dpr: 0.66 }).dpr, 0.66);
  assert.equal(Canvas(props).shadows, false);
  low = false;
  assert.equal(Canvas(props).dpr, props.dpr);
  assert.equal(Canvas(props).shadows, "percentage");
});

test("music checks steady playback four times per second and stops when muted", () => {
  let now = 0, delay, tick, volume = 1, sync, cleanup, count = 0;
  const events = {};
  const { LobbyMusic } = load("LobbyMusic.tsx", {
    "./graphicsQuality": { isLowQualityMode: () => false, subscribeGraphicsQuality: () => () => {} },
    react: { useRef: current => ({ current }), useEffect: effect => { cleanup = effect(); } },
    "expo-asset": { Asset: { fromModule: uri => ({ uri }) } },
    "react-native": { Platform: { OS: "web" } },
    "./audioSettings": {
      getMusicVolume: () => volume,
      subscribeAudioSettings: callback => { sync = callback; return () => {}; },
    },
  }, {
    window: { addEventListener: (name, fn) => { events[name] = fn; }, removeEventListener() {} },
    performance: { now: () => now },
    Audio: class {
      constructor() { count++; }
      paused = true;
      async play() { this.paused = false; }
      pause() { this.paused = true; }
      removeAttribute() {}
    },
    setTimeout(fn, ms) { tick = fn; delay = ms; return 1; },
    clearTimeout() { tick = undefined; },
  });
  LobbyMusic();
  assert.equal(count, 0);
  events.click();
  tick();
  assert.equal(delay, 32);
  now = 1000;
  tick();
  assert.equal(delay, 250);
  volume = 0;
  sync();
  assert.equal(tick, undefined);
  volume = 1;
  sync();
  assert.equal(count, 1);
  cleanup();
  assert.equal(tick, undefined);
});

test("scene readiness waits for assets and stable rendered frames, and stops on exit", () => {
  let start, check, cleanup, meshes = 0, ready = 0, lost = false;
  const wrapper = { style: { opacity: "0" } };
  const gl = {
    domElement: { parentElement: { parentElement: wrapper } },
    info: { render: { frame: 0 } },
    getContext: () => ({ isContextLost: () => lost }),
  };
  const scene = { traverse(fn) { for (let i = 0; i < meshes; i++) fn({ isMesh: true }); } };
  const gate = {
    whenAssetsReady(fn) { start = fn; return () => { start = null; }; },
    sceneReady() { ready++; },
  };
  const { WarmShaders } = load("warmShaders.tsx", {
    "./LowDetail": { LowDetail: () => null },
    "react/jsx-runtime": { jsx: () => null },
    react: { useContext: () => gate, useEffect: fn => { cleanup = fn(); } },
    "@react-three/fiber": { useFrame: () => {}, useThree: fn => fn({ gl, scene }) },
    "./gameGateContext": { GameGateContext: {} },
  }, {
    requestAnimationFrame(fn) { check = fn; return 1; },
    cancelAnimationFrame() { check = null; },
  });
  WarmShaders();
  assert.equal(check, undefined);
  start();
  const draw = () => { gl.info.render.frame++; check(); };
  draw();
  meshes = 1;
  draw();
  check();
  meshes = 24;
  draw();
  lost = true;
  draw();
  assert.equal(ready, 0);
  assert.equal(wrapper.style.opacity, "0");
  lost = false;
  draw();
  assert.equal(ready, 1);
  assert.equal(wrapper.style.opacity, "1");
  cleanup();
  WarmShaders();
  start();
  const stale = check;
  cleanup();
  stale();
  assert.equal(check, null);
  assert.equal(ready, 1);
});

test("only the Galaxy boss and bowling alley wait for play, never the ball or pins", () => {
  const { GAME_ASSETS } = load("gameAssets.ts", {});
  const deferred = Object.values(GAME_ASSETS).flatMap(game => game.deferred ?? []);
  assert.deepEqual(deferred.map(asset => asset.default.split("/").pop()).sort(),
    ["galaxy-boss.glb", "strike-zone-alley.glb"]);
  for (const game of Object.values(GAME_ASSETS)) {
    for (const model of game.models) assert(!deferred.some(asset => asset.default === model.default));
  }
  assert.equal(GAME_ASSETS.cricket.sceneOnDemand, true);
});

test("worker failure and missing packs fall back to the original model", async () => {
  let attempts = 0;
  class Worker {
    postMessage({ id }) {
      attempts++;
      this.onmessage({ data: { id, failed: true } });
    }
  }
  const { loadPackedModel } = load("packedModels.ts", {
    three: {},
    "three/examples/jsm/loaders/GLTFLoader.js": {},
  }, {
    Worker, URL, performance, setTimeout, clearTimeout,
    window: {
      location: { href: "http://localhost/" },
      __arenaModels: { worker: "/worker.mjs", models: { "/full.glb": "/full.bin" } },
    },
  });
  assert.equal(await loadPackedModel("/low.glb"), undefined);
  assert.equal(attempts, 0);
  assert.equal(await loadPackedModel("/full.glb"), undefined);
  assert.equal(attempts, 1);
});
