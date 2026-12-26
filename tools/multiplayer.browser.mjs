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
const engines = createRequire(import.meta.url)("playwright");
const engine = process.env.ARENA_TEST_ENGINE ?? "chromium";
assert.ok(["chromium", "firefox", "webkit"].includes(engine));
const browser = await engines[engine].launch();
const button = (page, name) => page.getByRole("button", { name, exact: true });
const failures = [];
async function lobby(width, height) {
  const page = await browser.newPage({
    viewport: { width, height },
    hasTouch: true,
  });
  page.setDefaultTimeout(15000);
  page.on("pageerror", (error) => failures.push(error.name));
  page.on("response", (res) => {
    if (res.status() >= 500) failures.push(res.status());
  });
  await page.addInitScript(() => {
    localStorage.setItem("mini-basketball-cookie-choice", "declined");
    localStorage.setItem("mini-basketball-name", "ArenaTester");
  });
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
      for (const [width, height] of [[1280, 800], [660, 960], [390, 844], [844, 390]]) {
        await page.setViewportSize({ width, height });
        await checkPanelGap(page, panel, slug);
      }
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
  await play(844, 390, false);
  await play(568, 320, true);
  console.log(
    "Passed two-window Pool Masters, turn exchange, fullscreen, controls and leave.",
  );
} finally {
  await browser.close();
}
