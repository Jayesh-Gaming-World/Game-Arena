import { readFileSync } from "node:fs";
import { test } from "node:test";
import assert from "node:assert/strict";

const read = path => readFileSync(new URL("../" + path, import.meta.url), "utf8");

test("lobby loads Shop & Inventory on demand only when visible", () => {
  const app = read("client/App.tsx");
  assert.doesNotMatch(app, /from ["']\.\/src\/shop\/ArenaShop["']/);
  assert.match(app, /from ["']\.\/src\/shop\/LazyArenaShop["']/);
  assert.match(app, /\{shopVisible\s*\?\s*\(\s*<ArenaShop/);
  const loader = read("client/src/shop/LazyArenaShop.tsx");
  assert.match(loader, /import type \{ ArenaShop \}/);
  assert.match(loader, /lazy<ComponentType<DeferredProps>>\(\(\) => import\("\.\/ArenaShop"\)/);
  assert.match(loader, /Suspense fallback=\{<ShopStatus onClose=/);
  assert.match(loader, /onRequestClose=\{onClose\}/);
  assert.match(loader, /\.catch\(\(\) =>/);
  assert.match(loader, /retry=\{\(\) => setScreen\(createScreen\(\)\)\}/);
});
