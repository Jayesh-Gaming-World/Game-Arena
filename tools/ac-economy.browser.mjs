// Feedback #153: Developer > AC Economy in the exported app, over a mocked server. Opens it from the Developer menu,
// switches periods, follows the shortcuts to Arena Boost and checks desktop, phone and landscape for clipping.
// Also taps a boost the wallet cannot pay for. The real endpoints are tested in backend/tests/test_ac_economy.py.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve, sep } from "node:path";
import { gameCatalog } from "./game-catalog-fixture.mjs";

const { chromium } = createRequire(import.meta.url)("playwright");
const web = resolve(import.meta.dirname, "../web");
const build = JSON.parse(readFileSync(resolve(web, "build-info.json"), "utf8"));
const site = "https://arena.test";
const shots = process.env.ECONOMY_SHOTS;
if (shots) mkdirSync(shots, { recursive: true });
const views = [
  { tag: "desktop", viewport: { width: 1280, height: 800 }, mobile: false },
  { tag: "phone", viewport: { width: 390, height: 844 }, mobile: true },
  { tag: "landscape", viewport: { width: 844, height: 390 }, mobile: true },
];
const GAMES = {
  basketball: ["retry_shot", "power_boost"], bullseye: ["retry_shot", "aim_zoom"], galaxy_blitz: ["extra_life", "power_boost"],
  turbo_rush: ["extra_life", "power_boost"], penalty_kings: ["retry_shot", "power_boost"], strike_zone: ["retry_shot", "power_boost"],
  cricket_smash: ["retry_shot", "power_boost"], hyper_puck: ["extra_life"], pool_masters: ["retry_shot"], spin_clash: ["extra_life"],
  arrow_legends: ["retry_shot"], mini_golf_paradise: ["retry_shot"],
};
const PRICES = { aim_zoom: 25, power_boost: 30, retry_shot: 35, extra_life: 40 };
const boosts = Object.entries(GAMES).flatMap(([game, ids]) => ids.map(boost => ({ game, boost, cost: PRICES[boost], default_cost: PRICES[boost] })));

/** A seeded week (or day, month, everything) with one price change. Each period has its own totals. */
function report(period) {
  const count = { "24h": 24, "7d": 7, "30d": 30, all: 45 }[period];
  const bucket = period === "24h" ? "hour" : "day";
  const date = index => period === "24h"
    ? "2026-12-26T" + String(index).padStart(2, "0") + ":00:00-08:00"
    : new Date(Date.UTC(2026, 11, 26 - (count - 1 - index), 12)).toISOString().slice(0, 10);
  const trend = Array.from({ length: count }, (_, i) => ({ date: date(i), minted: 1800 + (i % 5) * 110, spent: 900 + (i % 7) * 90 + i * 10 }));
  const minted = trend.reduce((total, point) => total + point.minted, 0);
  const spent = trend.reduce((total, point) => total + point.spent, 0);
  const changed = trend[count - 3].date;
  return {
    period,
    window: { start: period === "24h" ? "2026-12-25T23:00:00-08:00" : trend[0].date + "T00:00:00-08:00", end: "2026-12-26T22:00:00-08:00", bucket, days: period === "24h" ? 1 : count },
    kpis: {
      ac_minted: minted, ac_spent: spent, net_flow: minted - spent, sink_ratio: spent / minted,
      minted_delta_pct: period === "all" ? null : 12, spent_delta_pct: period === "all" ? null : 18, boost_purchases: 236,
      earning_ease: { ac_per_10m_median: 42, ac_per_active_player_day: 118.4 },
      wallet_liquidity: { median_balance: 185, p90_balance: 740, active_wallets: 1284, pct_can_afford_boost: 78,
        cheapest_boost: { game: "bullseye", boost: "aim_zoom", label: "Aim Zoom", cost_ac: 25 } },
    },
    trend,
    price_changes: [{ changed_at: changed.slice(0, 10) + "T10:00:00-08:00", date: changed,
      changes: [{ game: "turbo_rush", boost: "extra_life", label: "Extra Life", old_cost: 50, new_cost: 40 }] }],
    supply: {
      by_source: { daily_challenges: { ac: 9190, pct: 62, claims: 842 }, extra_challenges: { ac: 3555, pct: 24, claims: 295 }, badges: { ac: 2075, pct: 14, claims: 75 } },
      by_game: Object.keys(GAMES).map((game, i) => ({ game, ac_earned: 4120 - i * 310, play_seconds: 40680 - i * 3000, ac_per_10m: 61 - i * 3, high_faucet: i === 0 })),
      wallet_buckets: [["0-49", 0, 49, 359, 28, 8612, 6], ["50-199", 50, 199, 437, 34, 45210, 18], ["200-499", 200, 499, 308, 24, 98560, 31], ["500+", 500, null, 180, 14, 140400, 45]]
        .map(([name, min, max, players, pct_players, ac_held, pct_ac_held]) => ({ bucket: name, min, max, players, pct_players, ac_held, pct_ac_held })),
      per_challenge: Array.from({ length: 12 }, (_, i) => ({
        id: i ? "extra_" + i : "shoot_20", title: i ? "Challenge number " + i : "Take 20 Shots", game: i === 5 ? null : "mini_golf_paradise",
        type: ["daily", "extra", "badge"][i % 3], reward_ac: 20, claims: 1180 - i, ac_minted: 23600 - i * 20, claim_rate_pct: 64,
        avg_mins_to_earn: i % 3 === 2 ? null : 9.4, signal: ["healthy", "too_easy", "hard", "low_data"][i % 4],
      })),
    },
    demand: { per_boost: boosts.map((item, i) => ({
      game: item.game, boost: item.boost, label: item.boost === "extra_life" ? "Extra Life" : "Retry", cost_ac: item.cost, uses: 1640 - i * 80,
      ac_burned: 25600 - i * 1200, runs: 5000, adoption_pct: 31, mins_to_afford: 10.9, low_ac_taps: 126 - i,
      signal: ["raise_cost", "healthy", "lower_cost", "review_value", "low_data"][i % 5],
    })) },
  };
}

async function check(page, tag) {
  return page.evaluate(() => {
    const root = document.getElementById("dev-ac-economy");
    const scroll = root.querySelector(".eco-scroll");
    const problems = [];
    if (root.scrollWidth > root.clientWidth || scroll.scrollWidth > scroll.clientWidth) problems.push("horizontal overflow");
    for (const node of root.querySelectorAll("*")) {
      if (node.closest("svg, .devfb-sr")) continue;
      const box = node.getBoundingClientRect();
      if (!box.width) continue;
      if (box.left < -0.5 || box.right > innerWidth + 0.5) problems.push("off screen: " + node.textContent.slice(0, 40));
      if (node.clientWidth && node.scrollWidth > node.clientWidth + 1 && getComputedStyle(node).display !== "inline"
        && !node.matches(".eco-gauge, .eco-chart")) problems.push("clipped: " + node.textContent.slice(0, 40));
    }
    for (const row of root.querySelectorAll(".eco-bar, .eco-kpi, .eco-b, .eco-table tr, .eco-card-h")) {
      const parts = [...row.children].map(node => node.getBoundingClientRect()).filter(box => box.width);
      parts.forEach((a, i) => parts.slice(i + 1).forEach(b => {
        if (a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1) problems.push("overlap: " + row.textContent.slice(0, 50));
      }));
    }
    const labels = [...root.querySelectorAll("svg text")].map(node => ({ text: node.textContent, box: node.getBoundingClientRect() }));
    labels.forEach((a, i) => labels.slice(i + 1).forEach(b => {
      if (a.box.left < b.box.right - 1 && b.box.left < a.box.right - 1 && a.box.top < b.box.bottom - 2 && b.box.top < a.box.bottom - 2) {
        problems.push("chart labels collide: " + a.text + " / " + b.text);
      }
    }));
    return [...new Set(problems)];
  }).then(problems => assert.deepEqual(problems, [], tag));
}

async function run(browser, { tag, viewport, mobile }) {
  const context = await browser.newContext({ viewport, isMobile: mobile, hasTouch: mobile, reducedMotion: "reduce", serviceWorkers: "block" });
  await context.addCookies([{ name: "mb_session", value: "developer", url: site }]);
  await context.addInitScript(() => {
    localStorage.setItem("mini-basketball-name", "ArenaTester");
    localStorage.setItem("arena-continue-as-guest", "1");
    localStorage.setItem("mini-basketball-cookie-choice", "declined");
  });
  const page = await context.newPage();
  const errors = [], periods = [], taps = [], spends = [];
  let fail = false;
  page.on("pageerror", error => errors.push(String(error)));
  await page.route("**/*", route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== site) return route.abort();
    const path = url.pathname;
    if (path.startsWith("/api/")) {
      if (path === "/api/version") return route.fulfill({ json: build });
      if (path === "/api/games/status") return route.fulfill({ json: gameCatalog() });
      if (path === "/api/me") return route.fulfill({ json: { display_name: "jayeshVenkat", provider: "google", games_played: 0, best_score: 0, average_score: 0, progress_scope: "x", is_dev: true } });
      if (path === "/api/dev/ac-economy") {
        periods.push(url.searchParams.get("period"));
        return fail ? route.fulfill({ status: 500, json: { detail: "boom" } }) : route.fulfill({ json: report(url.searchParams.get("period")) });
      }
      if (path === "/api/dev/boosts") return route.fulfill({ json: { min: 1, max: 200, step: 1, boosts } });
      if (path === "/api/wallet/boosts/low-ac-tap") {
        taps.push(request.postDataJSON());
        // A failing report must not disturb play.
        return route.fulfill({ status: 429, json: { detail: "slow down" } });
      }
      if (path === "/api/wallet/boosts/spend") { spends.push(1); return route.fulfill({ status: 402, json: { detail: "no" } }); }
      if (path === "/api/wallet/boosts") return route.fulfill({ json: { balance: 0, catalog: {}, history: [] } });
      if (path.endsWith("/leaderboard")) return route.fulfill({ json: [] });
      if (path.startsWith("/api/wallet")) return route.fulfill({ json: { balance: 0, badges: [], newly_earned: [], newly_completed: [], challenges: [] } });
      return route.fulfill({ json: {} });
    }
    const file = resolve(web, path === "/" ? "index.html" : "." + decodeURIComponent(path));
    if (!file.startsWith(web + sep)) return route.abort();
    return route.fulfill({ path: file }).catch(() => route.abort().catch(() => {}));
  });
  const shot = async name => { if (shots) await page.screenshot({ path: shots + "/" + tag + "-" + name + ".png" }); };
  const act = locator => mobile ? locator.tap() : locator.click();

  try {
    await page.goto(site + "/", { waitUntil: "networkidle" });
    await act(page.locator("#arena-developer"));
    const tool = page.getByRole("button", { name: "AC Economy", exact: true });
    await tool.waitFor();
    assert((await tool.boundingBox()).height >= 44, tag + ": AC Economy button is too small");
    await act(tool);

    const root = page.locator("#dev-ac-economy");
    await root.locator('[data-kpi="minted"]').waitFor();
    const week = report("7d");
    assert((await root.locator('[data-kpi="minted"]').innerText()).includes(week.kpis.ac_minted.toLocaleString("en-US")), tag);
    assert((await root.locator('[data-kpi="sink"]').innerText()).includes("Sink Ratio"));
    assert((await root.locator('[data-kpi="liquidity"]').innerText()).includes("185"));
    await root.locator("svg [data-marker]").waitFor({ state: "attached" });
    await root.getByText("Boost prices tuned (Dec 24)").waitFor();
    assert.equal(await root.locator("[data-source]").count(), 3);
    assert.equal(await root.locator("[data-bucket]").count(), 4);
    assert.equal(await root.locator("[data-game]").count(), 5);
    assert.equal(await root.locator("[data-challenge]").count(), 8);
    assert.equal(await root.locator("[data-boost]").count(), 19, tag + ": every boost is priced");
    await page.waitForTimeout(400);
    await shot("economy");
    await check(page, tag);

    await act(root.getByRole("button", { name: "Show all 12 games" }));
    assert.equal(await root.locator("[data-game]").count(), 12);
    await act(root.getByRole("button", { name: "Show all 12", exact: true }));
    assert.equal(await root.locator("[data-challenge]").count(), 12);
    await act(root.getByRole("group", { name: "Challenge type" }).getByRole("button", { name: "Badge" }));
    assert.equal(await root.locator("[data-challenge]").count(), 4);
    await check(page, tag + " expanded");

    for (const [name, period] of [["24h", "24h"], ["30d", "30d"], ["All", "all"], ["7d", "7d"]]) {
      const button = root.getByRole("group", { name: "Period" }).getByRole("button", { name, exact: true });
      await act(button);
      await root.locator('.eco-report[data-period="' + period + '"][data-stale="false"]').waitFor();
      assert.equal(await button.getAttribute("aria-pressed"), "true");
      assert.equal(periods.at(-1), period);
      assert((await root.locator('[data-kpi="spent"]').innerText()).includes(report(period).kpis.ac_spent.toLocaleString("en-US")), tag + " " + period);
      await check(page, tag + " " + period);
      await shot("economy-" + period);
    }

    // A failed window says so instead of showing another window's figures, and recovers.
    fail = true;
    await act(root.getByRole("button", { name: "30d", exact: true }));
    await root.getByRole("alert").waitFor();
    assert.equal(await root.locator("[data-kpi]").count(), 0);
    fail = false;
    await act(root.getByRole("button", { name: "Try again" }));
    await root.locator('.eco-report[data-period="30d"]').waitFor();

    // A row's Edit opens that game's sliders, and Back returns here with the same window.
    const sliders = page.locator("#dev-arena-boost");
    await act(root.locator('[data-boost="turbo_rush/extra_life"] .eco-edit'));
    await sliders.locator("li").first().waitFor();
    assert.equal(await sliders.getByRole("combobox").inputValue(), "turbo_rush");
    assert.equal(await sliders.locator("li").count(), 2);
    await shot("edit-sliders");
    await act(sliders.getByRole("button", { name: "Back to Developer tools" }));
    await root.locator('.eco-report[data-period="30d"]').waitFor();
    await act(root.getByRole("button", { name: "Arena Boost sliders →" }));
    await sliders.locator("li").first().waitFor();
    assert.equal(await sliders.locator("li").count(), 19);
    await act(sliders.getByRole("button", { name: "Back to Developer tools" }));
    await root.locator('[data-kpi="minted"]').waitFor();
    await act(root.getByRole("button", { name: "Back to Developer tools" }));
    await act(tool);
    await act(root.getByRole("button", { name: "Close developer tools" }));
    await root.waitFor({ state: "detached" });

    // With 0 AC every boost is out of reach: a tap is reported once and nothing is bought.
    const tile = page.locator("#arena-tile-basketball");
    await tile.scrollIntoViewIfNeeded();
    await act(tile);
    await page.locator("#game-loading").waitFor({ state: "hidden" });
    const start = page.getByRole("button", { name: "Start game", exact: true });
    if (await start.count()) await act(start);
    const chip = page.locator('#arena-boosts [data-boost="retry_shot"]');
    await chip.getByText("Need 1 more AC").waitFor();
    await chip.scrollIntoViewIfNeeded();
    await act(chip);
    await act(chip);
    await page.waitForTimeout(500);
    assert.deepEqual(taps, [{ game: "basketball", boost: "retry_shot" }], tag);
    assert.equal(spends.length, 0, tag + ": a short wallet must not try to buy");
    await chip.getByText("Need 1 more AC").waitFor();
    assert.deepEqual(errors, []);
    console.log(tag + ": passed");
  } catch (error) {
    writeFileSync("failure-ac-economy-" + tag + ".png", await page.screenshot());
    throw error;
  } finally {
    await context.close();
  }
}

const browser = await chromium.launch({ args: ["--enable-unsafe-swiftshader", "--use-angle=swiftshader", "--ignore-gpu-blocklist"] });
try {
  // Feedback #254: kept sequential. Each view loads the Fast Hoops WebGL scene, and
  // running the views concurrently under SwiftShader on GitHub Actions starved
  // #game-loading past its 30s timeout, so the views keep the original one-at-a-time order.
  for (const view of views) await run(browser, view);
} finally {
  await browser.close();
}
