import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { runInNewContext } from "node:vm";

const require = createRequire(new URL("../client/package.json", import.meta.url));
const ts = require("typescript");
const read = file => readFileSync(new URL("../client/" + file + ".tsx", import.meta.url), "utf8");

test("the 44px close target and the separate backdrop each invoke the supplied action once", () => {
  const { outputText } = ts.transpileModule(read("src/PanelHeader"), {
    fileName: "PanelHeader.tsx",
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  });
  const jsx = (type, props) => ({ type, props });
  const modules = {
    "react/jsx-runtime": { jsx, jsxs: jsx },
    "react-native": { Pressable: "press", View: "view", StyleSheet: { create: x => x, absoluteFill: "fill" } },
  };
  const exports = {};
  runInNewContext(outputText, { exports, require: id => modules[id] ?? {} });
  let count = 0;
  const onClose = () => count++;
  const header = exports.PanelHeader({ label: "Close challenges", children: "Challenges", onClose });
  const button = header.props.children[1];
  const close = button.type(button.props).props;
  assert.equal(close.accessibilityLabel, "Close challenges");
  assert.equal(close.accessibilityRole, "button");
  const [style] = close.style({ pressed: false });
  assert.ok(style.width >= 44 && style.height >= 44);
  assert.equal(header.props.onPress, undefined);
  close.onPress();
  assert.equal(count, 1);
  const backdrop = exports.PanelBackdrop({ onClose }).props;
  assert.equal(backdrop.children, undefined);
  assert.equal(backdrop.style, "fill");
  // null omits tabindex on web. focusable={false} left the backdrop focusable (#210).
  assert.equal(backdrop.tabIndex, null);
  backdrop.onPress();
  assert.equal(count, 2);
});

test("Escape and outside taps use the same action, behind the card and outside scrolling content", () => {
  const files = ["App", "src/SettingsPanel", "src/cricket/CricketSmash", "src/cricket/CricketPanels",
    "src/hyperpuck/HyperPuck", "src/hyperpuck/Panels", "src/penalty/PenaltyKings", "src/penalty/PenaltyPanels", "src/dev/DeveloperTools"];
  const labels = [];
  for (const file of files) {
    const source = ts.createSourceFile(file + ".tsx", read(file), ts.ScriptTarget.Latest, true);
    const name = n => (n.openingElement ?? n).tagName?.getText();
    const attr = (el, key) => (el.openingElement ?? el).attributes.properties
      .find(p => p.name?.getText() === key)?.initializer?.getText();
    function visit(node, modal, scroll = false) {
      if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node)) {
        if (name(node) === "Modal") {
          modal = node;
          scroll = false;
        }
        if (name(node) === "ScrollView") scroll = true;
        if (name(node) === "PanelHeader") {
          assert.equal(scroll, false, file);
          labels.push(attr(node, "label"));
        }
        if (name(node) === "PanelBackdrop") {
          assert.equal(scroll, false, file);
          assert.ok(ts.isJsxSelfClosingElement(node));
          const action = attr(node, "onClose");
          const escape = attr(modal, "onRequestClose");
          assert.ok(action && escape);
          if (action.includes("setLoginOpen")) {
            assert.match(escape, /if \(guestVisit\)/);
            assert.match(node.parent.getText(), /guestVisit &&/);
          } else assert.equal(action, escape, file);
          const wrapper = modal.children.find(ts.isJsxElement);
          const first = wrapper.children.find(child => !ts.isJsxText(child));
          assert.ok(first.getStart() <= node.getStart() && first.end >= node.end, file);
          assert.ok(wrapper.children.some(child => (ts.isJsxElement(child) || ts.isJsxSelfClosingElement(child)) && child.getStart() > node.end),
            "the card should be a sibling above the backdrop in " + file);
        }
      }
      ts.forEachChild(node, child => visit(child, modal, scroll));
    }
    visit(source);
  }
  for (const [label, count] of [["Close leaderboard", 4], ["Close challenges", 4], ["Close how to play", 3]]) {
    assert.equal(labels.filter(x => x === JSON.stringify(label)).length, count, label);
  }
});
