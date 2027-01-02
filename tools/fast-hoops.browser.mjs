// Start, aim and shoot in Fast Hoops with real keyboard and touch input in the exported app.
// Check on screen that the aiming arrow leaves the ball, follows the aim and rises with the hands.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve, sep } from "node:path";
import { gameCatalog } from "./game-catalog-fixture.mjs";
import { runScenarios } from "./browser-suite-pool.mjs";

const { chromium } = createRequire(import.meta.url)("playwright");
const { PNG } = createRequire(new URL("../client/package.json", import.meta.url))("pngjs");
const web = resolve(import.meta.dirname, "../web");
const build = JSON.parse(readFileSync(resolve(web, "build-info.json"), "utf8"));
const site = "https://arena.test";
const views = [
  { name: "desktop", viewport: { width: 1280, height: 800 }, touch: false },
  { name: "phone", viewport: { width: 390, height: 844 }, touch: true },
  { name: "landscape", viewport: { width: 844, height: 390 }, touch: true },
];

async function serve(route) {
  const url = new URL(route.request().url());
  if (url.origin !== site) return route.abort();
  const path = url.pathname;
  if (path === "/api/version") return route.fulfill({ json: build });
  if (path === "/api/games/status") return route.fulfill({ json: gameCatalog() });
  if (path === "/api/me") return route.fulfill({ status: 401, json: {} });
  if (path.endsWith("/leaderboard")) return route.fulfill({ json: [] });
  if (path.startsWith("/api/wallet")) return route.fulfill({
    json: { balance: 0, badges: [], newly_earned: [], newly_completed: [], challenges: [] },
  });
  if (path.startsWith("/api/")) return route.fulfill({ json: {} });
  const file = resolve(web, path === "/" ? "index.html" : "." + decodeURIComponent(path));
  if (!file.startsWith(web + sep)) return route.abort();
  return route.fulfill({ path: file }).catch(() => route.abort().catch(() => {}));
}

// The arrow is unlit #ffd84a. Look only at the middle of the court, away from the meters and HUD.
function findArrow(png) {
  const { width, height, data } = PNG.sync.read(png);
  const rows = [];
  for (let y = Math.floor(height * 0.35); y < height * 0.8; y += 1) {
    let sum = 0;
    let count = 0;
    for (let x = Math.floor(width * 0.3); x < width * 0.7; x += 1) {
      const i = (y * width + x) * 4;
      if (Math.abs(data[i] - 255) < 14 && Math.abs(data[i + 1] - 216) < 14 && Math.abs(data[i + 2] - 74) < 26) {
        sum += x;
        count += 1;
      }
    }
    if (count) rows.push({ y: y / height, x: sum / count / width });
  }
  assert(rows.length > 4, "Aiming arrow is not visible");
  return { tip: rows[0], tail: rows[rows.length - 1] };
}

// Feedback #267: on a shared browser, unsent shots go only to the player who made them.
async function sharedBrowser(browser, { name, viewport, touch }) {
  const context = await browser.newContext({ viewport, isMobile: touch, hasTouch: touch, serviceWorkers: "block" });
  const page = await context.newPage();
  page.setDefaultTimeout(30000);
  let account = null;
  const shots = [], errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.addInitScript(() => {
    if (localStorage.getItem("mini-basketball-name")) return;
    localStorage.setItem("mini-basketball-name", "ArenaTester");
    localStorage.setItem("arena-continue-as-guest", "1");
    localStorage.setItem("mini-basketball-cookie-choice", "declined");
    localStorage.setItem("arena-guest-id", "guest-shared-1");
    const id = label => Date.now().toString(36) + "-" + label;
    const made = { made: true, session_finished: false };
    const event_id = id("player-a");
    localStorage.setItem('arena-progress:["","player-a"]:' + event_id, JSON.stringify({
      game: "shot", created: Date.now(), data: { event_id, ...made } }));
    // The list used before #267: an unknown account's shot sits in front of this guest's own shot.
    localStorage.setItem("mini-basketball-pending-shots", JSON.stringify([
      { event_id: id("old-account"), ...made, token: "cookie-session", guestId: "guest-shared-1" },
      { event_id: id("old-guest"), ...made, token: "", guestId: "guest-shared-1" },
    ]));
  });
  await page.route("**/*", serve);
  await page.route(site + "/api/me", route => account ? route.fulfill({ json: {
    progress_scope: account, display_name: account, gamer_id: account, needs_gamer_id: false, provider: "google",
    games_played: 0, best_score: 0, average_score: 0, is_dev: false,
  } }) : route.fulfill({ status: 401, json: {} }));
  await page.route(site + "/api/wallet/shot", route => {
    const { event_id, expected_scope } = route.request().postDataJSON();
    const guest = route.request().headers()["x-guest-id"];
    const actual = account ?? (guest && "guest:" + guest);
    shots.push([event_id.split("-").slice(1).join("-"), expected_scope, actual]);
    if (!actual) return route.fulfill({ status: 401, json: { detail: "Sign in or play as a guest." } });
    return route.fulfill({ json: { balance: 0, badges: [], newly_earned: [], newly_completed: [], challenges: [] } });
  });
  const visit = async (player, expected) => {
    account = player;
    shots.length = 0;
    const wallet = page.waitForResponse(response => response.url() === site + "/api/wallet");
    await page.goto(site);
    await wallet;
    await page.waitForTimeout(1500); // Long enough for a wrong player's shot to be sent too.
    assert.deepEqual(shots, expected, (player ?? "guest") + " sent the wrong shots");
  };
  try {
    await visit(null, [["old-guest", "guest:guest-shared-1", "guest:guest-shared-1"]]);
    await visit("player-b", []);
    await visit("player-a", [["player-a", "player-a", "player-a"]]);
    await visit("player-a", []);
    assert.deepEqual(errors, []);
    console.log(name + ": shared browser passed");
  } catch (error) {
    writeFileSync("failure-hoops-shared-" + name + ".png", await page.screenshot());
    throw new Error(name + ": " + error.message, { cause: error });
  } finally {
    await context.close();
  }
}

async function play(browser, { name, viewport, touch }) {
  const page = await browser.newPage({ viewport, isMobile: touch, hasTouch: touch, serviceWorkers: "block" });
  page.setDefaultTimeout(30000);
  const errors = [];
  const playUrl = `${site}/api/wallet/play`;
  const recordsPlay = request => request.method() === "POST" && request.url() === playUrl;
  let recordedPlays = 0;
  page.on("pageerror", error => errors.push(error.message));
  page.on("request", request => { if (recordsPlay(request)) recordedPlays++; });
  await page.addInitScript(() => {
    localStorage.setItem("mini-basketball-name", "ArenaTester");
    localStorage.setItem("arena-continue-as-guest", "1");
    localStorage.setItem("mini-basketball-cookie-choice", "declined");
    localStorage.setItem("arena_graphics_quality", "low");
  });
  await page.route("**/*", serve);
  let healthRequests = 0;
  await page.route(site + "/health", route => {
    healthRequests++;
    return route.fulfill({ json: { status: "ok" } });
  });
  const button = label => page.getByRole("button", { name: label, exact: true });
  const press = target => touch ? target.tap() : target.click();
  const act = label => touch ? button(label).tap() : page.keyboard.press("Space");
  const session = touch ? await page.context().newCDPSession(page) : null;
  const court = page.getByLabel("3D free-throw practice court");
  const look = async () => findArrow(await court.screenshot());
  // Look again until the scene gets there. The game advances at most 50 ms per frame, so a slow
  // runner needs more wall time for the same movement.
  const lookUntil = async (reached, message) => {
    const deadline = Date.now() + 25000;
    for (;;) {
      const arrow = await look();
      if (reached(arrow)) return arrow;
      assert(Date.now() < deadline, `${message}: ${JSON.stringify(arrow)}`);
      await page.waitForTimeout(100);
    }
  };
  // Hold the control the way a finger or key does until the arrow has moved.
  const aim = async (side, reached) => {
    const key = side === "left" ? "ArrowLeft" : "ArrowRight";
    if (session) {
      const { x, y, width, height } = await button("Aim " + side).boundingBox();
      await session.send("Input.dispatchTouchEvent", {
        type: "touchStart", touchPoints: [{ x: x + width / 2, y: y + height / 2 }],
      });
    } else await page.keyboard.down(key);
    try {
      return await lookUntil(reached, "Arrow tip did not follow the aim " + side);
    } finally {
      if (session) await session.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      else await page.keyboard.up(key);
    }
  };
  try {
    await page.goto(site);
    await press(page.locator("#arena-tile-basketball"));
    await page.locator("#game-loading").waitFor({ state: "hidden" });
    // Keyboard users must be able to activate the focused leaderboard instead of starting a run.
    if (name !== "landscape") {
      for (const boardFailed of [false, true]) {
        if (boardFailed) {
          await page.route("**/api/leaderboard?*", route => route.fulfill({ status: 503, json: {} }), { times: 1 });
        }
        if (touch) await press(button("Game menu"));
        if (touch) await press(button("Leaderboard"));
        else {
          await button("Leaderboard").focus();
          await page.keyboard.press("Space");
        }
        await page.getByText(boardFailed ? "Leaderboard unavailable." : "No scores yet. Be the first.", { exact: true }).waitFor();
        await page.getByText("API connected", { exact: true }).waitFor();
        assert.equal(recordedPlays, 0, "Opening the leaderboard by Space started the game");
        assert.equal(healthRequests, boardFailed ? 1 : 0, "Only probe connectivity after a failed board request");
        await press(button("Close leaderboard"));
        await button("Close leaderboard").waitFor({ state: "hidden" });
      }
    }
    const start = page.locator("#game-frame-basketball").getByRole("button", { name: "Start game", exact: true });
    await start.scrollIntoViewIfNeeded();
    const box = await start.boundingBox();
    assert(box && box.x >= 0 && box.y >= 0 && box.x + box.width <= viewport.width + 1 &&
      box.y + box.height <= viewport.height + 1, "Start game is clipped");
    assert(await court.isVisible(), "The court preview is missing");
    assert.equal(await page.locator("#hoops-controls, #hoops-power-marker, #hoops-accuracy-marker").count(), 0,
      "Gameplay controls appeared before Start");
    assert.equal(await page.getByText("Free throw 1 / 10", { exact: true }).count(), 0,
      "The free throw counter appeared before Start");
    assert.equal(recordedPlays, 0, "Opening Fast Hoops recorded a play before Start");

    const record = page.waitForResponse(response => recordsPlay(response.request()));
    if (touch) await act("Start game");
    else {
      // A focused Start button gets normal keyboard activation. Holding its key must not
      // trigger the first shot or record extra plays.
      await start.focus();
      await page.keyboard.down("Space");
      await page.keyboard.down("Space");
      assert.equal(recordedPlays, 0, "A held Space activated the focused Start before keyup");
      await page.keyboard.up("Space");
    }
    assert((await record).ok(), "Starting Fast Hoops did not record a play");
    await button("Lock power").waitFor();
    await page.locator("#hoops-power-marker").waitFor();
    assert.equal(await page.locator("#hoops-accuracy-marker").count(), 0, "Starting also locked power");
    assert.equal(recordedPlays, 1, "Starting Fast Hoops recorded more than one play");
    await page.getByText("Free throw 1 / 10", { exact: true }).waitFor();

    const middle = await look();
    assert(middle.tail.y - middle.tip.y > 0.06, `Arrow is too short: ${JSON.stringify(middle)}`);
    const left = await aim("left", arrow => arrow.tip.x < middle.tip.x - 0.01);
    assert(Math.abs(left.tail.x - middle.tail.x) < 0.01, "Arrow came away from the ball");
    await aim("right", arrow => arrow.tip.x > middle.tip.x + 0.01);

    await act("Lock power");
    await button("Shoot").waitFor();
    await lookUntil(arrow => arrow.tail.y < middle.tail.y - 0.02, "Arrow did not rise with the ball and hands");
    const sentShot = page.waitForRequest(site + "/api/wallet/shot");
    await act("Shoot");
    await page.getByText("Shot released", { exact: true }).waitFor({ timeout: 10000 });
    console.log(name + ": shot released");
    const shot = await sentShot;
    const guestId = shot.headers()["x-guest-id"];
    assert(guestId, "The shot was sent without its guest");
    assert.equal(shot.postDataJSON().expected_scope, "guest:" + guestId, "The shot does not name its player");
    await page.getByText("Free throw 2 / 10", { exact: true }).waitFor({ timeout: 60000 });
    await button("Lock power").waitFor();
    assert.deepEqual(errors, []);
    console.log(name + ": passed");
  } catch (error) {
    writeFileSync("failure-hoops-" + name + ".png", await page.screenshot());
    throw new Error(name + ": " + error.message, { cause: error });
  } finally {
    await page.close();
  }
}

const browser = await chromium.launch({
  args: ["--enable-unsafe-swiftshader", "--use-angle=swiftshader", "--ignore-gpu-blocklist"],
});
try {
  // Feedback #254: viewports run in separate browser contexts, at most
  // BROWSER_SUITE_CONCURRENCY (default 2) at a time so the software renderer
  // keeps enough CPU for the aiming and shot animations each view checks.
  await runScenarios(views, async view => {
    try {
      await sharedBrowser(browser, view);
      await play(browser, view);
    } catch (error) {
      console.error(error);
      process.exitCode = 1;
    }
  });
} finally {
  await browser.close();
}
