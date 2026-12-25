import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

const require = createRequire(new URL("../client/package.json", import.meta.url));
const ts = require("typescript");
const PressResponder = require("react-native-web/dist/cjs/modules/usePressEvents/PressResponder");
const app = ts.createSourceFile("App.tsx", readFileSync(new URL("../client/App.tsx", import.meta.url), "utf8"), ts.ScriptTarget.Latest, true);

test("feedback buttons support Space and Enter once per press", (t) => {
  const labels = new Set(["Send arena feedback", "{feedbackTypes[kind]}", "{level}", "Close feedback", "Cancel", "Send"]);
  let release;
  t.after(() => { delete globalThis.document; });
  globalThis.document = {
    addEventListener(type, fn) { if (type === "keyup") release = fn; },
    removeEventListener() { release = undefined; },
  };
  function visit(node) {
    if (ts.isJsxElement(node) && node.openingElement.tagName.getText() === "Pressable") {
      const text = node.children.find(ts.isJsxElement);
      const label = text?.children[0]?.getText() ??
        node.openingElement.attributes.properties.find(p => p.name?.getText() === "accessibilityLabel")?.initializer?.text;
      if (labels.delete(label)) {
        const role = node.openingElement.attributes.properties.find(p => p.name?.getText() === "accessibilityRole")?.initializer?.text;
        assert.equal(role, "button", label);
        const target = { tagName: "DIV", getAttribute: name => name === "role" ? role : null };
        for (const key of [" ", "Enter"]) {
          let presses = 0, prevented = false;
          const responder = new PressResponder({ onPress: () => presses++ });
          const event = { key, target, nativeEvent: { type: "keydown", key },
            preventDefault() { prevented = true; }, stopPropagation() {}, persist() {} };
          responder.getEventHandlers().onKeyDown(event);
          if (key === " ") assert.ok(prevented, label);
          release(event);
          assert.equal(presses, 1, label);
          responder.reset();
        }
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(app);
  assert.equal(labels.size, 0, [...labels].join(", "));
});

test("Close feedback stays above the scroll area and dismisses without submitting or clearing the draft", () => {
  const source = app.getText();
  const modal = source.slice(source.indexOf("<Modal visible={feedbackOpen}"));
  const header = modal.slice(0, modal.indexOf("<ScrollView"));
  assert.match(header, /Send feedback/);
  const close = header.match(/<Pressable\s+nativeID="feedback-close"[\s\S]*?<\/Pressable>/)?.[0];
  assert.ok(close, "expected a persistent close button");
  assert.match(close, /accessibilityLabel="Close feedback"/);
  assert.match(close, /onPress=\{\(\) => setFeedbackOpen\(false\)\}/);
  assert.match(close, /<CloseIcon/);
});
