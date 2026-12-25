import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createRequire } from "node:module";

// Graphics Quality (Auto / High / Medium / Low Data Saver): persistence in localStorage + a 1-year cookie,
// and "auto" resolving to Low on Data Saver or 2G connections.
const SRC = new URL("../client/src/", import.meta.url).pathname;
const require = createRequire(new URL("../client/package.json", import.meta.url));
const ts = require("typescript");

function makeBrowser(localInit = {}, cookieInit = {}, connection) {
  const local = new Map(Object.entries(localInit));
  const cookies = new Map(Object.entries(cookieInit));
  const writes = [];
  const localStorage = {
    getItem: (k) => (local.has(k) ? local.get(k) : null),
    setItem: (k, v) => local.set(k, String(v)),
    removeItem: (k) => local.delete(k),
  };
  const document = {
    documentElement: {
      attrs: new Map(),
      setAttribute(k, v) { this.attrs.set(k, v); },
      removeAttribute(k) { this.attrs.delete(k); },
    },
    get cookie() {
      return [...cookies.entries()].map(([k, v]) => k + "=" + v).join("; ");
    },
    set cookie(value) {
      writes.push(value);
      const [pair] = value.split(";");
      const [name, ...rest] = pair.trim().split("=");
      cookies.set(name, rest.join("="));
    },
  };
  const listeners = {};
  const window = { addEventListener(type, fn) { (listeners[type] ??= []).push(fn); } };
  const navigator = connection ? { connection } : {};
  return { local, cookies, writes, localStorage, document, window, navigator, listeners };
}

const source = readFileSync(join(SRC, "graphicsQuality.ts"), "utf8");
const compiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
}).outputText;

function load(browser) {
  const module = { exports: {} };
  const fakeRequire = (name) => {
    if (name === "react") return { useEffect() {}, useState: (v) => [v, () => {}] };
    throw new Error("unexpected import " + name);
  };
  const fn = new Function("require", "module", "exports", "localStorage", "document", "window", "location", "navigator", compiled);
  fn(fakeRequire, module, module.exports, browser.localStorage, browser.document, browser.window, { protocol: "https:" }, browser.navigator);
  return module.exports;
}

test("defaults to auto, which resolves to high on a normal connection", () => {
  const q = load(makeBrowser());
  assert.equal(q.getGraphicsQualityPreference(), "auto");
  assert.equal(q.getGraphicsQuality(), "high");
  assert.equal(q.isLowQualityMode(), false);
});

test("auto resolves to low when Data Saver is on", () => {
  const q = load(makeBrowser({}, {}, { saveData: true, effectiveType: "4g" }));
  assert.equal(q.getGraphicsQuality(), "low");
  assert.equal(q.isLowQualityMode(), true);
});

test("auto resolves to low on 2g and slow-2g, but not on 3g", () => {
  assert.equal(load(makeBrowser({}, {}, { effectiveType: "2g" })).getGraphicsQuality(), "low");
  assert.equal(load(makeBrowser({}, {}, { effectiveType: "slow-2g" })).getGraphicsQuality(), "low");
  assert.equal(load(makeBrowser({}, {}, { effectiveType: "3g" })).getGraphicsQuality(), "high");
  assert.equal(load(makeBrowser({}, {}, { saveData: false, effectiveType: "4g" })).getGraphicsQuality(), "high");
});

test("explicit high and low override the connection", () => {
  const q = load(makeBrowser({ arena_graphics_quality: "high" }, {}, { saveData: true, effectiveType: "2g" }));
  assert.equal(q.getGraphicsQualityPreference(), "high");
  assert.equal(q.getGraphicsQuality(), "high");
  const low = load(makeBrowser({ arena_graphics_quality: "low" }, {}, { effectiveType: "4g" }));
  assert.equal(low.getGraphicsQuality(), "low");
});

test("choosing low saves it in localStorage and a 1-year cookie, and marks the page", () => {
  const b = makeBrowser();
  const q = load(b);
  let notified = 0;
  q.subscribeGraphicsQuality(() => { notified += 1; });
  q.setGraphicsQualityPreference("low");
  assert.equal(q.getGraphicsQualityPreference(), "low");
  assert.equal(q.isLowQualityMode(), true);
  assert.equal(b.local.get("arena_graphics_quality"), "low");
  assert.equal(b.cookies.get("arena_graphics_quality"), "low");
  assert.ok(b.writes.some((w) => /Max-Age=31536000/.test(w) && /Path=\//.test(w)));
  assert.equal(b.document.documentElement.attrs.get("data-low-quality"), "true");
  assert.equal(notified, 1);
  q.setGraphicsQualityPreference("high");
  assert.equal(b.local.get("arena_graphics_quality"), "high");
  assert.equal(q.isLowQualityMode(), false);
  assert.equal(b.document.documentElement.attrs.has("data-low-quality"), false);
});

test("a saved choice is restored from storage, and from the cookie when storage is empty", () => {
  assert.equal(load(makeBrowser({ arena_graphics_quality: "low" })).getGraphicsQualityPreference(), "low");
  const fromCookie = load(makeBrowser({}, { arena_graphics_quality: "low" }));
  assert.equal(fromCookie.getGraphicsQualityPreference(), "low");
  assert.equal(fromCookie.isLowQualityMode(), true);
});

test("an unknown stored value falls back to auto", () => {
  const q = load(makeBrowser({ arena_graphics_quality: "ultra" }));
  assert.equal(q.getGraphicsQualityPreference(), "auto");
});

test("the pure resolution rule matches the documented behaviour", () => {
  const { resolveGraphicsQuality } = load(makeBrowser());
  assert.equal(resolveGraphicsQuality("auto", undefined), "high");
  assert.equal(resolveGraphicsQuality("auto", { saveData: true }), "low");
  assert.equal(resolveGraphicsQuality("auto", { effectiveType: "slow-2g" }), "low");
  assert.equal(resolveGraphicsQuality("high", { saveData: true }), "high");
  assert.equal(resolveGraphicsQuality("low", { effectiveType: "4g" }), "low");
});

test("each of the three tiers persists, resolves and marks the document", () => {
  const browser = makeBrowser();
  const q = load(browser);
  for (const tier of ["medium", "low", "high"]) {
    q.setGraphicsQualityPreference(tier);
    assert.equal(q.getGraphicsQualityPreference(), tier);
    assert.equal(q.getGraphicsQuality(), tier);
    assert.equal(browser.local.get("arena_graphics_quality"), tier);
    assert.equal(browser.document.documentElement.attrs.get("data-graphics-quality"), tier);
    assert.equal(browser.document.documentElement.attrs.has("data-low-quality"), tier === "low");
    assert.equal(q.isLowQualityMode(), tier === "low");
  }
});

test("a saved Medium choice wins over Data Saver, and auto never picks Medium", () => {
  const saver = { saveData: true, effectiveType: "2g" };
  assert.equal(load(makeBrowser({ arena_graphics_quality: "medium" }, {}, saver)).getGraphicsQuality(), "medium");
  assert.equal(load(makeBrowser({}, { arena_graphics_quality: "medium" })).getGraphicsQuality(), "medium");
  assert.equal(load(makeBrowser({}, {}, { effectiveType: "3g" })).getGraphicsQuality(), "high");
});

test("touch-first auto uses Medium, respecting Data Saver and explicit settings", () => {
  const phone = makeBrowser();
  phone.window.matchMedia = query => ({ matches: query === "(pointer: coarse)" });
  const q = load(phone);
  assert.equal(q.getGraphicsQuality(), "medium");
  assert.equal(q.resolveGraphicsQuality("auto", { saveData: true }, true), "low");
  assert.equal(q.resolveGraphicsQuality("high", {}, true), "high");
});
