// Run with Node 22+ and Playwright installed outside the application dependencies.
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

const browser = await chromium.launch();
try {
  const page = await browser.newPage();
  const failures = [];
  page.on("pageerror", error => failures.push(error.message));
  page.on("requestfailed", request => {
    if (request.resourceType() === "script") failures.push(new URL(request.url()).pathname);
  });
  page.on("response", response => {
    if (response.request().resourceType() === "script" && response.status() >= 400)
      failures.push(response.status() + " " + new URL(response.url()).pathname);
  });
  page.on("framenavigated", frame => {
    if (frame === page.mainFrame() && new URL(frame.url()).searchParams.has("__arena_retry"))
      failures.push("Automatic startup retry");
  });
  await page.goto(url, {waitUntil: "commit"});
  await Promise.all(tiles.map(id => page.locator("#arena-tile-" + id).waitFor({state: "visible", timeout: 20000})));
  assert.equal(await page.locator('meta[name="arena-build"]').getAttribute("content"), encodeURIComponent(buildId));
  assert.equal(new URL(page.url()).origin, new URL(url).origin);
  assert.equal(await page.locator("#arena-recovery").count(), 0);
  assert.deepEqual(failures, []);
  console.log("Verified eight lobby tiles on", url, revision);
} finally {
  await browser.close();
}
