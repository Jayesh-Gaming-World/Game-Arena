// Feedback #133: Arena Boosts in the exported app. Buys through a mocked wallet and checks the
// Boosts bar by DOM and geometry (no screenshot baselines) on desktop, phone and landscape.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve, sep } from "node:path";
import { gameCatalog } from "./game-catalog-fixture.mjs";

const { chromium } = createRequire(import.meta.url)("playwright");
const web = resolve(import.meta.dirname, "../web");
const build = JSON.parse(readFileSync(resolve(web, "build-info.json"), "utf8"));
const site = "https://arena.test";
const prices = { aim_zoom: 25, power_boost: 30, retry_shot: 35, extra_life: 40 };
const views = [
  { name: "desktop", viewport: { width: 1280, height: 800 }, touch: false },
  { name: "phone", viewport: { width: 390, height: 844 }, touch: true },
  { name: "landscape", viewport: { width: 844, height: 390 }, touch: true },
];
// Set BOOST_SHOTS to a folder to keep a picture of every checked screen.
const shots = process.env.BOOST_SHOTS;
const only = process.env.BOOST_GAMES?.split(",");

function serve(wallet) {
  return async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== site) return route.abort();
    const path = url.pathname;
    if (path === "/api/version") return route.fulfill({ json: build });
    if (path === "/api/games/status") return route.fulfill({ json: gameCatalog() });
    if (path === "/api/me") return route.fulfill({ status: 401, json: {} });
    if (path.endsWith("/leaderboard")) return route.fulfill({ json: [] });
    if (path === "/api/wallet/boosts/spend") {
      const body = request.postDataJSON();
      wallet.spends.push(body);
      wallet.balance -= prices[body.boost];
      return route.fulfill({ json: { balance: wallet.balance, cost: prices[body.boost], uses: 1, cap: 2, replayed: false } });
    }
    if (path.startsWith("/api/wallet")) return route.fulfill({
      json: { balance: wallet.balance, badges: [], newly_earned: [], newly_completed: [], challenges: [], history: [] },
    });
    if (path.startsWith("/api/")) return route.fulfill({ json: {} });
    const file = resolve(web, path === "/" ? "index.html" : "." + decodeURIComponent(path));
    if (!file.startsWith(web + sep)) return route.abort();
    return route.fulfill({ path: file }).catch(() => route.abort().catch(() => {}));
  };
}

const chip = (page, id) => page.locator(`#arena-boosts [data-boost="${id}"]`);

// The bar fits the width, its chips are reachable and nothing else on screen sits under it.
async function checkLayout(page, label) {
  const bar = page.locator("#arena-boosts");
  await bar.waitFor();
  if (page.viewportSize().height > page.viewportSize().width) await bar.scrollIntoViewIfNeeded();
  // On a wide screen the whole run, boosts included, fits without scrolling.
  const wide = page.viewportSize().width > page.viewportSize().height;
  if (wide) await page.evaluate(() => {
    document.querySelectorAll("*").forEach(node => { if (node.scrollTop) node.scrollTop = 0; });
  });
  const report = await page.evaluate(() => {
    const bar = document.getElementById("arena-boosts");
    const box = bar.getBoundingClientRect();
    const hits = [];
    const clipped = [];
    const others = document.querySelectorAll('canvas, [role="button"], #bullseye-hud, #bowling-board, #cricket-panel, #cricket-meter');
    for (const other of others) {
      if (bar.contains(other) || other.contains(bar)) continue;
      // Only the part a player can see: stages clip canvases that lag behind a resize.
      const r = other.getBoundingClientRect().toJSON();
      for (let node = other.parentElement; node; node = node.parentElement) {
        const style = getComputedStyle(node);
        if (style.overflowX === "visible" && style.overflowY === "visible") continue;
        const clip = node.getBoundingClientRect();
        r.left = Math.max(r.left, clip.left);
        r.right = Math.min(r.right, clip.right);
        r.top = Math.max(r.top, clip.top);
        r.bottom = Math.min(r.bottom, clip.bottom);
        r.width = Math.max(0, r.right - r.left);
        r.height = Math.max(0, r.bottom - r.top);
      }
      if (!r.width || !r.height || !other.checkVisibility({ opacityProperty: false, visibilityProperty: true })) continue;
      const x = Math.min(r.right, box.right) - Math.max(r.left, box.left);
      const y = Math.min(r.bottom, box.bottom) - Math.max(r.top, box.top);
      if (x > 1 && y > 1) hits.push(other.getAttribute("aria-label") || other.id || other.tagName);
    }
    for (const node of bar.querySelectorAll('[role="button"], [role="button"] div')) {
      const r = node.getBoundingClientRect();
      if (node.scrollWidth > node.clientWidth + 1) clipped.push(node.textContent);
      if (r.left < box.left - 1 || r.right > box.right + 1) clipped.push(node.textContent);
    }
    return {
      left: box.left, right: box.right, top: box.top, bottom: box.bottom,
      width: innerWidth, height: innerHeight,
      overflow: document.documentElement.scrollWidth - innerWidth,
      hits, clipped,
    };
  });
  assert(report.left >= 0 && report.right <= report.width + 0.5, label + ": bar leaves the screen " + JSON.stringify(report));
  assert(report.top >= -0.5 && report.bottom <= report.height + 0.5, label + ": bar cannot be scrolled into view " + JSON.stringify(report));
  assert(report.overflow <= 0, label + ": horizontal overflow " + report.overflow);
  assert.deepEqual(report.hits, [], label + ": bar overlaps");
  assert.deepEqual(report.clipped, [], label + ": clipped text");
}

async function open(page, slug) {
  await page.goto(site);
  const tile = page.locator("#arena-tile-" + slug);
  await tile.scrollIntoViewIfNeeded();
  await tile.click();
  await page.locator("#game-loading").waitFor({ state: "hidden" });
}

const named = (page, name) => page.getByRole("button", { name, exact: true });

// How each game starts a Solo run, and the boost this test buys there.
const games = [
  { slug: "basketball", buy: "power_boost", start: page => named(page, "Start game").click() },
  { slug: "bullseye", buy: "aim_zoom", start: page => named(page, "Start game").click() },
  { slug: "turbo-rush", buy: "power_boost", start: page => named(page, "START RACE").click() },
  { slug: "galaxy-blitz", buy: "power_boost", start: page => named(page, "LAUNCH").click() },
  { slug: "penalty-kings", buy: "power_boost", start: page => named(page, "Start shootout").click() },
  { slug: "strike-zone", buy: "power_boost", start: page => named(page, "Start game").click() },
  { slug: "cricket-smash", buy: "power_boost", start: page => named(page, "Start match").click() },
  { slug: "hyper-puck", start: page => page.keyboard.press("Enter") },
  { slug: "pool-masters", start: page => named(page, "Play solo").click() },
  { slug: "spin-clash", start: page => named(page, "Play solo").click() },
  { slug: "arrow-legends", start: page => named(page, "Play solo").click() },
  { slug: "mini-golf-paradise", start: page => named(page, "Play solo").click() },
];

async function play(browser, { name, viewport, touch }) {
  const failures = [];
  for (const game of games.filter(g => !only || only.includes(g.slug))) {
    const wallet = { balance: 500, spends: [] };
    const context = await browser.newContext({ viewport, isMobile: touch, hasTouch: touch, serviceWorkers: "block" });
    const page = await context.newPage();
    page.setDefaultTimeout(45000);
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.addInitScript(() => {
      localStorage.setItem("mini-basketball-name", "ArenaTester");
      localStorage.setItem("arena-continue-as-guest", "1");
      localStorage.setItem("mini-basketball-cookie-choice", "declined");
      localStorage.setItem("arena_graphics_quality", "low");
    });
    await page.route("**/*", serve(wallet));
    const label = name + " " + game.slug;
    try {
      await open(page, game.slug);
      // Boosts belong to a run in progress, so the idle start screen offers none.
      if (game.start) assert.equal(await page.locator("#arena-boosts").count(), 0, "boosts before Start");
      await game.start?.(page);
      await checkLayout(page, label);
      if (shots) await page.screenshot({ path: `${shots}/${name}-${game.slug}.png` });
      if (game.buy) {
        await chip(page, game.buy).click();
        await page.locator("#arena-boosts-balance").getByText(500 - prices[game.buy] + " AC").waitFor();
        await chip(page, game.buy).and(page.locator('[aria-disabled="true"]')).waitFor();
        assert.equal(wallet.spends.length, 1);
        assert.equal(wallet.spends[0].boost, game.buy);
        assert.deepEqual(Object.keys(wallet.spends[0]).sort(), ["boost", "game", "key", "run_id", "shown_cost"], "shown_cost only confirms the price");
        assert.match(await chip(page, game.buy).getAttribute("aria-label"), /Active|Used up|left/);
        await checkLayout(page, label + " active");
        if (shots) await page.screenshot({ path: `${shots}/${name}-${game.slug}-active.png` });
      }
      if (game.slug === "strike-zone") {
        // Pass-and-play has two people at one screen, so boosts disappear.
        await named(page, "2 players").click();
        await page.locator("#arena-boosts").waitFor({ state: "detached" });
      }
      assert.deepEqual(errors, []);
      console.log(label + ": passed");
    } catch (error) {
      writeFileSync(`failure-boosts-${name}-${game.slug}.png`, await page.screenshot());
      failures.push(label + ": " + error.message.slice(0, 600));
    } finally {
      await context.close();
    }
  }
  return failures;
}

if (shots) mkdirSync(shots, { recursive: true });
const browser = await chromium.launch({
  args: ["--enable-unsafe-swiftshader", "--use-angle=swiftshader", "--ignore-gpu-blocklist"],
});
try {
  const failures = [];
  for (const view of views) failures.push(...await play(browser, view));
  failures.forEach(failure => console.error(failure));
  process.exitCode = failures.length ? 1 : 0;
} finally {
  await browser.close();
}
