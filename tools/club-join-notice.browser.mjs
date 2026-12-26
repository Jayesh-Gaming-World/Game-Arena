// Two-window check: when the second player accepts a Club Join invitation,
// the waiting player sees "Opponent found — joining match…" without a flash
// of the loading gate, and the notice clears once the match is live.
// Run against a disposable local preview with Playwright installed as for
// multiplayer.browser.mjs.
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const site = new URL(process.argv[2]);
assert.ok(
  ["127.0.0.1", "localhost", "[::1]"].includes(site.hostname) &&
    site.protocol === "http:",
);
assert.ok(site.port && site.port !== "8000", "Use a separate test server and database.");
const { chromium } = createRequire(import.meta.url)("playwright");
const browser = await chromium.launch();
const button = (page, name) => page.getByRole("button", { name, exact: true });
const shots = process.env.JOIN_NOTICE_SHOTS;

async function player(width, height) {
  const context = await browser.newContext({ viewport: { width, height }, hasTouch: true });
  const page = await context.newPage();
  page.setDefaultTimeout(15000);
  await page.addInitScript(() => {
    localStorage.setItem("mini-basketball-cookie-choice", "declined");
    localStorage.setItem("mini-basketball-name", "ArenaTester");
    // Record every loading gate that appears, even for a single frame.
    window.__loadingSeen = 0;
    new MutationObserver(() => {
      const gate = document.getElementById("game-loading");
      if (gate && gate.getBoundingClientRect().width > 0) window.__loadingSeen++;
    }).observe(document, { childList: true, subtree: true, attributes: true });
  });
  await page.goto(site.href, { waitUntil: "domcontentloaded" });
  await page.locator("#arena-tile-pool-masters").tap();
  await button(page, "Find opponent").click();
  return page;
}

async function visibleNotice(page) {
  return page.evaluate(() => {
    const found = [];
    const stage = document.getElementById("club-join-stage");
    if (stage && /Opponent found/.test(stage.textContent) && /Joining match/.test(stage.textContent))
      found.push(stage);
    const toast = document.getElementById("club-join-notice");
    if (toast && toast.getBoundingClientRect().width > 0) found.push(toast);
    return found.map((el) => el.getBoundingClientRect().toJSON());
  });
}

async function headerClear(page, boxes) {
  return page.evaluate((boxes) => {
    const header = document.querySelector("#arena-topbar");
    if (!header) return [];
    return Array.from(header.querySelectorAll('[role="button"], [dir="auto"]'))
      .filter((node) => {
        const r = node.getBoundingClientRect();
        return r.width > 0 && boxes.some((b) =>
          r.right > b.left && r.left < b.right && r.bottom > b.top && r.top < b.bottom);
      })
      .map((node) => node.getAttribute("aria-label") || node.textContent);
  }, boxes);
}

async function check(width, height, browse) {
  const label = width + "×" + height + (browse ? " (waiting player browsed the Arena)" : "");
  const [a, b] = await Promise.all([player(width, height), player(width, height)]);
  try {
    const accept = (p) => button(p, "Join Pool Masters");
    await Promise.all([accept(a).waitFor(), accept(b).waitFor()]);
    await accept(a).click();
    await a.getByText("Confirming…", { exact: true }).first().waitFor();
    if (browse) {
      await button(a, "Browse Arena").click();
      await a.waitForTimeout(400);
    }
    assert.equal((await visibleNotice(a)).length, 0, label + ": notice before the opponent joined");
    await a.evaluate(() => { window.__loadingSeen = 0; });
    await accept(b).click();

    // Both players get the notice promptly.
    for (const [name, page] of [["waiting player", a], ["joining player", b]]) {
      await page.waitForFunction(() => {
        const stage = document.getElementById("club-join-stage");
        const toast = document.getElementById("club-join-notice");
        // A bounding box exists from the first transparent frame of the
        // entrance animation. Sample the painted toast or its replacement.
        if (toast) return toast.getBoundingClientRect().width > 0 &&
          Number(getComputedStyle(toast).opacity) === 1;
        return stage && stage.getBoundingClientRect().width > 0 &&
          /Opponent found/.test(stage.textContent) && /Joining match/.test(stage.textContent);
      }, null, { timeout: 3000 });
      const boxes = await visibleNotice(page);
      assert.ok(boxes.length >= 1, label + ": " + name + " sees no notice");
      assert.equal(boxes.length, 1, label + ": " + name + " sees duplicate notices");
      const [box] = boxes;
      assert.ok(box.left >= -1 && box.right <= width + 1 && box.top >= -1 && box.bottom <= height + 1,
        label + ": " + name + " notice is clipped");
      assert.deepEqual(await headerClear(page, boxes), [], label + ": notice covers the header");
      // The toast ignores pointer events, so hit-testing cannot see it. Sample
      // its pixels instead: the mint check badge must actually be painted.
      const toast = page.locator("#club-join-notice");
      if (await toast.count()) {
        const { PNG } = createRequire(new URL("../client/package.json", import.meta.url))("pngjs");
        // The toast can unmount mid-capture once the countdown card replaces
        // the loading gate; that hand-off is fine, so only judge a stable toast.
        const image = PNG.sync.read(await page.screenshot({ clip: box, animations: "disabled" }));
        if (!(await toast.count())) {
          const stage = page.locator("#club-join-stage");
          assert.ok(await stage.isVisible(), label + ": notice vanished without a countdown");
          assert.match(await stage.innerText(), /Opponent found[\s\S]*Joining match/, label);
          continue;
        }
        let mint = 0;
        for (let i = 0; i < image.data.length; i += 4) {
          const [r, g, b] = [image.data[i], image.data[i + 1], image.data[i + 2]];
          if (g > 200 && r > 90 && r < 200 && b > 150 && b < 230) mint++;
        }
        assert.ok(mint > 200, label + ": " + name + " notice is hidden behind another layer");
      }
    }
    if (shots) {
      await a.screenshot({ path: shots + "/notice-A-" + width + "x" + height + (browse ? "-browse" : "") + ".png" });
      await b.screenshot({ path: shots + "/notice-B-" + width + "x" + height + (browse ? "-browse" : "") + ".png" });
    }
    if (!browse)
      assert.equal(await a.evaluate(() => window.__loadingSeen), 0,
        label + ": loading gate flashed for the waiting player");

    // Cancel stays reachable while the notice is up.
    await button(b, "Cancel").waitFor();

    // Once live, no notice remains on either screen.
    await Promise.all([button(a, "Leave").waitFor(), button(b, "Leave").waitFor()]);
    await a.waitForTimeout(300);
    for (const [name, page] of [["waiting player", a], ["joining player", b]]) {
      assert.equal(await page.getByText("Opponent found", { exact: true }).count(), 0,
        label + ": " + name + " still sees the notice in the live match");
      assert.equal(await page.locator("#club-join-notice").count(), 0,
        label + ": " + name + " still has the floating notice");
    }
    if (shots) {
      await a.screenshot({ path: shots + "/live-A-" + width + "x" + height + (browse ? "-browse" : "") + ".png" });
      await b.screenshot({ path: shots + "/live-B-" + width + "x" + height + (browse ? "-browse" : "") + ".png" });
    }
    console.log("Passed join notice at " + label);
  } catch (error) {
    await a.screenshot({ path: "failure-join-notice-A-" + width + ".png" }).catch(() => {});
    await b.screenshot({ path: "failure-join-notice-B-" + width + ".png" }).catch(() => {});
    throw error;
  } finally {
    await Promise.all([a.context().close(), b.context().close()]);
  }
}

try {
  await check(1280, 800, false);
  await check(390, 844, false);
  await check(844, 390, false);
  await check(390, 844, true);
} finally {
  await browser.close();
}
