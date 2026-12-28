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

test("a fresh mount recovers a failed game import and reuses successful downloads", async t => {
  const client = createRequire(new URL("../client/package.json", import.meta.url));
  const react = client("react");
  const { renderToReadableStream } = client("react-dom/server");
  const children = props => props.children;
  const modules = {
    react, "react/jsx-runtime": client("react/jsx-runtime"),
    "react-native": { View: children, Text: children, Pressable: children },
    "./gameGateContext": { GameGateContext: react.createContext(null) },
  };
  const screens = load("gameScreens.web.tsx", modules);
  for (const [key, path] of Object.entries({
    basketball: "Court", bullseye: "Bullseye", galaxy: "GalaxyBlitz", turbo: "TurboRush",
    cricket: "cricket/CricketSmash", penalty: "penalty/PenaltyKings", hyperpuck: "hyperpuck/HyperPuck",
    bowling: "bowling/StrikeZone", pool: "club/Club",
    sunken: "story/SunkenSignal",
    ember: "story/EmberCircuit",
    skybound: "story/SkyboundCourier",
    archive: "story/EchoesArchive",
  })) {
    const name = path.split("/").at(-1);
    await t.test(name, async () => {
      let attempts = 0;
      Object.defineProperty(modules, "./" + path, { get() {
        if (++attempts === 1) throw Error("offline");
        return { [name]: () => "Playable" };
      } });
      const mount = async () => {
        const stream = await renderToReadableStream(react.createElement(screens[name]));
        await stream.allReady;
        return new Response(stream).text();
      };
      assert.match(await mount(), /Game download failed/);
      screens.warmGameCode(key);
      assert.match(await mount(), /Playable/);
      assert.match(await mount(), /Playable/);
      assert.equal(attempts, 2);
    });
  }
});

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
    "./gameSessionContext": { useGameSessionVisible: () => true },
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
  const requests = load("packRequests.ts", {}, {
    Worker, URL, performance, setTimeout, clearTimeout,
    window: {
      location: { href: "http://localhost/" },
      __arenaModels: { worker: "/worker.mjs", models: { "/full.glb": "/full.bin" } },
    },
  });
  const { loadPackedModel } = load("packedModels.ts", {
    three: {},
    "three/examples/jsm/loaders/GLTFLoader.js": {},
    "./packRequests.ts": requests,
  });
  assert.equal(await loadPackedModel("/low.glb"), undefined);
  assert.equal(attempts, 0);
  assert.equal(await loadPackedModel("/full.glb"), undefined);
  assert.equal(attempts, 1);
});

test("all eight game selections hand off each essential pack once, never deferred packs", async () => {
  const { GAME_ASSETS } = load("gameAssets.ts", {});
  for (const game of Object.values(GAME_ASSETS)) {
    const paths = Array.from(game.models, id => "/" + id.default.split("/").pop());
    const posted = [];
    class Worker {
      postMessage({ id, url }) {
        posted.push(url);
        this.onmessage({ data: { id, url } });
      }
    }
    const { stagePacks, takePack } = load("packRequests.ts", {}, {
      Worker, URL, performance, setTimeout, clearTimeout,
      window: { location: { href: "https://example.org/" }, __arenaModels: {
        worker: "/worker.mjs", models: Object.fromEntries(paths.map(path => [path, path + ".bin"])),
      } },
    });
    const cancel = stagePacks([...paths, paths[0], 42, "/unknown.glb"]);
    assert.deepEqual(posted, paths.map(path => path + ".bin"));
    for (const path of paths) assert.equal((await takePack(path).result).url, path + ".bin");
    cancel();
    stagePacks(paths)();
    assert.equal(posted.length, paths.length);
  }
});

test("neighbor racks preserve every transform and share the original geometry", () => {
  const T = createRequire(new URL("../client/package.json", import.meta.url))("three");
  const game = load("bowling/game.ts", {});
  const { neighborPins } = load("bowling/neighborPins.ts", {three: T, "./game": game});
  const pin = new T.Group();
  const mesh = new T.Mesh(new T.BoxGeometry(), new T.MeshPhysicalMaterial());
  mesh.position.y = 0.25;
  mesh.rotation.x = 0.4;
  pin.add(mesh);
  const result = neighborPins(pin);
  assert.equal(result.group.children.length, 4);
  result.group.children.forEach((batch, lane) => {
    assert.equal(batch.position.x, [-2,-1,1,2][lane] * 6.25);
    assert.equal(batch.geometry, mesh.geometry);
    assert.equal(batch.count, 10);
    assert(batch.receiveShadow && batch.castShadow);
    game.deck.forEach(({x,z}, i) => {
      const actual = new T.Matrix4();
      batch.getMatrixAt(i, actual);
      const expected = new T.Matrix4().makeTranslation(x, 0, z).multiply(mesh.matrixWorld);
      actual.elements.forEach((n, j) => assert(Math.abs(n - expected.elements[j]) < 1e-6));
    });
  });
  result.dispose();
  mesh.material.transparent = true;
  assert.equal(neighborPins(pin), null);
});

test("abandoned worker requests cannot replace a retry or retain a stale model", async () => {
  const pending = [];
  class Worker {
    postMessage({ id }) {
      pending.push(() => this.onmessage({ data: { id } }));
    }
  }
  const { stagePacks, takePack } = load("packRequests.ts", {}, {
    Worker, URL, performance, setTimeout, clearTimeout,
    window: { location: { href: "https://example.org/" }, __arenaModels: {
      worker: "/worker.mjs", models: { "/pin.glb": "/pin.bin" },
    } },
  });
  const cancel = stagePacks(["/pin.glb"]);
  cancel();
  const retry = stagePacks(["/pin.glb"]);
  cancel();
  const job = takePack("/pin.glb");
  assert.equal(pending.length, 2);
  pending[1]();
  pending[0]();
  assert.equal((await job.result).id, 2);
  retry();
});

test("Hyper Puck only demand-renders a fully ready Medium/Low menu without an online driver", () => {
  let high = false, slot = 0, notices = 0, playable;
  const state = [false, false], moving = [];
  const gate = {
    whenPlayable(fn) { playable = fn; return () => {}; },
    frame(value) { moving.push(value); },
  };
  const jsx = (type, props) => ({ type, ...props });
  const { HyperPuckStage } = load("hyperpuck/Stage.web.tsx", {
    "../ArenaCanvas": { Canvas: "canvas" },
    "@react-three/fiber": {},
    "../graphicsQuality": { useCanvasQuality: () => ({}), useGraphicsQuality: () => ({ high }) },
    react: {
      useContext: () => gate,
      useEffect: fn => { fn(); },
      useState: () => {
        const index = slot++;
        return [state[index], next => { state[index] = next; }];
      },
    },
    "react/jsx-runtime": { jsx, jsxs: jsx },
    "react-native": { StyleSheet: { create: styles => styles } },
    three: { ACESFilmicToneMapping: 1 },
    "three/examples/jsm/postprocessing/EffectComposer.js": {},
    "three/examples/jsm/postprocessing/OutputPass.js": {},
    "three/examples/jsm/postprocessing/RenderPass.js": {},
    "three/examples/jsm/postprocessing/ShaderPass.js": {},
    "three/examples/jsm/postprocessing/UnrealBloomPass.js": {},
    "../warmShaders": { WarmShaders: "warm" },
    "../gameGateContext": { GameGateContext: {} },
    "./World": { HyperPuckWorld: "world" },
  });
  function render(phase = "ready", drive) {
    slot = 0;
    return HyperPuckStage({ game: { phase }, drive, onReady: () => { notices++; } });
  }
  let stage = render();
  assert.equal(stage.frameloop, "always", "initial warmup");
  stage.children[0].onReady();
  assert.equal(notices, 1, "preserves World readiness notification");
  assert.equal(render().frameloop, "always", "World ready alone is insufficient");
  playable();
  state[1] = false;
  assert.equal(render().frameloop, "always", "GameGate ready alone is insufficient");
  state[1] = true;
  stage = render();
  assert.equal(stage.frameloop, "demand");
  assert.equal(stage.children[2].moving, false);
  assert.equal(moving.at(-1), false, "clears the render sampling continuity");
  for (const phase of ["faceoff", "play", "goal", "over"]) {
    stage = render(phase);
    assert.equal(stage.frameloop, "always", phase);
    assert.equal(stage.children[2].moving, true, phase);
  }
  assert.equal(render("ready", () => []).frameloop, "always", "authoritative snapshots must continue");
  high = true;
  assert.equal(render().frameloop, "always", "High attract animation preserved");
});

test("WarmShaders reports intentionally suspended demand-menu frames as non-moving", () => {
  let paint;
  const samples = [];
  const gate = { frame(value) { samples.push(value); } };
  const { WarmShaders } = load("warmShaders.tsx", {
    "./LowDetail": { LowDetail: "low" },
    "react/jsx-runtime": { jsx: () => null },
    react: { useContext: () => gate, useEffect: () => {} },
    "@react-three/fiber": { useFrame: fn => { paint = fn; }, useThree: fn => fn({ gl: {}, scene: {} }) },
    "./gameGateContext": { GameGateContext: {} },
  });
  WarmShaders({ moving: false });
  paint();
  WarmShaders();
  paint();
  assert.deepEqual(samples, [false, true]);
});

test("Turbo Rush only demand-renders its fully drawn Medium/Low solo ready card", () => {
  let high = false, online = null, sessionVisible = true, slot = 0, playable;
  const state = [false, false], moving = [];
  const gate = {
    whenPlayable(fn) { playable = fn; return () => {}; },
    frame(value) { moving.push(value); },
  };
  const jsx = (type, props) => ({ type, ...props });
  const { TurboStage } = load("TurboStage.web.tsx", {
    "./ArenaCanvas": { Canvas: "canvas" },
    "./gameSessionContext": { useGameSessionVisible: () => sessionVisible },
    "./graphicsQuality": { useCanvasQuality: () => ({}), useGraphicsQuality: () => ({ high }) },
    "./club/arenaDuel": { useDuel: name => { assert.equal(name, "turbo_rush"); return online; } },
    react: {
      useContext: () => gate,
      useEffect: fn => { fn(); },
      useState: () => {
        const index = slot++;
        return [state[index], next => { state[index] = next; }];
      },
    },
    "react/jsx-runtime": { jsx, jsxs: jsx },
    "react-native": { StyleSheet: { create: styles => styles } },
    three: { ACESFilmicToneMapping: 1 },
    "./turboEffects": { TurboEffects: "effects" },
    "./warmShaders": { WarmShaders: "warm" },
    "./gameGateContext": { GameGateContext: {} },
    "./TurboWorld": { TurboWorld: "world" },
  });
  function render(phase = "ready", rival, paused = false) {
    slot = 0;
    return TurboStage({ game: { phase }, input: {}, rival, paused, onEvents: () => {} });
  }
  let stage = render();
  assert.equal(stage.frameloop, "always", "initial warmup");
  stage.children[0].onReady();
  assert.equal(render().frameloop, "always", "loaded World alone is insufficient");
  playable();
  state[1] = false;
  assert.equal(render().frameloop, "always", "GameGate ready alone is insufficient");
  state[1] = true;
  stage = render();
  assert.equal(stage.frameloop, "demand");
  assert.equal(stage.children[1].moving, false);
  assert.equal(moving.at(-1), false, "idle breaks frame-measurement continuity");
  for (const phase of ["countdown", "playing", "wrecking", "over"]) {
    stage = render(phase);
    assert.equal(stage.frameloop, "always", phase);
    assert.equal(stage.children[1].moving, true, phase);
  }
  assert.equal(render("playing", undefined, true).frameloop, "always", "paused race still renders");
  assert.equal(render("ready", {}).frameloop, "always", "rival rendering is authoritative");
  online = { live: false }; // A duel without a race/rival yet must never demand-render.
  assert.equal(render().frameloop, "always", "matched online stage must continue");
  online = null;
  high = true;
  assert.equal(render().frameloop, "always", "High attract preserved");
  high = false;
  sessionVisible = false;
  stage = render();
  assert.equal(stage.children[0].webSessionActive, false, "parked status forwarded to World");
});

test("Fast Hoops only demand-renders its fully drawn Medium/Low solo ready court", () => {
  let high = false, online = null, slot = 0, playable;
  const state = [false, false], moving = [];
  const gate = {
    whenPlayable(fn) { playable = fn; return () => {}; },
    frame(value) { moving.push(value); },
  };
  const jsx = (type, props) => ({ type, ...props });
  const { Court } = load("Court.web.tsx", {
    "./ArenaCanvas": { Canvas: "canvas" },
    "./graphicsQuality": { useCanvasQuality: () => ({}), useGraphicsQuality: () => ({ high }) },
    "./club/arenaDuel": { useDuel: game => { assert.equal(game, "basketball"); return online; } },
    react: {
      memo: value => value,
      useCallback: fn => fn,
      useContext: () => gate,
      useEffect: fn => { fn(); },
      useState: () => {
        const index = slot++;
        return [state[index], next => { state[index] = next; }];
      },
    },
    "react/jsx-runtime": { jsx, jsxs: jsx },
    "react-native": { StyleSheet: { create: styles => styles }, View: "view" },
    three: { ACESFilmicToneMapping: 1 },
    "./StagePoster": { StagePoster: "poster" },
    "./CourtHud": { CourtHud: "hud" },
    "./GameFrame": { MaximizeButton: "maximize", gameStageFrame: {} },
    "./CourtWorld": { CourtWorld: "world" },
    "./warmShaders": { WarmShaders: "warm" },
    "./gameGateContext": { GameGateContext: {} },
  });
  // App mutates the same practice object and re-renders Court at phase boundaries.
  const practice = { phase: "ready" };
  function render(phase = "ready") {
    slot = 0;
    practice.phase = phase;
    return Court({ practice }).children.find(node => node.type === "canvas");
  }
  let court = render();
  assert.equal(court.frameloop, "always", "initial model/shader warmup");
  court.children[0].onReady();
  assert.equal(render().frameloop, "always", "model ready alone is insufficient");
  playable();
  state[1] = false;
  assert.equal(render().frameloop, "always", "GameGate ready alone is insufficient");
  state[1] = true;
  court = render();
  assert.equal(court.frameloop, "demand");
  assert.equal(court.children[1].moving, false);
  assert.equal(moving.at(-1), false, "idle breaks frame-measurement continuity");
  for (const phase of ["power", "accuracy", "flying", "result", "done"]) {
    court = render(phase);
    assert.equal(court.frameloop, "always", phase);
    assert.equal(court.children[1].moving, true, phase);
  }
  online = { live: false }; // Authoritative match must keep rendering before live too.
  assert.equal(render().frameloop, "always", "matched online court must continue");
  online = { live: true };
  assert.equal(render().frameloop, "always", "live online court must continue");
  online = null;
  high = true;
  assert.equal(render().frameloop, "always", "High attract preserved");
  high = false;
  assert.equal(render().frameloop, "demand", "return to settled Low/Medium");
});
