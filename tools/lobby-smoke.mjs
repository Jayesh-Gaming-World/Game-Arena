// Run with Node 22+ and Playwright installed outside the application dependencies.
import { appendFileSync } from "node:fs";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { setTimeout as delay } from "node:timers/promises";
import { readLobbyCatalog } from "./lobby-catalog.mjs";
import { observeReleaseResponses } from "./lobby-release-evidence.mjs";
import { waitForProductionHtml } from "./production-html-ready.mjs";
const { chromium } = createRequire(import.meta.url)("playwright");
const [url, revision] = process.argv.slice(2);
assert.ok(url && /^[a-f0-9]{40}$/.test(revision), "Expected site URL and full commit SHA");

// main is pushed before Vercel assigns the production alias. Never pass on the old build.
const deadline = Date.now() + 12 * 60_000;
let buildId;
for (;;) {
  try {
    const response = await fetch(new URL("/api/version", url), {cache: "no-store", signal: AbortSignal.timeout(10000)});
    const build = response.ok && await response.json();
    if (build.revision === revision && build.id) {
      buildId = build.id;
      break;
    }
  } catch (error) { console.warn(error.message); }
  if (Date.now() >= deadline) throw Error("Deployment did not reach " + revision + " on " + url);
  await delay(10000);
}

console.log("Expected deployment", {revision, buildId});

const catalog = await readLobbyCatalog(await fetch(new URL("/api/games/status", url), {
  cache: "no-store",
  signal: AbortSignal.timeout(10000),
}));
const expectedTiles = catalog.activeSlugs.map(slug => "arena-tile-" + slug).sort();
const tileSelector = '[id^="arena-tile-"]:visible';

async function probe(browser) {
  const page = await browser.newPage();
  const finishEvidence = observeReleaseResponses(page, url);
  try {
    const failures = new Set();
    page.on("pageerror", () => failures.add("exception"));
    function assetFailure(request, reason) {
      const path = new URL(request.url()).pathname;
      if (["script", "stylesheet", "image", "font", "media"].includes(request.resourceType()) ||
          path.startsWith("/assets/") || path.startsWith("/_expo/")) {
        failures.add(reason + " " + path);
      }
    }
    page.on("requestfailed", request => assetFailure(request, request.failure()?.errorText));
    page.on("response", response => {
      if (response.status() >= 400) assetFailure(response.request(), response.status());
    });
    page.on("framenavigated", frame => {
      if (frame === page.mainFrame() && new URL(frame.url()).searchParams.has("__arena_retry"))
        failures.add("retry");
    });
    const response = await page.goto(url, {waitUntil: "commit", timeout: 20000});
    assert.ok(response?.ok(), "Expected a successful HTML response");
    try {
      const ready = {state: "visible", timeout: 22000};
      if (expectedTiles.length) {
        await Promise.all(expectedTiles.map(id => page.locator("#" + id).waitFor(ready)));
      } else {
        await page.getByText("No games are currently listed.", {exact: true}).waitFor(ready);
      }
    } catch (error) {
      if (error.name !== "TimeoutError") throw error;
      // Only a visible final failure on the expected build qualifies for rollback.
      if (!await page.locator("#arena-recovery").isVisible()) throw error;
      failures.add("startup_timeout");
    }
    assert.equal(new URL(page.url()).origin, new URL(url).origin);
    const actualBuildId = await page.locator('meta[name="arena-build"]').getAttribute("content", {timeout: 5000});
    console.log("Final lobby document", {actualBuildId, expectedBuildId: encodeURIComponent(buildId)});
    assert.equal(actualBuildId, encodeURIComponent(buildId));
    if (failures.has("startup_timeout") && await page.locator("#arena-recovery").isVisible()) return false;
    assert.equal(await page.locator("#arena-recovery").count(), 0);
    const tileIds = await page.locator(tileSelector).evaluateAll(tiles => tiles.map(tile => tile.id).sort());
    assert.deepEqual(tileIds, expectedTiles, "Visible tiles must match the deployed game catalog");
    const badges = page.locator(tileSelector + ' [data-part="multiplayer"]');
    assert.equal(await badges.count(), expectedTiles.length, "Expected a multiplayer marker on every visible tile");
    assert.ok((await badges.allTextContents()).every(text => /^(Live 1v1|2P Turns|2P Duel)$/.test(text.trim())));
    const readyMs = await page.evaluate(() => Math.round(performance.now()));
    await page.waitForFunction(requireImages => (!requireImages || document.images.length > 0) &&
      Array.from(document.images).every(image => image.complete), expectedTiles.length > 0, {timeout: 15000});
    const metrics = await page.evaluate(() => {
      const images = Array.from(document.images);
      const resources = performance.getEntriesByType("resource");
      return {
        images: images.length,
        broken: images.filter(image => !image.naturalWidth).map(image => new URL(image.src).pathname),
        transferKB: Math.round(resources.reduce((sum, item) => sum + item.transferSize, 0) / 1024),
        slow: resources.filter(item => item.duration > 1000)
          .map(item => [new URL(item.name).pathname, Math.round(item.duration)]),
      };
    });
    console.log("Lobby load", {readyMs, ...metrics});
    assert.deepEqual([...failures], []);
    assert.deepEqual(metrics.broken, []);
    return true;
  } finally {
    await finishEvidence();
    await page.close();
  }
}

const browser = await chromium.launch();
try {
  // Only the production-alias workflow step enables this wait. Rollback
  // verification keeps its existing behavior and tighter subprocess timeout.
  if (process.argv[4] === "--wait-for-production-html") {
    await waitForProductionHtml(url, buildId);
  }

  for (let attempt = 1; attempt <= 3; attempt++) {
    if (await probe(browser)) {
      console.log("Verified deployed lobby", {url, revision, buildId, catalog: catalog.source, visibleTileIds: expectedTiles});
      break;
    }
    console.warn("Confirmed recovery screen on attempt", attempt);
    if (attempt === 3) {
      if (process.env.GITHUB_OUTPUT) {
        appendFileSync(process.env.GITHUB_OUTPUT, "failed_build=" + encodeURIComponent(buildId) + "\n");
      }
      throw Error("Three independent browser sessions reached final startup failure");
    }
    await delay(10000);
  }
} finally {
  await browser.close();
}
