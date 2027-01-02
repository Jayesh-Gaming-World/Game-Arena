// Feedback #129: centralized shop and owned inventory in the exported lobby.
// All network traffic is intercepted. The real garage transaction, authorization
// and ownership rules are independently covered by backend/tests/test_garage.py.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { resolve, sep } from "node:path";
import { CARS } from "../client/src/garage/catalog.ts";
import { gameCatalog } from "./game-catalog-fixture.mjs";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright");
const { PNG } = createRequire(new URL("../client/package.json", import.meta.url))("pngjs");
const web = resolve(import.meta.dirname, "../web");
const build = JSON.parse(readFileSync(resolve(web, "build-info.json"), "utf8"));
const site = "https://arena.test";
const views = [
  { name: "desktop", viewport: { width: 1280, height: 800 }, touch: false, account: true },
  { name: "phone", viewport: { width: 390, height: 844 }, touch: true, account: false },
  { name: "small-phone", viewport: { width: 320, height: 568 }, touch: true, account: true },
  { name: "landscape", viewport: { width: 844, height: 390 }, touch: true, account: false },
];
const only = process.env.SHOP_VIEWS?.split(",");
const walletOnly = process.argv.includes("--wallet");
const garageUrl = "/api/wallet/turbo/garage";

function serve(wallet, account) {
  const state = () => ({ balance: wallet.balance, equipped: wallet.equipped, owned: wallet.owned, cars: wallet.cars });
  return async route => {
    const request = route.request(), url = new URL(request.url()), path = url.pathname;
    if (url.origin !== site) return route.abort();
    if (path === "/api/version") return route.fulfill({ json: build });
    if (path === "/api/me") return account
      ? route.fulfill({ json: { display_name: "ShopTester", provider: "google", progress_scope: "shop-fixture", games_played: 0, best_score: 0, average_score: 0, gamer_id: "ShopTester" } })
      : route.fulfill({ status: 401, json: {} });
    if (path === "/api/games/status") return route.fulfill({ json: gameCatalog() });
    if (path.startsWith(garageUrl)) {
      const headers = await request.allHeaders();
      const authorized = account ? headers.cookie?.includes("mb_session=shop-browser-fixture") && !headers["x-guest-id"] : !!headers["x-guest-id"];
      if (!authorized) {
        wallet.unauthorized++;
        return route.fulfill({ status: 401, json: { detail: "Missing fixture wallet owner" } });
      }
      if (path === garageUrl) {
        wallet.reads++;
        if (wallet.reads === 1) return route.fulfill({ status: 503, json: { detail: "Fixture temporarily unavailable" } });
        return route.fulfill({ json: state() });
      }
      if (path === garageUrl + "/buy") {
        const { car: id, shown_cost } = request.postDataJSON();
        wallet.buys.push({ id, shown_cost });
        const car = wallet.cars.find(item => item.id === id);
        if (id === "dune_gt" && shown_cost === 75) {
          // The catalog changed after confirmation. The rejected purchase must not
          // debit AC and the new price needs explicit confirmation again.
          car.cost = 80;
          return route.fulfill({ status: 409, json: { detail: "The price is now 80 AC. Tap again to buy." } });
        }
        if (!car || shown_cost !== car.cost) return route.fulfill({ status: 409, json: { detail: "Price changed" } });
        if (!wallet.owned.includes(id)) {
          if (wallet.balance < car.cost) return route.fulfill({ status: 402, json: { detail: "Not enough AC" } });
          wallet.balance -= car.cost;
          wallet.owned.push(id);
          wallet.charges.push(id);
        }
        wallet.equipped = id;
        // The charge succeeds but the first reply for this car is lost.
        if (id === "midnight_rs" && wallet.buys.filter(item => item.id === id).length === 1) return route.abort();
        return route.fulfill({ json: state() });
      }
      if (path === garageUrl + "/drive") {
        const { car } = request.postDataJSON();
        if (!wallet.owned.includes(car)) return route.fulfill({ status: 403, json: { detail: "Not owned" } });
        wallet.equipped = car;
        wallet.equips.push(car);
        return route.fulfill({ json: state() });
      }
    }
    if (path === "/api/wallet/boosts") return route.fulfill({ json: { catalog: {}, history: [] } });
    if (path.startsWith("/api/wallet")) return route.fulfill({ json: { currency: "AC", currency_name: "Arena Currency", balance: wallet.balance, badges: [], newly_earned: [], newly_completed: [], challenges: [], history: [] } });
    if (path.endsWith("/leaderboard")) return route.fulfill({ json: [] });
    if (path.startsWith("/api/")) return route.fulfill({ json: {} });
    const file = resolve(web, path === "/" ? "index.html" : "." + decodeURIComponent(path));
    if (!file.startsWith(web + sep)) return route.abort();
    return route.fulfill({ path: file }).catch(() => route.abort().catch(() => {}));
  };
}

async function reachable(locator, label) {
  await locator.scrollIntoViewIfNeeded();
  const report = await locator.evaluate(node => {
    const box = node.getBoundingClientRect();
    const top = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
    return { inside: box.left >= -1 && box.right <= innerWidth + 1 && box.top >= -1 && box.bottom <= innerHeight + 1,
      clear: node.contains(top), tall: box.height >= 43.5, fits: node.scrollWidth <= node.clientWidth + 1 };
  });
  assert.deepEqual(report, { inside: true, clear: true, tall: true, fits: true }, label);
}

// Compare consecutive renders of the same stable card, independent of the animated
// lobby behind the overlay. Full-size review screenshots are also saved in CI.
async function stableCard(card, label) {
  await card.scrollIntoViewIfNeeded();
  const options = { animations: "disabled", caret: "hide" };
  const a = PNG.sync.read(await card.screenshot(options));
  const b = PNG.sync.read(await card.screenshot(options));
  assert.deepEqual([a.width, a.height], [b.width, b.height], label + ": card moves");
  let changed = 0;
  for (let i = 0; i < a.data.length; i += 4) {
    if ([0, 1, 2].some(channel => Math.abs(a.data[i + channel] - b.data[i + channel]) > 8)) changed++;
  }
  assert.ok(changed / (a.width * a.height) < 0.01, label + ": card rendering is unstable");
}

// Backdrops are pointer-only: neither Tab nor the dialog's initial focus may land on them.
async function checkBackdropFocus(page, id, label) {
  const report = await page.locator("#" + id).evaluate(node => ({
    tabStop: node.tabIndex >= 0, focused: node === document.activeElement,
  }));
  assert.deepEqual(report, { tabStop: false, focused: false }, label + ": the backdrop can receive keyboard focus");
  for (let i = 0; i < 12; i++) {
    await page.keyboard.press("Tab");
    assert.notEqual(await page.evaluate(() => document.activeElement?.id), id, label + ": Tab reached the backdrop");
  }
}

async function check(browser, { name, viewport, touch, account }) {
  const wallet = { balance: 300, equipped: "coaster", owned: ["coaster"], buys: [], charges: [], equips: [], reads: 0, unauthorized: 0,
    cars: CARS.map(({ id, cost, multiplier }) => ({ id, cost, multiplier })) };
  const context = await browser.newContext({ viewport, hasTouch: touch, isMobile: touch, serviceWorkers: "block", reducedMotion: "reduce" });
  if (account) await context.addCookies([{ url: site, name: "mb_session", value: "shop-browser-fixture", httpOnly: true, secure: true }]);
  const page = await context.newPage();
  page.setDefaultTimeout(30000);
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await context.routeWebSocket("**/*", socket => socket.close());
  await page.route("**/*", serve(wallet, account));
  // Hold the actual split bundle so even a fast runner exercises Suspense.
  const checkLoading = name === "desktop" || name === "phone";
  let releaseShop;
  const pendingShop = new Promise(resolve => { releaseShop = resolve; });
  if (checkLoading) {
    await page.route("**/ArenaShop-*.js", async route => {
      await pendingShop;
      await route.fallback();
    });
  }
  await page.addInitScript(() => {
    localStorage.setItem("mini-basketball-name", "ShopTester");
    localStorage.setItem("arena-continue-as-guest", "1");
    localStorage.setItem("mini-basketball-cookie-choice", "declined");
    localStorage.setItem("arena_graphics_quality", "low");
  });
  const press = locator => touch ? locator.tap() : locator.click();
  const dialog = page.locator("#arena-shop-dialog");
  const open = page.locator("#arena-shop-open");
  const close = page.locator("#arena-shop-close");
  const shop = page.locator("#arena-shop-tab-shop");
  const inventory = page.locator("#arena-shop-tab-inventory");
  const card = id => page.locator("#arena-shop-item-" + id);
  const action = id => page.locator("#arena-shop-action-" + id);
  const button = label => dialog.getByRole("button", { name: label, exact: true });
  const retry = page.locator("#arena-shop-retry");
  const ownerLabel = account ? "Account wallet" : "Guest wallet";
  const lobbyBalance = balance => page.getByRole("button", { name: new RegExp("^" + ownerLabel + ", " + balance + " AC") });
  const openShop = async (balance, checkReachable = false) => {
    await press(lobbyBalance(balance));
    await page.locator("#arena-ac-dialog").waitFor();
    if (checkReachable) await reachable(open, name + ": arena currency shop button");
    await press(open);
  };
  const shot = label => page.screenshot({ path: "arena-shop-" + name + "-" + label + ".png", animations: "disabled", caret: "hide" });

  try {
    await page.goto(site);
    await lobbyBalance(300).waitFor();
    if (checkLoading) {
      for (const method of ["Escape", "close", "outside"]) {
        await openShop(300, method === "Escape");
        await dialog.getByText("Loading shop…", { exact: true }).waitFor();
        assert.equal(await dialog.getAttribute("role"), "dialog");
        assert.equal(await dialog.getAttribute("aria-modal"), "true");
        if (method === "Escape") await page.keyboard.press("Escape");
        else if (method === "close") {
          await shot("loading");
          await press(close);
        } else {
          const backdrop = page.locator("#arena-shop-backdrop");
          const corner = { position: { x: 4, y: 4 } };
          if (touch) await backdrop.tap(corner);
          else await backdrop.click(corner);
        }
        await dialog.waitFor({ state: "hidden" });
        assert.equal(wallet.reads, 0, name + ": inventory requested before shop code loaded");
      }
      releaseShop();
    }
    await openShop(300, !checkLoading);
    await dialog.waitFor();
    await retry.waitFor();
    assert.equal(await dialog.locator("[id^=arena-shop-action-]").count(), 0, name + ": a failed inventory load displayed purchase controls");
    await press(retry);
    await button("Coaster: Driving").waitFor();
    for (const id of ["coaster", "dune_gt", "midnight_rs", "solar_one"]) await card(id).waitFor();
    assert.ok(await button("Solar One: Need 200 more AC").isDisabled());
    for (const [locator, label] of [[close, "close"], [shop, "shop"], [inventory, "inventory"], ...CARS.map(c => [action(c.id), c.id])]) {
      await reachable(locator, name + ": " + label);
    }
    const layout = await dialog.evaluate(node => ({
      fitsHorizontally: node.scrollWidth <= node.clientWidth + 1,
      panelFits: node.getBoundingClientRect().bottom <= innerHeight + 1 && node.getBoundingClientRect().top >= -1,
      scrollFits: document.getElementById("arena-shop-scroll").scrollWidth <= document.getElementById("arena-shop-scroll").clientWidth + 1,
    }));
    assert.deepEqual(layout, { fitsHorizontally: true, panelFits: true, scrollFits: true }, name + ": shop panel overflows");
    await card("coaster").scrollIntoViewIfNeeded();
    await page.evaluate(() => document.fonts.ready);
    await stableCard(card("coaster"), name);
    await shot("catalog");
    // Inside taps must not dismiss the dialog; inventory lists only owned cars.
    await press(inventory);
    await card("coaster").waitFor();
    assert.equal(await card("dune_gt").count(), 0);
    assert.equal(await card("solar_one").count(), 0);
    await shot("starter-inventory");
    await press(shop);
    await press(button("Dune GT: Buy · 75 AC"));
    await button("Dune GT: Confirm 75 AC").waitFor();
    assert.equal(wallet.buys.length, 0, name + ": one tap purchased a car");
    await press(button("Cancel purchase of Dune GT"));
    await button("Dune GT: Buy · 75 AC").waitFor();
    await press(button("Dune GT: Buy · 75 AC"));
    // Leaving the tab cancels a pending confirmation.
    await press(inventory);
    await press(shop);
    await button("Dune GT: Buy · 75 AC").waitFor();
    await press(button("Dune GT: Buy · 75 AC"));
    await press(button("Dune GT: Confirm 75 AC"));
    await dialog.getByText("The price is now 80 AC. Tap again to buy.", { exact: true }).waitFor();
    await button("Dune GT: Buy · 80 AC").waitFor();
    assert.equal(wallet.balance, 300, name + ": stale price charged AC");
    assert.deepEqual(wallet.buys, [{ id: "dune_gt", shown_cost: 75 }]);
    await press(button("Dune GT: Buy · 80 AC"));
    await press(button("Dune GT: Confirm 80 AC"));
    await button("Dune GT: Driving").waitFor();
    assert.equal(wallet.balance, 220);
    // Lost response after debit is reconciled by reading the server state,
    // not by blindly issuing a second purchase.
    await press(button("Midnight RS: Buy · 200 AC"));
    await press(button("Midnight RS: Confirm 200 AC"));
    await button("Midnight RS: Driving").waitFor();
    assert.equal(wallet.balance, 20);
    assert.deepEqual(wallet.charges, ["dune_gt", "midnight_rs"]);
    assert.equal(wallet.buys.filter(item => item.id === "midnight_rs").length, 1);
    await press(inventory);
    for (const id of ["coaster", "dune_gt", "midnight_rs"]) await card(id).waitFor();
    assert.equal(await card("solar_one").count(), 0);
    await press(button("Coaster: Drive"));
    await button("Coaster: Driving").waitFor();
    await press(button("Dune GT: Drive"));
    await button("Dune GT: Driving").waitFor();
    assert.deepEqual(wallet.equips, ["coaster", "dune_gt"]);
    await shot("owned-inventory");

    await press(close);
    await dialog.waitFor({ state: "hidden" });
    await lobbyBalance(20).waitFor();
    await openShop(20);
    await dialog.waitFor();
    await press(inventory);
    await button("Dune GT: Driving").waitFor();
    assert.equal(await card("solar_one").count(), 0);
    // Escape must work immediately on reopen, even with a cached inventory.
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    await openShop(20);
    await dialog.waitFor();
    const backdrop = page.locator("#arena-shop-backdrop");
    const pressOutside = async (backdrop, dialogId) => {
      const point = await backdrop.evaluate((element, dialogId) => {
        const r = element.getBoundingClientRect();
        const positions = [[r.left + 2, r.top + 2], [r.right - 2, r.top + 2], [r.left + 2, r.bottom - 2]];
        return positions.find(([x, y]) => {
          const hit = document.elementFromPoint(x, y);
          return element.contains(hit) && !document.getElementById(dialogId).contains(hit);
        });
      }, dialogId);
      assert.ok(point, name + ": no reachable backdrop");
      await (touch ? page.touchscreen.tap(...point) : page.mouse.click(...point));
    };
    await checkBackdropFocus(page, "arena-shop-backdrop", name + " Arena Shop");
    await pressOutside(backdrop, "arena-shop-dialog");
    await dialog.waitFor({ state: "hidden" });

    // The Arena Coins dialog has its own backdrop with the same rule (#211).
    const coins = page.locator("#arena-ac-dialog");
    for (const method of ["outside", "Escape", "button"]) {
      await press(lobbyBalance(20));
      // The outer modal gains its role once it has opened and starts handling Escape.
      await page.locator('[aria-modal="true"][role="dialog"]').filter({ has: coins }).waitFor();
      await checkBackdropFocus(page, "arena-ac-backdrop", name + " Arena Coins");
      if (method === "outside") await pressOutside(page.locator("#arena-ac-backdrop"), "arena-ac-dialog");
      else if (method === "Escape") await page.keyboard.press("Escape");
      else await press(coins.locator("#arena-modal-close"));
      await coins.waitFor({ state: "hidden" });
    }
    // The shop and Turbo Rush garage must be views of the very same inventory.
    // Verify the actual game consumes the chosen car; the garage regression
    // separately verifies that car's score bonus throughout a run.
    if (name === "phone") {
      await press(page.locator("#arena-tile-turbo-rush"));
      await page.locator("#game-loading").waitFor({ state: "hidden" });
      await page.getByRole("button", { name: "START RACE", exact: true }).waitFor();
      const garageOpen = page.locator("#turbo-garage-open");
      await garageOpen.getByText("Dune GT x1.1").waitFor();
      await press(garageOpen);
      const garage = page.locator("#turbo-garage");
      await garage.getByRole("button", { name: "Dune GT: Driving", exact: true }).waitFor();
      await garage.getByRole("button", { name: "Midnight RS: Drive", exact: true }).waitFor();
      await shot("garage-shared-inventory");
      await press(garage.getByRole("button", { name: "Close garage", exact: true }));

      // The shop opens over the game too, and the game picks up the car chosen there.
      for (const [id, car, label] of [["midnight_rs", "Midnight RS", "Midnight RS"], ["dune_gt", "Dune GT", "Dune GT x1.1"]]) {
        // Phones keep the in-game wallet inside Menu.
        await press(page.getByRole("button", { name: "Game menu", exact: true }));
        await openShop(20, true);
        await press(inventory);
        await press(button(car + ": Drive"));
        await button(car + ": Driving").waitFor();
        if (id === "midnight_rs") await shot("over-game");
        await press(close);
        await dialog.waitFor({ state: "hidden" });
        assert.equal(wallet.equipped, id);
        await garageOpen.getByText(label).waitFor();
      }

      // Equipment chosen in the lobby must not change a parked race's bonus.
      const gameButton = name => page.getByRole("button", { name, exact: true });
      await press(gameButton("START RACE"));
      const bonus = page.locator("#turbo-car-bonus");
      await bonus.getByText("CAR x1.1").waitFor();
      await page.locator("#arena-boosts").waitFor();
      await press(gameButton("Game Arena"));
      await press(gameButton("Pause game"));
      const resume = gameButton("Resume Turbo Rush");
      await resume.waitFor();
      await openShop(20);
      await press(inventory);
      await press(button("Midnight RS: Drive"));
      await button("Midnight RS: Driving").waitFor();
      await press(close);
      await dialog.waitFor({ state: "hidden" });
      assert.equal(wallet.equipped, "midnight_rs");
      await Promise.all([
        page.waitForResponse(response => new URL(response.url()).pathname === garageUrl
          && response.request().method() === "GET" && response.ok()),
        press(resume),
      ]);
      await bonus.getByText("CAR x1.1").waitFor();
      assert.equal(await bonus.innerText(), "CAR x1.1");
      await shot("parked-race");
    }
    assert.equal(wallet.unauthorized, 0);
    assert.deepEqual(errors, []);
    console.log(name + " (" + ownerLabel + "): passed");
  } catch (error) {
    await page.screenshot({ path: "failure-arena-shop-" + name + ".png" }).catch(() => {});
    console.error(name + ": " + error.message, errors);
    process.exitCode = 1;
  } finally {
    releaseShop();
    await context.close();
  }
}

// Feedback #291: a wallet that did not load is unknown, never "0 AC". Every wallet
// request answers 503 until `up` is set, and then reports a real zero balance.
async function checkUnknownWallet(browser, { name, viewport, touch }) {
  const label = "wallet-" + name;
  const wallet = { up: false, reads: 0 };
  const context = await browser.newContext({ viewport, hasTouch: touch, isMobile: touch, serviceWorkers: "block", reducedMotion: "reduce" });
  const page = await context.newPage();
  page.setDefaultTimeout(30000);
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await context.routeWebSocket("**/*", socket => socket.close());
  await page.route("**/*", serve({ balance: 0, owned: [], cars: [] }, false));
  const challenge = game => ({ id: game, name: game + " goal", description: "Play once.", metric: "games", reward_ac: 5,
    progress: 0, target: 1, completed: false, claimed: false, day: "2027-01-01", resets_at: "2027-01-02T08:00:00Z" });
  await page.route(url => url.pathname.startsWith("/api/wallet"), route => {
    wallet.reads++;
    if (!wallet.up) return route.fulfill({ status: 503, json: { detail: "Fixture temporarily unavailable" } });
    const today = challenge(new URL(route.request().url()).pathname.split("/")[3] ?? "hoops");
    return route.fulfill({ json: { currency: "AC", currency_name: "Arena Currency", balance: 0, badges: [],
      newly_earned: [], newly_completed: [], challenge: today, challenges: [today], history: [], catalog: {} } });
  });
  await page.addInitScript(() => {
    localStorage.setItem("mini-basketball-name", "WalletTester");
    localStorage.setItem("arena-continue-as-guest", "1");
    localStorage.setItem("mini-basketball-cookie-choice", "declined");
    localStorage.setItem("arena_graphics_quality", "low");
  });
  const press = locator => touch ? locator.tap() : locator.click();
  const button = text => page.getByRole("button", { name: text, exact: true });
  const text = value => page.getByText(value, { exact: true });
  const pill = page.locator("#arena-wallet");
  const retry = button("Retry");
  const signedOut = page.getByText(/challenges load when you are signed in/);
  // The shared button styles paint a dark background, so a dark label would be invisible.
  const checkRetry = async where => {
    await reachable(retry, label + ": " + where + " retry");
    const color = await retry.evaluate(node => getComputedStyle([...node.querySelectorAll("*")].at(-1) ?? node).color);
    assert.ok(Math.min(...color.match(/\d+/g).slice(0, 3).map(Number)) > 150, label + ": Retry label is too dark: " + color);
  };
  const shot = part => page.screenshot({ path: "arena-" + label + "-" + part + ".png", animations: "disabled", caret: "hide" });
  const openGame = async slug => {
    await press(page.locator("#arena-tile-" + slug));
    await page.locator("#game-loading").waitFor({ state: "hidden" });
  };
  const openChallenges = async () => {
    const menu = button("Game menu");
    await menu.or(button("Challenges")).first().waitFor();
    if (await menu.isVisible()) await press(menu);
    await press(button("Challenges"));
  };
  const closeChallenges = async () => {
    await press(page.locator("#arena-modal-close"));
    await page.locator("#arena-modal-close").waitFor({ state: "hidden" });
  };
  let step = "lobby";
  try {
    await page.goto(site);
    await button("Guest wallet, balance not loaded. About Arena Currency").waitFor();
    assert.doesNotMatch(await pill.innerText(), /\d/, label + ": an unknown balance shows a number");

    step = "Arena Currency dialog";
    await press(pill);
    const dialog = page.locator("#arena-ac-dialog");
    const noBalance = dialog.getByText("Could not load your balance. Check your connection and try again.", { exact: true });
    await noBalance.waitFor();
    assert.equal(await noBalance.getAttribute("role"), "alert");
    assert.doesNotMatch(await page.locator("#arena-ac-balance").innerText(), /\d/);
    await checkRetry("balance");
    await shot("failed");
    const reads = wallet.reads;
    await press(retry);
    await page.waitForFunction(() => ![...document.querySelectorAll('[role="button"],button')].some(node => node.textContent === "Trying again…"));
    await retry.waitFor();
    await noBalance.waitFor();
    assert.ok(wallet.reads > reads, label + ": Retry sent no request");
    await press(dialog.locator("#arena-modal-close"));
    await dialog.waitFor({ state: "hidden" });

    // Fast Hoops reads the shared wallet; Bullseye reads its own challenges.
    const noChallenges = text("Could not load today's challenges. Check your connection and try again.");
    for (const [slug, goal] of [["basketball", "hoops goal"], ["bullseye", "bullseye goal"]]) {
      step = slug + " challenges";
      wallet.up = false;
      await openGame(slug);
      await openChallenges();
      await noChallenges.waitFor();
      assert.equal(await signedOut.count(), 0, label + ": a playing guest is told to play as a guest");
      await checkRetry("challenges");
      if (slug === "basketball") await shot("challenges-failed");
      wallet.up = true;
      await press(retry);
      await page.getByText(new RegExp("^" + goal)).waitFor();
      assert.equal(await noChallenges.count(), 0);
      await closeChallenges();
      const back = button("Game Arena");
      await press(back);
      await pill.waitFor();
      if (slug === "basketball") {
        step = "a real zero";
        await button("Guest wallet, 0 AC. About Arena Currency").waitFor();
        await press(pill);
        await dialog.waitFor();
        assert.match(await page.locator("#arena-ac-balance").innerText(), /\b0\b/);
        assert.equal(await dialog.getByText(/Could not load|Loading/).count(), 0);
        await shot("zero");
        await press(dialog.locator("#arena-modal-close"));
        await dialog.waitFor({ state: "hidden" });
      }
    }

    // These games have their own panels, which already tell the states apart.
    wallet.up = false;
    for (const slug of ["cricket-smash", "penalty-kings", "hyper-puck"]) {
      step = slug + " challenges";
      await openGame(slug);
      await openChallenges();
      await text("Challenges unavailable.").waitFor();
      assert.equal(await signedOut.count(), 0, label + ": " + slug + " hides a failed load");
      await page.goto(site);
      await pill.waitFor();
    }
    assert.deepEqual(errors, []);
    console.log(label + ": passed");
  } catch (error) {
    await page.screenshot({ path: "failure-arena-" + label + ".png" }).catch(() => {});
    console.error(label + " (" + step + "): " + error.message, errors);
    process.exitCode = 1;
  } finally {
    await context.close();
  }
}

const browser = await chromium.launch({ args: ["--enable-unsafe-swiftshader", "--use-angle=swiftshader", "--ignore-gpu-blocklist"] });
try {
  for (const view of views.filter(view => !only || only.includes(view.name))) {
    if (!walletOnly) await check(browser, view);
    await checkUnknownWallet(browser, view);
  }
} finally {
  await browser.close();
}
