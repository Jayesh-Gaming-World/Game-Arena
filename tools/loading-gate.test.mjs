import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createRequire } from "node:module";

// The loading screen: Low Quality mode never waits on a model it will not download, and every
// model a game draws is one its loading screen waits for.
const SRC = new URL("../client/src/", import.meta.url).pathname;
const require = createRequire(new URL("../client/package.json", import.meta.url));
const ts = require("typescript");

function loadModelSkip() {
  const source = readFileSync(join(SRC, "modelSkip.ts"), "utf8");
  const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } });
  const module = { exports: {} };
  new Function("module", "exports", outputText)(module, module.exports);
  return module.exports;
}

const modelNames = (text) => [...text.matchAll(/models\/([a-z0-9-]+)\.glb/g)].map((match) => match[1]);

test("High mode awaits every model; Low mode skips only the ones with a fallback", () => {
  const { isModelSkipped, LOW_QUALITY_SKIPPED_MODELS } = loadModelSkip();
  for (const name of LOW_QUALITY_SKIPPED_MODELS) {
    assert.equal(isModelSkipped(name, false), false, name);
    assert.equal(isModelSkipped(name, true), true, name);
  }
  assert.equal(isModelSkipped("court", true), false);
  assert.equal(isModelSkipped("turbo-car", true), false);
});

test("every model a game loads is listed for its loading screen", () => {
  const listed = new Set(modelNames(readFileSync(join(SRC, "gameAssets.ts"), "utf8")));
  const used = new Set();
  for (const file of readdirSync(SRC, { recursive: true })) {
    if (!/\.tsx?$/.test(file) || ["gameAssets.ts", "preloadGames.ts"].includes(file)) continue;
    for (const name of modelNames(readFileSync(join(SRC, file), "utf8"))) used.add(name);
  }
  assert.ok(used.size > 20);
  assert.deepEqual([...used].filter((name) => !listed.has(name)), []);
});

test("all original games sit behind the loading gate", () => {
  const app = readFileSync(new URL("../client/App.tsx", import.meta.url), "utf8");
  assert.ok(app.includes("<GameGate key={clubCard.club} game={clubCard.club}"));
  const catalog = readFileSync(new URL("../client/src/gameCatalog.ts", import.meta.url), "utf8");
  for (const kind of ["pool", "spin", "arrow", "golf"]) assert.ok(catalog.includes(`club: "${kind}"`));
  for (const game of ["basketball", "bullseye", "galaxy", "turbo", "bowling", "cricket", "penalty", "hyperpuck"]) {
    assert.ok(app.includes(`<GameGate key="${game}" game="${game}"`), game);
  }
});
