import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import { runInNewContext } from "node:vm";
import * as camera from "../client/src/bowling/camera.ts";
import * as game from "../client/src/bowling/game.ts";

const client = createRequire(new URL("../client/package.json", import.meta.url));
const ts = client("typescript");
const T = client("three");

// Keep the real pin groups mounted as the lane switches between live play and replay.
function lane() {
  const pins = game.deck.map(() => new T.Group().add(new T.Group()));
  const scene = { camera: new T.PerspectiveCamera(), size: { width: 1024, height: 500 } };
  const refs = [];
  let index, frame;
  const jsx = (type, props, key) => {
    if (type !== "group" || !props.ref) return;
    if (typeof props.ref === "function") props.ref(pins[key]);
    else props.ref.current ??= new T.Group();
  };
  const modules = {
    react: {
      memo: fn => fn, useEffect() {}, useMemo: fn => fn(),
      useRef: current => refs[index++] ??= { current },
    },
    "react/jsx-runtime": { jsx, jsxs: jsx },
    "react-native": { Platform: { OS: "web" } },
    "@react-three/fiber": { useFrame: fn => { frame = fn; } },
    "../ArenaLights": { useModel: () => null },
    "../graphicsQuality": { useGraphicsQuality: () => ({}) },
    "./Atmosphere": { softDisc: () => null },
    "./game": game, "./camera": camera, three: T,
  };
  const source = readFileSync(new URL("../client/src/bowling/Lane.tsx", import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source, {
    fileName: "Lane.tsx",
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  });
  const exports = {};
  runInNewContext(outputText, { exports, require: id => modules[id] ?? {} });
  return (rack, roll = null) => {
    index = 0;
    exports.Lane({ shot: straight, rack, roll, replay: !!roll, angle: "Classic" });
    frame(scene, 1 / 60);
    return pins.flatMap((pin, id) => pin.visible ? [id] : []);
  };
}

const straight = { start: 0, aim: 0, hook: 0, speed: 30 };

test("replay uses the recorded rack and restores the live pins afterwards", () => {
  const visible = lane();
  const full = game.freshRack();
  const first = game.simulate({ ...straight, aim: -1.1 }, full);
  const spare = game.simulate(straight, first.left);
  assert.deepEqual(first.left, [0]);
  assert.deepEqual(spare.left, []);

  assert.deepEqual(visible(first.left), [0]);
  assert.deepEqual(visible(first.left, first), full);
  assert.deepEqual(visible(first.left), [0]);

  assert.deepEqual(visible(full), full);
  assert.deepEqual(visible(full, spare), [0]);
  assert.deepEqual(visible(full), full);
});
