// Simulate script delivery failures entirely inside an isolated browser context.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { installStartup } from "./startup.mjs";
const { chromium } = createRequire(import.meta.url)("playwright");
const browser = await chromium.launch({channel: process.env.ARENA_BROWSER_CHANNEL});
const html = installStartup('<body><div id="root"></div><script src="/_expo/static/js/web/runtime.js" defer></script><script src="/_expo/static/js/web/index.js" defer></script></body>');
try {
  for (const mode of ["healthy", "retired", "transient", "persistent"]) {
    const page = await browser.newPage();
    const documents = [];
    let fixed = false;
    await page.route("**/*", async route => {
      const url = new URL(route.request().url());
      if (url.pathname === "/") {
        documents.push(url.href);
        // Old HTML still references the previous release's entry.
        const stale = mode === "retired" && !url.searchParams.has("__arena_retry");
        return route.fulfill({contentType: "text/html", body: stale ? html.replace("/index.js", "/old.js") : html});
      }
      if (url.pathname.endsWith("/runtime.js"))
        return route.fulfill({contentType: "application/javascript", body: "window.runtimeReady = true;"});
      if (url.pathname.endsWith("/old.js")) return route.fulfill({status: 404, body: "Not found"});
      if (!url.pathname.endsWith("/index.js")) return route.abort();
      if (!fixed && (mode === "persistent" || (mode === "transient" && !url.searchParams.has("__arena_retry"))))
        return route.abort();
      return route.fulfill({contentType: "application/javascript", body:
        'if (window.runtimeReady) document.getElementById("root").innerHTML = "<main id=arena-screen>Ready</main>";'});
    });
    const start = "https://arena.invalid/?lang=en#play";
    await page.goto(start, {waitUntil: "commit"});
    if (mode === "persistent") {
      await page.locator("#arena-recovery").waitFor({state: "visible", timeout: 5000});
      assert.equal(documents.length, 2);
      fixed = true;
      await page.getByRole("button", {name: "Try again"}).click();
    }
    await page.locator("#arena-screen").waitFor({state: "visible", timeout: 5000});
    await page.locator("#arena-recovery").waitFor({state: "detached"});
    await page.waitForURL(start);
    assert.equal(documents.length, {healthy: 1, retired: 2, transient: 2, persistent: 3}[mode]);
    console.log(mode, "passed");
    await page.close();
  }
} finally {
  await browser.close();
}
