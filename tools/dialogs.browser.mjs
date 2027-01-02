// Exercise the exported app in Chromium without contacting production or creating accounts.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve, sep } from "node:path";
import { gameCatalog, gameSlugs } from "./game-catalog-fixture.mjs";
import { checkLobbyArt } from "./lobby-art.browser.mjs";

const { chromium } = createRequire(import.meta.url)("playwright");
const web = resolve(import.meta.dirname, "../web");
const build = JSON.parse(readFileSync(resolve(web, "build-info.json"), "utf8"));
const site = "https://arena.test";
const smoke = process.argv.includes("--smoke");
const gameSession = process.argv.includes("--game-session");
const catalogOnly = process.argv.includes("--game-catalog");
const settingsFitOnly = process.argv.includes("--settings-fit");
const signInOnly = process.argv.includes("--sign-in-errors");
const rows = Array.from({ length: 48 }, (_, i) => ({
  rank: i + 1, player_name: "Player " + (i + 1), score: 100 - i, platform: "web",
  created_at: "2026-01-01T00:00:00Z",
}));
const reports = rows.map(({ rank }) => ({
  id: rank, kind: "ui", source: "arena", status: "open", message: "Test report " + rank,
}));
const challenges = rows.slice(0, 14).map(({ rank }) => ({
  id: String(rank), name: "Goal " + rank, description: "Complete a match", target: 2,
  progress: 1, reward_ac: 5, claimed: false, completed: false, resets_at: "2030-01-01T00:00:00Z",
}));

// Use physical input events so a blocked scroll view cannot pass by setting scrollTop.
async function scrollPanel(page, dialog, mobile) {
  const body = await dialog.evaluateHandle(el => Array.from(el.querySelectorAll("div")).find(node =>
    /auto|scroll/.test(getComputedStyle(node).overflowY) && node.scrollHeight > node.clientHeight + 40));
  let scroll;
  try {
    assert(body.asElement(), "Expected a long, scrollable dialog body");
    const { x, y, width, height } = await body.asElement().boundingBox();
    // A tap during momentum scrolling stops the fling instead of activating Close.
    // Install the listener before input so even a short scroll cannot race the wait.
    scroll = await body.evaluateHandle(el => {
      const state = { start: el.scrollTop, ended: false };
      el.addEventListener("scrollend", () => { state.ended = true; }, { once: true });
      return state;
    });
    if (mobile) {
      const session = await page.context().newCDPSession(page);
      try {
        const touch = (type, fraction) => session.send("Input.dispatchTouchEvent", {
          type, touchPoints: type === "touchEnd" ? [] : [{ x: x + width / 2, y: y + height * fraction }],
        });
        await touch("touchStart", 0.8);
        for (let i = 1; i <= 8; i++) await touch("touchMove", 0.8 - i * 0.07);
        await touch("touchEnd");
      } finally {
        await session.detach();
      }
    } else {
      await page.mouse.move(x + width / 2, y + height * 0.8);
      await page.mouse.wheel(0, 360);
    }
    await page.waitForFunction(({ body, scroll }) => scroll.ended && body.scrollTop > scroll.start + 20,
      { body, scroll });
  } finally {
    await scroll?.dispose();
    await body.dispose();
  }
}

// Backdrops are pointer-only: Tab must never land on an unlabelled layer covering the screen.
// The Arena Coins backdrop is separate and is covered by its own report (#211).
async function checkBackdropFocus(page, label) {
  const stops = await page.locator('[aria-modal="true"] *').evaluateAll(nodes => nodes.filter(node => {
    const r = node.getBoundingClientRect();
    return node.id !== "arena-ac-backdrop" && !node.getAttribute("role") && !node.getAttribute("aria-label")
      && r.width >= innerWidth * 0.95 && r.height >= innerHeight * 0.95
      && (node.tabIndex >= 0 || node === document.activeElement);
  }).length);
  assert.equal(stops, 0, label + ": the backdrop can receive keyboard focus");
}

async function checkClose(close, label, viewport) {
  const box = await close.boundingBox();
  const minSize = label === "Close settings" ? 36 : 44;
  assert(box && box.x >= viewport.width / 2 && box.x + box.width <= viewport.width
    && box.y >= 0 && box.y + box.height <= viewport.height
    && box.width >= minSize && box.height >= minSize, label + " clipped, undersized or misplaced");
  assert(await close.evaluate(el => {
    const r = el.getBoundingClientRect();
    return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
  }), label + " is covered");
  return box;
}

async function exercise(browser, mobile) {
  const viewport = mobile ? { width: 390, height: 844 } : { width: 1280, height: 800 };
  const page = await browser.newPage({ viewport, isMobile: mobile, hasTouch: mobile, serviceWorkers: "block" });
  page.setDefaultTimeout(12000);
  const errors = [];
  const name = mobile ? "phone" : "desktop";
  const press = target => mobile ? target.tap() : target.click();
  const button = label => page.getByRole("button", { name: label, exact: true });
  const visible = locator => locator.waitFor({ state: "visible" });
  const outside = () => mobile ? page.touchscreen.tap(5, viewport.height / 2) : page.mouse.click(5, viewport.height / 2);
  const methods = ["outside", "escape", "button"];
  const draft = "Keep this unsent draft";
  const gameDraft = "Add a replay for the last ball";
  const message = page.getByLabel("Message", { exact: true });
  const feedbackReplies = [];
  const feedbackHistory = [...reports];
  const submittedFeedback = [];
  let step = "lobby startup";
  let navigations = 0;
  let interruptCricket = !smoke;
  let deployedBuild = build;
  let gameStatuses = {};
  let healthRequests = 0;
  let catalogRequests = 0;
  let stallCatalog = false;
  page.on("pageerror", error => errors.push(error.message));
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
    if (request.isNavigationRequest()) navigations++;
    if (path === "/health") {
      healthRequests++;
      return route.fulfill({ json: { status: "ok" } });
    }
    // Block the selected screen, including any speculative hover download.
    if (interruptCricket && /\/CricketSmash-[^/]+\.js$/.test(path)) return route.abort();
    if (path.startsWith("/api/")) {
      if (path === "/api/version") return route.fulfill({ json: deployedBuild });
      if (path === "/api/games/status") {
        catalogRequests++;
        if (stallCatalog) return; // Leave the request pending until the app aborts it.
        return route.fulfill({ headers: { "Cache-Control": "no-store" }, json: gameCatalog(gameStatuses) });
      }
      if (path === "/api/me") return route.fulfill({ status: 401, json: {} });
      if (path === "/api/feedback/mine" && request.method() === "GET") return route.fulfill({ json: feedbackHistory });
      if (path === "/api/feedback/private" && request.method() === "POST" && feedbackReplies.length) {
        const submission = request.postDataJSON();
        submittedFeedback.push(submission);
        const reply = await feedbackReplies.shift();
        if (reply.json.reported_game) feedbackHistory.push(reply.json);
        return route.fulfill(reply);
      }
      if (path.startsWith("/api/feedback")) errors.push("Unexpected feedback submission");
      if (path.endsWith("/leaderboard")) return route.fulfill({ json: rows });
      if (path.startsWith("/api/wallet")) return route.fulfill({
        json: { balance: 20, badges: [], newly_earned: [], newly_completed: [], challenges },
      });
      return route.fulfill({ json: {} });
    }
    const file = resolve(web, path === "/" ? "index.html" : "." + decodeURIComponent(path));
    if (!file.startsWith(web + sep)) return route.abort();
    try {
      await route.fulfill({ path: file });
    } catch (error) {
      if (request.resourceType() === "script") errors.push("Missing script " + path);
      await route.abort().catch(() => {});
    }
  });

  async function checkDraft() {
    await visible(message);
    assert.equal(await message.inputValue(), draft, "Feedback draft lost");
    assert.equal(await button("UI bug").getAttribute("aria-pressed"), "true", "Feedback type reset");
    await visible(page.getByText("Test report 1", { exact: true }));
  }

  async function dismiss(label, method, scroll = false) {
    const close = button(label);
    // The outer React Native modal gains its role when it starts handling Escape.
    // The wallet also contains a nested dialog with a permanent role.
    const dialog = page.locator('[aria-modal="true"][role="dialog"]:not([aria-modal="true"] *)').filter({ has: close });
    await visible(dialog);
    await page.locator("#arena-game-menu").waitFor({ state: "hidden" });
    await checkBackdropFocus(page, label);
    const before = await checkClose(close, label, viewport);
    if (scroll) {
      // Clip the same region both times. Locator screenshots can scroll a lost control back into view.
      const snapshot = () => page.screenshot({ clip: before, caret: "hide" });
      if (!mobile) await page.mouse.move(0, 0);
      const image = await snapshot();
      await scrollPanel(page, dialog, mobile);
      const after = await checkClose(close, label, viewport);
      assert.deepEqual(after, before, label + " moved with content");
      const current = await snapshot();
      if (!image.equals(current)) {
        writeFileSync("failure-" + name + "-before.png", image);
        writeFileSync("failure-" + name + "-after.png", current);
        assert.fail(label + " changed visually after scrolling");
      }
    }
    if (method === "outside") await outside();
    else if (method === "escape") await page.keyboard.press("Escape");
    else await press(close);
    await close.waitFor({ state: "hidden" });
    await page.locator('[aria-modal="true"]').first().waitFor({ state: "detached" });
  }

  // Bounding boxes of the lobby header, which paused games must never move or shrink.
  const arenaHeader = () => page.evaluate(() => {
    const title = document.querySelector("#arena-title");
    const heading = title.querySelector('[role="heading"],h1,h2,[aria-label="Game Arena"]');
    const box = el => { const r = el.getBoundingClientRect(); return [r.x, r.y, r.width, r.height].map(Math.round); };
    return { title: box(title), heading: box(heading), fontSize: getComputedStyle(heading).fontSize,
      tile: box(document.querySelector("#arena-tile-basketball")) };
  });
  const headerSizes = mobile ? [viewport, { width: 320, height: 568 }, { width: 844, height: 390 }] : [viewport];
  async function atSize(size) {
    await page.setViewportSize(size);
    await page.waitForFunction(({ width, height }) => innerWidth === width && innerHeight === height, size);
    // Layout follows the viewport asynchronously.
    await page.waitForTimeout(400);
  }

  async function checkGameSessions() {
    await visible(page.locator("#arena-tile-basketball"));
    await visible(page.getByText("20 AC", { exact: true }));
    const emptyHeaders = [];
    for (const size of headerSizes) {
      await atSize(size);
      emptyHeaders.push(await arenaHeader());
    }
    await atSize(viewport);
    const poolTile = page.locator("#arena-tile-pool-masters");
    const golfTile = page.locator("#arena-tile-mini-golf-paradise");
    const arena = button("Game Arena");
    const leave = page.locator("#leave-game-dialog");
    const keep = button("Keep playing");
    const pause = button("Pause game");
    const quit = button("Quit game");
    const resumePool = button("Resume Pool Masters");
    const resumeGolf = button("Resume Mini Golf Paradise");
    const currentField = page.locator("#club-field:visible");
    const cueSelector = 'g:has(> circle[fill="#fefcee"])';
    const cue = field => field.$eval(cueSelector, el => el.getAttribute("transform"));
    const waitForMotion = (field, position) => page.waitForFunction(({ field, cueSelector, position }) => {
      const current = field.querySelector(cueSelector)?.getAttribute("transform");
      return Boolean(current && current !== position);
    }, { field, cueSelector, position });
    const fieldState = field => field.evaluate((el, selector) => ({
      cue: el.querySelector(selector)?.getAttribute("transform"),
      // A parked game hides its Arena Boosts bar, so compare the game's own controls.
      hud: [...el.nextElementSibling?.querySelectorAll("*") ?? []]
        .filter(node => !node.childElementCount && !node.closest("#arena-boosts"))
        .map(node => node.textContent).join(""),
    }), cueSelector);
    const assertFrozen = async field => {
      const before = await fieldState(field);
      assert(before.cue && before.hud, "Missing live ball or game controls");
      // An unpaused shot moves through several frames in this interval.
      await page.waitForTimeout(260);
      assert.deepEqual(await fieldState(field), before, "Solo ball or HUD advanced while paused");
      return before;
    };
    const firstVisibleCue = field => field.evaluateHandle((el, selector) => {
      const result = { position: null };
      const observer = new MutationObserver(() => {
        if (el.getClientRects().length === 0) return;
        result.position = el.querySelector(selector)?.getAttribute("transform");
        observer.disconnect();
      });
      // Capture the visibility commit before the next simulation frame can advance the cue.
      observer.observe(document.body, { attributes: true, subtree: true, attributeFilter: ["style"] });
      return result;
    }, cueSelector);

    step = "start a solo Pool Masters game";
    await press(poolTile);
    await press(button("Play solo"));
    await visible(currentField);
    const pool = await currentField.elementHandle();
    assert(pool, "Missing original Pool Masters stage");

    step = "leaving an active game offers Keep playing, Pause game, and Quit game";
    await press(arena);
    await visible(leave.getByText("Leave Pool Masters?", { exact: true }));
    await visible(pause);
    await visible(quit);
    await press(keep);
    await leave.waitFor({ state: "hidden" });
    await visible(currentField);

    step = "Settings freezes a live break and dismissal resumes the same shot";
    for (let i = 0; i < 7; i++) await press(button("+"));
    const beforeShot = await cue(pool);
    await press(button("Shoot"));
    await waitForMotion(pool, beforeShot);
    if (mobile) {
      await press(button("Game menu"));
      await visible(page.locator("#arena-game-menu"));
      await assertFrozen(pool);
    }
    await press(button("Settings"));
    await visible(button("Close settings"));
    const settingsState = await assertFrozen(pool);
    await dismiss("Close settings", mobile ? "outside" : "escape");
    await waitForMotion(pool, settingsState.cue);

    step = "Pause game returns to the lobby and retains the live break";
    await press(arena);
    await visible(leave);
    const heldPool = await assertFrozen(pool);
    await press(pause);
    await visible(resumePool);
    await currentField.waitFor({ state: "hidden" });
    assert.deepEqual(await fieldState(pool), heldPool, "Parking changed the ball or turn");

    step = "score on the first Mini Golf hole, then pause that game as well";
    await press(golfTile);
    await press(button("Play solo"));
    await visible(resumePool);
    await press(button("Putt"));
    await visible(page.getByText("150 pts", { exact: true }));
    await visible(page.getByText(/2 \/ 3\s+Twin Reefs/));
    const golf = await currentField.elementHandle();
    assert(golf, "Missing original Mini Golf stage");
    await press(arena);
    await visible(leave.getByText("Leave Mini Golf Paradise?", { exact: true }));
    const heldGolf = await fieldState(golf);
    await press(pause);
    await visible(resumeGolf);
    await currentField.waitFor({ state: "hidden" });

    step = "paused games float over the lobby without touching the Game Arena header";
    const stack = page.locator("#arena-resume-stack");
    await visible(stack.getByRole("button", { name: "Resume Pool Masters" }));
    await visible(stack.getByRole("button", { name: "Resume Mini Golf Paradise" }));
    const soloBadges = [
      { control: resumePool, id: "pool-masters", score: "0 points" },
      { control: resumeGolf, id: "mini-golf-paradise", score: "150 points" },
    ];
    for (const { control, id, score } of soloBadges) {
      assert.equal(await control.locator(`#arena-solo-paused-${id}`).textContent({ timeout: 2000 }), "Paused");
      assert.equal(await control.locator(`#arena-solo-score-${id}`).textContent(), score);
      await visible(control.locator(`#arena-solo-action-${id}`));
    }
    async function checkStackGeometry(empty) {
      const size = page.viewportSize();
      await atSize(size);
      assert.deepEqual(await arenaHeader(), empty, "Paused games moved or resized the lobby at " + size.width);
      assert.equal(await page.locator("#arena-paused-tray").evaluate(el => getComputedStyle(el).position), "absolute");
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "Horizontal overflow");
      const tray = await page.locator("#arena-paused-tray").boundingBox();
      assert(tray && tray.x >= 0 && tray.x + tray.width <= size.width && tray.y + tray.height <= size.height, "Tray clipped");
      for (const selector of ["#arena-title", "#arena-player-dock [role=button]", "#arena-footer [role=button]"]) {
        for (const other of await page.locator(selector).all()) {
          const box = await other.boundingBox();
          if (!box) continue;
          assert(box.x >= tray.x + tray.width || box.x + box.width <= tray.x
            || box.y >= tray.y + tray.height || box.y + box.height <= tray.y, "Tray overlaps " + selector);
        }
      }
      // A second card may wait off to the side on a small phone; bring each one into view.
      const boxes = [];
      for (const [index, { control, id }] of soloBadges.entries()) {
        await control.evaluate(el => el.scrollIntoView({ inline: "nearest", block: "nearest" }));
        const box = await control.boundingBox();
        assert(box && box.x >= tray.x && box.x + box.width <= tray.x + tray.width + 1, "Resume button is clipped");
        boxes[index] = box;
        assert(await control.evaluate(el => {
          const r = el.getBoundingClientRect();
          return [r.y + 5, r.y + r.height / 2, r.bottom - 5].every(y =>
            el.contains(document.elementFromPoint(r.x + r.width / 2, y)));
        }), "Resume button is covered");
        const scoreText = control.locator(`#arena-solo-score-${id}`);
        const scoreFits = await scoreText.evaluate(el => {
          const text = document.createRange();
          text.selectNodeContents(el);
          return text.getBoundingClientRect().right <= el.parentElement.getBoundingClientRect().right + 1;
        });
        const [status, score, action] = await Promise.all([
          control.locator(`#arena-solo-paused-${id}`).boundingBox(),
          scoreText.boundingBox(),
          control.locator(`#arena-solo-action-${id}`).boundingBox(),
        ]);
        assert(status && score && action && scoreFits && status.x + status.width <= score.x + 1
          && action.y + action.height <= score.y + 1 && action.x + action.width <= box.x + box.width,
        `${id} paused status, saved score, and Resume action must fit without clipping or overlap`);
      }
      // Every tile can be scrolled clear of the floating tray.
      const last = page.locator('[id^="arena-tile-"]').last();
      await page.locator("#arena-lobby").evaluate(el => { el.scrollTop = el.scrollHeight; });
      const lastBox = await last.boundingBox();
      assert(lastBox && lastBox.y + lastBox.height <= tray.y + 1, "The tray hides the last row of tiles");
      await page.locator("#arena-lobby").evaluate(el => { el.scrollTop = 0; });
      await stack.evaluate(el => { el.scrollLeft = 0; });
      return resumePool.boundingBox();
    }
    const first = await checkStackGeometry(emptyHeaders[0]);
    // Compare the opaque part of the top control, excluding the animated lobby behind its corners.
    const clip = { x: Math.ceil(first.x + 8), y: Math.ceil(first.y + 5),
      width: Math.floor(first.width - 16), height: Math.floor(first.height - 10) };
    const stackImage = () => page.screenshot({ clip, animations: "disabled", caret: "hide" });
    const beforeStack = await stackImage();
    await page.waitForTimeout(260);
    const afterStack = await stackImage();
    if (!beforeStack.equals(afterStack)) {
      writeFileSync("failure-" + name + "-resume-before.png", beforeStack);
      writeFileSync("failure-" + name + "-resume-after.png", afterStack);
      assert.fail("Resume button changed visually while both games were paused");
    }
    for (let i = 1; i < headerSizes.length; i++) {
      step = "floating paused games at " + headerSizes[i].width + "x" + headerSizes[i].height;
      await atSize(headerSizes[i]);
      await checkStackGeometry(emptyHeaders[i]);
    }
    await atSize(viewport);
    assert.deepEqual(await fieldState(pool), heldPool, "Pool Masters advanced while Mini Golf was active");
    assert.deepEqual(await fieldState(golf), heldGolf, "Mini Golf advanced in the lobby");

    step = "resume Mini Golf on the same hole with the same score and ball position";
    await press(resumeGolf);
    await visible(currentField);
    assert(await golf.evaluate(el => el.getClientRects().length > 0), "Mini Golf was remounted");
    assert.deepEqual(await fieldState(golf), heldGolf, "Mini Golf lost its hole, score, or ball position");

    step = "resuming the older game prompts first, and quitting affects only the current game";
    const restoredPool = await firstVisibleCue(pool);
    await press(resumePool);
    await visible(leave.getByText("Leave Mini Golf Paradise?", { exact: true }));
    await press(quit);
    await visible(currentField);
    assert(await pool.evaluate(el => el.getClientRects().length > 0), "Pool Masters was remounted");
    assert.equal(await restoredPool.evaluate(state => state.position), heldPool.cue,
      "Pool Masters did not resume at the exact ball position");
    await restoredPool.dispose();
    await waitForMotion(pool, heldPool.cue);
    assert(!(await golf.evaluate(el => el.isConnected)), "Quit did not remove the Mini Golf game");
    await resumeGolf.waitFor({ state: "hidden" });
    await golf.dispose();

    step = "quit Pool Masters and start a new rack";
    await press(arena);
    await visible(leave);
    await press(quit);
    await visible(poolTile);
    assert(!(await pool.evaluate(el => el.isConnected)), "Quit did not remove the Pool Masters game");
    await pool.dispose();
    await resumePool.waitFor({ state: "hidden" });
    await press(poolTile);
    await visible(button("Play solo"));
    await press(button("Play solo"));
    const nextPool = await currentField.elementHandle();
    assert(nextPool, "Missing new Pool Masters stage");
    assert.equal(await cue(nextPool), beforeShot, "A new rack reused the old ball position");
    await nextPool.dispose();
  }

  async function checkGameCatalog() {
    const archived = page.locator("#arena-tile-mini-golf-paradise");
    const suspended = page.locator("#arena-tile-strike-zone");
    const active = page.locator("#arena-tile-basketball");
    const unavailable = page.locator("#arena-unavailable-game");

    step = "archived and suspended games are hidden from the Arena";
    gameStatuses = { "mini-golf-paradise": "archived", "strike-zone": "suspended" };
    await page.goto(site, { waitUntil: "domcontentloaded" });
    await visible(active);
    assert.equal(await archived.count(), 0);
    assert.equal(await suspended.count(), 0);
    assert.equal(await page.locator('[id^="arena-tile-"]').count(), gameSlugs.length - 2);

    step = "an archived game's direct link opens its solo setup";
    await page.goto(site + "/?game=mini-golf-paradise", { waitUntil: "domcontentloaded" });
    const solo = button("Play solo");
    await visible(solo);
    await page.locator("#game-loading").waitFor({ state: "hidden" });
    await solo.scrollIntoViewIfNeeded();
    assert.equal(await solo.isEnabled(), true);
    assert.equal(await page.locator("#club-field").count(), 0);
    assert.equal(new URL(page.url()).searchParams.get("game"), "mini-golf-paradise");

    step = "a suspended game's direct link does not load gameplay";
    await page.goto(site + "/?game=strike-zone", { waitUntil: "domcontentloaded" });
    await visible(unavailable.getByText("Strike Zone is unavailable.", { exact: true }));
    await visible(active);
    assert.equal(await suspended.count(), 0);
    assert.equal(await page.locator("#bowling-stage").count(), 0);
    assert.equal(await page.locator("#game-loading").count(), 0);

    step = "restoring Active brings both games back without reloading";
    const beforeRestore = navigations;
    gameStatuses = {};
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await visible(archived);
    await visible(suspended);
    assert.equal(await page.locator('[id^="arena-tile-"]').count(), gameSlugs.length);
    assert.equal(navigations, beforeRestore, "Restoring game availability reloaded the Arena");

    step = "an unknown game link has an unavailable message";
    await page.goto(site + "/?game=unknown-game", { waitUntil: "domcontentloaded" });
    await visible(unavailable.getByText("This game is unavailable.", { exact: true }));
    assert.equal(await page.locator("#game-screen").count(), 0);

    if (mobile) {
      step = "short phone scroll keeps the game grid clear of fixed controls";
      await page.setViewportSize({ width: 320, height: 568 });
      await page.goto(site, { waitUntil: "domcontentloaded" });
      await visible(active);
      await visible(page.getByText("20 AC", { exact: true }));
      await page.evaluate(() => Promise.all([...document.images].map(img => img.decode())));
      const gear = button("Settings");
      const box = await gear.boundingBox();
      assert(box, "Missing lobby settings");
      const header = () => page.screenshot({
        animations: "disabled", clip: { x: 0, y: 0, width: 320, height: Math.ceil(box.y + box.height) },
      });
      const before = await header();
      await page.mouse.move(120, 320);
      await page.mouse.wheel(0, 800);
      await page.waitForFunction(() => {
        const last = document.querySelector("#arena-tile-mini-golf-paradise");
        return last.getBoundingClientRect().bottom <= document.querySelector("#arena-footer").getBoundingClientRect().top;
      });
      const after = await header();
      if (!before.equals(after)) {
        writeFileSync("failure-short-header-before.png", before);
        writeFileSync("failure-short-header-after.png", after);
        assert.fail("Game cards scrolled behind the lobby controls");
      }
      assert(await archived.evaluate(el => {
        const r = el.getBoundingClientRect();
        return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
      }), "Last game is covered");
      await press(gear);
      await press(button("Close settings"));
      await press(archived);
      await visible(solo);
      await page.setViewportSize(viewport);
    }
  }

  try {
    if (catalogOnly) {
      await checkGameCatalog();
      assert.deepEqual(errors, []);
      console.log(name, "game catalog passed");
      return;
    }
    await page.goto(site, { waitUntil: "domcontentloaded" });
    await visible(page.locator("#arena-signin"));
    assert.equal(await page.evaluate(() => window.innerWidth), viewport.width);
    assert.equal(await page.evaluate(() => navigator.maxTouchPoints > 0), mobile);
    for (const slug of gameSlugs) await visible(page.locator("#arena-tile-" + slug));

    assert.equal(healthRequests, 0, "Leaderboard health check ran during lobby startup");
    const feedback = page.locator("#arena-feedback-send");
    const send = button("Send arena feedback");
    const resume = button("Resume feedback draft");
    await visible(send);
    if (smoke) {
      step = "swinging ornaments stay inside the lobby";
      const drops = page.locator('[data-part="ornament"]');
      await visible(drops.first());
      const widths = await drops.evaluateAll(nodes => {
        const animations = nodes.flatMap(node => node.getAnimations()).filter(a => a.animationName === "arena-sway");
        if (animations.length !== nodes.length) throw new Error("Missing ornament animation");
        const widths = [0, 0.5, 1].map(progress => {
          for (const animation of animations) {
            animation.pause();
            animation.currentTime = animation.effect.getTiming().duration * progress;
          }
          return document.documentElement.scrollWidth;
        });
        for (const animation of animations) animation.play();
        return widths;
      });
      assert(widths.every(width => width === viewport.width), "The animated trim widened the page: " + widths);
      step = "open and close lobby feedback";
      await press(feedback);
      await dismiss("Close feedback", "button");
      await visible(feedback);
    } else if (!gameSession) {
      step = "whitespace is not a feedback draft";
      await press(send);
      await message.fill("   ");
      await dismiss("Close feedback", "button");
      await visible(send);

      step = "resume a draft after a failed send";
      await press(send);
      await message.fill(draft);
      await dismiss("Close feedback", "button");
      await visible(resume);
      const box = await resume.boundingBox();
      assert(box && box.x >= 0 && box.x + box.width <= viewport.width, "Resume button clipped horizontally");
      const beforeRetry = await resume.screenshot({ animations: "disabled" });
      await press(resume);
      assert.equal(await message.inputValue(), draft);
      feedbackReplies.push({ status: 503, json: {} });
      await press(button("Send"));
      await visible(page.getByText(/server could not save/));
      await dismiss("Close feedback", "button");
      await visible(resume);
      const afterFailure = await resume.screenshot({ animations: "disabled" });
      if (!beforeRetry.equals(afterFailure)) {
        writeFileSync("failure-" + name + "-draft-before.png", beforeRetry);
        writeFileSync("failure-" + name + "-draft-after.png", afterFailure);
        assert.fail("Resume button changed visually after a failed send");
      }

      step = "successful retry clears the draft even after reopening during a send";
      await press(resume);
      assert.equal(await message.inputValue(), draft);
      const retry = Promise.withResolvers();
      feedbackReplies.push(retry.promise);
      await press(button("Send"));
      await visible(page.getByText("Sending…", { exact: true }));
      await dismiss("Close feedback", "button");
      await press(resume);
      await visible(message);
      retry.resolve({ json: { id: 99, kind: "bug" } });
      await visible(page.getByText(/Saved private report #99/));
      assert.equal(await message.inputValue(), "");
      assert.deepEqual(submittedFeedback.map(({ message, source, reported_game }) => [message, source, reported_game ?? null]),
        [[draft, "arena", null], [draft, "arena", null]], "Lobby feedback must not be associated with a game");
      await dismiss("Close feedback", "button");
      await visible(send);

      for (const method of methods) {
        step = "lobby feedback / " + method;
        await press(feedback);
        if (method === methods[0]) {
          await press(button("UI bug"));
          await message.fill(draft);
          await press(message);
        }
        await checkDraft();
        await dismiss("Close feedback", method, method === "button");
        await visible(resume);
      }
      step = "a retired game chunk in a stale tab offers deliberate refresh without navigation";
      const cricket = page.locator("#arena-tile-cricket-smash");
      deployedBuild = { ...build, id: "new-deployment" };
      await press(cricket);
      await visible(button("Retry"));
      await visible(button("Refresh Game Arena"));
      await visible(page.getByText(/Refreshing ends unfinished games and access to guest reports/));
      assert.equal(navigations, 1, "Download failure reloaded a live session automatically");
      await press(button("Back to lobby"));
      await visible(resume);
      step = "retry a failed screen download in a current tab without reloading";
      deployedBuild = build;
      await press(cricket);
      await visible(button("Retry"));
      await visible(page.getByText("The game could not finish downloading. Check your connection and try again."));
      assert.equal(await button("Refresh Game Arena").count(), 0);
      interruptCricket = false;
      await press(button("Retry"));
      await visible(button("4 overs"));
      await press(button("Game Arena"));
      await visible(resume);

      for (const [selector, label] of [["#arena-wallet", "Close arena currency"], ["#arena-signin", "Close sign in"]]) {
        for (const method of methods) {
          step = label + " / " + method;
          await press(page.locator(selector));
          await dismiss(label, method);
        }
      }

      step = "the inline cookie prompt does not block the wallet";
      await press(button("Cookie settings"));
      const prompt = page.locator("#arena-cookie");
      await visible(prompt);
      await press(page.locator("#arena-wallet"));
      await dismiss("Close arena currency", "button");
      await visible(prompt);
      const beforeGame = await prompt.screenshot({ animations: "disabled" });

      step = "choose a non-default match length";
      await press(page.locator("#arena-tile-cricket-smash"));
      await visible(button("4 overs"));
      await page.locator("#game-loading").waitFor({ state: "hidden" });
      assert.equal(await prompt.count(), 0, "Cookie prompt covers the game");
      await press(button("4 overs"));
      const selected = page.getByText(/4 overs \(24 balls\) per team/);
      await visible(selected);
      const open = async action => {
        if (mobile) {
          await press(button("Game menu"));
          await visible(page.locator("#arena-game-menu"));
          await checkBackdropFocus(page, "Game menu");
        }
        await press(button(action));
      };
      const guest = "Edit guest name, ArenaTester";
      for (const action of [guest, "Leaderboard", "Challenges", "How to play", "Settings", "Feedback"]) {
        const label = action === guest ? "Close guest name editor" : "Close " + action.toLowerCase();
        for (const method of methods) {
          step = action + " / " + method;
          await open(action);
          if (action === "Feedback") await checkDraft();
          if (action === "Leaderboard") await visible(page.getByText(/Player 48 —/));
          if (action === "Challenges") await visible(page.getByText(/Goal 14/));
          await dismiss(label, method, method === "button" && ["Leaderboard", "Challenges"].includes(action));
          await visible(selected);
        }
      }
      step = "reopen after the last dismissal";
      await open("Feedback");
      await checkDraft();
      assert.equal(await page.getByText("Game: Cricket Smash", { exact: true }).count(), 0,
        "Reopening a lobby draft inside a game must preserve its original context");
      await message.fill("");
      await dismiss("Close feedback", "button");
      await visible(selected);

      step = "a fresh Cricket draft records its game and survives reopening from the lobby";
      await open("Feedback");
      await visible(page.getByText("Game: Cricket Smash", { exact: true }));
      await message.fill(gameDraft);
      await dismiss("Close feedback", "button");

      step = "resume the cookie prompt on return without changing the saved choice";
      await press(button("Game Arena"));
      await visible(prompt);
      const afterGame = await prompt.screenshot({ animations: "disabled" });
      if (!beforeGame.equals(afterGame)) {
        writeFileSync("failure-" + name + "-cookies-before.png", beforeGame);
        writeFileSync("failure-" + name + "-cookies-after.png", afterGame);
        assert.fail("Cookie prompt changed after returning from a game");
      }
      const savedChoice = () => page.evaluate(() => localStorage.getItem("mini-basketball-cookie-choice"));
      assert.equal(await savedChoice(), "declined");
      await press(button("Accept cookies"));
      await visible(button("Cookie settings"));
      assert.equal(await savedChoice(), "accepted");

      step = "the feedback request and My reports use the game where the draft started";
      await press(resume);
      await visible(page.getByText("Game: Cricket Smash", { exact: true }));
      assert.equal(await message.inputValue(), gameDraft);
      feedbackReplies.push({ json: { id: 100, message: gameDraft, kind: "ui", source: "game", reported_game: "cricket-smash", status: "open" } });
      await press(button("Send"));
      await visible(page.getByText(/Saved private report #100/));
      const { message: sentMessage, source, reported_game: reportedGame } = submittedFeedback.at(-1);
      assert.deepEqual([sentMessage, source, reportedGame], [gameDraft, "game", "cricket-smash"]);
      const report = page.getByText(gameDraft, { exact: true }).locator("..");
      await visible(report.getByText("Game: Cricket Smash", { exact: true }));
      await dismiss("Close feedback", "button");
    }
    if (!smoke) await checkGameSessions();
    assert.equal(navigations, 1, "Unexpected startup retry or reload");
    if (smoke) {
      step = "the catalog starts with the document and is reused by the lobby";
      assert.equal(catalogRequests, 1);
      assert.equal(await page.evaluate(() =>
        performance.getEntriesByName(location.origin + "/api/games/status")[0]?.initiatorType), "link");

      step = "a stalled catalog offers Retry and recovers without a page reload";
      await page.clock.install();
      stallCatalog = true;
      await page.reload({ waitUntil: "domcontentloaded" });
      await page.getByText("Game availability could not be loaded.", { exact: true }).waitFor({ timeout: 14_000 });
      assert.equal(await page.locator('[id^="arena-tile-"]').count(), 0);
      stallCatalog = false;
      await press(button("Retry"));
      await visible(page.locator("#arena-tile-basketball"));
      assert.equal(await page.locator('[id^="arena-tile-"]').count(), gameSlugs.length);
      assert.equal(navigations, 2);

      step = "hidden tabs skip catalog polls and refresh on return";
      await page.evaluate(() => {
        Object.defineProperty(document, "hidden", { value: true, configurable: true });
        Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
        document.dispatchEvent(new Event("visibilitychange"));
      });
      const beforeHidden = catalogRequests;
      await page.clock.fastForward(15_000);
      gameStatuses = { "strike-zone": "suspended" };
      await page.evaluate(() => {
        delete document.hidden;
        delete document.visibilityState;
        document.dispatchEvent(new Event("visibilitychange"));
      });
      await page.locator("#arena-tile-strike-zone").waitFor({ state: "detached" });
      assert.equal(catalogRequests, beforeHidden + 1);
      assert.equal(await page.locator('[id^="arena-tile-"]').count(), gameSlugs.length - 1);
    }
    if (!smoke && !gameSession) await checkGameCatalog();
    assert.deepEqual(errors, []);
    console.log(name, smoke ? "lobby smoke passed" : "dialog regressions passed");
  } catch (error) {
    await page.screenshot({ path: "failure-" + name + ".png" }).catch(() => {});
    throw new Error(name + " / " + step, { cause: error });
  } finally {
    await page.close();
  }
}

// Settings must fit the available height, not impose a minimum height that
// clips the header on short landscape screens. Check physical scroll input and
// all three ways to dismiss it without touching actual account preferences.
async function checkSettingsFit(page, viewport, mobile, gear, name) {
  const press = target => mobile ? target.tap() : target.click();
  const panel = page.locator("#settings-panel");
  const close = page.getByRole("button", { name: "Close settings", exact: true });
  async function checkGeometry() {
    await page.locator('[aria-modal="true"][role="dialog"]:not([aria-modal="true"] *)').filter({ has: close }).waitFor();
    await checkClose(close, "Close settings", viewport);
    const box = await panel.boundingBox();
    assert(box && box.x >= 0 && box.y >= 0 && box.x + box.width <= viewport.width + 0.5
      && box.y + box.height <= viewport.height + 0.5, name + " panel clipped: " + JSON.stringify(box));
    return box;
  }
  await press(gear);
  await close.waitFor();
  const before = await checkGeometry();
  const closeBefore = await close.boundingBox();
  if (settingsFitOnly) await page.screenshot({ path: `settings-fit-${name}.png` });
  await scrollPanel(page, panel, mobile);
  await checkGeometry();
  const closeAfter = await close.boundingBox();
  assert(Math.abs(closeAfter.x - closeBefore.x) <= 0.5 && Math.abs(closeAfter.y - closeBefore.y) <= 0.5,
    name + " Close settings moved when scrolling the body");
  await press(close);
  await close.waitFor({ state: "hidden" });
  await press(gear);
  await close.waitFor();
  await checkGeometry();
  // The rounded card's outer corner gives touch hit adjustment room at phone widths.
  if (mobile) await page.touchscreen.tap(2, 2);
  else await page.mouse.click(5, viewport.height / 2);
  await close.waitFor({ state: "hidden" });
  await gear.focus();
  await page.keyboard.press("Enter");
  await close.waitFor();
  await checkGeometry();
  await page.keyboard.press("Escape");
  await close.waitFor({ state: "hidden" });
  console.log(`${name} Settings fit: ${JSON.stringify(before)}, scroll and dismissal passed`);
}

// A funded wallet must never displace account or Settings controls outside a phone.
async function checkWalletDock(browser, viewport, signedIn, balance, settingsOnly = false) {
  const mobile = viewport.width < 800 || (settingsOnly && viewport.height < 500);
  const page = await browser.newPage({
    viewport, isMobile: mobile, hasTouch: mobile, serviceWorkers: "block",
    reducedMotion: "reduce",
  });
  const name = `${settingsOnly ? "settings" : "wallet"}-${signedIn ? "account" : "guest"}-${balance}-${viewport.width}x${viewport.height}`;
  page.setDefaultTimeout(12000);
  const errors = [];
  const press = target => mobile ? target.tap() : target.click();
  page.on("pageerror", error => errors.push(error.message));
  await page.addInitScript(() => {
    localStorage.setItem("mini-basketball-name", "ArenaTester");
    localStorage.setItem("arena-continue-as-guest", "1");
    localStorage.setItem("mini-basketball-cookie-choice", "declined");
  });
  await page.route("**/*", async route => {
    const url = new URL(route.request().url());
    if (url.origin !== site) return route.abort();
    const path = url.pathname;
    if (path === "/api/version") return route.fulfill({ json: build });
    if (path === "/api/games/status") return route.fulfill({ json: gameCatalog() });
    if (path === "/api/me") return signedIn
      ? route.fulfill({ json: { display_name: "ArenaTester", provider: "google", progress_scope: "wallet-test",
          games_played: 0, best_score: 0, average_score: 0 } })
      : route.fulfill({ status: 401, json: {} });
    if (path.startsWith("/api/wallet")) return route.fulfill({
      json: { balance, badges: [], newly_earned: [], newly_completed: [], challenges: [] },
    });
    if (path.startsWith("/api/") || path === "/health") return route.fulfill({ json: {} });
    const file = resolve(web, path === "/" ? "index.html" : "." + decodeURIComponent(path));
    if (!file.startsWith(web + sep)) return route.abort();
    await route.fulfill({ path: file }).catch(() => route.abort().catch(() => {}));
  });
  try {
    await page.goto(site, { waitUntil: "domcontentloaded" });
    const wallet = page.locator("#arena-wallet");
    const gear = page.locator("#settings-button");
    const auth = page.locator("#arena-signin");
    const owner = signedIn ? "Account wallet" : "Guest wallet";
    await page.getByLabel(`${owner}, ${balance} AC. About Arena Currency`, { exact: true }).waitFor();
    await page.getByRole("button", { name: signedIn ? "Sign out" : "Sign in", exact: true }).waitFor();
    if (settingsOnly) {
      await checkSettingsFit(page, viewport, mobile, gear, name);
      assert.deepEqual(errors, []);
      return;
    }
    for (const control of [auth, wallet, gear]) {
      const box = await control.boundingBox();
      assert(box && box.x >= 0 && box.y >= 0 && box.x + box.width <= viewport.width + 0.5
        && box.y + box.height <= viewport.height, name + " clipped " + await control.getAttribute("id")
        + ": " + JSON.stringify(box));
      assert(await control.evaluate(el => {
        const r = el.getBoundingClientRect();
        return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
      }), name + " covered " + await control.getAttribute("id"));
    }
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), viewport.width,
      name + " introduced horizontal document scrolling");
    assert.equal(await wallet.locator("#arena-wallet-owner").textContent(), owner, name + " wallet type changed");
    assert((await wallet.innerText()).includes(`${balance} AC`), name + " full balance not displayed");
    await press(wallet);
    const walletClose = page.getByRole("button", { name: "Close arena currency", exact: true });
    await walletClose.waitFor();
    await press(walletClose);
    await walletClose.waitFor({ state: "hidden" });
    await press(gear);
    const settingsClose = page.getByRole("button", { name: "Close settings", exact: true });
    await settingsClose.waitFor();
    await press(settingsClose);
    await settingsClose.waitFor({ state: "hidden" });
    await gear.focus();
    await page.keyboard.press("Enter");
    await settingsClose.waitFor();
    await page.locator('[aria-modal="true"][role="dialog"]:not([aria-modal="true"] *)').filter({ has: settingsClose }).waitFor();
    await page.keyboard.press("Escape");
    await settingsClose.waitFor({ state: "hidden" });
    assert.deepEqual(errors, []);
    console.log(name + " dock passed");
  } catch (error) {
    await page.screenshot({ path: "failure-" + name + ".png" }).catch(() => {});
    throw new Error(name, { cause: error });
  } finally {
    await page.close();
  }
}

async function checkWalletDocks(browser) {
  // Use the very narrow phone with ordinary and funded balances for both wallet types.
  // Also check the desktop and common phone sizes so the existing layouts stay usable.
  for (const [width, height, balances] of [[320, 568, [20, 1000, 10000, 2147483647]], [390, 844, [1000]], [568, 320, [1000]], [1280, 800, [1000]]]) {
    for (const signedIn of [false, true]) {
      for (const balance of balances) await checkWalletDock(browser, { width, height }, signedIn, balance);
    }
  }
}

async function checkSettingsLayouts(browser) {
  for (const [width, height] of [[1280, 800], [390, 844], [320, 568], [844, 390], [568, 280], [568, 240]]) {
    await checkWalletDock(browser, { width, height }, false, 1000, true);
  }
  await checkWalletDock(browser, { width: 568, height: 240 }, true, 1000, true);
}

// Feedback #288: a failed sign-in shows short text, never the server's reply or a browser error.
async function checkSignInErrors(browser, name, viewport, mobile) {
  const offline = "Could not reach the server. Check your internet connection and try again.";
  const unavailable = "Sign-in is not available right now. Please try again in a few minutes.";
  const abort = route => route.abort("internetdisconnected");
  const reply = response => route => route.fulfill(response);
  const page503 = { status: 503, contentType: "text/html", body: "<html><h1>503 Service Unavailable</h1></html>" };
  const cases = [
    ["redirect 401", "login", reply({ status: 401, json: { detail: "Google sign-in could not be verified." } }), "Google sign-in could not be verified."],
    ["redirect 429", "login", reply({ status: 429, headers: { "Retry-After": "60" }, json: { detail: "Too many login attempts." } }),
      "Too many sign-in attempts. Please try again in about 60 seconds."],
    ["redirect 503 page", "login", reply(page503), unavailable],
    ["redirect 404 page", "login", reply({ ...page503, status: 404 }), "Sign-in failed. Please try again."],
    ["redirect offline", "login", abort, offline],
    ["redirect cancelled", "cancelled", abort, "Google sign-in was cancelled."],
    ["providers 503", "providers", reply({ status: 503, json: { detail: "Database is waking up" } }), unavailable],
    ["providers offline", "providers", abort, offline],
    ["provider not set up", "providers", reply({ json: { google: { enabled: false, client_id: "" } } }), "Google sign-in is not set up yet."],
  ];
  const context = await browser.newContext({ viewport, isMobile: mobile, hasTouch: mobile, serviceWorkers: "block" });
  try {
    for (const [label, step, answer, expected] of cases) {
      const page = await context.newPage();
      page.setDefaultTimeout(15000);
      const errors = [];
      page.on("pageerror", error => errors.push(error.message));
      try {
        await page.addInitScript(() => {
          localStorage.setItem("mini-basketball-cookie-choice", "declined");
          sessionStorage.setItem("game_arena_pending_oauth",
            JSON.stringify({ provider: "google", state: "google.test", nonce: "", ts: Date.now() }));
        });
        await page.route("**/*", route => {
          const url = new URL(route.request().url()), path = url.pathname;
          if (url.origin !== site) return route.abort();
          if (path === (step === "providers" ? "/api/auth/providers" : "/api/auth/login")) return answer(route);
          if (path === "/api/version") return route.fulfill({ json: build });
          if (path === "/api/games/status") return route.fulfill({ json: gameCatalog() });
          if (path === "/api/me") return route.fulfill({ status: 401, json: {} });
          if (path.startsWith("/api/") || path === "/health") return route.fulfill({ json: {} });
          const file = resolve(web, path === "/" ? "index.html" : "." + decodeURIComponent(path));
          if (!file.startsWith(web + sep)) return route.abort();
          return route.fulfill({ path: file }).catch(() => route.abort().catch(() => {}));
        });
        await page.goto(site + { login: "/#id_token=test&state=google.test", cancelled: "/#error=access_denied&state=google.test", providers: "/" }[step],
          { waitUntil: "domcontentloaded" });
        if (step === "providers") {
          const google = page.locator("#arena-provider-google");
          await (mobile ? google.tap() : google.click());
        }
        const error = page.locator("#arena-signin-error");
        await error.waitFor();
        assert.equal(await error.textContent(), expected);
        const shown = await page.locator("body").innerText();
        for (const raw of [/Failed to fetch/i, /[{}<>]/, /detail/, /Service Unavailable/, /waking up/]) assert.doesNotMatch(shown, raw);
        await error.scrollIntoViewIfNeeded();
        await page.waitForTimeout(350); // The dialog fades in.
        const box = await error.boundingBox();
        assert(box && box.x >= 0 && box.y >= 0 && box.x + box.width <= viewport.width && box.y + box.height <= viewport.height,
          "clipped " + JSON.stringify(box));
        assert(await page.locator("#arena-provider-google").isEnabled(), "The player cannot try again");
        assert.deepEqual(errors, []);
        if (label === "redirect 503 page") await page.screenshot({ path: "sign-in-error-" + name + ".png" });
      } catch (cause) {
        await page.screenshot({ path: "failure-sign-in-" + name + ".png" }).catch(() => {});
        throw new Error(name + " " + label, { cause });
      } finally {
        await page.close();
      }
    }
  } finally {
    await context.close();
  }
  console.log(name + " sign-in errors passed");
}

async function checkAllSignInErrors(browser) {
  const results = await Promise.allSettled([["desktop", 1280, 800, false], ["phone", 390, 844, true], ["landscape", 844, 390, true]]
    .map(([name, width, height, mobile]) => checkSignInErrors(browser, name, { width, height }, mobile)));
  const failures = results.filter(result => result.status === "rejected");
  if (failures.length) throw new AggregateError(failures.map(result => result.reason), "Sign-in error checks failed");
}

const browser = await chromium.launch();
try {
  if (settingsFitOnly) {
    await checkSettingsLayouts(browser);
  } else if (signInOnly) {
    await checkAllSignInErrors(browser);
  } else {
    if (!smoke && !gameSession && !catalogOnly) {
      await checkAllSignInErrors(browser);
      await checkWalletDocks(browser);
      await checkSettingsLayouts(browser);
    }
    const layouts = smoke ? [false] : [false, true];
    const results = await Promise.allSettled(layouts.map(mobile => exercise(browser, mobile)));
    const failures = results.filter(result => result.status === "rejected");
    if (failures.length) throw new AggregateError(failures.map(result => result.reason), "Dialog checks failed");
    if (smoke) await checkLobbyArt(browser);
  }
} finally {
  await browser.close();
}
