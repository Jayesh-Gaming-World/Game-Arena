// Feedback #141: the common scenic track and distance dial remain correct even off-camera.
// Feedback #139: the near-miss streak fits the HUD on every screen.
// Feedback #127: two real players race on the same Turbo Rush road and see each other's car.
// Run against a disposable local server: node tools/turbo-live.browser.mjs http://127.0.0.1:8122
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { writeFileSync } from "node:fs";

const site = new URL(process.argv[2] ?? "http://127.0.0.1:8122");
assert.ok(["127.0.0.1", "localhost"].includes(site.hostname) && site.port && site.port !== "8000",
  "Use a separate test server and database.");
const shots = process.env.TURBO_SHOTS;
const { chromium } = createRequire(import.meta.url)("playwright");
const launch = () => chromium.launch({
  args: ["--enable-unsafe-swiftshader", "--use-angle=swiftshader", "--ignore-gpu-blocklist"],
});
const button = (page, name) => page.getByRole("button", { name, exact: true }).first();
const errors = [];

async function player(browser, name, viewport, touch) {
  const page = await browser.newPage({ viewport, hasTouch: touch, isMobile: touch });
  page.setDefaultTimeout(15000);
  page.on("pageerror", error => errors.push(name + ": " + error.message));
  page.on("response", async reply => {
    if (reply.status() >= 500) errors.push(name + ": " + reply.status());
    if (!reply.url().endsWith("/turbo_rush/queue")) return;
    // Kept for failure reports: what the server last told this player, and when.
    const { phase, seconds, waitingForLoad, cancelled, gone, left, rivalCar } = await reply.json().catch(() => ({}));
    page.lastPoll = { at: new Date().toISOString().slice(11, 19), status: reply.status(), phase, seconds, waitingForLoad, cancelled, gone, left, rivalCar: !!rivalCar };
  });
  await page.addInitScript(() => {
    localStorage.setItem("mini-basketball-cookie-choice", "declined");
    localStorage.setItem("mini-basketball-name", "Racer");
    localStorage.setItem("arena-continue-as-guest", "1");
    localStorage.setItem("arena_graphics_quality", "low");
  });
  await page.goto(site.href, { waitUntil: "domcontentloaded" });
  await button(page, "Game Arena").waitFor({ timeout: 1000 }).catch(() => {});
  await page.locator("#arena-tile-turbo-rush").click();
  // A match is cancelled unless both players load within a minute, and software WebGL is slow to
  // load. Finish that first, so the test measures the race and not the runner.
  await page.locator("#game-loading").waitFor({ state: "hidden", timeout: 90000 });
  await button(page, "Find opponent").click();
  return page;
}

const metres = text => {
  if (/alongside/.test(text)) return 0;
  const [, value, side] = text.match(/Rival (\d+) m (ahead|behind)/) ?? assert.fail("Unexpected gap: " + text);
  return side === "ahead" ? +value : -value;
};
const gap = async page => metres(await page.locator("#turbo-rival-gap").getAttribute("aria-label"));
async function until(check, message, ms = 20000) {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await check().catch(() => undefined);
    if (value) return value;
    if (Date.now() > deadline) assert.fail(message);
    await new Promise(resolve => setTimeout(resolve, 150));
  }
}

async function race(label, sizes, toTheEnd) {
  // A browser each, so neither tab is treated as a background tab.
  const browsers = await Promise.all([launch(), launch()]);
  const pages = [];
  try {
    pages.push(await player(browsers[0], label + "-one", ...sizes[0]));
    pages.push(await player(browsers[1], label + "-two", ...sizes[1]));
    const [one, two] = pages;
    await Promise.all(pages.map(page => button(page, "Join Turbo Rush").click()));
    await Promise.all(pages.map(page => page.locator("#turbo-rival-gap").waitFor({ timeout: 60000 })));

    const trackNames = await Promise.all(pages.map(page => page.locator("#turbo-current-track").innerText()));
    assert.ok(["Sunset Coast", "Alpine Pass", "Desert Canyon", "Neon City"].includes(trackNames[0]), "No online scenic track");
    assert.equal(trackNames[0], trackNames[1], "The two players raced on different tracks");
    for (const page of pages) {
      assert.equal(await page.locator("#turbo-track-select").count(), 0, "Solo track selector available during an online race");
      await page.locator("#turbo-rival-dial").waitFor();
    }

    // The gap must fit inside the stage without covering other HUD panels.
    for (const page of pages) {
      const { width, height } = page.viewportSize();
      // A live gap may unmount between locator resolution and evaluation when
      // an aged rival pose is hidden. Resolve a connected, visible gap inside
      // the same browser task as both measurements. No geometry is skipped:
      // the existing 15s page timeout fails if no such DOM snapshot exists.
      const measurement = await page.waitForFunction(() => {
        const label = document.getElementById("turbo-rival-gap");
        const mine = label?.parentElement;
        if (!label?.isConnected || !mine?.parentElement) return false;
        const box = label.getBoundingClientRect().toJSON();
        if (box.width <= 0 || box.height <= 0 || getComputedStyle(label).visibility !== "visible") return false;
        // Measure with a long gap, then let the next update restore the text.
        const text = label.firstChild ?? label;
        const now = text.textContent;
        text.textContent = now.replace(/level|alongside|\d+/, "1230");
        const a = mine.getBoundingClientRect();
        const overlaps = [...mine.parentElement.children].some(other => {
          const b = other.getBoundingClientRect();
          return other !== mine && a.left < b.right - 1 && b.left < a.right - 1;
        });
        text.textContent = now;
        return { box, clash: overlaps };
      }, undefined, { timeout: 15000 });
      const { box, clash } = await measurement.jsonValue();
      await measurement.dispose();
      assert.ok(box.x >= 0 && box.y >= 0 && box.x + box.width <= width && box.y + box.height <= height, "Gap is clipped");
      assert.equal(clash, false, label + ": the gap overlaps another HUD panel");
    }

    // One player brakes, so the other pulls ahead. Both screens must agree.
    await two.keyboard.down("ArrowDown");
    await until(async () => (await gap(two)) >= 40, "The faster car did not pull ahead");
    if (shots) await Promise.all(pages.map((page, i) => page.screenshot({ path: `${shots}/${label}-${i + 1}.png` })));
    // Then both brake. At half speed neither catches the traffic, so nobody wrecks, and the gap
    // holds still long enough for a slow runner to read both screens.
    await one.keyboard.down("ArrowDown");
    await until(async () => {
      const [a, b] = await Promise.all(pages.map(gap));
      return a < 0 && b > 0 && Math.abs(a + b) <= 30;
    }, "The two screens disagree about the gap");

    // Keep the full unmodified desktop race for score/results verification.
    // On the shorter mobile run, apply a large position offset *only* to each
    // client's receipt of the actual remote pose. The server, clock, scores and
    // real drivers remain untouched; this removes the risk of waiting for a huge
    // genuine gap while one driver crashes or the match times out.
    if (!toTheEnd) {
      let omitRival = false;
      const offsets = [-1500, 1500];
      await Promise.all(pages.map((page, i) => page.route("**/api/club/turbo_rush/queue", async route => {
        const response = await route.fetch();
        if (!response.ok()) return route.fulfill({ response });
        const body = await response.json();
        if (body.rivalCar) {
          if (omitRival) body.rivalCar = null;
          else body.rivalCar.s += offsets[i];
        }
        return route.fulfill({ response, json: body });
      })));
      for (const [i, page] of pages.entries()) {
        await until(async () => {
          const value = await gap(page);
          if (i === 0 ? value > -1000 : value < 1000) return false;
          const marker = await page.locator("#turbo-rival-marker").evaluate(el => {
            const marker = el.getBoundingClientRect(), rail = el.parentElement.getBoundingClientRect();
            return { ratio: (marker.left + marker.width / 2 - rail.left) / rail.width,
              contained: marker.left >= rail.left - 1 && marker.right <= rail.right + 1 };
          });
          return marker.contained && (i === 0 ? marker.ratio < 0.1 : marker.ratio > 0.9);
        }, "Off-camera gap/marker missing or pointing in the wrong direction");
      }
      if (shots) await Promise.all(pages.map((page, i) => page.screenshot({ path: `${shots}/far-gap-${i + 1}.png` })));
      omitRival = true;
      // Wait for the stale pose to stop displaying; race itself should be live.
      await Promise.all(pages.map(async page => {
        await page.locator("#turbo-rival-gap").waitFor({ state: "hidden", timeout: 20000 });
        assert.equal(await page.locator("#turbo-rival-dial").count(), 0, "Stale rival left a dial visible");
        assert.ok(await page.locator("#turbo-hull").isVisible(), "Race ended before stale pose verification");
      }));
    }

    if (toTheEnd) {
      // Both cars last until time runs out. The two results must mirror each other.
      const results = await Promise.all(pages.map(async page => {
        const bar = page.locator("#duel-score");
        await bar.getByText("Final", { exact: true }).waitFor({ timeout: 110000 });
        const [, mine, theirs] = (await bar.innerText()).match(/You (\d+)\s*–\s*(\d+)\s*Rival/);
        return [+mine, +theirs];
      }));
      assert.deepEqual(results[0], [...results[1]].reverse(), "The two results differ");
      assert.ok(results[0].every(score => score > 0));
      for (const page of pages) {
        assert.equal(await page.locator("#turbo-rival-gap").count(), 0, "The gap outlived the race");
        assert.equal(await page.locator("#turbo-rival-dial").count(), 0, "The dial outlived the race");
      }
    }
    console.log(label + ": passed");
  } catch (error) {
    // Report the cause first: a busy page can also fail to take its screenshot.
    console.error(label + ": " + error.message);
    for (const [i, page] of pages.entries()) {
      const seen = await Promise.race([
        page.evaluate(() => document.body.innerText.replace(/\s+/g, " ").slice(0, 400)),
        new Promise(resolve => setTimeout(resolve, 5000, "page did not answer")),
      ]).catch(problem => problem.message);
      console.error(`  player ${i + 1}: ${JSON.stringify(page.lastPoll)} ${seen}`);
    }
    await Promise.allSettled(pages.map(async (page, i) => writeFileSync(`failure-turbo-${label}-${i + 1}.png`, await page.screenshot())));
    throw new Error(label + ": " + error.message, { cause: error });
  } finally {
    await Promise.all(browsers.map(browser => browser.close()));
  }
}

// Start a solo race on a long streak and check that its label is readable and clear of other panels.
async function streakHud(browser, label, [viewport, touch]) {
  const page = await browser.newPage({ viewport, hasTouch: touch, isMobile: touch, serviceWorkers: "block" });
  page.setDefaultTimeout(30000);
  page.on("pageerror", error => errors.push(label + ": " + error.message));
  await page.addInitScript(() => {
    localStorage.setItem("mini-basketball-cookie-choice", "declined");
    localStorage.setItem("mini-basketball-name", "Racer");
    localStorage.setItem("arena-continue-as-guest", "1");
    localStorage.setItem("arena_graphics_quality", "low");
  });
  let changed = false;
  await page.route("**/*.js", async route => {
    const reply = await route.fetch();
    const code = await reply.text();
    const body = code.replace(/streak:0,streakTime:0/, "streak:100,streakTime:60");
    changed ||= body !== code;
    await route.fulfill({ response: reply, body });
  });
  try {
    await page.goto(site.href, { waitUntil: "domcontentloaded" });
    await page.locator("#arena-tile-turbo-rush").click();
    await page.locator("#game-loading").waitFor({ state: "hidden" });
    await button(page, "START RACE").click();
    const streak = page.locator("#turbo-streak");
    await streak.waitFor();
    assert.ok(changed, "The build no longer matches the streak fixture");
    assert.equal(await streak.getAttribute("aria-label"), "Score times 1.5, 100 near misses in a row");
    // A long score, as late in a good run.
    const problem = await streak.evaluate(el => {
      const panel = el.parentElement;
      panel.children[1].textContent = "128450";
      const a = panel.getBoundingClientRect();
      if (el.scrollWidth > el.clientWidth + 1) return "label is cut off";
      const stage = document.querySelector("#turbo-stage").getBoundingClientRect();
      if (a.left < stage.left || a.top < stage.top) return "panel leaves the stage";
      // The score panel shares a column with the Hardcore badge. Compare it with the other columns.
      const column = panel.parentElement;
      return [...column.parentElement.children].some(other => {
        const b = other.getBoundingClientRect();
        return other !== column && a.left < b.right - 1 && b.left < a.right - 1;
      }) ? "panel overlaps another" : "";
    });
    if (shots) await page.screenshot({ path: `${shots}/streak-${label}.png` });
    assert.equal(problem, "", label);
    console.log("streak " + label + ": passed");
  } catch (error) {
    writeFileSync(`failure-streak-${label}.png`, await page.screenshot());
    throw error;
  } finally {
    await page.close();
  }
}

const desktop = [{ width: 1280, height: 800 }, false];
const phone = [{ width: 390, height: 844 }, true];
const landscape = [{ width: 844, height: 390 }, true];
const solo = await launch();
try {
  await streakHud(solo, "desktop", desktop);
  await streakHud(solo, "phone", phone);
  await streakHud(solo, "landscape", landscape);
} finally {
  await solo.close();
}
// One after another: a waiting player is matched with whoever queues next.
await race("mobile", [phone, landscape], false);
// Drawing one full desktop is enough for a runner without a GPU.
await race("desktop", [desktop, landscape], true);
assert.deepEqual(errors, []);
