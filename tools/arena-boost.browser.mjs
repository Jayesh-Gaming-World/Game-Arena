// Feedback #137: Developer > Arena Boost in the exported app, with a deterministic mocked API.
// Checks layout, targets, labels, saving and the in-game price on desktop 1280x800, phone 390x844 and landscape.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve, sep } from "node:path";
import { gameCatalog } from "./game-catalog-fixture.mjs";

const { chromium } = createRequire(import.meta.url)("playwright");
const web = resolve(import.meta.dirname, "../web");
const build = JSON.parse(readFileSync(resolve(web, "build-info.json"), "utf8"));
const catalogSource = readFileSync(resolve(import.meta.dirname, "../backend/app/boosts.py"), "utf8");
const site = "https://arena.test";
// Set BOOST_SHOTS to a folder to keep a picture of each screen.
const shots = process.env.BOOST_SHOTS;
if (shots) mkdirSync(shots, { recursive: true });

// The server's catalog, so the page is checked with every boost that exists.
const prices = Object.fromEntries([...catalogSource.match(/^PRICES_AC = \{(.*)\}$/m)[1].matchAll(/"(\w+)": (\d+)/g)].map(m => [m[1], Number(m[2])]));
const defaults = [...catalogSource.match(/^CATALOG[^\n]*\{\n([\s\S]*?)\n\}/m)[1].matchAll(/"(\w+)": \(([^)]*)\)/g)]
  .flatMap(([, game, list]) => [...list.matchAll(/"(\w+)"/g)].map(([, boost]) => ({ game, boost, default_cost: prices[boost] })));

async function run(browser, { tag, viewport, mobile }) {
  const context = await browser.newContext({
    viewport, isMobile: mobile, hasTouch: mobile, serviceWorkers: "block", reducedMotion: "reduce",
  });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", error => errors.push(String(error)));
  const overrides = {};
  const saves = [];
  let failSave = false;
  const listing = () => ({
    min: 1, max: 200, step: 1,
    boosts: defaults.map(item => ({ ...item, cost: overrides[item.game + "/" + item.boost] ?? item.default_cost })),
  });
  await page.addInitScript(() => {
    localStorage.setItem("mini-basketball-name", "ArenaTester");
    localStorage.setItem("arena-continue-as-guest", "1");
    localStorage.setItem("mini-basketball-cookie-choice", "declined");
  });
  await page.route("**/*", async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== site) return route.abort();
    const path = url.pathname;
    if (path.startsWith("/api/")) {
      if (path === "/api/version") return route.fulfill({ json: build });
      if (path === "/api/games/status") return route.fulfill({ json: gameCatalog() });
      if (path === "/api/me") return route.fulfill({ json: { display_name: "jayeshVenkat", provider: "google", games_played: 0, best_score: 0, average_score: 0, progress_scope: "x", is_dev: true } });
      if (path === "/api/dev/boosts") {
        if (request.method() === "PUT") {
          if (failSave) return route.fulfill({ status: 500, json: { detail: "boom" } });
          const { changes } = request.postDataJSON();
          saves.push(changes);
          for (const change of changes) {
            const key = change.game + "/" + change.boost;
            if (change.cost === null) delete overrides[key]; else overrides[key] = change.cost;
          }
        }
        return route.fulfill({ json: listing() });
      }
      if (path === "/api/wallet/boosts") {
        const catalog = {};
        for (const item of listing().boosts) (catalog[item.game] ??= []).push({ boost: item.boost, cost: item.cost, cap: 1 });
        return route.fulfill({ json: { balance: 500, catalog, history: [] } });
      }
      if (path.endsWith("/leaderboard")) return route.fulfill({ json: [] });
      if (path.startsWith("/api/wallet")) return route.fulfill({ json: { balance: 500, badges: [], newly_earned: [], newly_completed: [], challenges: [] } });
      return route.fulfill({ json: {} });
    }
    const file = resolve(web, path === "/" ? "index.html" : "." + decodeURIComponent(path));
    if (!file.startsWith(web + sep)) return route.abort();
    return route.fulfill({ path: file }).catch(() => route.abort().catch(() => {}));
  });
  const shot = async name => { if (shots) await page.screenshot({ path: shots + "/" + tag + "-" + name + ".png" }); };

  try {
    await page.goto(site + "/", { waitUntil: "networkidle" });
    await page.locator("#arena-developer").click();
    const tool = page.getByRole("button", { name: "Arena Boost", exact: true });
    await tool.waitFor();
    assert((await tool.boundingBox()).height >= 44, tag + ": Arena Boost button is too small");
    await page.waitForTimeout(2000);
    await shot("developer-menu");
    await tool.click();

    const root = page.locator("#dev-arena-boost");
    await root.locator("li").first().waitFor();
    assert.equal(await root.locator("li").count(), defaults.length, tag + ": every boost is listed");
    assert.equal(await root.getByRole("slider").count(), defaults.length);
    await page.waitForTimeout(500);
    await shot("arena-boost");

    // No horizontal overflow, clipped text or overlapping controls; every target is at least 44px.
    const report = await page.evaluate(() => {
      const root = document.getElementById("dev-arena-boost");
      const scroll = root.querySelector(".devboost-scroll");
      const problems = [];
      if (root.scrollWidth > root.clientWidth || scroll.scrollWidth > scroll.clientWidth) problems.push("horizontal overflow");
      for (const node of root.querySelectorAll("button, select, input")) {
        const r = node.getBoundingClientRect();
        if (r.width < 44 || r.height < 44) problems.push("small target " + (node.getAttribute("aria-label") || node.textContent) + " " + r.width + "x" + r.height);
        if (r.left < 0 || r.right > innerWidth) problems.push("off screen " + node.textContent);
      }
      for (const row of root.querySelectorAll("li, .devboost-foot")) {
        const parts = [...row.children].map(node => node.getBoundingClientRect());
        parts.forEach((a, i) => parts.slice(i + 1).forEach(b => {
          if (a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1) problems.push("overlap in " + row.textContent);
        }));
        for (const node of row.querySelectorAll("*")) {
          if (node.clientWidth && node.scrollWidth > node.clientWidth + 1 && node.tagName !== "INPUT") problems.push("clipped " + node.textContent);
        }
      }
      const foot = root.querySelector(".devboost-foot").getBoundingClientRect();
      if (foot.bottom > innerHeight) problems.push("footer below the screen");
      return problems;
    });
    assert.deepEqual(report, [], tag);

    const row = root.locator('li[data-boost="basketball/power_boost"]');
    const slider = root.getByRole("slider", { name: "Fast Hoops Hot Hand AC cost" });
    const saveButton = root.getByRole("button", { name: "Save changes" });
    assert(await saveButton.isDisabled());
    // Every boost starts at the 1 AC minimum.
    for (const item of await root.getByRole("slider").all()) {
      assert.deepEqual([await item.getAttribute("min"), await item.getAttribute("step"), await item.inputValue()], ["1", "1", "1"], tag);
    }
    assert((await root.locator(".devboost-cost").allInnerTexts()).every(text => text === "1 AC"), tag + ": every price reads 1 AC");
    // Keyboard: one step per arrow, End for the maximum.
    await slider.focus();
    await page.keyboard.press("ArrowRight");
    assert.equal(await slider.getAttribute("aria-valuetext"), "2 AC");
    await page.keyboard.press("Home");
    assert.equal(await row.locator("output").innerText(), "1 AC");
    await page.keyboard.press("End");
    assert.equal(await row.locator("output").innerText(), "200 AC");
    // Pointer: a press in the middle of the track.
    const box = await slider.boundingBox();
    if (mobile) await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
    else await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    const middle = Number(await slider.inputValue());
    assert(middle > 80 && middle < 130, tag + ": pointer set " + middle);
    await slider.fill("75");
    await root.getByText("1 unsaved change", { exact: true }).waitFor();
    await shot("arena-boost-edited");

    // A failed save keeps the change, and so does leaving and coming back.
    failSave = true;
    await saveButton.click();
    await root.getByRole("alert").getByText("Your changes are still here").waitFor();
    failSave = false;
    await page.keyboard.press("Escape");
    await tool.click();
    await slider.waitFor();
    assert.equal(await slider.inputValue(), "75", tag + ": unsaved change kept");

    await saveButton.click();
    await root.getByText("Saved 1 price. It is live now.").waitFor();
    assert.deepEqual(saves.at(-1), [{ game: "basketball", boost: "power_boost", cost: 75 }]);
    assert((await row.innerText()).includes("Default 1 AC · Live 75 AC"));
    await shot("arena-boost-saved");

    // The saved price survives a reload and is what the Boosts bar shows in the game.
    await page.reload({ waitUntil: "networkidle" });
    await page.locator("#arena-developer").click();
    await tool.click();
    await slider.waitFor();
    assert.equal(await slider.inputValue(), "75", tag + ": persisted");
    await root.getByRole("combobox").selectOption("basketball");
    assert.equal(await root.locator("li").count(), 2, tag + ": filtered by game");
    await root.getByRole("button", { name: "Close developer tools" }).click();
    const tile = page.locator("#arena-tile-basketball");
    await tile.scrollIntoViewIfNeeded();
    await tile.click();
    await page.locator("#game-loading").waitFor({ state: "hidden" });
    const start = page.getByRole("button", { name: "Start game", exact: true });
    if (await start.count()) await start.click();
    await page.locator('#arena-boosts [data-boost="power_boost"]').getByText("75 AC", { exact: true }).waitFor();
    await shot("in-game-price");

    // Reset all, then save, restores the default.
    await page.goto(site + "/", { waitUntil: "networkidle" });
    await page.locator("#arena-developer").click();
    await tool.click();
    await slider.waitFor();
    await root.getByRole("button", { name: "Reset all" }).click();
    assert.equal(await slider.inputValue(), "1");
    assert((await root.locator(".devboost-cost").allInnerTexts()).every(text => text === "1 AC"), tag + ": Reset all shows 1 AC");
    await saveButton.click();
    await root.getByText("Saved 1 price. It is live now.").waitFor();
    assert.deepEqual(saves.at(-1), [{ game: "basketball", boost: "power_boost", cost: null }]);
    await shot("arena-boost-reset");
    assert.deepEqual(errors, []);
    console.log(tag + ": passed");
  } catch (error) {
    writeFileSync("failure-arena-boost-" + tag + ".png", await page.screenshot());
    throw error;
  } finally {
    await context.close();
  }
}

const browser = await chromium.launch({ args: ["--enable-unsafe-swiftshader", "--use-angle=swiftshader", "--ignore-gpu-blocklist"] });
try {
  for (const view of [
    { tag: "desktop", viewport: { width: 1280, height: 800 }, mobile: false },
    { tag: "phone", viewport: { width: 390, height: 844 }, mobile: true },
    { tag: "landscape", viewport: { width: 844, height: 390 }, mobile: true },
  ]) await run(browser, view);
} finally {
  await browser.close();
}
