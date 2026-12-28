// Feedback #210: React Native Web gives every Pressable tabIndex 0 unless tabIndex is passed,
// so focusable={false} alone leaves a pointer-only backdrop in the Tab order.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = path => readFileSync(new URL("../client/src/" + path, import.meta.url), "utf8");

for (const file of ["PanelHeader.tsx", "GameTabs.tsx"]) {
  test(file + " keeps its dismiss backdrop out of the Tab order", () => {
    const backdrops = read(file).match(/<Pressable[^<]*StyleSheet\.absoluteFill[^<]*\/>/g) ?? [];
    assert.equal(backdrops.length, 1, "Expected one full-screen dismiss layer");
    assert.match(backdrops[0], /\btabIndex=/, "Set tabIndex explicitly; focusable={false} is ignored");
  });
}
