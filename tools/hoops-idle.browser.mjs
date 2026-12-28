// Feedback #179: a fully loaded Fast Hoops ready card must not keep rendering
// the 3D pre-Start idle loop on Low/Medium. Inspect real draws, not hardware-dependent FPS.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { resolve, sep } from "node:path";
import { gameCatalog } from "./game-catalog-fixture.mjs";
import { runScenarios } from "./browser-suite-pool.mjs";
const { chromium } = createRequire(import.meta.url)("playwright");
const web = resolve(import.meta.dirname, "../web");
const build = JSON.parse(readFileSync(resolve(web, "build-info.json"), "utf8"));
const site = "https://arena.test";
const views = [
  { name: "desktop-low", viewport: { width: 1280, height: 800 }, touch: false, quality: "low", expected: "low" },
  { name: "portrait-auto", viewport: { width: 390, height: 844 }, touch: true, quality: "auto", expected: "medium" },
  { name: "landscape-low", viewport: { width: 844, height: 390 }, touch: true, quality: "low", expected: "low" },
  { name: "desktop-high", viewport: { width: 1280, height: 800 }, touch: false, quality: "high", expected: "high" },
];
const only = process.env.HOOPS_VIEWS?.split(",");
const browser = await chromium.launch({ args: ["--enable-unsafe-swiftshader", "--use-angle=swiftshader", "--ignore-gpu-blocklist"] });
async function routeRequest(route) {
  const request = route.request(), url = new URL(request.url());
  if (url.origin !== site) return route.abort();
  const path = url.pathname;
  if (path === "/api/version") return route.fulfill({ json: build });
  if (path === "/api/games/status") return route.fulfill({ json: gameCatalog() });
  if (path === "/api/me") return route.fulfill({ status: 401, json: {} });
  if (path === "/api/wallet/boosts") return route.fulfill({ json: { catalog: {} } });
  if (path.startsWith("/api/wallet")) return route.fulfill({ json: { balance: 500, badges: [], newly_earned: [], newly_completed: [], challenges: [], history: [] } });
  if (path.startsWith("/api/")) return route.fulfill({ json: {} });
  const file = resolve(web, path === "/" ? "index.html" : "." + decodeURIComponent(path));
  if (!file.startsWith(web + sep) || request.method() !== "GET") return route.abort();
  return route.fulfill({ path: file }).catch(() => route.abort().catch(() => {}));
}
async function sample(page) {
  return page.evaluate(() => new Promise(resolve => {
    const samples = [];
    let previous = window.qeHoopsDraws, priorTime, finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      resolve(samples.slice(2));
    };
    // Never pass an empty sample if software rendering is too starved.
    const timer = setTimeout(finish, 90000);
    function tick(now) {
      if (finished) return;
      if (priorTime !== undefined) samples.push({ draws: window.qeHoopsDraws - previous, gap: now - priorTime });
      previous = window.qeHoopsDraws;
      priorTime = now;
      if (samples.length === 10) finish();
      else requestAnimationFrame(tick);
    }
    requestAnimationFrame(tick);
  }));
}
const drawing = samples => samples.filter(item => item.draws > 0).length;
async function test(view) {
  const { name, viewport, touch, quality, expected } = view;
  const context = await browser.newContext({ viewport, hasTouch: touch, isMobile: touch, serviceWorkers: "block" });
  const page = await context.newPage();
  page.setDefaultTimeout(90000);
  const errors = [], staticErrors = [];
  page.on("pageerror", e => errors.push(e.message));
  page.on("response", r => { if (/\/(assets|_expo)\//.test(new URL(r.url()).pathname) && r.status() >= 400) staticErrors.push([r.status(), new URL(r.url()).pathname]); });
  page.on("requestfailed", r => { if (/\/(assets|_expo)\//.test(new URL(r.url()).pathname)) staticErrors.push([r.failure()?.errorText, new URL(r.url()).pathname]); });
  await context.routeWebSocket("**/*", ws => ws.close());
  await page.route("**/*", routeRequest);
  await page.addInitScript(q => {
    localStorage.setItem("mini-basketball-name", "HoopsIdleTester");
    localStorage.setItem("arena-continue-as-guest", "1");
    localStorage.setItem("mini-basketball-cookie-choice", "declined");
    localStorage.setItem("arena_graphics_quality", q);
    window.qeHoopsDraws = 0;
    window.qeHoopsInputs = [];
    // Transparent wrappers: no draw, renderer, simulation clock or input is altered.
    for (const Ctor of [window.WebGLRenderingContext, window.WebGL2RenderingContext]) {
      if (!Ctor) continue;
      for (const key of ["drawArrays", "drawElements", "drawArraysInstanced", "drawElementsInstanced"]) {
        const original = Ctor.prototype[key];
        if (typeof original !== "function") continue;
        Ctor.prototype[key] = function (...args) {
          window.qeHoopsDraws++;
          return original.apply(this, args);
        };
      }
    }
    for (const type of ["pointerdown", "touchstart", "keydown"]) addEventListener(type, e => {
      window.qeHoopsInputs.push({ type, trusted: e.isTrusted, queueMs: Math.max(0, performance.now() - e.timeStamp), target: (e.target?.closest?.("[role=button]")?.textContent || e.target?.getAttribute?.("aria-label") || "").slice(0, 60) });
    }, { capture: true, passive: true });
  }, quality);
  const press = locator => touch ? locator.tap() : locator.click();
  const button = label => page.getByRole("button", { name: label, exact: true });
  const start = page.locator("#game-frame-basketball").getByRole("button", { name: "Start game", exact: true });
  const canvas = page.locator("#game-frame-basketball canvas");
  const visibleScene = () => page.waitForFunction(() => {
    const c = document.querySelector("#game-frame-basketball canvas");
    return c && c.width > 0 && c.height > 0 && c.checkVisibility({ opacityProperty: true, visibilityProperty: true }) && window.qeHoopsDraws > 0;
  });
  const checkStart = async () => {
    await start.scrollIntoViewIfNeeded();
    const box = await start.boundingBox(), v = page.viewportSize();
    assert.ok(box && box.x >= 0 && box.y >= 0 && box.x + box.width <= v.width + 1 && box.y + box.height <= v.height + 1, name + ": Start outside viewport");
  };
  const measure = async (label, active) => {
    const samples = await sample(page);
    console.log("QE_HOOPS_IDLE", JSON.stringify({ name, revision: build.revision, label, samples, draws: drawing(samples), inputs: await page.evaluate(() => window.qeHoopsInputs) }));
    assert.equal(samples.length, 8, name + ": insufficient frame intervals in " + label);
    if (active) assert(drawing(samples) >= 6, name + ": " + label + " did not render continuously");
    else assert(drawing(samples) <= 2, name + ": idle card drew on " + drawing(samples) + "/8 measured frame intervals");
    return samples;
  };
  try {
    await page.goto(site);
    await page.locator("#arena-tile-basketball").waitFor();
    assert.equal(await page.locator("html").getAttribute("data-graphics-quality"), expected);
    const at = Date.now();
    await press(page.locator("#arena-tile-basketball"));
    await page.locator("#game-loading").waitFor({ state: "hidden" });
    await start.waitFor();
    await canvas.waitFor();
    await visibleScene();
    // Feedback #181: MSAA is a context creation option, not a per-frame
    // switch. Inspect the already-created real court's attributes; do not
    // assert machine-specific FPS or force a new context.
    const attributes = await canvas.evaluate(el => {
      const gl = el.getContext("webgl2") ?? el.getContext("webgl");
      return gl?.getContextAttributes() ?? null;
    });
    assert.ok(attributes, name + ": expected actual court WebGL context");
    console.log("QE_HOOPS_CONTEXT", JSON.stringify({ name, revision: build.revision, antialias: attributes.antialias }));
    if (expected !== "high") {
      assert.equal(attributes.antialias, false, name + ": non-High court should not request multisampled rendering");
    }
    const readyMs = Date.now() - at;
    await checkStart();
    await page.waitForTimeout(7500);
    const idle = await measure("ready", expected === "high");
    let startMs = null, playing = null;
    if (expected !== "high") {
      if (name === "portrait-auto") {
        const before = await page.evaluate(() => window.qeHoopsDraws);
        await page.setViewportSize({ width: 844, height: 390 });
        await page.waitForFunction(n => window.qeHoopsDraws > n, before);
        await checkStart();
        await page.setViewportSize(viewport);
        await checkStart();
        await page.waitForTimeout(3000);
        await measure("after-rotation", false);
      }
      const at = Date.now();
      if (touch) await press(start);
      else { await start.focus(); await page.keyboard.press("Space"); }
      await button("Lock power").waitFor();
      startMs = Date.now() - at;
      await start.waitFor({ state: "hidden" });
      await page.locator("#hoops-power-marker").waitFor();
      await page.getByText("Free throw 1 / 10", { exact: true }).waitFor();
      playing = await measure("playing", true);
      assert.ok(await button("Lock power").isVisible(), name + ": shot controls missing");
      // Real aim controls and both shot phases must still work. The existing Fast
      // Hoops UI test independently checks the arrow's pixel movement and hand pose.
      if (touch) await button("Aim left").tap();
      else await page.keyboard.press("ArrowLeft");
      if (touch) await press(button("Lock power"));
      else await page.keyboard.press("Space");
      await button("Shoot").waitFor();
      await page.locator("#hoops-accuracy-marker").waitFor();
      if (touch) await press(button("Shoot"));
      else await page.keyboard.press("Space");
      await page.getByText("Free throw 2 / 10", { exact: true }).waitFor({ timeout: 90000 });
      await button("Lock power").waitFor();
    }
    const metrics = await page.evaluate(() => ({
      inputs: window.qeHoopsInputs,
      staticBytes: performance.getEntriesByType("resource").filter(r => /\/(assets|_expo)\//.test(r.name)).reduce((sum, r) => sum + r.encodedBodySize, 0),
      canvas: Array.from(document.querySelectorAll("#game-frame-basketball canvas"), c => [c.width, c.height]),
    }));
    assert(metrics.inputs.length >= (expected === "high" ? 1 : 2) && metrics.inputs.every(input => input.trusted), "expected trusted user inputs");
    assert.deepEqual(errors, []);
    assert.deepEqual(staticErrors, []);
    console.log("QE_HOOPS_IDLE_RESULT", JSON.stringify({ name, revision: build.revision, readyMs, startMs, idle, playing, metrics }));
  } catch (error) {
    console.error(name + ": " + error.message, { errors, staticErrors });
    await page.screenshot({ path: "failure-hoops-idle-" + name + ".png", timeout: 30000 }).catch(() => {});
    process.exitCode = 1;
  } finally {
    await context.close();
  }
}
try {
  await runScenarios(views.filter(view => !only || only.includes(view.name)), test);
} finally {
  await browser.close();
}
