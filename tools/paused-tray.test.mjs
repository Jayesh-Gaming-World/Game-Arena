import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { runInNewContext } from "node:vm";

const require = createRequire(new URL("../client/package.json", import.meta.url));
const ts = require("typescript");
const source = file => readFileSync(new URL("../client/" + file, import.meta.url), "utf8");
const exports = {};
runInNewContext(ts.transpileModule(source("src/pausedTray.ts"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText, { exports });
const tray = (width, footerWidth, footerHeight, count) =>
  exports.pausedTray({ width, footerWidth, footerHeight, count, rowHeight: 58 });

test("a wide lobby docks paused games beside the footer buttons", () => {
  const two = tray(1280, 360, 48, 2);
  assert.ok(two.beside);
  assert.equal(two.left, 8);
  assert.ok(two.left + two.width <= 1280 - 360 - 8);
  assert.equal(two.cardWidth, 230);
});

test("narrow phones float the tray above the footer and stay inside the screen", () => {
  for (const width of [320, 390]) {
    for (const count of [1, 2, 5]) {
      const box = tray(width, width - 40, 88, count);
      assert.ok(!box.beside);
      assert.equal(box.bottom, 92);
      assert.ok(box.left >= 8 && box.left + box.width <= width - 8, width + "/" + count);
      assert.ok(box.cardWidth >= 176 && box.cardWidth <= 230);
    }
  }
});

test("a short wide lobby moves the tray above a footer too wide to share its row", () => {
  const box = tray(844, 496, 64, 2);
  assert.ok(!box.beside);
  assert.equal(box.bottom, 68);
  assert.equal(box.cardWidth, 230);
});

test("scroll room is added only while games are paused", () => {
  assert.equal(tray(390, 350, 88, 0).clearance, 0);
  assert.ok(tray(390, 350, 88, 1).clearance >= 58);
});

test("paused games never resize the Game Arena header", () => {
  const app = source("App.tsx");
  assert.match(app, /const titleSize = arenaLayout\.titleSize;/);
  assert.match(app, /<View style=\{styles\.arenaTitleRow\}>/);
  assert.match(app, /nativeID="arena-paused-tray"/);
});
