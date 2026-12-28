// Feedback #211: React Native Web gives every Pressable tabIndex 0 unless tabIndex is passed,
// so focusable={false} alone leaves a pointer-only backdrop in the Tab order.
// tools/shop.browser.mjs checks the real focus behavior; this keeps the prop from being lost.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = path => readFileSync(new URL("../client/" + path, import.meta.url), "utf8");

for (const [file, id] of [["src/shop/ShopDialog.tsx", "arena-shop-backdrop"], ["App.tsx", "arena-ac-backdrop"]]) {
  test(id + " stays out of the Tab order", () => {
    const source = read(file);
    const start = source.indexOf('nativeID="' + id + '"');
    assert.ok(start > 0, "Backdrop exists");
    const props = source.slice(start, source.indexOf("<", start));
    assert.match(props, /tabIndex=\{null as unknown as undefined\}/);
    assert.doesNotMatch(props, /focusable=/);
  });
}
