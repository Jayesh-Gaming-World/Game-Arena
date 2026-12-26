// Smoke-test the real FastAPI export on the runner, with a fresh guest on each viewport.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

const origin = "http://127.0.0.1:8047";
const output = "preview-evidence";

export function verifyBuild(expected, build, htmlId) {
  assert.match(expected, /^[a-f0-9]{40}$/, "Expected a full commit SHA");
  assert.equal(build.revision, expected, "Wrong API revision");
  assert.equal(build.dirty, false, "Refusing a dirty build");
  assert.ok(build.id, "Missing build ID");
  assert.equal(htmlId, encodeURIComponent(build.id), "HTML and API build IDs differ");
}

async function readJson(path) {
  const response = await fetch(origin + path, { redirect: "error", signal: AbortSignal.timeout(10000) });
  assert.ok(response.ok, path + " returned " + response.status);
  return response.json();
}

async function exercise(browser, expected, build, mobile) {
  const name = mobile ? "phone" : "desktop";
  const viewport = mobile ? { width: 390, height: 844 } : { width: 1280, height: 800 };
  const page = await browser.newPage({ viewport, isMobile: mobile, hasTouch: mobile, serviceWorkers: "block" });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  page.setDefaultTimeout(15000);
  try {
    await page.route("**/*", route => {
      const url = new URL(route.request().url());
      if (url.origin !== origin || (url.pathname.startsWith("/api/feedback") && route.request().method() !== "GET")) {
        return route.abort();
      }
      return route.continue();
    });
    await page.addInitScript(() => {
      localStorage.setItem("mini-basketball-name", "ArenaTester");
      localStorage.setItem("arena-continue-as-guest", "1");
      localStorage.setItem("mini-basketball-cookie-choice", "declined");
    });
    const response = await page.goto(origin, { waitUntil: "domcontentloaded" });
    assert.ok(response?.ok(), "Cannot load the lobby");
    verifyBuild(expected, build, await page.locator('meta[name="arena-build"]').getAttribute("content"));
    await page.locator("#arena-tile-basketball").waitFor({ state: "visible" });
    const press = target => mobile ? target.tap() : target.click();
    const feedback = page.locator("#arena-feedback-send");
    await feedback.waitFor({ state: "visible" });
    await page.screenshot({ path: output + "/" + name + "-lobby.png", animations: "disabled" });
    await press(feedback);
    const close = page.getByRole("button", { name: "Close feedback", exact: true });
    await close.waitFor({ state: "visible" });
    await page.screenshot({ path: output + "/" + name + "-feedback.png", animations: "disabled" });
    await press(close);
    await close.waitFor({ state: "hidden" });
    await feedback.waitFor({ state: "visible" });
    assert.deepEqual(errors, []);
    console.log(name, "lobby and feedback passed", expected);
  } catch (error) {
    await page.screenshot({ path: output + "/" + name + "-failure.png" }).catch(() => {});
    throw error;
  } finally {
    await page.close();
  }
}

async function main(expected) {
  mkdirSync(output, { recursive: true });
  const health = await readJson("/health");
  const ready = await readJson("/api/ready");
  const build = await readJson("/api/version");
  assert.equal(health.status, "ok");
  assert.equal(ready.status, "ready");
  console.log("Preview", health.status, ready.status, build.revision);
  const { chromium } = createRequire(import.meta.url)("playwright");
  const browser = await chromium.launch();
  try {
    for (const mobile of [false, true]) await exercise(browser, expected, build, mobile);
    writeFileSync(output + "/verified.json", JSON.stringify({ health, ready, build }, null, 2) + "\n");
  } finally {
    await browser.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main(process.argv[2]);
}
