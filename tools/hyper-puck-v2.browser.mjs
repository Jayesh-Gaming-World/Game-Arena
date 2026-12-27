// Hyper Puck V2 in the exported app, served with a mocked API: switch it on in Games Control,
// open it from the lobby, drive the mallet, pause, score and check that nothing is clipped.
// Build first (node --experimental-strip-types tools/build-web.ts). PUCK_SHOTS=<dir> keeps pictures.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdirSync, readFileSync } from "node:fs";
import { resolve, sep } from "node:path";
import { gameCatalog } from "./game-catalog-fixture.mjs";

const { chromium } = createRequire(import.meta.url)("playwright");
const web = resolve(import.meta.dirname, "../web");
const build = JSON.parse(readFileSync(resolve(web, "build-info.json"), "utf8"));
const site = "https://arena.test";
const shots = process.env.PUCK_SHOTS;
if (shots) mkdirSync(shots, { recursive: true });
const views = [
  { name: "desktop", viewport: { width: 1280, height: 800 }, touch: false },
  { name: "phone", viewport: { width: 390, height: 844 }, touch: true },
  { name: "small-phone", viewport: { width: 320, height: 568 }, touch: true },
  { name: "landscape", viewport: { width: 844, height: 390 }, touch: true },
  { name: "narrow-landscape", viewport: { width: 667, height: 375 }, touch: true },
  { name: "square-desktop", viewport: { width: 820, height: 800 }, touch: false },
];

function serve(state) {
  return async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== site) return route.abort();
    const path = url.pathname;
    if (path === "/api/version") return route.fulfill({ json: build });
    if (path === "/api/games/status") return route.fulfill({ json: gameCatalog(state.statuses) });
    if (path.startsWith("/api/dev/games/") && request.method() === "PATCH") {
      const slug = path.split("/").pop();
      const { status } = request.postDataJSON();
      state.statuses[slug] = status;
      return route.fulfill({ json: { slug, status, updated_at: new Date().toISOString() } });
    }
    if (path === "/api/dev/games/stats") return route.fulfill({ json: { period: url.searchParams.get("period"), tracked_since: null, games: [] } });
    if (path === "/api/me") return state.developer
      ? route.fulfill({ json: { id: 1, display_name: "Arena Dev", provider: "google", is_dev: true, progress_scope: "user:1", games_played: 0, best_score: 0, average_score: 0 } })
      : route.fulfill({ status: 401, json: {} });
    if (path === "/api/leaderboard") return route.fulfill({ json: [] });
    if (path === "/api/scores") { state.scores.push(request.postDataJSON()); return route.fulfill({ status: 201, json: {} }); }
    if (path === "/api/wallet/hyper_puck_v2" && request.method() === "POST") state.reports.push(request.postDataJSON());
    if (path === "/api/wallet/boosts") return route.fulfill({ json: { catalog: {} } });
    if (path.startsWith("/api/wallet")) return route.fulfill({
      json: { balance: 100, badges: [], newly_earned: [], newly_completed: [], challenges: [], history: [] },
    });
    if (path.startsWith("/api/")) return route.fulfill({ json: {} });
    const file = resolve(web, path === "/" ? "index.html" : "." + decodeURIComponent(path));
    if (!file.startsWith(web + sep)) return route.abort();
    return route.fulfill({ path: file }).catch(() => route.abort().catch(() => {}));
  };
}

async function newPage(browser, view, state) {
  const context = await browser.newContext({ viewport: view.viewport, isMobile: view.touch, hasTouch: view.touch, serviceWorkers: "block" });
  const page = await context.newPage();
  page.setDefaultTimeout(45000);
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.addInitScript(() => {
    localStorage.setItem("mini-basketball-name", "ArenaTester");
    localStorage.setItem("arena-continue-as-guest", "1");
    localStorage.setItem("mini-basketball-cookie-choice", "declined");
  });
  await page.route("**/*", serve(state));
  return { context, page, errors };
}

const rink = (page, read) => page.evaluate(read);
const mallet = page => rink(page, () => ({ ...document.getElementById("hyperpuck2-canvas").rink.game.player }));
const phase = page => page.locator("#hyperpuck2-play").getAttribute("data-phase");

// The whole table and its controls are on screen, with no sideways scroll and no overlap.
async function checkLayout(page, label) {
  const report = await page.evaluate(() => {
    const box = id => document.getElementById(id)?.getBoundingClientRect().toJSON();
    const buttons = [...document.querySelectorAll('#hyperpuck2-play [role="button"], #hyperpuck2-play [role="radio"]')]
      .filter(node => node.getBoundingClientRect().width)
      .map(node => ({ name: node.getAttribute("aria-label") || node.textContent, inCard: !!node.closest("#hyperpuck2-start, #hyperpuck2-pause, #hyperpuck2-over"), ...node.getBoundingClientRect().toJSON() }));
    return {
      canvas: box("hyperpuck2-canvas"), score: box("hyperpuck2-score"), boosts: box("arena-boosts"), buttons,
      card: box("hyperpuck2-start") || box("hyperpuck2-pause") || box("hyperpuck2-over"),
      width: innerWidth, height: innerHeight, overflow: document.documentElement.scrollWidth - innerWidth,
    };
  });
  const { canvas, score, boosts, card, width, height } = report;
  // The table is vertical on every screen: taller than it is wide, CPU goal at the top.
  assert.ok(canvas.height > canvas.width, "table is vertical " + JSON.stringify(canvas));
  const ends = await page.evaluate(() => {
    const c = document.getElementById("hyperpuck2-canvas");
    return { mine: c.rink.screen(0, 300).y, theirs: c.rink.screen(1000, 300).y, vertical: document.getElementById("hyperpuck2-play").dataset.vertical };
  });
  assert.equal(ends.vertical, "true", "data-vertical " + label);
  assert.ok(ends.mine > ends.theirs, "your goal is at the bottom " + label + " " + JSON.stringify(ends));
  const where = label + " " + JSON.stringify(report);
  assert.ok(report.overflow <= 0, "horizontal overflow " + where);
  for (const item of [canvas, score, boosts, ...report.buttons].filter(Boolean)) {
    assert.ok(item.left >= -0.5 && item.right <= width + 0.5 && item.top >= -0.5 && item.bottom <= height + 0.5, "clipped " + where);
  }
  const overlaps = (a, b) => a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1;
  assert.ok(!overlaps(canvas, score), "score covers the table " + where);
  if (boosts) assert.ok(!overlaps(canvas, boosts) && !overlaps(score, boosts), "boosts overlap " + where);
  // Start, pause and result cards never cover the score, the controls or the boosts.
  if (card) for (const item of [score, boosts, ...report.buttons.filter(b => !b.inCard)].filter(Boolean)) {
    assert.ok(!overlaps(card, item), "card covers the HUD " + where);
  }
  return report;
}

const browser = await chromium.launch({ args: ["--no-sandbox"] });
try {
  // Games Control: V2 is listed as archived, stays out of the lobby, and can be swapped in.
  for (const view of views.filter(v => v.name !== "small-phone")) {
    const state = { developer: true, statuses: {}, scores: [], reports: [] };
    const { context, page, errors } = await newPage(browser, view, state);
    await page.addInitScript(() => localStorage.setItem("mini-basketball-session:https://arena.test", "dev-token"));
    await page.goto(site);
    await page.locator("#arena-tile-hyper-puck").waitFor({ state: "attached" });
    assert.equal(await page.locator("#arena-tile-hyper-puck-v2").count(), 0, "archived V2 is not in the lobby");
    {
        await page.locator("#arena-developer").click();
        await page.locator("#developer-tool-games").click();
        const row = page.locator('[data-game="hyper-puck-v2"]');
        await row.locator('[data-game-status="archived"]').waitFor();
        await row.scrollIntoViewIfNeeded();
        if (shots) await page.screenshot({ path: shots + "/" + view.name + "-games-control.png" });
        await row.locator("select").selectOption("active");
        await row.getByRole("button", { name: "Save Hyper Puck V2 status" }).click();
        await row.locator('[data-game-status="active"]').waitFor();
      assert.equal(state.statuses["hyper-puck-v2"], "active");
    }
    assert.deepEqual(errors, []);
    await context.close();
  }

  for (const view of views) {
    const state = { statuses: { "hyper-puck": "archived", "hyper-puck-v2": "active" }, scores: [], reports: [] };
    const { context, page, errors } = await newPage(browser, view, state);
    const label = view.name;
    await page.goto(site);
    const tile = page.locator("#arena-tile-hyper-puck-v2");
    await tile.scrollIntoViewIfNeeded();
    assert.equal(await page.locator("#arena-tile-hyper-puck").count(), 0);
    if (shots) await page.screenshot({ path: shots + "/" + label + "-lobby.png" });
    await tile.click();
    const canvas = page.locator("#hyperpuck2-canvas");
    await canvas.waitFor();
    await page.locator("#game-loading").waitFor({ state: "hidden" });
    await page.locator("#hyperpuck2-start").waitFor();
    await page.waitForTimeout(1200);
    assert.equal(await page.locator("#hyperpuck2-play").getAttribute("data-vertical"), "true", label + " table is vertical");
    const startBox = await canvas.boundingBox();
    assert.ok(startBox.height > startBox.width, label + " table rect is taller than wide " + JSON.stringify(startBox));
    assert.equal(await page.getByRole("radio", { name: "Casual" }).getAttribute("aria-checked"), "true");
    if (shots) await page.screenshot({ path: shots + "/" + label + "-start.png" });
    await checkLayout(page, label + " start");

    await page.getByRole("button", { name: "Play", exact: true }).click();
    assert.equal(await phase(page), "drop");
    await page.waitForTimeout(1100);
    await checkLayout(page, label + " playing");

    // Drive the mallet: the mouse tracks it, a finger leads it.
    const box = await canvas.boundingBox();
    const before = await mallet(page);
    const to = { x: box.x + box.width * 0.25, y: box.y + box.height * 0.88 };
    const touch = view.touch ? await context.newCDPSession(page) : null;
    if (touch) {
      await touch.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: to.x + 6, y: to.y - 6 }] });
      for (let i = 1; i <= 4; i++) await touch.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: to.x + 6 - i, y: to.y - 6 + i }] });
    } else await page.mouse.move(to.x, to.y, { steps: 4 });
    await page.waitForTimeout(300);
    const after = await mallet(page);
    assert.ok(Math.hypot(after.u - before.u, after.v - before.v) > 40, label + " mallet follows the pointer");
    if (touch) {
      const at = await page.evaluate(() => {
        const c = document.getElementById("hyperpuck2-canvas");
        const p = c.rink.screen(c.rink.game.player.u, c.rink.game.player.v);
        const r = c.getBoundingClientRect();
        return { x: r.left + p.x, y: r.top + p.y };
      });
      const lead = to.y + -2 - at.y;
      assert.ok(lead > 30, label + " mallet leads the finger by " + lead);
      await touch.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    } else {
      const held = await mallet(page);
      await page.keyboard.down("ArrowDown");
      await page.waitForTimeout(250);
      await page.keyboard.up("ArrowDown");
      // On the vertical table ArrowDown moves your mallet down toward your own (bottom) goal.
      assert.ok((await mallet(page)).u < held.u - 40, "arrow keys steer down the vertical table");
      const heldUp = await mallet(page);
      await page.keyboard.down("KeyW");
      await page.waitForTimeout(250);
      await page.keyboard.up("KeyW");
      assert.ok((await mallet(page)).u > heldUp.u + 40, "W steers up the vertical table");
    }

    // Frame pacing while the rink is live.
    const fps = await page.evaluate(() => new Promise(done => {
      let n = 0; const from = performance.now();
      const tick = now => { n++; if (now - from < 1000) requestAnimationFrame(tick); else done(n * 1000 / (now - from)); };
      requestAnimationFrame(tick);
    }));
    console.log(label + " fps " + fps.toFixed(0));

    await page.getByRole("button", { name: "Pause" }).click();
    await page.locator("#hyperpuck2-pause").waitFor();
    const frozen = await rink(page, () => ({ ...document.getElementById("hyperpuck2-canvas").rink.game.puck }));
    await page.waitForTimeout(350);
    assert.deepEqual(await rink(page, () => ({ ...document.getElementById("hyperpuck2-canvas").rink.game.puck })), frozen, "pause holds the puck");
    if (shots) await page.screenshot({ path: shots + "/" + label + "-paused.png" });
    await checkLayout(page, label + " paused");
    await page.locator("#hyperpuck2-pause").getByRole("button", { name: "Resume" }).click();
    await page.locator("#hyperpuck2-pause").waitFor({ state: "hidden" });

    // Set up an open goal, then the winning one: score, report and leaderboard save.
    const shoot = () => page.evaluate(() => {
      const { game } = document.getElementById("hyperpuck2-canvas").rink;
      game.phase = "play";
      Object.assign(game.ai, { u: 900, v: 50 });
      Object.assign(game.brain, { u: 900, v: 50, wait: 5, striking: false });
      Object.assign(game.puck, { u: 900, v: 300, vu: 1200, vv: 0 });
    });
    await shoot();
    await page.locator('#hyperpuck2-play[data-goals="1"]').waitFor();
    await page.locator("#hyperpuck2-toast").waitFor();
    await page.waitForTimeout(150);
    if (shots) await page.screenshot({ path: shots + "/" + label + "-goal.png" });
    await page.waitForTimeout(2400);
    if (shots) await page.screenshot({ path: shots + "/" + label + "-playing.png" });
    await rink(page, () => { document.getElementById("hyperpuck2-canvas").rink.game.goals = 6; });
    await shoot();
    await page.locator("#hyperpuck2-over").waitFor();
    await page.waitForTimeout(300);
    assert.equal(state.scores.length, 1);
    assert.equal(state.scores[0].game, "hyper_puck_v2");
    assert.ok(state.reports.some(r => r.matches_won === 1));
    if (shots) await page.screenshot({ path: shots + "/" + label + "-over.png" });
    await checkLayout(page, label + " over");

    // Space replays; maximize keeps the whole table on screen.
    await page.evaluate(() => document.activeElement?.blur());
    await page.keyboard.press("Space");
    assert.equal(await phase(page), "drop");
    await page.locator("#maximize-button").click();
    await page.waitForTimeout(900);
    await checkLayout(page, label + " maximized");
    if (shots) await page.screenshot({ path: shots + "/" + label + "-maximized.png" });
    assert.deepEqual(errors, []);
    await context.close();
    console.log(label + " ok");
  }
} finally {
  await browser.close();
}
console.log("Hyper Puck V2 browser checks passed.");
