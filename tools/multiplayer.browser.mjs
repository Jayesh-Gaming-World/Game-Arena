// Run against a disposable local preview with Playwright installed as for lobby-smoke.mjs.
// Each page has an independent browser context so the guest identities cannot collide.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { writeFileSync } from "node:fs";
import { assertNavUnchanged } from "./nav-screenshot.mjs";

const site = new URL(process.argv[2]);
assert.ok(
  ["127.0.0.1", "localhost", "[::1]"].includes(site.hostname) &&
    site.protocol === "http:",
);
assert.ok(
  site.port && site.port !== "8000",
  "Use a separate test server and database.",
);
const { PNG } = createRequire(new URL("../client/package.json", import.meta.url))("pngjs");
const engines = createRequire(import.meta.url)("playwright");
const engine = process.env.ARENA_TEST_ENGINE ?? "chromium";
assert.ok(["chromium", "firefox", "webkit"].includes(engine));
const browser = await engines[engine].launch();
const button = (page, name) => page.getByRole("button", { name, exact: true });
const failures = [];
async function lobby(width, height, { lowGraphics = false } = {}) {
  const page = await browser.newPage({
    viewport: { width, height },
    hasTouch: true,
  });
  page.setDefaultTimeout(15000);
  page.on("pageerror", (error) => failures.push(error.name));
  page.on("response", (res) => {
    if (res.status() >= 500) failures.push(res.status());
  });
  await page.addInitScript((low) => {
    if (low) localStorage.setItem("arena_graphics_quality", "low");
    localStorage.setItem("mini-basketball-cookie-choice", "declined");
    localStorage.setItem("mini-basketball-name", "ArenaTester");
  }, lowGraphics);
  await page.goto(site.href, { waitUntil: "domcontentloaded" });
  return page;
}

async function player(width, height, keepQueue = false) {
  const page = await lobby(width, height);
  if (keepQueue) {
    await page.locator("#arena-tile-spin-clash").tap();
    await button(page, "Find opponent").tap();
    await button(page, "Browse Arena").tap();
  }
  await page.locator("#arena-tile-pool-masters").tap();
  await button(page, "Find opponent").click();
  return page;
}
async function inReach(page, name) {
  const control = button(page, name);
  await control.waitFor();
  await page.locator("#game-loading").waitFor({ state: "hidden" });
  const visible = await control.evaluate(async (el) => {
    await new Promise((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(resolve)),
    );
    const r = el.getBoundingClientRect();
    return (
      r.width > 0 &&
      r.height > 0 &&
      r.left >= -1 &&
      r.top >= -1 &&
      r.right <= innerWidth + 1 &&
      r.bottom <= innerHeight + 1 &&
      el.contains(
        document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2),
      )
    );
  });
  assert.ok(
    visible,
    name + " is clipped or covered at " + JSON.stringify(page.viewportSize()),
  );
}

async function checkPanelGap(page, panel, slug) {
  await panel.waitFor();
  await page.locator("#game-loading").waitFor({ state: "hidden" });
  const { width, height } = page.viewportSize();
  const expected = width > height && height <= 500 ? 6 : 10;
  // Resizing swaps the desktop tabs and phone menu, replacing #arena-nav.
  // Wait for the new controls before scrolling or measuring their container.
  const nav = page.locator("#arena-nav");
  const action = width <= 640 || height <= 500 ? "Game menu" : "Leaderboard";
  await button(nav, action).waitFor();
  await nav.scrollIntoViewIfNeeded();
  const context = slug + " at " + width + "×" + height;
  const { gap, blocked } = await panel.evaluate(async (el) => {
    await new Promise((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(resolve)),
    );
    const buttons = Array.from(document.querySelectorAll('#arena-nav [role="button"]'));
    const bottom = Math.max(...buttons.map((b) => b.getBoundingClientRect().bottom));
    const blocked = buttons.filter((button) => {
      const r = button.getBoundingClientRect();
      if (!r.width || !r.height || r.left < 0 || r.right > innerWidth ||
          r.top < 0 || r.bottom > innerHeight) return true;
      return [r.top + 3, r.top + r.height / 2, r.bottom - 3].some((y) =>
        !button.contains(document.elementFromPoint(r.left + r.width / 2, y)),
      );
    });
    return {
      gap: el.getBoundingClientRect().top - bottom,
      blocked: blocked.map((b) => b.getAttribute("aria-label") || b.textContent),
    };
  });
  assert.ok(
    Math.abs(gap - expected) <= 1,
    context + ": expected " + expected + "px, got " + gap,
  );
  assert.deepEqual(blocked, [], context + " has obstructed navigation buttons");

  // Hide only the game panel, preserving the position of the navigation.
  const visible = await nav.screenshot({ animations: "disabled" });
  const unobstructed = await nav.screenshot({
    animations: "disabled",
    style: "#arena-topbar + div { visibility: hidden !important }",
  });
  try {
    assertNavUnchanged(visible, unobstructed, context);
  } catch (error) {
    writeFileSync("failure-" + slug + "-nav.png", visible);
    writeFileSync("failure-" + slug + "-reference.png", unobstructed);
    throw error;
  }
}

// The scene can move and the panel can be taller than the viewport. Compare
// just the middle pixel of both 3px edges, away from rounded corners and HUDs.
async function checkGoldFrame(page, panel, slug) {
  const { width, height } = page.viewportSize();
  const context = slug + " at " + width + "×" + height;
  const { border, left, right, top, bottom } = await panel.evaluate(el => {
    const style = getComputedStyle(el);
    const { left, right, top, bottom } = el.getBoundingClientRect();
    return { border: [style.borderWidth, style.borderRadius, style.borderColor], left, right, top, bottom };
  });
  assert.deepEqual(border, ["3px", "16px", "rgb(217, 164, 65)"], context);
  const y = Math.round((Math.max(top, 0) + Math.min(bottom, height)) / 2);
  assert.ok(y > top + 24 && y < bottom - 24 && left >= -0.5 && right <= width + 0.5, context);
  const strip = PNG.sync.read(await page.screenshot({
    clip: { x: 0, y: y - 8, width, height: 16 }, animations: "disabled", scale: "css",
  }));
  for (const x of [Math.round(left) + 1, Math.round(right) - 2]) {
    for (let row = 0; row < strip.height; row++) {
      const i = 4 * (row * strip.width + x);
      assert.ok([217, 164, 65].every((v, j) => Math.abs(strip.data[i + j] - v) <= 4),
        context + " missing gold at " + x + "," + (y - 8 + row));
    }
  }
}

async function checkStageLayout(slug, selector) {
  // Keep real WebGL and the full viewport on software renderers. Use the
  // game's low setting for these frame checks, leaving club play on Auto.
  const page = await lobby(1280, 800, { lowGraphics: true });
  try {
    await page.locator("#arena-tile-" + slug).click();
    await page.mouse.move(0, 0);
    if (slug === "cricket-smash") {
      await inReach(page, "Maximize");
      await checkGoldFrame(page, page.locator("#cricket-panel"), slug + " setup");
      await button(page, "Start match").tap();
    }
    const stage = page.locator(selector);
    // The stage mounts hidden while software rendering prepares the first WebGL frame.
    await stage.waitFor({ state: "attached" });
    await page.locator("#game-loading").waitFor({ state: "hidden", timeout: 45000 });
    await stage.waitFor({ state: "visible" });
    for (const [width, height] of [[1280, 800], [390, 844], [844, 390]]) {
      console.log("Checking", slug, "at", width, "×", height);
      await page.setViewportSize({ width, height });
      await button(page.locator("#arena-nav"), width === 1280 ? "Leaderboard" : "Game menu").waitFor();
      // Resizing the canvas can also take several frames on software renderers.
      await button(page, "Maximize").scrollIntoViewIfNeeded({ timeout: 45000 });
      await inReach(page, "Maximize");
      await checkGoldFrame(page, stage, slug);
      if (slug === "bullseye" && height <= 500) {
        // The Throw dart button casts a shadow beside the frame in landscape.
        await inReach(page, "Throw dart");
        await button(page, "Maximize").click();
        await inReach(page, "Minimize");
        await inReach(page, "Throw dart");
        await checkGoldFrame(page, stage, "bullseye maximized");
        await button(page, "Minimize").click();
        await inReach(page, "Maximize");
        await checkGoldFrame(page, stage, "bullseye restored");
      }
    }
    if (slug === "strike-zone") {
      await page.setViewportSize({ width: 1280, height: 800 });
      await button(page.locator("#arena-nav"), "Leaderboard").waitFor();
      // Gutter on the first ball, then clear all ten pins with the second.
      for (let i = 0; i < 26; i++) await page.keyboard.press("ArrowRight");
      await button(page, "Roll ball").click();
      await stage.getByText("Gutter ball", { exact: true }).waitFor({ timeout: 45000 });
      for (let i = 0; i < 4; i++) await button(page, "Aim increase").tap();
      await button(page, "Roll ball").click();
      await stage.getByText("Spare!", { exact: true }).waitFor({ timeout: 45000 });
      await page.locator("#bowling-board").getByText("– /", { exact: true }).waitFor();
    }
  } catch (error) {
    await page.screenshot({ path: "failure-" + slug + ".png" }).catch(() => {});
    throw error;
  } finally {
    await page.context().close();
  }
}

// Club setup and countdown have no GameFrame. They should use the same
// desktop gutters and centered header as the normal play view.
async function checkClubDesktop(panel, context) {
  const { insets, titleOffset, navOffset } = await panel.evaluate((el) => {
    const title = document.createRange();
    title.selectNodeContents(document.querySelector("#arena-game-title"));
    const buttons = document.querySelectorAll('#arena-nav [role="button"]');
    const first = buttons[0].getBoundingClientRect();
    const last = buttons[buttons.length - 1].getBoundingClientRect();
    const text = title.getBoundingClientRect();
    const { left, right } = el.getBoundingClientRect();
    const width = document.querySelector("#game-scroll").clientWidth;
    return {
      insets: [left, width - right].map(Math.round),
      titleOffset: (text.left + text.right - width) / 2,
      navOffset: (first.left + last.right - width) / 2,
    };
  });
  assert.deepEqual(insets, [20, 20], context + " desktop panel gutters");
  assert.ok(Math.abs(titleOffset) <= 1, context + " title off center by " + titleOffset);
  assert.ok(Math.abs(navOffset) <= 1, context + " navigation off center by " + navOffset);
}

async function checkClubLayout(slug) {
  const page = await lobby(1280, 800);
  try {
    await page.locator("#arena-tile-" + slug).click();
    await page.mouse.move(0, 0);
    for (const playing of [false, true]) {
      if (playing) await button(page, "Play solo").tap();
      const panel = page.locator(playing
        ? "#game-frame-club > #game-body > :first-child"
        : "#arena-topbar + div");
      for (const [width, height] of [[1280, 800], [1440, 900], [660, 960], [390, 844], [844, 390]]) {
        await page.setViewportSize({ width, height });
        await checkPanelGap(page, panel, slug);
        const context = slug + (playing ? " play" : " setup") + " at " + width;
        if (width >= 981) await checkClubDesktop(panel, context);
        await checkGoldFrame(page, panel, context);
      }
    }
    if (slug === "pool-masters") {
      const panel = page.locator("#game-body > :first-child");
      await button(page, "Maximize").click();
      await inReach(page, "Minimize");
      await checkGoldFrame(page, panel, slug + " maximized");
      await button(page, "Minimize").tap();
      await inReach(page, "Maximize");
      await checkGoldFrame(page, panel, slug + " restored");
    }
  } catch (error) {
    await page.screenshot({ path: "failure-" + slug + ".png" }).catch(() => {});
    throw error;
  } finally {
    await page.context().close();
  }
}

// The auto-opened invitation never covers the game header's title or buttons.
async function checkInviteClearsHeader(page) {
  const home = page.viewportSize();
  for (const [width, height] of [[390, 844], [844, 390], [1280, 800]]) {
    await page.setViewportSize({ width, height });
    const context = "invitation at " + width + "×" + height;
    const phone = width <= 640 || height <= 500;
    await button(page.locator("#arena-nav"), phone ? "Game menu" : "Leaderboard").waitFor();
    await page.locator("#game-loading").waitFor({ state: "hidden" });
    // Measure with the header fully in view.
    await page.locator("#arena-nav").evaluate((nav) => {
      for (let el = nav.parentElement; el; el = el.parentElement) el.scrollTop = 0;
    });
    const { popup, header, controls } = await button(page, "Hide invitations ▴").evaluate(async (hide) => {
      for (let frame = 0; frame < 3; frame++)
        await new Promise((resolve) => requestAnimationFrame(resolve));
      const box = (el) => el.getBoundingClientRect().toJSON();
      const topbar = document.querySelector("#arena-topbar");
      return {
        popup: box(hide.parentElement),
        header: box(topbar),
        controls: Array.from(topbar.querySelectorAll('[role="button"], [dir="auto"]'), (el) => {
          const range = document.createRange();
          range.selectNodeContents(el);
          const target = el.getAttribute("role") === "button" ? el : range;
          return { name: el.getAttribute("aria-label") || el.textContent, ...box(target) };
        }),
      };
    });
    const covered = controls
      .filter((c) => c.right > popup.left - 8 && c.left < popup.right + 8 &&
        c.bottom > popup.top - 8 && c.top < popup.bottom + 8)
      .map((c) => c.name);
    assert.deepEqual(covered, [], context + " covers or crowds the header");
    assert.ok(popup.bottom <= height, context + " runs off the screen");
    if (phone)
      assert.ok(popup.top - header.bottom >= 8, context + " crowds the header");
  }
  await page.setViewportSize(home);
}

async function play(width, height, keepQueue) {
  const [a, b] = await Promise.all([
    player(width, height, keepQueue),
    player(height, width),
  ]);
  const accept = (p) => button(p, "Join Pool Masters");
  await Promise.all([accept(a).waitFor(), accept(b).waitFor()]);
  for (const page of [a, b]) await checkInviteClearsHeader(page);
  await accept(a).click();
  await a.getByText("Confirming…", { exact: true }).first().waitFor();
  await accept(b).click();
  await Promise.all([inReach(a, "Shoot"), button(b, "Rival aiming").waitFor()]);
  if (keepQueue) {
    await a.getByRole("button", { name: /^Queues,/ }).tap();
    await button(a, "Close queues").waitFor();
    await a.keyboard.press("Space");
    await button(a, "Close queues").tap();
    await button(a, "Shoot").waitFor();
  }
  for (const page of [a, b]) {
    assert.equal(await page.locator("#club-field #maximize-button").count(), 0);
    await inReach(page, "Maximize");
    await inReach(page, "Leave");
    await button(page, "Maximize").click();
    await inReach(page, "Minimize");
    await inReach(page, "Leave");
    await button(page, "Minimize").click();
  }
  await button(a, "Shoot").click();
  await Promise.all([
    button(a, "Shoot").waitFor({ state: "hidden" }),
    button(b, "Rival aiming").waitFor({ state: "hidden" }),
  ]);
  // The break passes the turn: each player reads it from their own side.
  await b.getByText(/Rival .+ — your shot/).first().waitFor();
  await a.getByText(/You .+ — Rival’s shot/).first().waitFor();
  await button(b, "Shoot").click();
  await a
    .getByText(/Shot in motion/)
    .first()
    .waitFor();
  await button(b, "Leave").click();
  await button(b, "Leave duel").click();
  await button(a, "Match setup").waitFor();
  await Promise.all([a.context().close(), b.context().close()]);
  assert.deepEqual(failures, []);
}
try {
  for (const slug of ["pool-masters", "spin-clash", "arrow-legends", "mini-golf-paradise"]) {
    await checkClubLayout(slug);
  }
  for (const [slug, selector] of Object.entries({
    basketball: "#game-frame-basketball #game-body > :first-child",
    bullseye: "#bullseye-stage",
    "galaxy-blitz": "#galaxy-stage",
    "turbo-rush": "#turbo-stage",
    "penalty-kings": "#penalty-stage",
    "strike-zone": "#bowling-stage",
    "cricket-smash": "#cricket-ground",
    "hyper-puck": "#hyperpuck-stage",
  })) await checkStageLayout(slug, selector);
  await play(844, 390, false);
  await play(568, 320, true);
  console.log(
    "Passed 12 game frames, two-window Pool Masters, turn exchange, fullscreen, controls and leave.",
  );
} finally {
  await browser.close();
}
