import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import { runInNewContext } from "node:vm";

const ts = createRequire(new URL("../client/package.json", import.meta.url))("typescript");
const jsx = (type, props) => ({ type, props });
const read = (file) => readFileSync(new URL("../client/src/bowling/" + file, import.meta.url), "utf8");

function loadStageNote() {
  const { outputText } = ts.transpileModule(read("StageNote.tsx"), {
    fileName: "StageNote.tsx",
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  });
  const exports = {};
  const modules = { "react/jsx-runtime": { jsx, jsxs: jsx }, "react-native": { Text: "Text" } };
  runInNewContext(outputText, { exports, require: (id) => modules[id] });
  return exports.StageNote;
}

const StageNote = loadStageNote();
const opacity = (node) => Object.assign({}, ...node.props.style.filter(Boolean)).opacity;

test("an empty Strike Zone status pill is not painted but stays a live region", () => {
  const empty = StageNote({ text: "", style: { padding: 6 } });
  assert.equal(opacity(empty), 0);
  assert.equal(empty.props.accessibilityLiveRegion, "polite");
});

test("a Strike Zone status message is shown", () => {
  const shown = StageNote({ text: "9 pins down", style: { padding: 6 } });
  assert.equal(opacity(shown), undefined);
  assert.equal(shown.props.children, "9 pins down");
});

test("the lane uses the status pill component for its message", () => {
  assert.match(read("StrikeZone.tsx"), /<StageNote text=/);
});
