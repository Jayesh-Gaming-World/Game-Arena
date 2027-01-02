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
  assert.ok(loader.includes("<ShopDialog onClose={onClose}"));
  assert.ok(read("client/src/shop/ArenaShop.tsx").includes("<ShopDialog onClose={close}"));
  const dialog = read("client/src/shop/ShopDialog.tsx");
  assert.ok(dialog.includes('animationType={Platform.OS === "web" ? "none" : "fade"}'));
  assert.match(dialog, /onRequestClose=\{onClose\}/);
  assert.match(loader, /\.catch\(\(\) =>/);
  assert.match(loader, /retry=\{\(\) => setScreen\(createScreen\(\)\)\}/);
});

test("Shop & Inventory is accessible from Arena Currency across the app and games", () => {
  const app = read("client/App.tsx");
  assert.match(app, /const shopVisible = shopOpen && authReady && walletReady && !!shopOwner && !shopBlocked;/);
  assert.doesNotMatch(app, /function openShop\(\) \{[^}]*screen !== "arena"/);
  assert.match(app, /nativeID="arena-ac-dialog"[\s\S]*nativeID="arena-shop-open"/);
  assert.doesNotMatch(app, /arenaShopButton/);
});

test("a shop opened over a game closes for a new screen or match and refreshes the garage", () => {
  assert.match(read("client/App.tsx"),
    /useEffect\(\(\) => \{ setShopOpen\(false\); \}, \[[^\]]*\bscreen, currentMatch\?\.room\]\);/);
  assert.match(read("client/src/TurboRush.tsx"), /useGarage\(useGameSessionVisible\(\) && !blocked\)/);
});
