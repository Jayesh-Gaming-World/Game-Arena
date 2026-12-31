// Feedback #216: control the order of slow startup API replies in an exported app.
// Network fixtures never contact production. Gated responses make the test
// deterministic: rendering must succeed while a request is pending, not just
// before an arbitrary timeout that could be flaky on a slow CI runner.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { resolve, sep } from "node:path";
import { tagStartupHeartbeats } from "./startup-document.mjs";
import { gameCatalog, gameSlugs } from "./game-catalog-fixture.mjs";

const { chromium } = createRequire(import.meta.url)("playwright");
const web = resolve(import.meta.dirname, "../web");
const build = JSON.parse(readFileSync(resolve(web, "build-info.json"), "utf8"));
const site = "https://arena.test";
const profile = {
  display_name: "StartupTester", gamer_id: "StartupTester", provider: "google",
  progress_scope: "startup-fixture", games_played: 0, best_score: 0,
  average_score: 0, is_dev: true, needs_gamer_id: false,
};
const wallet = { balance: 123, currency: "AC", currency_name: "Arena Currency",
  badges: [], newly_earned: [], challenges: [], newly_completed: [] };
const providers = {
  google: { enabled: true, client_id: "fixture-client" },
  facebook: { enabled: false, client_id: "" },
  apple: { enabled: false, client_id: "" },
};
const background = path => path.startsWith("/api/wallet") || path === "/api/presence/heartbeat" ||
  path === "/api/auth/providers" || /^\/api\/club\/.+\/queue$/.test(path);
const requestGate = () => {
  let release;
  const promise = new Promise(resolve => { release = resolve; });
  return { promise, release };
};
const phase = (statuses = {}, signedIn = true) => ({
  catalog: requestGate(), account: requestGate(), wallet: requestGate(),
  statuses, signedIn, events: [], navigations: 0,
});
const releaseAll = p => [p.catalog, p.account, p.wallet].forEach(gate => gate.release());

async function waitForRequest(p, path) {
  const limit = Date.now() + 10_000;
  while (!p.events.some(e => e.path === path)) {
    if (Date.now() > limit) assert.fail("Expected startup request: " + path);
    await new Promise(resolve => setTimeout(resolve, 25));
  }
}

async function exercise(browser, mobile) {
  const name = mobile ? "phone" : "desktop";
  const viewport = mobile ? { width: 390, height: 844 } : { width: 1280, height: 800 };
  const context = await browser.newContext({ viewport, isMobile: mobile, hasTouch: mobile, serviceWorkers: "block" });
  const page = await context.newPage();
  page.setDefaultTimeout(15_000);
  const press = target => mobile ? target.tap() : target.click();
  const button = label => page.getByRole("button", {name: label, exact: true});
  const visible = locator => locator.waitFor({state: "visible"});
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.addInitScript(tagStartupHeartbeats);
  await page.addInitScript(() => {
    localStorage.setItem("mini-basketball-name", "StartupTester");
    localStorage.setItem("arena-continue-as-guest", "1");
    localStorage.setItem("mini-basketball-cookie-choice", "declined");
  });
  await context.addCookies([{name: "mb_session", value: "startup-fixture", url: site, httpOnly: true}]);
  const cold = phase();
  const warm = phase({"strike-zone": "suspended"});
  const guest = phase({}, false);
  guest.failCatalog = true;
  const member = phase();
  member.developer = false;
  let current = cold, nextPhase;

  await page.route("**/*", async route => {
    const request = route.request(), url = new URL(request.url()), path = url.pathname;
    if (url.origin !== site) return route.abort();
    if (request.isNavigationRequest() && nextPhase) {
      current = nextPhase;
      nextPhase = undefined;
    }
    // The departing page can send a visibilitychange heartbeat after the
    // next navigation starts. Keep it with its originating document.
    const p = path === "/api/presence/heartbeat"
      ? [cold, warm, guest, member][Number(request.headers()["x-startup-document"]) - 1]
      : current;
    assert.ok(p, "Unknown startup document for " + path);
    if (request.isNavigationRequest()) p.navigations++;
    if (path.startsWith("/api/")) {
      p.events.push({path, method: request.method(), headers: await request.allHeaders()});
      if (path === "/api/version") return route.fulfill({json: build});
      if (path === "/api/games/status") {
        await p.catalog.promise;
        if (p.failCatalog) return route.fulfill({status: 503, json: {detail: "Services starting"}});
        return route.fulfill({headers: {"Cache-Control": "no-store", "Server-Timing": "arena-service-wait;dur=500"},
          json: gameCatalog(p.statuses)});
      }
      if (path === "/api/me") {
        await p.account.promise;
        return p.signedIn ? route.fulfill({json: {...profile, is_dev: p.developer !== false}}) : route.fulfill({status: 401, json: {}});
      }
      if (path === "/api/wallet") {
        await p.wallet.promise;
        return route.fulfill({json: wallet});
      }
      if (path === "/api/auth/providers") return route.fulfill({json: providers});
      if (path === "/api/dev/active-players") return route.fulfill({json: {
        summary: {total_online: 0, playing: 0, hanging_out: 0}, players: [], active_window_seconds: 90,
      }});
      if (path === "/api/client-error") {
        errors.push("Unexpected startup telemetry");
        return route.fulfill({status: 204, body: ""});
      }
      return route.fulfill({json: {}});
    }
    // Do not make requests for anything other than the isolated static export.
    const file = resolve(web, path === "/" ? "index.html" : "." + decodeURIComponent(path));
    if (!file.startsWith(web + sep)) return route.abort();
    try {
      await route.fulfill({path: file});
    } catch {
      if (request.resourceType() === "script") errors.push("Missing script " + path);
      await route.abort().catch(() => {});
    }
  });

  async function checkShell() {
    await visible(page.locator("#arena-title"));
    await visible(page.getByText("Loading games…", {exact: true}));
    assert.equal(await page.locator('[id^="arena-tile-"]').count(), 0,
      "Never display stale or unverified games while the authoritative catalog is pending");
    await page.locator("#arena-recovery").waitFor({state: "detached"});
    assert.equal(await page.locator("#game-screen").count(), 0);
  }

  async function assertTiles(statuses = {}) {
    const expected = gameSlugs.filter(slug => !statuses[slug] || statuses[slug] === "active").sort();
    await visible(page.locator("#arena-tile-basketball"));
    const ids = await page.locator('[id^="arena-tile-"]').evaluateAll(nodes =>
      nodes.map(node => node.id.slice("arena-tile-".length)).sort());
    assert.deepEqual(ids, expected);
    const tile = button("Fast Hoops");
    assert.ok(await tile.isEnabled());
    const box = await tile.boundingBox();
    assert.ok(box && box.width >= 44 && box.height >= 44 && box.x >= 0 &&
      box.x + box.width <= viewport.width + 1, "First game tile remains usable");
  }

  // Snapshot after two frames, rather than sleeping for an arbitrary API time.
  const settleReact = () => page.evaluate(() => new Promise(resolve =>
    requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const noBackground = p => assert.deepEqual(p.events.filter(e => background(e.path)).map(e => e.path), [],
    "Nonessential API traffic competes with the still-pending catalog");

  // Settings keeps ordinary build information, but performance is no longer exposed to any player there.
  async function checkSettingsWithoutPerformance() {
    await press(button("Settings"));
    const settings = page.locator("#settings-panel");
    await visible(settings);
    await visible(settings.getByText("BUILD INFORMATION", {exact: true}));
    await settleReact();
    assert.equal(await settings.locator("#arena-performance").count(), 0,
      "Settings must not mount the game performance dashboard");
    assert.equal(await settings.getByText("Performance dashboard", {exact: true}).count(), 0);
    await press(button("Close settings"));
    await settings.waitFor({state: "hidden"});
  }

  async function openPerformance() {
    await press(page.locator("#arena-developer"));
    const tool = page.locator("#developer-tool-startup");
    await tool.scrollIntoViewIfNeeded();
    await visible(tool.getByText("Performance", {exact: true}));
    await press(tool);
    const panel = page.locator("#startup-performance-page");
    await visible(panel);
    await visible(panel.getByRole("heading", {name: "Performance", exact: true}));
    for (const label of ["Current session", "Startup performance", "Game performance"]) {
      const section = panel.getByText(label, {exact: true});
      await section.scrollIntoViewIfNeeded();
      await visible(section);
    }
    return panel;
  }
  // Pool Masters is an actual SVG game: its first interactive setup is measured,
  // but no match needs to start and no score or expensive model downloads are needed.
  async function visitPool() {
    const tile = page.locator("#arena-tile-pool-masters");
    await tile.scrollIntoViewIfNeeded();
    const before = await page.evaluate(() =>
      performance.getEntriesByName("arena:pool:playable").length);
    await press(tile);
    await visible(button("Play solo"));
    await page.waitForFunction(count =>
      performance.getEntriesByName("arena:pool:playable").length > count, before);
    // The compact in-game header puts Settings inside the game menu.
    if (mobile) await press(button("Game menu"));
    await checkSettingsWithoutPerformance();
    await press(button("Game Arena"));
    await visible(tile);
  }

  let step = "cold lobby with catalog and account held";
  try {
    await page.goto(site, {waitUntil: "domcontentloaded"});
    await Promise.all([waitForRequest(cold, "/api/me"), waitForRequest(cold, "/api/games/status")]);
    await checkShell();
    noBackground(cold);

    step = "auth completes before catalog; background calls must wait";
    cold.account.release();
    await visible(page.locator("#arena-player-name"));
    await settleReact();
    noBackground(cold);

    step = "first verified catalog paints without wallet";
    cold.catalog.release();
    await assertTiles();
    await waitForRequest(cold, "/api/wallet");
    await waitForRequest(cold, "/api/presence/heartbeat");
    const firstWallet = cold.events.find(e => e.path === "/api/wallet");
    assert.ok(firstWallet.headers.cookie?.includes("mb_session=startup-fixture"));
    assert.equal(firstWallet.headers["x-guest-id"], undefined, "Never request a guest wallet before restoring the account");
    assert.equal(cold.events.filter(e => e.path === "/api/auth/providers").length, 0);
    cold.wallet.release();
    await visible(page.getByText("123 AC", {exact: true}));
    const coldTimings = await readTimings(page);
    assert.ok(coldTimings["auth-settled"] <= coldTimings["catalog-settled"],
      "Cold test intentionally restores the account before catalog");
    console.log(name, "cold startup", coldTimings);
    assert.equal(cold.navigations, 1);

    step = "warm refresh revalidates game availability";
    nextPhase = warm;
    await page.reload({waitUntil: "domcontentloaded"});
    await Promise.all([waitForRequest(warm, "/api/me"), waitForRequest(warm, "/api/games/status")]);
    await checkShell();
    noBackground(warm);
    warm.catalog.release();
    await assertTiles(warm.statuses);
    assert.equal(await page.locator("#arena-tile-strike-zone").count(), 0,
      "Previously active suspended game must not survive startup refresh");
    assert.equal(await page.locator("#arena-player-name").count(), 0,
      "No authenticated identity until the account API responds");
    assert.equal(warm.events.filter(e => e.path.startsWith("/api/wallet")).length, 0,
      "Wallet calls must wait for correct identity");
    warm.account.release();
    await visible(page.locator("#arena-player-name"));
    await waitForRequest(warm, "/api/wallet");
    await waitForRequest(warm, "/api/presence/heartbeat");
    warm.wallet.release();
    await visible(page.getByText("123 AC", {exact: true}));
    assert.equal(warm.events.filter(e => e.path === "/api/auth/providers").length, 0);
    assert.equal(warm.navigations, 1);
    const timings = await readTimings(page);
    assert.ok(timings["catalog-settled"] <= timings["lobby-painted"],
      "Verified lobby paint follows the catalog response");
    assert.ok(timings["lobby-painted"] <= timings["wallet-settled"],
      "The slow wallet must not block lobby paint");
    console.log(name, "warm refresh", timings);

    step = "developer Settings excludes performance before opening the Developer tool";
    await checkSettingsWithoutPerformance();
    step = "developer startup and game metrics are accessible in one page at this viewport";
    const panel = await openPerformance();
    for (const label of ["Navigation", "Lobby paint", "Catalog settled", "Backend readiness wait", "Auth settled", "Wallet settled"]) {
      const row = panel.getByText(label, {exact: true});
      await row.scrollIntoViewIfNeeded();
      assert.ok(await row.isVisible(), "Missing startup timing: " + label);
      const box = await row.boundingBox();
      assert.ok(box && box.x >= 0 && box.y >= 0 && box.x + box.width <= viewport.width + 1 &&
        box.y + box.height <= viewport.height + 1, "Startup timing clipped: " + label);
    }
    const value = label => panel.getByText(label, {exact: true}).locator("..").locator("dd").innerText();
    assert.equal(await value("Navigation"), "Reload");
    for (const label of ["Lobby paint", "Catalog settled", "Auth settled", "Wallet settled"]) {
      assert.match(await value(label), /[0-9][0-9,.]* ms$/, "Timing not reported: " + label);
    }
    const exposedWait = await page.evaluate(() => performance.getEntriesByType("resource").some(entry =>
      new URL(entry.name).pathname === "/api/games/status" &&
      entry.serverTiming?.some(item => item.name === "arena-service-wait" && item.duration === 500)));
    // Synthetic routing can omit Server-Timing resource entries in Chromium;
    // metrics unit tests cover these values independently.
    if (exposedWait) assert.equal(await value("Backend readiness wait"), "500 ms");
    await page.screenshot({path: "startup-performance-" + name + ".png", animations: "disabled"});
    const games = panel.locator("#arena-performance");
    await games.scrollIntoViewIfNeeded();
    await visible(games);
    assert.equal(await panel.locator("#arena-performance").count(), 1);
    for (const title of [
      "Fast Hoops", "Bullseye", "Galaxy Blitz", "Turbo Rush", "Strike Zone", "Cricket Smash",
      "Penalty Kings", "Hyper Puck", "Hyper Puck V2", "Pool Masters", "Spin Clash",
      "Arrow Legends", "Mini Golf Paradise",
    ]) {
      const row = games.getByText(title, {exact: true});
      await row.scrollIntoViewIfNeeded();
      await visible(row);
      const box = await row.boundingBox();
      assert.ok(box && box.x >= 0 && box.x + box.width <= viewport.width + 1,
        "Performance game row is clipped: " + title);
    }
    const poolRow = games.getByRole("button", {name: /^Pool Masters\b/});
    await poolRow.scrollIntoViewIfNeeded();
    await press(poolRow);
    await visible(games.getByText("Open Pool Masters to record a visit.", {exact: true}));
    await press(panel.getByRole("button", {name: "Back to Developer tools", exact: true}));
    await visible(page.locator("#developer-tool-startup"));
    await press(button("Close developer tools"));
    await panel.waitFor({state: "hidden"});

    step = "real setup visits remain in the current session and are not visible in Settings";
    await visitPool();
    await visitPool();
    const metricsBeforeClear = await readTimings(page);
    assert.deepEqual(metricsBeforeClear, timings, "Visiting games must not replace the startup timeline");
    const combined = await openPerformance();
    const gameSection = combined.locator("#arena-performance");
    const poolTimes = gameSection.getByRole("button", {name: /^Pool Masters\b/});
    await poolTimes.scrollIntoViewIfNeeded();
    const times = (await poolTimes.innerText()).match(/\d+[\d,.]*\s*(?:ms|s)\b/g) ?? [];
    assert.equal(times.length, 2, "Expected measured first and repeat visit times");
    await press(poolTimes);
    for (const label of ["Graphics", "Screen mounted", "Transferred", "Render FPS", "Slow frames"]) {
      const field = gameSection.getByText(label, {exact: true});
      await field.scrollIntoViewIfNeeded();
      await visible(field);
    }
    await page.screenshot({path: "startup-performance-" + name + "-games.png", animations: "disabled"});
    const exporting = page.waitForEvent("download");
    const exportButton = combined.getByRole("button", {name: "Export JSON", exact: true});
    await exportButton.scrollIntoViewIfNeeded();
    await press(exportButton);
    const download = await exporting;
    const json = JSON.parse(readFileSync(await download.path(), "utf8"));
    assert.equal(json.startup.navigation, "Reload", "Export includes current navigation startup data");
    assert.equal(json.startup.lobbyPaint, Math.round(timings["lobby-painted"]));
    assert.ok(json.lobby === null || Number.isFinite(json.lobby), "Export retains local preferences timing");
    assert.equal(json.visits.length, 2, "Export contains exactly the current session visits");
    assert.ok(json.visits.every(run => run.game === "pool" && Number.isFinite(run.play) && run.play >= 0),
      "Export contains real first/repeat timing");
    const clear = combined.getByRole("button", {name: "Clear visits", exact: true});
    await clear.scrollIntoViewIfNeeded();
    await press(clear);
    await poolTimes.scrollIntoViewIfNeeded();
    if (await poolTimes.getAttribute("aria-expanded") !== "true") await press(poolTimes);
    await visible(gameSection.getByText("Open Pool Masters to record a visit.", {exact: true}));
    assert.ok(await clear.isDisabled(), "Clear visits is disabled after clearing all game visits");
    const clearedExport = page.waitForEvent("download");
    await exportButton.scrollIntoViewIfNeeded();
    await press(exportButton);
    const cleared = JSON.parse(readFileSync(await (await clearedExport).path(), "utf8"));
    assert.deepEqual(cleared.visits, [], "Cleared visits are not exported");
    assert.equal(cleared.startup.lobbyPaint, json.startup.lobbyPaint, "Startup snapshot remains after clearing");
    assert.deepEqual(await readTimings(page), timings, "Clearing game visits must preserve startup timing");
    assert.equal(warm.navigations, 1, "Performance stays scoped to the same document");
    await press(combined.getByRole("button", {name: "Close developer tools", exact: true}));
    await combined.waitFor({state: "hidden"});
    await checkSettingsWithoutPerformance();

    step = "catalog 503 fails closed and other lobby services recover independently";
    await context.clearCookies();
    nextPhase = guest;
    guest.catalog.release();
    guest.account.release();
    guest.wallet.release();
    await page.reload({waitUntil: "domcontentloaded"});
    await visible(page.getByText("Game availability could not be loaded.", {exact: true}));
    assert.equal(await page.locator('[id^="arena-tile-"]').count(), 0,
      "Backend failure must never expose unverified game tiles");
    await visible(page.getByText("123 AC", {exact: true}));
    const beforeRetry = guest.events.filter(e => e.path === "/api/games/status").length;
    assert.ok(beforeRetry >= 1);
    guest.failCatalog = false;
    await press(button("Retry"));
    await assertTiles();
    assert.ok(guest.events.filter(e => e.path === "/api/games/status").length > beforeRetry);
    assert.equal(guest.navigations, 1, "Catalog recovery must not reload the page");
    step = "guest cannot access Developer tools or a Settings performance dashboard";
    await visible(page.locator("#arena-signin"));
    await settleReact();
    assert.equal(await page.locator("#arena-developer").count(), 0);
    await checkSettingsWithoutPerformance();
    step = "guest sign-in provider configuration is fetched on demand";
    assert.equal(guest.events.filter(e => e.path === "/api/auth/providers").length, 0,
      "Do not fetch sign-in configuration for an established guest browsing the lobby");
    await press(button("Sign in"));
    await visible(page.locator("#arena-provider-google"));
    await waitForRequest(guest, "/api/auth/providers");
    await press(button("Close sign in"));
    await press(button("Sign in"));
    await visible(page.locator("#arena-provider-google"));
    await settleReact();
    assert.equal(guest.events.filter(e => e.path === "/api/auth/providers").length, 1,
      "Reopening the dialog reuses its loaded provider configuration");
    await press(button("Close sign in"));

    step = "signed-in nondeveloper has no Developer tools or Settings dashboard";
    await context.addCookies([{name: "mb_session", value: "member-fixture", url: site, httpOnly: true}]);
    nextPhase = member;
    releaseAll(member);
    await page.reload({waitUntil: "domcontentloaded"});
    await assertTiles();
    await visible(page.locator("#arena-player-name"));
    await settleReact();
    assert.equal(await page.locator("#arena-developer").count(), 0);
    await checkSettingsWithoutPerformance();
    assert.deepEqual(errors, []);
    console.log(name, "startup ordering, on-demand providers, and developer-only performance passed");
  } catch (err) {
    await page.screenshot({path: "failure-startup-" + name + ".png"}).catch(() => {});
    throw new Error(name + " / " + step, {cause: err});
  } finally {
    releaseAll(cold); releaseAll(warm); releaseAll(guest); releaseAll(member);
    await context.close();
  }
}

async function readTimings(page) {
  const names = ["auth-settled", "catalog-settled", "lobby-painted", "wallet-settled"];
  await page.waitForFunction(names => names.every(name =>
    performance.getEntriesByName("arena:startup:" + name).length === 1), names);
  return page.evaluate(() => {
    const read = name => performance.getEntriesByName("arena:startup:" + name)[0]?.startTime;
    return Object.fromEntries(["auth-settled", "catalog-settled", "lobby-painted", "wallet-settled"]
      .map(name => [name, read(name)]));
  });
}

// Feedback #287: only a 401 signs a player out. Any other /api/me failure is temporary.
async function exerciseSession(browser, {tag, viewport, mobile}) {
  const scenarios = [
    {name: "503 then 200 restores the account", owner: "account", replies: [503, 200], end: "account", calls: 2},
    {name: "a lasting failure offers Retry", owner: "account", replies: [503, 503, 503, 200], end: "retry", calls: 4},
    {name: "an earlier visit without a recorded owner is protected", owner: null, guestChosen: false,
      replies: [503, 503, 503, 200], end: "retry", calls: 4},
    {name: "401 signs the player out", owner: "account", replies: [401], end: "guest", calls: 1},
    {name: "a guest starts without the server", owner: "guest", replies: [503], end: "guest", calls: 1},
  ];
  for (const scenario of scenarios) {
    const context = await browser.newContext({viewport, isMobile: mobile, hasTouch: mobile, serviceWorkers: "block"});
    const page = await context.newPage();
    page.setDefaultTimeout(15_000);
    const errors = [], identities = [];
    let calls = 0;
    page.on("pageerror", error => errors.push(error.message));
    await page.addInitScript(({owner, guestChosen}) => {
      localStorage.setItem("mini-basketball-name", "StartupTester");
      if (guestChosen) localStorage.setItem("arena-continue-as-guest", "1");
      localStorage.setItem("mini-basketball-cookie-choice", "declined");
      if (owner) localStorage.setItem("arena-session-owner", owner);
    }, {owner: scenario.owner, guestChosen: scenario.guestChosen !== false});
    await page.route("**/*", async route => {
      const url = new URL(route.request().url()), path = url.pathname;
      if (url.origin !== site) return route.abort();
      if (path === "/api/me") {
        const status = scenario.replies[Math.min(calls++, scenario.replies.length - 1)];
        return route.fulfill({status, json: status === 200 ? profile : {detail: "fixture " + status}});
      }
      if (path === "/api/wallet") {
        identities.push(route.request().headers()["x-guest-id"] ? "guest" : "account");
        return route.fulfill({json: wallet});
      }
      if (path === "/api/version") return route.fulfill({json: build});
      if (path === "/api/games/status") return route.fulfill({json: gameCatalog()});
      if (path === "/api/auth/providers") return route.fulfill({json: providers});
      if (path.startsWith("/api/")) return route.fulfill({json: {}});
      const file = resolve(web, path === "/" ? "index.html" : "." + decodeURIComponent(path));
      if (!file.startsWith(web + sep)) return route.abort();
      return route.fulfill({path: file}).catch(() => route.abort().catch(() => {}));
    });
    try {
      await page.goto(site, {waitUntil: "domcontentloaded"});
      if (scenario.end === "retry") {
        const card = page.locator("#arena-session-unavailable"), retry = page.locator("#arena-session-retry");
        await card.waitFor({state: "visible"});
        assert.equal(await page.locator("#arena-signin").count(), 0, "No guest controls while the account is unknown");
        assert.deepEqual(identities, [], "No wallet is requested before the identity is known");
        await page.keyboard.press("Escape");
        assert.ok(await card.isVisible(), "Escape must not start guest play");
        await page.waitForTimeout(400); // The dialog fades in.
        for (const target of [card, retry]) {
          const box = await target.boundingBox();
          assert.ok(box && box.x >= 0 && box.y >= 0 && box.x + box.width <= viewport.width &&
            box.y + box.height <= viewport.height, "Retry dialog is clipped");
        }
        assert.ok((await retry.boundingBox()).height >= 44, "Retry is large enough to tap");
        await page.screenshot({path: "startup-session-" + tag + ".png"});
        await (mobile ? retry.tap() : retry.click());
        await card.waitFor({state: "hidden"});
      }
      if (scenario.end === "guest") {
        await page.locator("#arena-signin").getByText("Sign in", {exact: true}).waitFor({state: "visible"});
        await page.getByText("123 AC", {exact: true}).waitFor({state: "visible"});
        assert.ok(identities.length && identities.every(id => id === "guest"));
      } else {
        await page.locator("#arena-player-name").waitFor({state: "visible"});
        await page.getByText("123 AC", {exact: true}).waitFor({state: "visible"});
        assert.ok(identities.length && identities.every(id => id === "account"), "The account never becomes a guest");
      }
      assert.equal(calls, scenario.calls, "Unexpected number of /api/me requests");
      assert.equal(await page.evaluate(() => localStorage.getItem("arena-session-owner")),
        scenario.end === "guest" ? "guest" : "account");
      assert.deepEqual(errors, []);
    } catch (err) {
      await page.screenshot({path: "failure-startup-session-" + tag + ".png"}).catch(() => {});
      throw new Error(tag + " / " + scenario.name, {cause: err});
    } finally {
      await context.close();
    }
  }
  console.log(tag, "startup session recovery passed");
}

const browser = await chromium.launch({channel: process.env.ARENA_BROWSER_CHANNEL});
try {
  for (const size of [
    {tag: "desktop", viewport: {width: 1280, height: 800}, mobile: false},
    {tag: "phone", viewport: {width: 390, height: 844}, mobile: true},
    {tag: "landscape", viewport: {width: 844, height: 390}, mobile: true},
  ]) await exerciseSession(browser, size);
  for (const mobile of [false, true]) await exercise(browser, mobile);
} finally {
  await browser.close();
}

