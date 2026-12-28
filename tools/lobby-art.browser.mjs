// Verify artwork demand without using a live service or changing the playable card grid.
import assert from "node:assert/strict";
import { readFileSync, statSync } from "node:fs";
import { resolve, sep } from "node:path";
import { gameCatalog, gameSlugs } from "./game-catalog-fixture.mjs";

const web = resolve(import.meta.dirname, "../web");
const site = "https://arena.test";
const build = JSON.parse(readFileSync(resolve(web, "build-info.json"), "utf8"));
const selector = '[id^="arena-tile-"]';
const artSelector = '[data-part="art"] img';
const assetSlug = slug => slug === "basketball" ? "fast-hoops" : slug;

// Read the real image load state, not just presence of a tile or a CSS placeholder.
function loadedArt(page, count) {
  return page.waitForFunction(({ selector, artSelector, count }) =>
    Array.from(document.querySelectorAll(selector)).filter(tile => {
      const image = tile.querySelector(artSelector);
      return image?.complete && image.naturalWidth > 0;
    }).length >= count, { selector, artSelector, count });
}

function tileBounds(page) {
  return page.locator(selector).evaluateAll(tiles => {
    const lobby = document.querySelector("#arena-lobby").getBoundingClientRect();
    return tiles.map(tile => {
      const r = tile.getBoundingClientRect();
      return { slug: tile.id.slice("arena-tile-".length), x: r.x, y: r.y,
        width: r.width, height: r.height, visible: r.bottom > lobby.top && r.top < lobby.bottom };
    });
  });
}

async function layout(browser, { name, width, height, touch, low = false, fallback = false, scroll = false }) {
  const page = await browser.newPage({
    viewport: { width, height }, isMobile: touch, hasTouch: touch,
    reducedMotion: "reduce", serviceWorkers: "block",
  });
  const requests = new Set();
  let requestCount = 0;
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.addInitScript(({ low, fallback }) => {
    localStorage.setItem("mini-basketball-name", "ArenaTester");
    localStorage.setItem("arena-continue-as-guest", "1");
    localStorage.setItem("mini-basketball-cookie-choice", "declined");
    if (low) localStorage.setItem("arena_graphics_quality", "low");
    if (fallback) Object.defineProperty(window, "IntersectionObserver", { value: undefined });
  }, { low, fallback });
  await page.route("**/*", async route => {
    const url = new URL(route.request().url());
    if (url.origin !== site) return route.abort();
    const path = url.pathname;
    if (path === "/api/version") return route.fulfill({ json: build });
    if (path === "/api/games/status") return route.fulfill({ headers: { "Cache-Control": "no-store" }, json: gameCatalog() });
    if (path === "/api/me") return route.fulfill({ status: 401, json: {} });
    if (path.startsWith("/api/wallet")) return route.fulfill({ json: { balance: 20, badges: [], challenges: [] } });
    if (path.startsWith("/api/") || path === "/health") return route.fulfill({ json: {} });
    const file = resolve(web, path === "/" ? "index.html" : "." + decodeURIComponent(path));
    if (!file.startsWith(web + sep)) return route.abort();
    if (/^\/assets\/assets\/arena\/(?:medium\/)?[^/]+\.webp$/.test(path)) { requests.add(path); requestCount++; }
    try { await route.fulfill({ path: file }); }
    catch { await route.abort().catch(() => {}); }
  });

  const requestedSlugs = () => gameSlugs.filter(slug => [...requests].some(path => path.includes("/" + assetSlug(slug) + ".")));
  try {
    await page.goto(site, { waitUntil: "domcontentloaded" });
    await page.waitForFunction(({ selector, count }) => document.querySelectorAll(selector).length === count,
      { selector, count: gameSlugs.length });
    const bounds = await tileBounds(page);
    const visible = bounds.filter(tile => tile.visible).map(tile => tile.slug);
    assert.equal(bounds.length, gameSlugs.length);
    assert.equal(await page.getByRole("button", { name: "Mini Golf Paradise", exact: true }).count(), 1,
      "Below-fold tile must remain available before its artwork");
    assert(visible.length > 0);
    if (scroll) assert(visible.length < gameSlugs.length, "Expected artwork below the fold");
    else if (!low && !fallback) assert.equal(visible.length, gameSlugs.length);

    const expected = low ? [] : fallback ? gameSlugs : visible;
    if (expected.length > 0) await loadedArt(page, expected.length);
    // Ensure any eager request queued by React, RN Image or the stylesheet has reached the observer.
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.deepEqual(requestedSlugs(), expected, "Unexpected artwork requested before scrolling");
    assert.equal(requests.size, expected.length, "Unexpected extra artwork");
    assert.deepEqual(await tileBounds(page), bounds, "Artwork shifted the tile grid");

    // Interception disables HTTP caching; count each unique asset payload once.
    const initialBytes = [...requests].reduce((sum, path) => sum + statSync(web + path).size, 0);
    if (scroll) {
      const last = page.getByRole("button", { name: "Mini Golf Paradise", exact: true });
      const lobby = page.locator("#arena-lobby");
      const box = await lobby.boundingBox();
      assert(box);
      // Scroll with actual touch input, not scrollTop or locator scrollIntoView.
      async function swipe(from, to) {
        const session = await page.context().newCDPSession(page);
        try {
          const send = (type, fraction) => session.send("Input.dispatchTouchEvent", {
            type, touchPoints: type === "touchEnd" ? [] : [{
              x: box.x + box.width / 2, y: box.y + box.height * fraction,
            }],
          });
          await send("touchStart", from);
          for (let i = 1; i <= 10; i++) await send("touchMove", from + i * (to - from) / 10);
          await send("touchEnd");
        } finally { await session.detach(); }
      }
      // Cover the full scroll range even when the browser supplies no fling momentum.
      await swipe(0.95, 0.05);
      await last.waitFor({ state: "visible" });
      await loadedArt(page, gameSlugs.length);
      assert.deepEqual(requestedSlugs(), gameSlugs, "Below-fold art did not load after scrolling");
      assert.equal(requests.size, gameSlugs.length);
      const after = await tileBounds(page);
      assert.deepEqual(after.map(({ width, height }) => ({ width, height })),
        bounds.map(({ width, height }) => ({ width, height })), "Artwork resized cards");
      assert(after.at(-1).visible, "Last tile did not become visible after touch scroll");
      // Artwork may finish before the compositor settles the touch scroll.
      // Require the actual tile center to receive input before swiping back.
      await page.waitForFunction(el => {
        const r = el.getBoundingClientRect();
        return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
      }, await last.elementHandle(), { timeout: 3000 });
      const afterRequests = requestCount;
      await swipe(0.05, 0.95);
      await page.waitForFunction(() => document.querySelector("#arena-lobby").scrollTop === 0);
      await loadedArt(page, gameSlugs.length);
      assert.equal(await page.locator(selector + " " + artSelector).count(), gameSlugs.length,
        "Art was unmounted after leaving the scroll viewport");
      assert.equal(requestCount, afterRequests, "Returning to a tile downloaded its art again");
    }
    assert.deepEqual(errors, []);
    console.log(name, "lobby art:", expected.length, "initial assets,", initialBytes, "bytes;", requests.size, "total assets,", requestCount, "requests");
  } catch (error) {
    await page.screenshot({ path: "failure-lobby-art-" + name + ".png" }).catch(() => {});
    throw new Error(name + " lobby artwork", { cause: error });
  } finally { await page.close(); }
}

export async function checkLobbyArt(browser) {
  for (const fixture of [
    { name: "short-phone", width: 320, height: 568, touch: true, scroll: true },
    { name: "phone", width: 390, height: 844, touch: true },
    { name: "landscape", width: 844, height: 390, touch: true },
    { name: "desktop", width: 1280, height: 800, touch: false },
    { name: "data-saver", width: 320, height: 568, touch: true, low: true },
    { name: "fallback", width: 320, height: 568, touch: true, fallback: true },
  ]) await layout(browser, fixture);
}
