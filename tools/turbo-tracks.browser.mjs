// Feedback #141: all four scenic tracks are reachable by real user input and
// choosing them repaints the idle 3D scene once, without resuming its render loop.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { resolve, sep } from "node:path";
import { gameCatalog } from "./game-catalog-fixture.mjs";
import { runScenarios } from "./browser-suite-pool.mjs";
const { chromium } = createRequire(import.meta.url)("playwright");
const { PNG } = createRequire(new URL("../client/package.json", import.meta.url))("pngjs");
const web = resolve(import.meta.dirname, "../web");
const build = JSON.parse(readFileSync(resolve(web, "build-info.json"), "utf8"));
const site = "https://arena.test";
const tracks = ["Sunset Coast", "Alpine Pass", "Desert Canyon", "Neon City"];
const views = [
  { name: "desktop", viewport: { width: 1280, height: 800 }, touch: false },
  { name: "portrait", viewport: { width: 390, height: 844 }, touch: true },
  { name: "small-portrait", viewport: { width: 320, height: 568 }, touch: true },
  { name: "small-landscape", viewport: { width: 667, height: 375 }, touch: true },
  { name: "landscape", viewport: { width: 844, height: 390 }, touch: true },
];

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

// Compare a broad portion of the rendered canvas away from the center menu;
// a changed button label alone must not pass the scenery regression.
function difference(a, b) {
  assert.equal(a.width, b.width);
  assert.equal(a.height, b.height);
  let changed = 0, total = 0;
  for (let y = Math.floor(a.height * .12); y < a.height * .72; y += 2) {
    for (let x = 0; x < a.width; x += 2) {
      if (x > a.width * .25 && x < a.width * .75) continue;
      const i = (y * a.width + x) * 4;
      const distance = Math.abs(a.data[i] - b.data[i]) +
        Math.abs(a.data[i + 1] - b.data[i + 1]) + Math.abs(a.data[i + 2] - b.data[i + 2]);
      total++;
      if (distance > 50) changed++;
    }
  }
  return changed / total;
}

const browser = await chromium.launch({ args: ["--enable-unsafe-swiftshader", "--use-angle=swiftshader", "--ignore-gpu-blocklist"] });
async function checkView({ name, viewport, touch }) {
  const context = await browser.newContext({ viewport, hasTouch: touch, isMobile: touch, serviceWorkers: "block" });
  const page = await context.newPage();
  page.setDefaultTimeout(90000);
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  await context.routeWebSocket("**/*", ws => ws.close());
  await page.route("**/*", routeRequest);
  await page.addInitScript(() => {
    localStorage.setItem("mini-basketball-name", "TurboTrackTester");
    localStorage.setItem("arena-continue-as-guest", "1");
    localStorage.setItem("mini-basketball-cookie-choice", "declined");
    localStorage.setItem("arena_graphics_quality", "low");
    window.qeTrackDraws = 0;
    for (const Ctor of [window.WebGLRenderingContext, window.WebGL2RenderingContext]) {
      if (!Ctor) continue;
      for (const key of ["drawArrays", "drawElements", "drawArraysInstanced", "drawElementsInstanced"]) {
        const original = Ctor.prototype[key];
        if (typeof original !== "function") continue;
        Ctor.prototype[key] = function (...args) {
          window.qeTrackDraws++;
          return original.apply(this, args);
        };
      }
    }
  });
  const press = locator => touch ? locator.tap() : locator.click();
  const select = page.locator("#turbo-track-select");
  const selected = page.locator("#turbo-current-track");
  const start = page.getByRole("button", { name: "START RACE", exact: true });
  const canvas = page.locator("#turbo-stage canvas");
  const draws = () => page.evaluate(() => window.qeTrackDraws);
  const screenshots = [];
  async function contained(locator) {
    const box = await locator.boundingBox();
    assert.ok(box && box.width > 0 && box.height > 0 && box.x >= -1 && box.y >= -1 &&
      box.x + box.width <= viewport.width + 1 && box.y + box.height <= viewport.height + 1,
      name + ": control outside viewport " + locator);
  }
  try {
    await page.goto(site);
    await press(page.locator("#arena-tile-turbo-rush"));
    await page.locator("#game-loading").waitFor({ state: "hidden" });
    await start.waitFor();
    await canvas.waitFor();
    await page.waitForFunction(() => window.qeTrackDraws > 0);
    // Low-quality ready scene is quiescent after asset loading.
    await page.waitForTimeout(7500);
    for (const [index, track] of tracks.entries()) {
      if (index) {
        const before = await draws();
        await press(select);
        await page.waitForFunction(n => window.qeTrackDraws > n, before);
      }
      await page.waitForFunction(t => document.getElementById("turbo-current-track")?.textContent?.includes(t), track);
      await contained(select);
      await contained(start);
      await page.waitForTimeout(3000);
      const beforeIdle = await draws();
      await page.waitForTimeout(2000);
      assert.equal(await draws(), beforeIdle, name + ": " + track + " restarted the idle loop");
      // Full page for human review and raw canvas pixels for distinctness.
      await page.screenshot({ path: "turbo-track-" + name + "-" + index + ".png" });
      if (name === "desktop") {
        const scene = PNG.sync.read(await canvas.screenshot());
        for (const [other, previous] of screenshots) {
          const changed = difference(previous, scene);
          assert.ok(changed > .04, track + " and " + other + " look too similar (" + changed + ")");
        }
        screenshots.push([track, scene]);
      }
    }
    // The last theme is kept when the same solo race is started.
    const checkResults = touch && (viewport.width > viewport.height || viewport.width === 320);
    if (checkResults) {
      await press(page.locator("#hardcore-toggle"));
      // Same first-lane collision fixture as the Hardcore browser suite.
      await page.evaluate(() => { Math.random = () => 0; });
    }
    await press(start);
    await page.locator("#turbo-hull").waitFor();
    await page.waitForFunction(() => document.getElementById("turbo-current-track")?.textContent?.includes("Neon City"));
    assert.equal(await select.count(), 0, "track selector must not alter the running race");
    if (checkResults) {
      // Leave the car unsteered. A first hit ends a real one-life race.
      const over = page.locator("#turbo-gameover");
      await over.waitFor({ timeout: 300000 });
      await page.screenshot({ path: "turbo-track-" + name + "-wrecked.png" });
      const stage = await page.locator("#turbo-stage").boundingBox();
      assert.ok(stage);
      // Leave clearance for the stage border and rounded corners.
      const inset = 6;
      for (const control of [
        over.getByText("WRECKED", { exact: true }),
        over.locator("#turbo-result-badge"),
        over.getByText("New best score!", { exact: true }),
        select,
        over.getByRole("button", { name: "PLAY AGAIN", exact: true }),
        over.locator("#hardcore-toggle"),
        over.locator("#turbo-garage-open"),
      ]) {
        await contained(control);
        const box = await control.boundingBox();
        assert.ok(box && box.x >= stage.x + inset && box.y >= stage.y + inset &&
          box.x + box.width <= stage.x + stage.width - inset && box.y + box.height <= stage.y + stage.height - inset,
          name + ": outside Turbo Rush stage " + control + " " + JSON.stringify({ box, stage }));
      }
    }
    assert.deepEqual(errors, []);
    console.log("QE_TURBO_TRACKS", JSON.stringify({ name, revision: build.revision, tracks }));
  } catch (error) {
    console.error(name + ": " + error.message);
    await page.screenshot({ path: "failure-turbo-tracks-" + name + ".png", timeout: 30000 }).catch(() => {});
    process.exitCode = 1;
  } finally {
    await context.close();
  }
}
try {
  await runScenarios(views, checkView);
} finally {
  await browser.close();
}
