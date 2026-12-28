// Feedback #133: Arena Boosts in the exported app. Buys through a mocked wallet and checks the
// Boosts bar by DOM and geometry (no screenshot baselines) on desktop, phone and landscape.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve, sep } from "node:path";
import { gameCatalog } from "./game-catalog-fixture.mjs";
import { runScenarios } from "./browser-suite-pool.mjs";

const { chromium } = createRequire(import.meta.url)("playwright");
const web = resolve(import.meta.dirname, "../web");
const build = JSON.parse(readFileSync(resolve(web, "build-info.json"), "utf8"));
const site = "https://arena.test";
const prices = { aim_zoom: 1, power_boost: 1, retry_shot: 1, extra_life: 1 };
const views = [
  { name: "desktop", viewport: { width: 1280, height: 800 }, touch: false },
  { name: "phone", viewport: { width: 390, height: 844 }, touch: true },
  { name: "landscape", viewport: { width: 844, height: 390 }, touch: true },
];
// Set BOOST_SHOTS to a folder to keep a picture of every checked screen.
const shots = process.env.BOOST_SHOTS;
const only = process.env.BOOST_GAMES?.split(",");

function serve(wallet) {
  return async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== site) return route.abort();
    const path = url.pathname;
    if (path === "/api/version") return route.fulfill({ json: build });
    if (path === "/api/games/status") return route.fulfill({ json: gameCatalog() });
    if (path === "/api/me") return route.fulfill({ status: 401, json: {} });
    if (path.endsWith("/leaderboard")) return route.fulfill({ json: [] });
    if (path === "/api/wallet/boosts") {
      wallet.priceReads++;
      return route.fulfill({ json: { catalog: wallet.catalog } });
    }
    if (path === "/api/wallet/boosts/spend") {
      const body = request.postDataJSON();
      wallet.spends.push(body);
      const cost = wallet.catalog[body.game]?.find(b => b.boost === body.boost)?.cost ?? prices[body.boost];
      wallet.balance -= cost;
      return route.fulfill({ json: { balance: wallet.balance, cost, uses: 1, cap: 2, replayed: false } });
    }
    if (path.startsWith("/api/wallet")) return route.fulfill({
      json: { balance: wallet.balance, badges: [], newly_earned: [], newly_completed: [], challenges: [], history: [] },
    });
    if (path.startsWith("/api/")) return route.fulfill({ json: {} });
    const file = resolve(web, path === "/" ? "index.html" : "." + decodeURIComponent(path));
    if (!file.startsWith(web + sep)) return route.abort();
    return route.fulfill({ path: file }).catch(() => route.abort().catch(() => {}));
  };
}

const chip = (page, id) => page.locator(`#arena-boosts [data-boost="${id}"]`);

// The bar fits the width, its chips are reachable and nothing else on screen sits under it.
async function checkLayout(page, label) {
  const bar = page.locator("#arena-boosts");
  await bar.waitFor();
  if (page.viewportSize().height > page.viewportSize().width) await bar.scrollIntoViewIfNeeded();
  // On a wide screen the whole run, boosts included, fits without scrolling.
  const wide = page.viewportSize().width > page.viewportSize().height;
  if (wide) await page.evaluate(() => {
    document.querySelectorAll("*").forEach(node => { if (node.scrollTop) node.scrollTop = 0; });
  });
  const report = await page.evaluate(() => {
    const bar = document.getElementById("arena-boosts");
    const box = bar.getBoundingClientRect();
    const hits = [];
    const clipped = [];
    const others = document.querySelectorAll('canvas, [role="button"], #bullseye-hud, #bowling-board, #cricket-panel, #cricket-meter');
    for (const other of others) {
      if (bar.contains(other) || other.contains(bar)) continue;
      // Only the part a player can see: stages clip canvases that lag behind a resize.
      const r = other.getBoundingClientRect().toJSON();
      for (let node = other.parentElement; node; node = node.parentElement) {
        const style = getComputedStyle(node);
        if (style.overflowX === "visible" && style.overflowY === "visible") continue;
        const clip = node.getBoundingClientRect();
        r.left = Math.max(r.left, clip.left);
        r.right = Math.min(r.right, clip.right);
        r.top = Math.max(r.top, clip.top);
        r.bottom = Math.min(r.bottom, clip.bottom);
        r.width = Math.max(0, r.right - r.left);
        r.height = Math.max(0, r.bottom - r.top);
      }
      if (!r.width || !r.height || !other.checkVisibility({ opacityProperty: false, visibilityProperty: true })) continue;
      const x = Math.min(r.right, box.right) - Math.max(r.left, box.left);
      const y = Math.min(r.bottom, box.bottom) - Math.max(r.top, box.top);
      if (x > 1 && y > 1) hits.push(other.getAttribute("aria-label") || other.id || other.tagName);
    }
    for (const node of bar.querySelectorAll('[role="button"], [role="button"] div')) {
      const r = node.getBoundingClientRect();
      if (node.scrollWidth > node.clientWidth + 1) clipped.push(node.textContent);
      if (r.left < box.left - 1 || r.right > box.right + 1) clipped.push(node.textContent);
    }
    return {
      left: box.left, right: box.right, top: box.top, bottom: box.bottom,
      width: innerWidth, height: innerHeight,
      overflow: document.documentElement.scrollWidth - innerWidth,
      hits, clipped,
    };
  });
  assert(report.left >= 0 && report.right <= report.width + 0.5, label + ": bar leaves the screen " + JSON.stringify(report));
  assert(report.top >= -0.5 && report.bottom <= report.height + 0.5, label + ": bar cannot be scrolled into view " + JSON.stringify(report));
  assert(report.overflow <= 0, label + ": horizontal overflow " + report.overflow);
  assert.deepEqual(report.hits, [], label + ": bar overlaps");
  assert.deepEqual(report.clipped, [], label + ": clipped text");
}

async function open(page, slug) {
  await page.goto(site);
  const tile = page.locator("#arena-tile-" + slug);
  await tile.scrollIntoViewIfNeeded();
  await tile.click();
  await page.locator("#game-loading").waitFor({ state: "hidden" });
}

async function checkPenaltyScoreboard(page) {
  const stage = page.locator("#penalty-stage");
  const corner = page.locator("#maximize-button");
  // Let the stage's onLayout update after a viewport change.
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  const panels = [];
  for (const text of ["SCORE", "KICK 1 OF 10", "STREAK"]) {
    const panel = stage.getByText(text, { exact: true }).locator("..");
    panels.push(await panel.boundingBox());
  }
  const button = await corner.boundingBox();
  for (const [i, panel] of panels.entries()) {
    const next = panels[i + 1] ?? button;
    assert(panel.x + panel.width <= next.x - 1, "Penalty Kings scoreboard overlaps the next panel or Maximize");
  }
}

const named = (page, name) => page.getByRole("button", { name, exact: true });

// How each game starts a Solo run, and the boost this test buys there.
const games = [
  { slug: "basketball", buy: "power_boost", start: page => named(page, "Start game").click() },
  { slug: "bullseye", buy: "aim_zoom", start: page => named(page, "Start game").click() },
  { slug: "turbo-rush", buy: "power_boost", start: page => named(page, "START RACE").click() },
  { slug: "galaxy-blitz", buy: "power_boost", start: page => named(page, "LAUNCH").click() },
  { slug: "penalty-kings", buy: "power_boost", start: page => named(page, "Start shootout").click() },
  { slug: "strike-zone", buy: "power_boost", start: page => named(page, "Start game").click() },
  { slug: "cricket-smash", buy: "power_boost", start: page => named(page, "Start match").click() },
  { slug: "hyper-puck", start: page => page.keyboard.press("Enter") },
  { slug: "pool-masters", start: page => named(page, "Play solo").click() },
  { slug: "spin-clash", start: page => named(page, "Play solo").click() },
  { slug: "arrow-legends", start: page => named(page, "Play solo").click() },
  { slug: "mini-golf-paradise", start: page => named(page, "Play solo").click() },
];


/** #175: a completed Club round's wallet progress survives an unavailable service. */
async function checkClubRewardRetry(page, context, wallet, { name, touch }) {
  const rewardPath = site + "/api/wallet/club/mini_golf_paradise";
  const attempts = [], scores = [];
  let recovered = false;
  await page.route(rewardPath, async route => {
    if (route.request().method() !== "POST") return serve(wallet)(route);
    const req = route.request(), body = req.postDataJSON();
    attempts.push({ body, guest: req.headers()["x-guest-id"], recovered });
    if (!recovered) return route.fulfill({ status: 503, json: { detail: "Test wallet unavailable" } });
    wallet.balance += 5;
    return route.fulfill({ json: {
      balance: wallet.balance, badges: [], newly_earned: [], challenges: [], history: [],
      newly_completed: [{ name: "Opening act", reward_ac: 5 }],
    } });
  });
  await page.route(site + "/api/scores", route => {
    assert.equal(route.request().method(), "POST");
    scores.push(route.request().postDataJSON());
    return route.fulfill({ status: 201, json: {} });
  });

  const actions = page.locator("#club-actions");
  const putt = named(page, "Putt"), again = named(page, "Play again");
  const status = async () => {
    const text = await actions.innerText();
    const match = text.match(/(\d+) pts\s+(\d+) \/ 3\s+.*?Par \d+\s+·\s+(\d+) shots?/s);
    assert(match, name + ": missing golf status " + text);
    return match.slice(1).map(Number);
  };
  await putt.waitFor();
  for (let shot = 0; shot < 21; shot++) {
    const before = await status();
    await putt.scrollIntoViewIfNeeded();
    if (touch) await putt.tap(); else await page.keyboard.press("Space");
    await page.waitForFunction(old => {
      const el = document.getElementById("club-actions");
      if (!el) return false;
      const buttons = [...el.querySelectorAll('[role="button"]')];
      if (buttons.some(b => b.getAttribute("aria-label") === "Play again")) return true;
      const match = el.innerText.match(/(\d+) pts\s+(\d+) \/ 3\s+.*?Par \d+\s+·\s+(\d+) shots?/s);
      return match && match.slice(1).map(Number).some((value, i) => value !== old[i]) &&
        buttons.some(b => b.getAttribute("aria-label") === "Putt" && b.getAttribute("aria-disabled") !== "true");
    }, before, { timeout: 45000 });
    if (await again.isVisible()) break;
  }
  await again.waitFor();
  const [score] = await status();
  await actions.getByText(/Score saved/).waitFor();
  await actions.getByText(/Challenge progress pending/).waitFor();
  assert.equal(scores.length, 1);
  assert.equal(scores[0].game, "mini_golf_paradise");
  assert.equal(scores[0].score, score);
  assert(attempts.length >= 1);
  const first = attempts[0];
  assert.equal(first.body.score, score);
  assert(first.guest);
  assert.equal(first.body.expected_scope, "guest:" + first.guest);
  assert.equal(typeof first.body.event_id, "string");
  const persisted = id => Object.keys(localStorage).some(key => key.startsWith("arena-progress:") && key.endsWith(":" + id));
  await page.waitForFunction(persisted, first.body.event_id);

  // Desktop proves the browser's online event drains the queue. Both touch
  // viewports exercise restoring the exact same event from storage on reload.
  const success = page.waitForResponse(res => res.url() === rewardPath && res.status() === 200);
  if (touch) {
    recovered = true;
    await page.reload();
  } else {
    await context.setOffline(true);
    await page.waitForFunction(() => !navigator.onLine);
    recovered = true;
    await context.setOffline(false);
    await page.waitForFunction(() => navigator.onLine);
  }
  await success;
  await page.waitForFunction(id => !Object.keys(localStorage).some(key => key.startsWith("arena-progress:") && key.endsWith(":" + id)), first.body.event_id);
  assert(attempts.length >= 2, name + ": missing retry");
  assert(attempts.every(a => a.guest === first.guest && JSON.stringify(a.body) === JSON.stringify(first.body)));
  assert.equal(attempts.filter(a => a.recovered).length, 1, "reward applied once");
  assert.equal(scores.length, 1, "reward retry must not resubmit score");
  assert.equal(wallet.balance, 505);
  await page.locator("#badge-notice").getByText(/Opening act challenge complete/).waitFor();
  console.log(name + " Club reward retry: passed (" + score + " pts, " + attempts.length + " attempts)");
}

async function play(browser, { name, viewport, touch }, game) {
  const failures = [];
  {
    const wallet = { balance: 500, spends: [], priceReads: 0, catalog: {} };
    const context = await browser.newContext({ viewport, isMobile: touch, hasTouch: touch, serviceWorkers: "block" });
    const page = await context.newPage();
    page.setDefaultTimeout(45000);
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.addInitScript(() => {
      localStorage.setItem("mini-basketball-name", "ArenaTester");
      localStorage.setItem("arena-continue-as-guest", "1");
      localStorage.setItem("mini-basketball-cookie-choice", "declined");
      localStorage.setItem("arena_graphics_quality", "low");
    });
    await page.route("**/*", serve(wallet));
    const label = name + " " + game.slug;
    try {
      await open(page, game.slug);
      // Boosts belong to a run in progress, so the idle start screen offers none.
      if (game.start) assert.equal(await page.locator("#arena-boosts").count(), 0, "boosts before Start");
      await Promise.all([page.waitForResponse(site + "/api/wallet/boosts"), game.start?.(page)]);
      await checkLayout(page, label);
      if (shots) await page.screenshot({ path: `${shots}/${name}-${game.slug}.png` });
      if (game.slug === "penalty-kings") {
        await page.evaluate(() => document.fonts.ready);
        // The longest boost name must fit at rest and after returning from a narrow layout.
        const power = chip(page, "power_boost");
        const snapshot = () => power.screenshot({ animations: "disabled" });
        const before = await snapshot();
        await checkPenaltyScoreboard(page);
        if (name === "phone") {
          const hud = page.locator("#penalty-stage").getByText("STREAK", { exact: true }).locator("..").locator("..");
          // Compare only the scoreboard, hiding the moving 3D scene behind it.
          const capture = () => hud.screenshot({ animations: "disabled", style: "#penalty-stage canvas { visibility: hidden !important; }" });
          const original = await capture();
          await page.setViewportSize({ width: 320, height: 568 });
          await checkLayout(page, label + " short");
          await checkPenaltyScoreboard(page);
          if (shots) await page.screenshot({ path: `${shots}/short-penalty-scoreboard.png` });
          await page.setViewportSize(viewport);
          await checkLayout(page, label + " restored");
          await checkPenaltyScoreboard(page);
          assert(original.equals(await capture()), label + ": scoreboard changed after resize");
        }
        assert(before.equals(await snapshot()), label + ": unstable Sweet Strike control");
      }
      assert.equal(wallet.priceReads, 1, label + ": load live prices once per Solo start");
      const priceChange = game.slug === "basketball" && name === "desktop";
      if (game.buy) {
        const cost = prices[game.buy] + (priceChange ? 1 : 0);
        if (priceChange) {
          // A refused spend must still refresh the catalog before the player confirms again.
          wallet.catalog.basketball = [{ boost: game.buy, cost }];
          await page.route(site + "/api/wallet/boosts/spend", route => route.fulfill({
            status: 409, json: { detail: "Price changed. Tap again to buy." },
          }), { times: 1 });
          await chip(page, game.buy).click();
          await chip(page, game.buy).getByText(cost + " AC").waitFor();
          assert.equal(wallet.balance, 500);
          assert.equal(wallet.spends.length, 0);
        }
        await chip(page, game.buy).click();
        await page.locator("#arena-boosts-balance").getByText(500 - cost + " AC").waitFor();
        assert.equal(wallet.spends[0].shown_cost, cost);
        await chip(page, game.buy).and(page.locator('[aria-disabled="true"]')).waitFor();
        assert.equal(wallet.spends.length, 1);
        assert.equal(wallet.spends[0].boost, game.buy);
        assert.deepEqual(Object.keys(wallet.spends[0]).sort(), ["boost", "game", "key", "run_id", "shown_cost"], "shown_cost only confirms the price");
        assert.match(await chip(page, game.buy).getAttribute("aria-label"), /Active|Used up|left/);
        await checkLayout(page, label + " active");
        if (shots) await page.screenshot({ path: `${shots}/${name}-${game.slug}-active.png` });
      }
      assert.equal(wallet.priceReads, priceChange ? 2 : 1, label + ": unexpected price refresh");
      if (game.slug === "strike-zone") {
        // Pass-and-play has two people at one screen, so boosts disappear.
        await named(page, "2 players").click();
        await page.locator("#arena-boosts").waitFor({ state: "detached" });
      }
      if (game.slug === "mini-golf-paradise") {
        await checkClubRewardRetry(page, context, wallet, { name, touch });
      }
      assert.deepEqual(errors, []);
      console.log(label + ": passed");
    } catch (error) {
      writeFileSync(`failure-boosts-${name}-${game.slug}.png`, await page.screenshot());
      failures.push(label + ": " + error.message.slice(0, 600));
    } finally {
      await context.close();
    }
  }
  return failures;
}

if (shots) mkdirSync(shots, { recursive: true });
const browser = await chromium.launch({
  args: ["--enable-unsafe-swiftshader", "--use-angle=swiftshader", "--ignore-gpu-blocklist"],
});
try {
  // Feedback #254: every viewport x game scenario has its own browser context
  // and mocked wallet, so independent scenarios can share the runner safely.
  const scenarios = views.flatMap(view => games.filter(g => !only || only.includes(g.slug)).map(game => [view, game]));
  const failures = (await runScenarios(scenarios, ([view, game]) => play(browser, view, game))).flat();
  failures.forEach(failure => console.error(failure));
  process.exitCode = failures.length ? 1 : 0;
} finally {
  await browser.close();
}
