// Feedback #135: the Turbo Rush garage in the exported app, with real key and touch input. The
// wallet here is a stand-in with the server's rules; backend/tests/test_garage.py covers the real one.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdirSync, readFileSync } from "node:fs";
import { resolve, sep } from "node:path";
import { CARS } from "../client/src/garage/catalog.ts";
import { gameCatalog } from "./game-catalog-fixture.mjs";
import { runScenarios } from "./browser-suite-pool.mjs";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright");
const { PNG } = createRequire(new URL("../client/package.json", import.meta.url))("pngjs");
const web = resolve(import.meta.dirname, "../web");
const build = JSON.parse(readFileSync(resolve(web, "build-info.json"), "utf8"));
const site = "https://arena.test";
const views = [
  { name: "desktop", viewport: { width: 1280, height: 800 }, touch: false },
  { name: "phone", viewport: { width: 390, height: 844 }, touch: true },
  { name: "small-phone", viewport: { width: 320, height: 568 }, touch: true },
  { name: "landscape", viewport: { width: 844, height: 390 }, touch: true },
];
// Set GARAGE_SHOTS to a folder to keep a picture of every checked screen.
const shots = process.env.GARAGE_SHOTS;
if (shots) mkdirSync(shots, { recursive: true });
const only = process.env.GARAGE_VIEWS?.split(",");

function serve(wallet) {
  const garage = () => ({ balance: wallet.balance, equipped: wallet.equipped, owned: wallet.owned, cars: CARS.map(({ id, cost, multiplier }) => ({ id, cost, multiplier })) });
  return async route => {
    const request = route.request(), url = new URL(request.url()), path = url.pathname;
    if (url.origin !== site) return route.abort();
    if (path === "/api/version") return route.fulfill({ json: build });
    if (path === "/api/games/status") return route.fulfill({ json: gameCatalog() });
    if (path === "/api/me") return route.fulfill({ status: 401, json: {} });
    if (path.endsWith("/leaderboard")) return route.fulfill({ json: [] });
    if (path === "/api/wallet/boosts") return route.fulfill({ json: { catalog: {} } });
    if (path === "/api/wallet/turbo/garage") return route.fulfill({ json: garage() });
    if (path === "/api/wallet/turbo/garage/buy") {
      const { car: id, shown_cost } = request.postDataJSON();
      wallet.buys.push(id);
      const car = CARS.find(item => item.id === id);
      assert.equal(shown_cost, car.cost);
      if (!wallet.owned.includes(id)) {
        wallet.balance -= car.cost;
        wallet.owned.push(id);
      }
      wallet.equipped = id;
      // The first reply is lost after the server has charged, so the player has to try again.
      if (wallet.buys.length === 1) return route.abort();
      return route.fulfill({ json: garage() });
    }
    if (path === "/api/wallet/turbo/garage/drive") {
      wallet.equipped = request.postDataJSON().car;
      return route.fulfill({ json: garage() });
    }
    if (path.startsWith("/api/wallet")) return route.fulfill({ json: { balance: wallet.balance, badges: [], newly_earned: [], newly_completed: [], challenges: [], history: [] } });
    if (path.startsWith("/api/")) return route.fulfill({ json: {} });
    const file = resolve(web, path === "/" ? "index.html" : "." + decodeURIComponent(path));
    if (!file.startsWith(web + sep)) return route.abort();
    return route.fulfill({ path: file }).catch(() => route.abort().catch(() => {}));
  };
}

/** Share of strongly yellow and strongly red pixels where the parked car stands. */
async function carColours(page) {
  const png = PNG.sync.read(await page.locator("#turbo-stage canvas").screenshot());
  let yellow = 0, red = 0;
  for (let i = 0; i < png.data.length; i += 4) {
    const [r, g, b] = png.data.subarray(i, i + 3);
    if (r > 150 && g > r * 0.55 && b < g * 0.45) yellow++;
    if (r > 110 && g < r * 0.3 && b < r * 0.35) red++;
  }
  return { yellow, red };
}

async function check(browser, { name, viewport, touch }) {
  const wallet = { balance: 300, equipped: "coaster", owned: ["coaster"], buys: [] };
  const context = await browser.newContext({ viewport, hasTouch: touch, isMobile: touch, serviceWorkers: "block" });
  const page = await context.newPage();
  page.setDefaultTimeout(45000);
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await context.routeWebSocket("**/*", socket => socket.close());
  await page.route("**/*", serve(wallet));
  await page.addInitScript(() => {
    localStorage.setItem("mini-basketball-name", "GarageTester");
    localStorage.setItem("arena-continue-as-guest", "1");
    localStorage.setItem("mini-basketball-cookie-choice", "declined");
    localStorage.setItem("arena_graphics_quality", "low");
  });
  const press = locator => touch ? locator.tap() : locator.click();
  const button = label => page.getByRole("button", { name: label, exact: true });
  const shot = async label => { if (shots) await page.screenshot({ path: `${shots}/${name}-${label}.png` }); };
  const garage = page.locator("#turbo-garage"), open = page.locator("#turbo-garage-open");

  /** Every control is inside the stage and nothing else covers its middle. */
  const reachable = async (locator, label) => {
    // Only the car list may scroll. Anything else has to fit as it is.
    if (await locator.evaluate(node => !!node.closest("#turbo-garage"))) await locator.scrollIntoViewIfNeeded();
    const report = await locator.evaluate(node => {
      const box = node.getBoundingClientRect(), stage = document.getElementById("turbo-stage").getBoundingClientRect();
      const top = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
      return { inside: box.left >= stage.left - 1 && box.right <= stage.right + 1 && box.top >= stage.top - 1 && box.bottom <= stage.bottom + 1,
        still: document.getElementById("turbo-stage").scrollTop === 0, clear: node.contains(top), tall: box.height >= 43.5, fits: node.scrollWidth <= node.clientWidth + 1 };
    });
    assert.deepEqual(report, { inside: true, still: true, clear: true, tall: true, fits: true }, `${name}: ${label}`);
  };

  try {
    await page.goto(site);
    await press(page.locator("#arena-tile-turbo-rush"));
    await page.locator("#game-loading").waitFor({ state: "hidden" });
    await button("START RACE").waitFor();
    await reachable(button("START RACE"), "Start is out of reach");
    await reachable(open, "Garage button is out of reach");
    await shot("ready");
    const before = await carColours(page);

    // Close it each way. None of them starts a race.
    await press(open);
    await garage.waitFor();
    await press(button("Close garage"));
    await garage.waitFor({ state: "detached" });
    await press(open);
    await garage.waitFor();
    await page.keyboard.press("Escape");
    await garage.waitFor({ state: "detached" });
    await press(open);
    await garage.waitFor();
    const stage = await page.locator("#turbo-stage").boundingBox();
    const spot = [stage.x + 7, stage.y + 7];
    await (touch ? page.touchscreen.tap(...spot) : page.mouse.click(...spot));
    await garage.waitFor({ state: "detached" });
    assert.ok(await button("START RACE").isVisible(), name + ": closing the garage started a race");

    // Taps inside keep it open, and every car can be reached.
    await press(open);
    await press(page.getByText("GARAGE", { exact: true }));
    for (const label of ["Close garage", "Coaster: Driving", "Dune GT: Buy · 75 AC", "Midnight RS: Buy · 200 AC", "Solar One: Need 200 more AC"]) await reachable(button(label), label);
    const cut = await garage.evaluate(node => [...node.querySelectorAll("*")].filter(item => !item.children.length && item.textContent && (item.scrollWidth > item.clientWidth + 1 || item.scrollHeight > item.clientHeight + 1) && getComputedStyle(item).overflow === "hidden").map(item => item.textContent));
    assert.deepEqual(cut, [], name + ": cut off text");
    assert.ok(await button("Solar One: Need 200 more AC").isDisabled());
    await button("Coaster: Driving").scrollIntoViewIfNeeded();
    await shot("garage");

    // Buying takes a second tap, and a lost reply does not charge twice.
    await press(button("Dune GT: Buy · 75 AC"));
    assert.equal(wallet.buys.length, 0, name + ": one tap bought a car");
    await press(button("Dune GT: Confirm 75 AC"));
    await garage.getByText("you won't be charged twice").waitFor();
    await press(button("Dune GT: Buy · 75 AC"));
    await press(button("Dune GT: Confirm 75 AC"));
    await button("Dune GT: Driving").waitFor();
    assert.equal(await page.locator("#turbo-garage-balance").innerText(), "225 AC");
    assert.equal(wallet.balance, 225);
    await shot("bought");

    // Change car and back.
    await press(button("Coaster: Drive"));
    await button("Coaster: Driving").waitFor();
    await press(button("Dune GT: Drive"));
    await button("Dune GT: Driving").waitFor();
    await press(button("Close garage"));
    await garage.waitFor({ state: "detached" });
    await open.getByText("Dune GT x1.1").waitFor();

    // The parked car is repainted, even though the idle start screen does not keep drawing.
    // On a phone the start card covers the car.
    await page.waitForTimeout(1000);
    const after = await carColours(page);
    if (name === "desktop") assert.ok(after.yellow > before.yellow && after.red < before.red, `${name}: the car was not repainted ${JSON.stringify({ before, after })}`);
    await shot("repainted");

    // One life, so that the first crash reaches the results screen.
    await press(page.locator("#hardcore-toggle"));
    // Match the Hardcore fixture so traffic hits the starting lane on the first row.
    await page.evaluate(() => { Math.random = () => 0; });
    if (touch) await press(button("START RACE"));
    else await page.keyboard.press("Space");
    await page.locator("#turbo-car-bonus").getByText("CAR x1.1").waitFor();
    await page.locator("#arena-boosts").waitFor();
    assert.equal(await open.count(), 0, name + ": the garage can be opened during a race");
    await shot("race");

    // The results screen offers the garage too, with everything in view.
    await page.locator("#turbo-gameover").waitFor({ timeout: 150000 });
    await reachable(page.locator("#turbo-track-select"), "Track selector on results");
    for (const [target, label] of [[button("PLAY AGAIN"), "Play again"], [page.locator("#hardcore-toggle"), "Hardcore lever"], [open, "Garage on results"]]) await reachable(target, label);
    const over = await page.locator("#turbo-gameover").evaluate(node => {
      const stage = document.getElementById("turbo-stage").getBoundingClientRect();
      return [...node.children].every(item => { const box = item.getBoundingClientRect(); return box.top >= stage.top - 1 && box.bottom <= stage.bottom + 1; });
    });
    assert.ok(over, name + ": the results screen is clipped");
    await shot("results");
    await press(open);
    await press(button("Coaster: Drive"));
    await button("Coaster: Driving").waitFor();
    await press(button("Close garage"));
    await garage.waitFor({ state: "detached" });
    assert.ok(await page.locator("#turbo-gameover").isVisible(), name + ": the garage left the results screen");
    assert.deepEqual(errors, []);
    console.log(name + ": passed");
  } catch (error) {
    await page.screenshot({ path: `failure-garage-${name}.png` }).catch(() => {});
    console.error(name + ": " + error.message, errors);
    process.exitCode = 1;
  } finally {
    await context.close();
  }
}

const browser = await chromium.launch({ args: ["--enable-unsafe-swiftshader", "--use-angle=swiftshader", "--ignore-gpu-blocklist"] });
try {
  await runScenarios(views.filter(view => !only || only.includes(view.name)), view => check(browser, view));
} finally {
  await browser.close();
}
