// Run with Node 22+ and Playwright installed outside the application dependencies.
import { appendFileSync } from "node:fs";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { setTimeout as delay } from "node:timers/promises";
const { chromium } = createRequire(import.meta.url)("playwright");
const [url, revision] = process.argv.slice(2);
assert.ok(url && /^[a-f0-9]{40}$/.test(revision), "Expected site URL and full commit SHA");
const tiles = ["basketball", "bullseye", "galaxy-blitz", "turbo-rush", "penalty-kings",
  "strike-zone", "cricket-smash", "hyper-puck"];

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

async function probe(browser) {
  const page = await browser.newPage();
  try {
    const failures = new Set();
    page.on("pageerror", () => failures.add("exception"));
    page.on("requestfailed", request => {
      if (request.resourceType() === "script") failures.add("script");
    });
    page.on("response", response => {
      if (response.request().resourceType() === "script" && response.status() >= 400)
        failures.add("script");
    });
    page.on("framenavigated", frame => {
      if (frame === page.mainFrame() && new URL(frame.url()).searchParams.has("__arena_retry"))
        failures.add("retry");
    });
    const response = await page.goto(url, {waitUntil: "commit", timeout: 20000});
    assert.ok(response?.ok(), "Expected a successful HTML response");
    try {
      await Promise.all(tiles.map(id => page.locator("#arena-tile-" + id).waitFor({state: "visible", timeout: 22000})));
    } catch (error) {
      if (error.name !== "TimeoutError") throw error;
      // Only a visible final failure on the expected build qualifies for rollback.
      if (!await page.locator("#arena-recovery").isVisible()) throw error;
      failures.add("startup_timeout");
    }
    assert.equal(new URL(page.url()).origin, new URL(url).origin);
    assert.equal(await page.locator('meta[name="arena-build"]').getAttribute("content", {timeout: 5000}), encodeURIComponent(buildId));
    if (failures.has("startup_timeout") && await page.locator("#arena-recovery").isVisible()) return false;
    assert.equal(await page.locator("#arena-recovery").count(), 0);
    assert.deepEqual([...failures], []);
    return true;
  } finally {
    await page.close();
  }
}

const browser = await chromium.launch();
try {
  for (let attempt = 1; attempt <= 3; attempt++) {
    if (await probe(browser)) {
      console.log("Verified eight lobby tiles on", url, revision);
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
