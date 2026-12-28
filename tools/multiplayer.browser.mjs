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
async function lobby(width, height, { lowGraphics = false, tableHttpFallback = false } = {}) {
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
  // Install the interception before the document captures the native WebSocket constructor.
  if (tableHttpFallback) await page.routeWebSocket("**/ws/club", socket => socket.close());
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

async function checkQueueRefresh(width, height) {
  const tap = width < 640;
  // This flow checks queue persistence. Use the phone's low graphics preset
  // so cold WebGL startup on software renderers does not starve touch input.
  const page = await lobby(width, height, { lowGraphics: tap });
  const press = locator => tap ? locator.tap() : locator.click();
  const queues = (count) => `Queues, ${count} waiting, 0 ready`;
  const traffic = [];
  page.on("response", response => {
    const path = new URL(response.url()).pathname;
    if (path.startsWith("/api/club/") && path.endsWith("/queue")) {
      traffic.push([path, response.request().postDataJSON()?.action, response.status()]);
    }
  });
  const queueResponse = (game, action) => page.waitForResponse(response =>
    response.ok() &&
    new URL(response.url()).pathname === `/api/club/${game}/queue` &&
    response.request().postDataJSON()?.action === action);
  const joined = game => queueResponse(game, "join");
  try {
    for (const slug of ["pool-masters", "spin-clash"]) {
      await press(page.locator("#arena-tile-" + slug));
      await Promise.all([joined(slug.replaceAll("-", "_")), press(button(page, "Find opponent"))]);
      await press(button(page, "Browse Arena"));
    }
    await Promise.all([
      joined("pool_masters"), joined("spin_clash"),
      page.reload({ waitUntil: "domcontentloaded" }),
    ]);
    await inReach(page, queues(2));
    await press(button(page, queues(2)));
    await Promise.all([queueResponse("spin_clash", "leave"), press(button(page, "Cancel Spin Clash"))]);
    await press(button(page, "Close queues"));
    await Promise.all([joined("pool_masters"), page.reload({ waitUntil: "domcontentloaded" })]);
    await inReach(page, queues(1));
    await press(button(page, queues(1)));
    assert.equal(await button(page, "Cancel Spin Clash").count(), 0, "Canceled queue came back");
    await Promise.all([queueResponse("pool_masters", "leave"), press(button(page, "Cancel Pool Masters"))]);
    await page.locator("#club-queue-badge").waitFor({ state: "hidden" });
    if (tap) {
      await press(page.locator("#arena-tile-hyper-puck"));
      // Wait for the loading gate and verify the touch target before tapping.
      await inReach(page, "Play Online 1v1");
      await press(button(page, "Play Online 1v1"));
      // The response to join can reach Playwright before the app stores the
      // ticket. A poll confirms the page can release that ticket on reload.
      await Promise.all([queueResponse("hyper_puck", "poll"), press(button(page, "Queue for Online 1v1"))]);
      await Promise.all([joined("hyper_puck"), page.reload({ waitUntil: "domcontentloaded" })]);
      await inReach(page, queues(1));
      await press(page.locator("#arena-tile-hyper-puck"));
      await inReach(page, "Cancel queue");
      await Promise.all([queueResponse("hyper_puck", "leave"), press(button(page, "Cancel queue"))]);
      await page.locator("#club-queue-badge").waitFor({ state: "hidden" });
    }
    console.log(`Passed queue refresh and cancel at ${width}×${height}`);
  } catch (error) {
    console.error("Queue requests before failure", traffic.slice(-16));
    await page.screenshot({ path: `failure-queue-reload-${width}.png` }).catch(() => {});
    throw error;
  } finally {
    await page.context().close();
  }
}

async function checkReadyPauseActions(page) {
  const dialog = page.locator("#online-pause-dialog");
  await dialog.getByText("Waiting for your opponent to resume.", { exact: true }).waitFor();
  for (const name of ["Pause game", "Exit match"]) await inReach(page, name);

  const controls = {};
  for (const name of ["Ready", "Pause game", "Exit match"]) {
    const action = button(dialog, name);
    assert.equal(await action.isDisabled(), name === "Ready", `${name} disabled state`);
    controls[name] = await action.getByText(name, { exact: true }).evaluate((label) => {
      const button = label.closest('[role="button"]');
      const panel = label.closest("#online-pause-dialog");
      const style = getComputedStyle(button);
      const rgb = color => color.match(/\d+/g).slice(0, 3).map(Number);
      const panelColor = rgb(getComputedStyle(panel).backgroundColor);
      const opacity = Number(style.opacity);
      const luminance = (color, alpha = 1) => {
        const [r, g, b] = color.map((value, index) => {
          value = alpha * value + (1 - alpha) * panelColor[index];
          const channel = value / 255;
          return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
        });
        return 0.2126 * r + 0.7152 * g + 0.0722 * b;
      };
      const ratio = (a, b) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
      const background = luminance(rgb(style.backgroundColor), opacity);
      const surrounding = luminance(panelColor);
      const bounds = button.getBoundingClientRect();
      return {
        background,
        textContrast: ratio(luminance(rgb(getComputedStyle(label).color), opacity), background),
        controlContrast: Math.max(ratio(background, surrounding), ratio(luminance(rgb(style.borderTopColor), opacity), surrounding)),
        visible: bounds.height >= 44 && bounds.left >= 0 && bounds.top >= 0 &&
          bounds.right <= innerWidth + 1 && bounds.bottom <= innerHeight + 1,
      };
    });
    const { visible, textContrast, controlContrast } = controls[name];
    assert(visible && textContrast >= 4.5, `${name} is hard to read at ${JSON.stringify(page.viewportSize())}`);
    if (name !== "Ready") assert(controlContrast >= 3, `${name} blends into the pause dialog`);
  }
  assert(controls["Pause game"].background > controls.Ready.background,
    "The enabled Pause game action should be more prominent than the disabled Ready status");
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
  const setupActions = {
    "galaxy-blitz": "LAUNCH",
    "turbo-rush": "START RACE",
    "penalty-kings": "Start shootout",
    "hyper-puck": "Drop the puck",
  };
  try {
    await page.locator("#arena-tile-" + slug).click();
    await page.mouse.move(0, 0);
    if (slug === "cricket-smash") {
      await inReach(page, "Maximize");
      await checkGoldFrame(page, page.locator("#cricket-panel"), slug + " setup");
      await button(page, "Start match").tap();
    }
    const stage = page.locator(selector);
    const start = button(page, "Start game");
    // The stage mounts hidden while software rendering prepares the first WebGL frame.
    await stage.waitFor({ state: "attached" });
    await page.locator("#game-loading").waitFor({ state: "hidden", timeout: 45000 });
    await stage.waitFor({ state: "visible" });
    if (setupActions[slug]) await button(page, setupActions[slug]).waitFor();
    for (const [width, height] of [[1280, 800], [390, 844], [844, 390]]) {
      console.log("Checking", slug, "at", width, "×", height);
      await page.setViewportSize({ width, height });
      await button(page.locator("#arena-nav"), width === 1280 ? "Leaderboard" : "Game menu").waitFor();
      // Resizing the canvas can also take several frames on software renderers.
      await button(page, "Maximize").scrollIntoViewIfNeeded({ timeout: 45000 });
      await inReach(page, "Maximize");
      await checkGoldFrame(page, stage, slug);
      if (slug === "bullseye" || slug === "strike-zone") {
        await start.scrollIntoViewIfNeeded();
        await inReach(page, "Start game");
        if (slug === "bullseye") {
          assert.equal(await page.locator("#bullseye-hud").isVisible(), false, "The dart HUD appeared before Start");
          assert.equal(await button(page, "Throw dart").isVisible(), false, "Darts were available before Start");
        } else {
          await inReach(page, "2 players");
          assert.equal(await page.locator("#bowling-settings, #bowling-roll").count(), 0,
            "Bowling controls appeared before Start");
        }
      }
      if (slug === "bullseye" && height <= 500) {
        await stage.tap();
        await start.waitFor();
        await page.keyboard.press("Space");
        const hud = page.locator("#bullseye-hud");
        await hud.getByText("1 / 5", { exact: true }).waitFor();
        assert(await button(page, "Throw dart").isEnabled(), "Starting also threw a dart");
        // The Throw dart button casts a shadow beside the frame in landscape.
        await button(page, "Throw dart").scrollIntoViewIfNeeded();
        await inReach(page, "Throw dart");
        await button(page, "Maximize").click();
        await inReach(page, "Minimize");
        await inReach(page, "Throw dart");
        await checkGoldFrame(page, stage, "bullseye maximized");
        await button(page, "Minimize").click();
        await inReach(page, "Maximize");
        await checkGoldFrame(page, stage, "bullseye restored");
        await button(page, "Throw dart").tap();
        await hud.getByText(/^2 \/ 5/).waitFor();
      }
    }
    if (slug === "strike-zone") {
      await page.setViewportSize({ width: 1280, height: 800 });
      await button(page.locator("#arena-nav"), "Leaderboard").waitFor();
      await page.keyboard.press("Space");
      const roll = button(page, "Roll ball");
      await roll.waitFor();
      assert(await roll.isEnabled(), "Starting also rolled the first ball");
      await stage.getByText(/Frame 1\s*·\s*Ball 1/).waitFor();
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
    const start = button(page, "Play solo");
    await start.waitFor();
    for (const playing of [false, true]) {
      if (playing) await start.tap();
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
    // The queues dialog focuses Close queues when it opens. Space on that
    // focused button activates it and removes the panel, so the following tap
    // races the unmount ("element was detached from the DOM"). Move focus to
    // the dialog itself so Space checks that an open queue panel blocks the
    // shot, without pressing Close queues.
    await a.getByRole("dialog").evaluate((dialog) => {
      if (!(dialog instanceof HTMLElement)) throw new Error("Queues dialog is missing");
      dialog.tabIndex = -1;
      dialog.focus();
    });
    assert.equal(
      await a.evaluate(() => document.activeElement?.getAttribute("role")),
      "dialog",
      "Focus stayed on a control, so Space could activate it",
    );
    await a.keyboard.press("Space");
    await button(a, "Close queues").waitFor();
    assert.equal(
      await a.getByText("Shot in motion").count(),
      0,
      "Space shot while the queues panel was open",
    );
    await button(a, "Close queues").tap();
    await button(a, "Shoot").waitFor();
    assert.equal(
      await a.getByText("Shot in motion").count(),
      0,
      "Space shot while the queues panel was open",
    );
  }
  for (const page of [a, b]) {
    assert.equal(await page.locator("#club-field #maximize-button").count(), 0);
    assert.equal(await page.locator("#arena-boosts").count(), 0, "Arena Boosts offered in an online match");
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

// Observe only the browser's real game traffic. Never send commands or replace server state.
function watchPauseMatch(page, slug) {
  const queuePath = "/api/club/" + slug.replaceAll("-", "_") + "/queue";
  const latest = {};
  const record = (kind, state, via, room = state.room) => {
    const old = latest[kind]?.state;
    if (old?.pauseRevision > state.pauseRevision) return;
    latest[kind] = { state, room: room ?? latest[kind]?.room, via, at: performance.now() };
  };
  page.on("response", async response => {
    const path = new URL(response.url()).pathname;
    if (!response.ok() || (path !== queuePath && path !== "/api/club/live")) return;
    const body = await response.json().catch(() => null);
    if (!body?.phase) return;
    if (body.table) {
      const room = path === "/api/club/live" ? response.request().postDataJSON()?.room : undefined;
      record("table", body, "http", room);
    } else {
      record("queue", body, "http");
    }
  });
  page.on("websocket", socket => {
    if (new URL(socket.url()).pathname !== "/ws/club") return;
    let room;
    socket.on("framesent", ({ payload }) => {
      if (typeof payload === "string") room = JSON.parse(payload).room ?? room;
    });
    socket.on("framereceived", ({ payload }) => {
      if (typeof payload !== "string") return;
      const frame = JSON.parse(payload);
      if (frame.table) record("table", frame, "websocket", room);
    });
  });
  return async function waitFor(kind, predicate, message) {
    const deadline = performance.now() + 15000;
    do {
      const sample = latest[kind];
      if (sample && predicate(sample.state, sample.at, sample.via)) return sample;
      await page.waitForTimeout(40);
    } while (performance.now() < deadline);
    const sample = latest[kind];
    const detail = sample
      ? `last ${kind} update: ${sample.via}, ${sample.state.phase}${sample.state.paused ? ", paused" : ""}`
      : `no ${kind} updates`;
    assert.fail(`${message} (${detail})`);
  };
}

async function playSharedPause(slug, title, table) {
  // Keep the desktop on WebSocket and make the phone use the real HTTP fallback for Pool.
  const [a, b] = await Promise.all([
    lobby(1280, 800),
    lobby(390, 844, { tableHttpFallback: table }),
  ]);
  const watchA = watchPauseMatch(a, slug);
  const watchB = watchPauseMatch(b, slug);
  const parkedPlayer = table ? b : a;
  const shimmerId = `arena-opponent-status-shimmer-${slug}`;
  if (!table) await parkedPlayer.emulateMedia({ reducedMotion: "reduce" });
  await parkedPlayer.evaluate((id) => {
    window.arenaBadgeAnimationEvents = [];
    for (const name of ["animationstart", "animationend"]) {
      document.addEventListener(name, (event) => {
        if (event.target.id !== id) return;
        const style = getComputedStyle(event.target);
        window.arenaBadgeAnimationEvents.push({
          type: event.type,
          name: event.animationName,
          duration: style.animationDuration,
          iterations: style.animationIterationCount,
        });
      });
    }
  }, shimmerId);
  const press = (page, label) => page === a ? button(page, label).click() : button(page, label).tap();
  const live = state => state.phase === "live" && !state.pauseState;
  const held = state => state.phase === "live" && !!state.pauseState;
  const channel = table ? "table" : "queue";
  const snapshot = state => table
    ? { balls: state.table.balls, seconds: state.table.seconds, turn: state.table.turn, score: state.table.score, shots: state.table.shots }
    : { seconds: state.seconds, score: state.score, rival: state.rival };
  const pauseNotice = b.locator("#online-pause-dialog");
  const resume = `Resume ${title}`;
  const tile = page => page.locator("#arena-tile-" + slug);
  const checkResumeBadge = async (page, ready) => {
    const badge = button(page.locator("#arena-resume-stack"), resume);
    const pill = badge.locator(`#arena-opponent-status-${slug}`);
    const text = ready ? "Opponent ready" : "Opponent paused";
    const status = pill.getByText(text, { exact: true });
    await status.waitFor();
    assert.equal(await status.getAttribute("aria-live"), "polite");
    await pill.locator('[aria-hidden="true"]').filter({ hasText: ready ? "✓" : "‖" }).waitFor();
    if (!ready) assert.equal(await badge.locator(`#${shimmerId}`).count(), 0, "Paused displayed a shimmer");
    await inReach(page, resume);
    const metrics = await status.evaluate((el, pillId) => {
      const pill = el.closest(`#${pillId}`);
      const labelBounds = el.getBoundingClientRect();
      const pillBounds = pill.getBoundingClientRect();
      const badgeBounds = el.closest('[role="button"]').getBoundingClientRect();
      const contains = (outer, inner) => inner.left >= outer.left - 0.5 && inner.right <= outer.right + 0.5 &&
        inner.top >= outer.top - 0.5 && inner.bottom <= outer.bottom + 0.5;
      const style = getComputedStyle(pill);
      return {
        background: style.backgroundColor,
        rounded: parseFloat(style.borderTopLeftRadius) > 0,
        labelFits: el.scrollWidth <= el.clientWidth + 1 && el.scrollHeight <= el.clientHeight + 1 &&
          contains(pillBounds, labelBounds) && contains(badgeBounds, pillBounds),
      };
    }, `arena-opponent-status-${slug}`);
    assert.deepEqual(metrics, {
      background: ready ? "rgb(36, 92, 61)" : "rgb(251, 230, 182)",
      rounded: true,
      labelFits: true,
    }, `${text} pill appearance at ${JSON.stringify(page.viewportSize())}`);
    return badge;
  };
  const pauseBadgeShots = new Map();
  const captureResumeBadge = async (page, badge, ready) => {
    const width = page.viewportSize().width;
    const bytes = await badge.screenshot({ animations: "disabled" });
    const { data } = PNG.sync.read(bytes);
    const [red, green, blue] = ready ? [36, 92, 61] : [251, 230, 182];
    let fillPixels = 0;
    for (let i = 0; i < data.length; i += 4) {
      if (data[i] === red && data[i + 1] === green && data[i + 2] === blue && data[i + 3] === 255) fillPixels++;
    }
    const appearance = ready ? "ready" : "paused";
    if (ready) assert(pauseBadgeShots.has(width), `Missing Paused screenshot at ${width}px`);
    if (fillPixels < 40 || (ready && bytes.equals(pauseBadgeShots.get(width)))) {
      writeFileSync(`failure-shared-pause-${slug}-badge-${width}-${appearance}.png`, bytes);
      assert.fail(`The ${appearance} status pill was not visibly painted at ${width}px`);
    }
    if (!ready) pauseBadgeShots.set(width, bytes);
  };
  const pauseFromGame = async () => {
    await press(a, "Game Arena");
    await a.locator("#leave-game-dialog").getByText(`Leave ${title}?`, { exact: true }).waitFor();
    await press(a, "Pause game");
    await button(a, resume).waitFor();
    await pauseNotice.getByText("Opponent paused the match", { exact: true }).waitFor();
    for (const action of ["Wait", "Pause too", "Exit match"]) {
      await inReach(b, action);
    }
  };
  const waitFrozen = async (watch, initial, message) => {
    const sample = await watch(channel, (state, at) => held(state) && at >= initial.at + 650, message);
    assert.deepEqual(snapshot(sample.state), snapshot(initial.state), message);
    return sample.state;
  };
  let step = "pair and enter the match";
  try {
    await Promise.all([tile(a).click(), tile(b).tap()]);
    await press(a, "Find opponent");
    const first = await watchA("queue", state => state.phase === "waiting", title + ": first player did not queue");
    if (table) {
      step = "restore the desktop search from a refresh";
      await a.reload({ waitUntil: "domcontentloaded" });
      await watchA("queue", state => state.phase === "waiting" && state.ticket !== first.state.ticket,
        title + ": the refreshed player did not rejoin the queue");
    }
    step = "pair and enter the match";
    await press(b, "Find opponent");
    const join = `Join ${title}`;
    await Promise.all([button(a, join).waitFor(), button(b, join).waitFor()]);
    await press(a, join);
    await watchA("queue", state => state.phase === "accepted", title + ": first player did not accept");
    await press(b, join);
    // Pool hands off from the matchmaker to its own table transport during the countdown.
    const entered = state => !!state.room && (table ? state.phase === "countdown" : live(state));
    const [enterA, enterB] = await Promise.all([
      watchA("queue", entered, title + ": desktop match never started"),
      watchB("queue", entered, title + ": phone match never started"),
    ]);
    assert(enterA.state.room && enterA.state.room === enterB.state.room, "Players did not join the same room");
    if (table) {
      step = "start a real moving break";
      await Promise.all([
        watchA("table", (state, _at, via) => live(state) && !state.paused && via === "websocket",
          "Desktop did not reach the live table over WebSocket"),
        watchB("table", (state, _at, via) => live(state) && !state.paused && via === "http",
          "Phone did not reach the live table over HTTP"),
      ]);
      for (let i = 0; i < 7; i++) await press(a, "+");
      await press(a, "Shoot");
      await watchA("table", state => state.table.phase === "flight" &&
        state.table.balls.some(ball => Math.hypot(ball.vx, ball.vy) > 1), "Pool break never moved");
    } else {
      step = "score a real Arrow Legends shot";
      await press(a, "Release");
      await a.getByText(/^2 \/ 6\s/).waitFor();
      await watchA("queue", state => state.score > 0, "Arrow Legends did not report the first score");
    }

    step = "one Pause notifies the opponent and freezes both sessions";
    await pauseFromGame();
    const [heldA, heldB] = await Promise.all([
      watchA(channel, held, title + ": initiator never received a paused update"),
      watchB(channel, held, title + ": opponent never received a paused update"),
    ]);
    if (table) {
      assert.equal(heldA.state.table.phase, "flight", "Pool pause missed the moving break");
      assert.deepEqual(snapshot(heldA.state), snapshot(heldB.state), "Players received different frozen table states");
    } else {
      assert(heldA.state.score > 0, "Pausing lost the score");
      assert.equal(heldA.state.seconds, heldB.state.seconds, "Players did not freeze the same clock");
    }
    await Promise.all([
      waitFrozen(watchA, heldA, title + ": initiator state advanced while parked"),
      waitFrozen(watchB, heldB, title + ": opponent state advanced while deciding"),
    ]);
    const noticeShot = () => pauseNotice.screenshot({ animations: "disabled" });
    const noticeBefore = await noticeShot();
    const noticeAfter = await noticeShot();
    if (!noticeBefore.equals(noticeAfter)) {
      writeFileSync("failure-shared-pause-" + slug + "-notice-before.png", noticeBefore);
      writeFileSync("failure-shared-pause-" + slug + "-notice-after.png", noticeAfter);
      assert.fail("The pause notice changed visually while waiting for the opponent");
    }

    step = table ? "both players park; one Resume cannot restart play" : "Wait keeps the opponent in the same game without restarting it";
    const desktopPausedBadge = await checkResumeBadge(a, false);
    if (table) {
      await press(b, "Pause too");
      await captureResumeBadge(b, await checkResumeBadge(b, false), false);
      await b.setViewportSize({ width: 844, height: 390 });
      await captureResumeBadge(b, await checkResumeBadge(b, false), false);
      await b.setViewportSize({ width: 390, height: 844 });
      await press(a, resume);
    } else {
      await captureResumeBadge(a, desktopPausedBadge, false);
      await press(b, "Wait");
      await tile(b).waitFor({ state: "hidden" });
      assert.equal(await button(b, resume).count(), 0, "Wait moved the player to the Arena");
    }
    const readyOnce = state => held(state) && state.pauseState.ready.filter(Boolean).length === 1;
    const [waitingA, waitingB] = await Promise.all([
      watchA(channel, readyOnce, title + ": desktop did not see the first ready player"),
      watchB(channel, readyOnce, title + ": phone did not see the first ready player"),
    ]);
    const readySeat = table ? waitingA.state.pauseState.by : 1 - waitingA.state.pauseState.by;
    assert.equal(waitingA.state.pauseState.ready[readySeat], true, "The wrong seat became ready");
    step = "the ready player can see Pause game and Exit match";
    await checkReadyPauseActions(table ? a : b);
    step = "the parked badge updates when the opponent is ready";
    const readyBadge = await checkResumeBadge(parkedPlayer, true);
    if (table) {
      await parkedPlayer.waitForFunction(() => window.arenaBadgeAnimationEvents.some(event => event.type === "animationend"));
    }
    await captureResumeBadge(parkedPlayer, readyBadge, true);
    if (table) {
      await b.setViewportSize({ width: 844, height: 390 });
      await captureResumeBadge(b, await checkResumeBadge(b, true), true);
      await b.setViewportSize({ width: 390, height: 844 });
    }
    const shimmer = readyBadge.locator(`#${shimmerId}`);
    if (table || await shimmer.count()) {
      const activeAnimations = await shimmer.evaluate((el) => el.getAnimations().length);
      assert.equal(activeAnimations, 0, "Ready still animates after settling");
    }
    const animationEvents = await parkedPlayer.evaluate(() => window.arenaBadgeAnimationEvents);
    const sweep = { name: "arena-opponent-status-sweep", duration: "0.65s", iterations: "2" };
    assert.deepEqual(animationEvents, table
      ? [{ type: "animationstart", ...sweep }, { type: "animationend", ...sweep }]
      : [], "Only one finite Ready cue should play, and only when motion is allowed");
    assert.deepEqual(snapshot(waitingA.state), snapshot(heldA.state), "One ready player advanced the match");
    await Promise.all([
      waitFrozen(watchA, waitingA, title + ": one ready player advanced the desktop state"),
      waitFrozen(watchB, waitingB, title + ": one ready player advanced the phone state"),
    ]);

    step = "the second ready player resumes the same match";
    if (table) await press(b, resume);
    else await press(a, resume);
    const resumed = await watchA(channel, state => live(state) && state.pauseRevision > waitingA.state.pauseRevision,
      title + ": play did not resume after both players became ready");
    await watchB(channel, state => live(state) && state.pauseRevision === resumed.state.pauseRevision,
      title + ": opponent did not resume the same pause cycle");
    assert.equal(resumed.room, enterA.state.room, "Resuming allocated a different match");
    if (table) {
      await watchA(channel, state => live(state) && JSON.stringify(state.table.balls) !== JSON.stringify(heldA.state.table.balls),
        "Pool break did not resume moving");
      await press(a, "Game Arena");
      await press(a, "Quit match");
      await watchB(channel, state => state.phase === "end" && state.opponentLeft, "Pool quit did not notify the opponent");
    } else {
      assert.equal(resumed.state.score, heldA.state.score, "Resuming Arrow Legends changed the score");
      await a.getByText(/^2 \/ 6\s/).waitFor();
      await watchA(channel, state => live(state) && state.seconds < heldA.state.seconds, "Arrow Legends countdown never resumed");
      step = "Exit match keeps the existing opponent-left result, even in the Arena";
      await pauseFromGame();
      await press(b, "Exit match");
      await a.locator("#parked-match-result").getByText("Opponent left", { exact: true }).waitFor();
      await button(a, resume).waitFor({ state: "hidden" });
    }
    assert.deepEqual(failures, []);
    console.log("Passed shared pause, matching frozen state, live badge readiness and exit for " + title + ".");
  } catch (error) {
    await Promise.all([a, b].map((page, index) => page.screenshot({
      path: "failure-shared-pause-" + slug + "-" + (index ? "phone" : "desktop") + ".png",
    }).catch(() => {})));
    throw new Error(title + " / " + step, { cause: error });
  } finally {
    await Promise.all([a.context().close(), b.context().close()]);
  }
}

const sharedPauseOnly = process.argv.includes("--shared-pause");
const queueReloadOnly = process.argv.includes("--queue-reload");
try {
  if (!sharedPauseOnly) {
    await checkQueueRefresh(1280, 800);
    await checkQueueRefresh(390, 844);
  }
  if (!queueReloadOnly) {
    await playSharedPause("pool-masters", "Pool Masters", true);
    await playSharedPause("arrow-legends", "Arrow Legends", false);
  }
  if (!sharedPauseOnly && !queueReloadOnly) {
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
  }
} finally {
  await browser.close();
}
