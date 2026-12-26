import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import { runInNewContext } from "node:vm";

const ts = createRequire(new URL("../client/package.json", import.meta.url))("typescript");
const jsx = (type, props) => ({ type, props });

function loadDuelBar() {
  const { outputText } = ts.transpileModule(
    readFileSync(new URL("../client/src/club/DuelBar.tsx", import.meta.url), "utf8"),
    {
      fileName: "DuelBar.tsx",
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
        jsx: ts.JsxEmit.ReactJSX,
      },
    },
  );
  const modules = {
    "react/jsx-runtime": { jsx, jsxs: jsx, Fragment: "Fragment" },
    "react-native": {
      Modal: "Modal",
      Pressable: "Pressable",
      ScrollView: "ScrollView",
      StyleSheet: { create: (x) => x },
      Text: "Text",
      View: "View",
    },
    "./arenaDuel": { RULES: { penalty: "Take turns in goal" } },
  };
  const exports = {};
  runInNewContext(outputText, { exports, require: (id) => modules[id] });
  return exports.DuelBar;
}

function texts(node, out = []) {
  if (Array.isArray(node)) node.forEach((child) => texts(child, out));
  else if (typeof node === "string") out.push(node);
  else if (node?.props) texts(node.props.children, out);
  return out;
}

const DuelBar = loadDuelBar();
const bar = (q) => {
  const tree = DuelBar({
    q: { game: "penalty", error: "", phase: "live", score: 5, rival: 4, seconds: 75, ...q },
    confirming: false,
    onConfirm() {},
    exit() {},
  });
  return texts(tree.props.children[0]);
};

test("a finished match reads Final, not Waiting for rival", () => {
  for (const flags of [
    { finished: true, rivalFinished: true },
    { finished: true },
    { rivalFinished: true },
    { left: true },
    { gone: true },
    {},
  ]) {
    const shown = bar({ phase: "end", ...flags });
    assert.ok(shown.includes("Final"), JSON.stringify(flags));
    assert.ok(!shown.includes("Waiting for rival"));
    assert.ok(!shown.includes("1:15"));
  }
});

test("a match in progress keeps its clock and waiting messages", () => {
  assert.ok(bar({}).includes("1:15"));
  assert.ok(bar({ finished: true }).includes("Waiting for rival"));
  assert.ok(bar({ rivalFinished: true }).includes("Rival finished"));
  assert.ok(bar({ phase: "countdown", seconds: 3 }).includes("Starting in 3"));
});
