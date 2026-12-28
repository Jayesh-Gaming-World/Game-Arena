// Feedback #176: the loaded Medium/Low Hyper Puck menu should not continuously render
// a costly idle 3D stage. Measure actual canvas draws, not wall-clock FPS (CI uses software GL).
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
];
const only = process.env.PUCK_VIEWS?.split(",");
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
// Integrate draw activity over consecutive actual Chromium animation-frame intervals so
// slow software and fast hardware both detect a continuously rendering stage.
async function sample(page) {
  return page.evaluate(() => new Promise(resolve => {
    const samples = [];
    let previous = window.qePuckDraws;
    let priorTime;
    function tick(now) {
      if (priorTime !== undefined) samples.push({ draws: window.qePuckDraws - previous, gap: now - priorTime });
      previous = window.qePuckDraws;
      priorTime = now;
      if (samples.length === 10) resolve(samples.slice(2));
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
    localStorage.setItem("mini-basketball-name", "PuckIdleTester");
    localStorage.setItem("arena-continue-as-guest", "1");
    localStorage.setItem("mini-basketball-cookie-choice", "declined");
    localStorage.setItem("arena_graphics_quality", q);
    window.qePuckDraws = 0;
    window.qePuckInputs = [];
    // Transparent observational wrappers: never drop a draw, alter a canvas/rAF, or invoke app internals.
    for (const Ctor of [window.WebGLRenderingContext, window.WebGL2RenderingContext]) {
      if (!Ctor) continue;
      for (const key of ["drawArrays", "drawElements", "drawArraysInstanced", "drawElementsInstanced"]) {
        const original = Ctor.prototype[key];
        if (typeof original !== "function") continue;
        Ctor.prototype[key] = function (...args) {
          window.qePuckDraws++;
          return original.apply(this, args);
        };
      }
    }
    for (const type of ["pointerdown", "touchstart", "keydown"]) addEventListener(type, e => {
      window.qePuckInputs.push({ type, trusted: e.isTrusted, queueMs: performance.now() - e.timeStamp, target: e.target?.getAttribute?.("aria-label") });
    }, { capture: true, passive: true });
  }, quality);
  const press = locator => touch ? locator.tap() : locator.click();
  const named = label => page.getByRole("button", { name: label, exact: true });
  const online = named("Play Online 1v1"), ai = named("Play vs AI"), drop = named("Drop the puck");
  try {
    await page.goto(site);
    await page.locator("#arena-tile-hyper-puck").waitFor();
    assert.equal(await page.locator("html").getAttribute("data-graphics-quality"), expected);
    const at = Date.now();
    await press(page.locator("#arena-tile-hyper-puck"));
    await online.waitFor();
    const readyMs = Date.now() - at;
    await page.locator("#game-loading").waitFor({ state: "hidden" });
    // The world can dismiss its poster a few frames after the gate. Allow that to settle
    // before observing idle activity, without changing any app timing or simulated clock.
    await page.waitForTimeout(7500);
    // Check the loaded rink context rather than requesting a new context or
    // asserting hardware-dependent timing. Medium/Low must avoid MSAA.
    const canvas = page.locator("#hyperpuck-stage canvas");
    await canvas.waitFor();
    const attributes = await canvas.evaluate(el => {
      const gl = el.getContext("webgl2") ?? el.getContext("webgl");
      return gl?.getContextAttributes() ?? null;
    });
    assert.ok(attributes, name + ": expected actual rink WebGL context");
    console.log("QE_PUCK_CONTEXT", JSON.stringify({ name, revision: build.revision, antialias: attributes.antialias }));
    assert.equal(attributes.antialias, false, name + ": non-High rink should not request multisampled rendering");
    const idle = await sample(page);
    const transition = Date.now();
    await press(online);
    await named("Queue for Online 1v1").waitFor();
    const onlineMs = Date.now() - transition;
    const waiting = await sample(page);
    await press(ai);
    await drop.waitFor();
    await press(drop);
    await page.locator("#arena-boosts").waitFor();
    const playing = await sample(page);
    const metrics = await page.evaluate(() => ({
      inputs: window.qePuckInputs,
      quality: document.documentElement.dataset.graphicsQuality,
      staticBytes: performance.getEntriesByType("resource").filter(r => /\/(assets|_expo)\//.test(r.name)).reduce((sum, r) => sum+r.encodedBodySize, 0),
    }));
    console.log("QE_PUCK_IDLE", JSON.stringify({ name, revision: build.revision, readyMs, onlineMs, idle, waiting, playing, metrics }));
    assert(drawing(playing) >= 6, name + ": active play did not resume continuous draws");
    assert(metrics.inputs.length >= 4 && metrics.inputs.every(input => input.trusted), "expected trusted user inputs");
    assert.deepEqual(errors, []);
    assert.deepEqual(staticErrors, []);
    assert(drawing(idle) <= 2, name + ": idle menu drew on " + drawing(idle) + "/8 measured frame intervals");
    assert(drawing(waiting) <= 2, name + ": online selector drew on " + drawing(waiting) + "/8 measured frame intervals");
    console.log(name + " Hyper Puck idle / input / resume: passed");
  } catch (error) {
    console.error(name + ": " + error.message, { errors, staticErrors });
    await page.screenshot({ path: "failure-puck-idle-" + name + ".png", timeout: 30000 }).catch(() => {});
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
