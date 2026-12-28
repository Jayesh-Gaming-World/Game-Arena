import * as turboTracks from "../client/src/turboTracks.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

const ts = createRequire(new URL("../client/package.json", import.meta.url))("typescript");
const noop = () => {};
const jsx = (type, props) => ({ type, props });
function load(file, dependencies = {}, globals = {}) {
  const source = readFileSync(new URL("../client/src/" + file, import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source, {
    fileName: file,
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  });
  const starter = { id: "coaster", name: "Coaster", cost: 0, multiplier: 1, paint: null, swatch: "#d8231c" };
  const garage = { useGarage: () => ({ car: starter, busy: null, load() {} }) };
  const boosts = { useBoosts: () => ({ used: {}, pending: null, message: "", balance: null, newRun() {}, buy() {} }), BoostWalletContext: { Provider: "boost-wallet" } };
  const modules = {
    "./garage/useGarage": garage, "./boosts/useBoosts": boosts, "../boosts/useBoosts": boosts, "./src/boosts/useBoosts": boosts,
    "react/jsx-runtime": { jsx, jsxs: jsx },
    "react-native": { Platform: { OS: "web", select: obj => obj.web }, StyleSheet: { create: x => x }, useWindowDimensions: () => ({ width: 390, height: 844 }) },
    react: { useRef: current => ({ current }), useEffect: noop, useLayoutEffect: noop, useState: v => [typeof v === "function" ? v() : v, noop] },
    "./gameSessionContext": { useGameSession: noop, useGameSessionVisible: () => true }, "../gameSessionContext": { useGameSession: noop, useGameSessionVisible: () => true },
    ...dependencies,
  };
  const exports = {};
  runInNewContext(outputText, { exports, require: id => modules[id] ?? {}, ...globals });
  return exports;
}

test("first LAN HTTP visit creates a v4 guest ID without randomUUID, then reuses it", async () => {
  const store = new Map();
  const guest = load("guest.ts", {
    "@react-native-async-storage/async-storage": { __esModule: true, default: {
      getItem: key => store.get(key), setItem: (key, value) => store.set(key, value),
    } },
    "expo-crypto": { getRandomValues: array => crypto.getRandomValues(array) },
  }, { document: {}, crypto: {} });
  const id = await guest.loadOrCreateGuestId();
  assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.equal(await guest.loadOrCreateGuestId(), id);
  assert.notEqual(guest.newGuestUuid(), id);
});

test("portrait and rotated lobby rows fit the viewport or scroll within the lobby", () => {
  const { winterArenaLayout } = load("WinterArena.tsx");
  for (const [w,h] of [[320,568],[360,640],[390,844],[430,932]]) {
    for (const [width,height,columns] of [[w,h,2],[h,w,4]]) {
      const layout = winterArenaLayout(width,height);
      assert.equal(layout.columns,columns);
      assert.ok(layout.cardWidth * columns + layout.gridGap * (columns - 1) + layout.sidePad * 2 <= width);
      assert.ok(layout.minimumContentHeight >= layout.cardHeight * 12 / columns + layout.bottomPad);
      assert.equal(layout.footerHeight, width < 640 ? 88 : 48);
      if (columns === 2) assert.ok(layout.labelFont >= 13 && layout.cardHeight >= 84);
    }
  }
  assert.equal(winterArenaLayout(1280,800).columns,4);
});

test("each swaying ornament uses only its own strip of the lobby", () => {
  for (const width of [640, 1280, 1920, 3840]) {
    const height = Math.max(800, width * 9 / 16);
    const { winterArenaLayout, WinterArenaTrim } = load("WinterArena.tsx", {
      "react-native": { Platform: { OS: "web" }, StyleSheet: { create: x => x }, useWindowDimensions: () => ({ width, height }) },
      "./graphicsQuality": { useGraphicsQuality: () => ({ low: false, medium: false }) },
    });
    const { ornaments } = winterArenaLayout(width, height);
    const drops = WinterArenaTrim().props.children[0];
    assert(ornaments.length > 0);
    assert.equal(drops.length, ornaments.length);
    drops.forEach(({ props }, i) => {
      const style = Object.assign({}, ...[props.style].flat());
      const { left, size, top } = ornaments[i];
      assert.equal(style.left, left);
      assert.equal(style.width, size);
      // At either end of the 1.8 degree swing, even the lower corner stays on screen.
      const sway = Math.sin(1.8 * Math.PI / 180) * (top + size * 1.25);
      assert(left - sway >= 0 && left + size + sway <= width);
    });
  }
});

test("Bullseye scores the tapped position before another animation frame", () => {
  let frame;
  let result;
  let hookIndex = 0;
  const hooks = [];
  const { Bullseye } = load("Bullseye.tsx", {
    react: {
      useEffect: noop,
      useLayoutEffect: noop,
      useRef: current => hooks[hookIndex++] ??= { current },
      useState: initial => {
        const index = hookIndex++;
        const state = hooks[index] ??= { current: typeof initial === "function" ? initial() : initial };
        return [state.current, value => { state.current = value; }];
      },
    },
    "./club/arenaDuel": { useDuel: () => null },
    "./bullseyeSound": { playDartThrow: noop },
    "./bullseyeHitSound": { unlockDartHitSound: noop, dartSticksInBoard: () => false },
    "./useSpacebarStartReplay": { useSpacebarStartReplay: noop },
  }, { performance: { now: () => 0 }, requestAnimationFrame: fn => { frame = fn; } });
  const render = () => {
    hookIndex = 0;
    return Bullseye({ onDart: dart => { result = dart; } }).props.children;
  };
  const ready = render();
  ready[0].props.onAim(12, 12);
  ready[0].props.onThrow();
  assert.equal(frame, undefined);
  ready.find(node => node?.props.nativeID === "bullseye-start").props.onPress();
  const stage = render()[0].props;
  stage.onAim(12,12);
  stage.onThrow();
  frame(10000);
  assert.equal(result.score,0);
  assert.ok(result.x < 30 && result.y < 30);
});

test("Penalty Kings compacts the score panels and keeps ten kick markers on a narrow stage", () => {
  const render = width => {
    const { PenaltyKings } = load("penalty/PenaltyKings.tsx", {
      "../club/arenaDuel": { useDuel: () => null },
      "./sound": { effects: noop },
      react: { useRef: current => ({ current }), useEffect: noop, useState: initial => {
        const value = typeof initial === "function" ? initial() : initial;
        return [value?.width === 1 && value.height === 1 ? { width, height: 380 } : value, noop];
      } },
      "./game": {
        KICKS: 10, newGame: () => ({ phase: "aim", score: 3600, streak: 9, results: Array(9).fill("goal"), draw: { mode: "off", stroke: [] } }),
        newInput: () => ({}), canRetryKick: () => false,
      },
      "../useSpacebarStartReplay": { useSpacebarStartReplay: noop },
    });
    function find(node, text) {
      if (!node?.props) return;
      const kids = [node.props.children].flat();
      if (kids.some(child => [child?.props?.children].flat().join("") === text)) return node;
      for (const child of kids) {
        const match = find(child, text);
        if (match) return match;
      }
    }
    const tree = PenaltyKings({ blocked: false, name: "Guest" });
    const score = find(tree, "SCORE");
    const streak = find(tree, "STREAK");
    assert.equal(find(tree, "KICK 10 OF 10").props.children[1].props.children.length, 10);
    assert.equal(score.props.children[1].props.children, 3600);
    assert.equal(streak.props.children[1].props.children, "×9");
    return Object.assign({}, ...[score.props.style].flat()).paddingHorizontal;
  };
  assert(render(304) < render(374));
});

test("Penalty Kings ignores unrelated fingers and discards cancelled strokes", () => {
  const win = new EventTarget();
  const pitch = new EventTarget();
  pitch.tagName = "CANVAS";
  pitch.getBoundingClientRect = () => ({ left: 10, top: 20 });
  const input = {};
  const effects = [];
  const { PenaltyKings } = load("penalty/PenaltyKings.tsx", {
    "../club/arenaDuel": {useDuel:()=>null},
    react: { useRef: current => ({current}), useEffect: fn => effects.push(fn), useState: v => [typeof v === "function" ? v() : v,noop] },
    "./game": { newGame: () => ({ phase:"aim", results:[], draw:{ mode:"drawing", stroke:[] } }), newInput: () => input, canRetryKick: () => false, retryKick: () => false },
    "./sound": { effects: noop },
    "../useSpacebarStartReplay": { useSpacebarStartReplay: noop },
  }, { window:win, document:{getElementById: () => pitch} });
  PenaltyKings({ blocked:false, name:"Guest" });
  const cleanup = effects.find(fn => fn.toString().includes("pointerdown"))();
  const send = (type, pointerId, clientX) => (type === "pointerdown" ? pitch : win).dispatchEvent(
    Object.assign(new Event(type), { pointerId, clientX, clientY:40, pointerType:"touch" }));
  send("pointerdown",1,15);
  send("pointerdown",2,200);
  send("pointermove",2,210);
  send("pointerup",2,230);
  assert.equal(input.stroke.length,1);
  send("pointercancel",1,20);
  assert.equal(input.drawnStroke,null);
  assert.equal(input.stroke,null);
  send("pointerdown",3,40);
  send("pointermove",3,50);
  send("pointerup",3,60);
  assert.deepEqual(Array.from(input.drawnStroke,p=>p.x),[30,40,50]);
  cleanup();
});

test("landscape Turbo Rush can steer and boost with independent fingers", () => {
  const { TurboRush } = load("TurboRush.tsx", {
    "./club/arenaDuel": { useDuel: () => null },
    "./turboTracks": turboTracks,
    "./turbo": { newGame: () => ({phase:"playing"}), MAX_HULL:3, streakMultiplier: () => 1 },
    "./hardcore": load("hardcore.ts"),
    "./useSpacebarStartReplay": { useSpacebarStartReplay: noop },
    "./TurboStage": { TurboStage: "stage" },
    "react-native": { Platform:{OS:"web"}, StyleSheet:{create:x=>x}, useWindowDimensions:()=>({width:844,height:390}) },
  }, { window:{ matchMedia: () => ({matches:true}) } });
  const tree = TurboRush({blocked:false});
  const nodes = [];
  function visit(node) {
    if (Array.isArray(node)) return node.forEach(visit);
    if (!node?.props) return;
    nodes.push(node);
    visit(node.props.children);
  }
  visit(tree);
  const input = nodes.find(n => n.type === "stage").props.input;
  const left = nodes.find(n => n.props.accessibilityLabel === "Steer left").props;
  const boost = nodes.find(n => n.props.accessibilityLabel === "Boost").props;
  const finger = pointerId => ({nativeEvent:{pointerId,button:0},currentTarget:{setPointerCapture:noop}});
  left.onPointerDown(finger(1));
  boost.onPointerDown(finger(2));
  assert.equal(input.steer,-1);
  assert.equal(input.boost,true);
  left.onPointerCancel(finger(1));
  assert.equal(input.steer,0);
  assert.equal(input.boost,true);
  boost.onLostPointerCapture(finger(2));
  assert.equal(input.boost,false);
});

test("Fast Hoops touch buttons nudge, hold, and release during both meters", () => {
  const game = load("freeThrow.ts");
  const { HoopsControls } = load("HoopsControls.tsx", { "./freeThrow": game });
  const practice = game.createPractice();
  game.startPractice(practice);
  const input = { current: { left:false, right:false, up:false, down:false } };
  for (const phase of ["power","accuracy"]) {
    assert.equal(practice.phase,phase);
    const [left,,right] = HoopsControls({practice,input}).props.children;
    const start = practice.direction;
    left.props.onPressIn();
    assert.ok(practice.direction > start);
    const nudged = practice.direction;
    game.updatePractice(practice,0.05,input.current);
    assert.ok(practice.direction > nudged);
    left.props.onPressOut();
    const stopped = practice.direction;
    game.updatePractice(practice,0.05,input.current);
    assert.equal(practice.direction,stopped);
    right.props.onPressIn();
    right.props.onPressOut();
    assert.ok(practice.direction < stopped);
    game.releaseShot(practice);
  }
  assert.equal(practice.phase,"flying");
});

test("Fast Hoops uses mirrored vertical meters and preserves the accuracy window", () => {
  const game = load("freeThrow.ts");
  let tick;
  const markers = {};
  const { CourtHud } = load("CourtHud.tsx", {
    "./freeThrow": game,
    "react-native-svg": { G: "group", Rect: "rect" },
    react: { useEffect: effect => effect() },
  }, {
    requestAnimationFrame: callback => { tick = callback; },
    document: { querySelector: key => ({ setAttribute: (_, value) => { markers[key] = value; } }) },
  });
  const practice = game.createPractice();
  assert.equal(CourtHud({ practice }), null);
  assert.equal(tick, undefined);
  practice.phase = "accuracy";
  practice.lockedPower = game.IDEAL_POWER;
  const hud = CourtHud({ practice });
  const meters = hud.props.children.filter(child => child?.props?.name);
  const [right, left] = meters.map(child => child.type(child.props));
  assert.equal(right.props.transform, undefined);
  assert.equal(left.props.transform, "translate(-820 0)");
  const band = left.props.children.find(child => child.props?.fill === "url(#accuracy-sweet)");
  for (const [value, y] of [[1,196], [game.ACCURACY_WINDOW,band.props.y], [0,299],
    [-game.ACCURACY_WINDOW,band.props.y + band.props.height], [-1,402]]) {
    practice.lockedAccuracy = value;
    tick();
    const marker = markers['#hoops-accuracy-marker'];
    assert.match(marker, /^translate\(0 [\d.]+\)$/);
    assert.ok(Math.abs(parseFloat(marker.split(" ")[1]) - y) < 1e-6);
  }
});

test("guest name editor validates, saves a normalized nickname, or cancels without saving", async () => {
  let draft, closed = 0;
  const saved = [];
  const { SettingsPanel } = load("SettingsPanel.tsx", {
    "./audioSettings": { useAudioSettings: () => ({ musicVolume: 1 }) },
    react: {
      lazy: noop, useRef: current => ({ current }), useEffect: noop,
      useState: value => [value === "Venkat" ? draft : value, noop],
    },
  });
  function find(node, match) {
    if (!node?.props) return;
    if (match(node.props)) return node.props;
    for (const child of [node.props.children].flat()) {
      const result = find(child, match);
      if (result) return result;
    }
  }
  function render(value) {
    draft = value;
    return SettingsPanel({
      visible: true, nameOnly: true, currentName: "Venkat", signedIn: false,
      onSaveName: async name => { saved.push(name); return { ok: true }; },
      onClose: () => closed++,
    });
  }
  const save = value => find(render(value), p => p.nativeID === "settings-name-save");
  assert.equal(save("Venkat").disabled, true);
  save("invalid!").onPress();
  assert.equal(closed, 0);
  find(render("Discard"), p => p.children?.props?.children === "Cancel").onPress();
  assert.equal(closed, 1);
  assert.deepEqual(saved, []);
  save("  Arena   Fan  ").onPress();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(saved, ["Arena Fan"]);
  assert.equal(closed, 2);
});

const frame = load("GameFrame.tsx", { react: { createContext: noop } });
for (const [file, ...surfaces] of [
  ["Court", "court"], ["Court.web", "court"],
  ["BullseyeStage", "stage"], ["BullseyeStage.web", "stage"],
  ["GalaxyBlitz", "stage"], ["TurboRush", "stage"],
  ["penalty/PenaltyKings", "stage"], ["hyperpuck/HyperPuck", "stage"],
  ["bowling/StrikeZone", "stage"], ["cricket/CricketSmash", "setupPanel", "field"],
  ["club/Club", "frame"],
]) {
  test(file + " uses the arena gold frame on its play surface", () => {
    const styles = {};
    load(file + ".tsx", {
      "./GameFrame": frame, "../GameFrame": frame,
      "../hyperpuck/sound": { hyperPuckSounds: noop },
      react: { memo: component => component },
      "react-native": {
        Platform: { OS: "web", select: obj => obj.web },
        StyleSheet: { create: sheet => Object.assign(styles, sheet) },
      },
    });
    for (const key of surfaces) {
      const { borderWidth, borderColor, borderRadius, overflow } = styles[key];
      assert.deepEqual([borderWidth, borderColor, borderRadius, overflow], [3, "#d9a441", 16, "hidden"], key);
    }
  });
}

test("Turbo Rush results share a track and replay row only on short screens", () => {
  for (const [width, height, horizontal] of [[667, 375, true], [844, 390, true], [320, 568, false], [390, 844, false], [1280, 800, false]]) {
    const { TurboRush } = load("TurboRush.tsx", {
      "./club/arenaDuel": { useDuel: () => null },
      "./turboTracks": turboTracks,
      "./turbo": { newGame: () => ({ phase: "over", hardcore: true }), streakMultiplier: () => 1 },
      "./hardcore": load("hardcore.ts"),
      "./useSpacebarStartReplay": { useSpacebarStartReplay: noop },
      "react-native": { Platform: { OS: "web" }, StyleSheet: { create: x => x }, useWindowDimensions: () => ({ width, height }) },
    });
    function find(node, id) {
      if (Array.isArray(node)) return node.map(child => find(child, id)).find(Boolean);
      if (!node?.props) return;
      return node.props.nativeID === id ? node : find(node.props.children, id);
    }
    const result = find(TurboRush({ blocked: false }), "turbo-gameover");
    const [title, summary] = result.props.children[0].props.children;
    assert.equal(title.props.children, "WRECKED");
    assert.equal(summary.props.style.some(style => style?.flexDirection === "row"), horizontal || width === 320);
    const actions = result.props.children.find(child => find(child, "turbo-track-select"));
    const [track, replay] = actions.props.children;
    assert.equal(track.props.nativeID, "turbo-track-select");
    assert.equal(replay.props.children[1].props.children, "PLAY AGAIN");
    assert.equal(actions.props.style.some(style => style?.flexDirection === "row"), horizontal);
  }
});
