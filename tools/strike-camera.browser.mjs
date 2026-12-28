// Feedback #202: Strike Zone's camera angles live in a compact menu on the lane instead of a
// permanent row under it. Feedback #234 adds the compact secondary action rail beside the
// lane. Runs the exported app with real mouse, touch and keyboard input.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { resolve, sep } from "node:path";
import { gameCatalog } from "./game-catalog-fixture.mjs";
const { chromium } = createRequire(import.meta.url)("playwright");
const { PNG } = createRequire(new URL("../client/package.json", import.meta.url))("pngjs");
const web = resolve(import.meta.dirname, "../web");
const build = JSON.parse(readFileSync(resolve(web, "build-info.json"), "utf8"));
const site = "https://arena.test";
const angles = ["Live", "Classic", "Follow", "Rail", "Above", "Pins", "Fixed"];
const views = [
  { name: "desktop", viewport: { width: 1280, height: 800 }, touch: false },
  { name: "desktop-tall", viewport: { width: 1440, height: 1000 }, touch: false },
  { name: "phone", viewport: { width: 390, height: 844 }, touch: true },
  { name: "phone-small", viewport: { width: 320, height: 568 }, touch: true },
  { name: "landscape", viewport: { width: 844, height: 390 }, touch: true },
];
const only = process.env.CAMERA_VIEWS?.split(",");
const browser = await chromium.launch({ args: ["--enable-unsafe-swiftshader", "--use-angle=swiftshader", "--ignore-gpu-blocklist"] });

async function routeRequest(route) {
  const request = route.request(), url = new URL(request.url());
  if (url.origin !== site) return route.abort();
  const path = url.pathname;
  if (path === "/api/version") return route.fulfill({ json: build });
  if (path === "/api/games/status") return route.fulfill({ json: gameCatalog() });
  if (path === "/api/me") return route.fulfill({ status: 401, json: {} });
  if (path === "/api/wallet/boosts") return route.fulfill({ json: { catalog: {} } });
  if (path.startsWith("/api/wallet")) return route.fulfill({ json: { balance: 500, badges: [], newly_earned: [], newly_completed: [], challenges: [], history: [] } });
  if (path.startsWith("/api/")) return route.fulfill({ json: {} });
  const file = resolve(web, path === "/" ? "index.html" : "." + decodeURIComponent(path));
  if (!file.startsWith(web + sep) || request.method() !== "GET") return route.abort();
  return route.fulfill({ path: file }).catch(() => route.abort().catch(() => {}));
}
const within = (inner, outer) => inner.x >= outer.x - 1 && inner.y >= outer.y - 1 &&
  inner.x + inner.width <= outer.x + outer.width + 1 && inner.y + inner.height <= outer.y + outer.height + 1;
const overlaps = (a, b) => a.x < b.x + b.width - 1 && b.x < a.x + a.width - 1 && a.y < b.y + b.height - 1 && b.y < a.y + a.height - 1;

async function test({ name, viewport, touch }) {
  const context = await browser.newContext({ viewport, hasTouch: touch, isMobile: touch, serviceWorkers: "block", reducedMotion: "reduce" });
  const page = await context.newPage();
  page.setDefaultTimeout(60000);
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  await context.routeWebSocket("**/*", ws => ws.close());
  await page.route("**/*", routeRequest);
  await page.addInitScript(() => {
    localStorage.setItem("mini-basketball-name", "CameraTester");
    localStorage.setItem("arena-continue-as-guest", "1");
    localStorage.setItem("mini-basketball-cookie-choice", "declined");
    localStorage.setItem("arena_graphics_quality", "low");
  });
  const press = locator => touch ? locator.tap() : locator.click();
  const named = label => page.getByRole("button", { name: label, exact: true });
  const stage = page.locator("#bowling-stage"), trigger = page.locator("#bowling-camera");
  const menu = page.getByRole("menu", { name: "Camera angle" });
  const rail = stage.locator("#bowling-stage-actions"), field = stage.locator("#bowling-playfield");
  const action = label => rail.getByRole("button", { name: label, exact: true });
  const option = label => menu.getByRole("menuitemradio", { name: label, exact: true });
  const closed = () => menu.waitFor({ state: "detached" });
  let step = "open Strike Zone";
  // Every option must be on screen, inside the lane, and the topmost thing at its own center.
  async function reachable(where) {
    const lane = await stage.boundingBox();
    const boxes = [];
    for (const label of angles) {
      const item = option(label), box = await item.boundingBox();
      assert(box && within(box, lane), where + ": " + label + " is clipped by the lane");
      assert(box.height >= 38 && box.width >= 48, where + ": " + label + " is too small to press");
      assert(await item.evaluate(node => {
        const r = node.getBoundingClientRect();
        return node.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
      }), where + ": " + label + " is covered");
      assert(boxes.every(other => !overlaps(box, other)), where + ": camera options overlap");
      boxes.push(box);
    }
  }
  async function railReachable(where, maximize) {
    const lane = await stage.boundingBox(), playfield = await field.boundingBox();
    const buttons = await rail.getByRole("button").all();
    assert.equal(buttons.length, 4, where + ": four stage actions");
    const corner = await trigger.boundingBox(), maxBox = await named(maximize ? "Minimize" : "Maximize").boundingBox();
    const boxes = [];
    for (const item of buttons) {
      const box = await item.boundingBox();
      assert(box && within(box, lane), where + ": action clipped by stage");
      assert(box.height >= 43 && box.width >= 43, where + ": action target too small");
      assert(box.x > lane.x + lane.width / 2, where + ": rail crosses lane center");
      assert(box.y >= corner.y + corner.height - 1, where + ": rail is not below the camera");
      assert(!overlaps(box, corner) && !overlaps(box, maxBox), where + ": rail overlaps camera/maximize");
      assert(!overlaps(box, playfield), where + ": rail obscures the playfield");
      assert(boxes.every(other => !overlaps(box, other)), where + ": actions overlap");
      if (await item.isEnabled()) {
        assert(await item.evaluate(node => {
          const r = node.getBoundingClientRect();
          return node.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
        }), where + ": action covered");
      }
      boxes.push(box);
    }
    if (lane.width < 420 && viewport.height > viewport.width) {
      assert(playfield.width / lane.width >= .70, where + ": narrow playfield loses too much width");
      assert(boxes.every(box => Math.abs(box.x - boxes[0].x) <= 1), where + ": narrow portrait actions need one column");
    }
  }
  // Compare the painted options: only the chosen angle carries the cyan highlight.
  async function highlighted(expected) {
    for (const label of angles) {
      const { data } = PNG.sync.read(await option(label).screenshot());
      let cyan = 0;
      for (let i = 0; i < data.length; i += 4) if (data[i] < 170 && data[i + 1] > 200 && data[i + 2] > 210) cyan++;
      const share = cyan / (data.length / 4);
      assert(label === expected ? share > .5 : share < .02, label + " highlight covers " + share.toFixed(2) + " with " + expected + " chosen");
    }
  }
  try {
    await page.goto(site);
    await press(page.locator("#arena-tile-strike-zone"));
    await named("Start game").waitFor();
    await page.locator("#game-loading").waitFor({ state: "hidden" });

    step = "no permanent camera row";
    assert.equal(await page.locator("#bowling-controls").getByRole("button", { name: / camera$/ }).count(), 0);
    assert.equal(await menu.count(), 0);
    assert.equal(await action("Ball · Violet").count(), 1);
    assert.equal(await action("Sound on").count(), 1);
    assert.equal(await action("2 players").count(), 0);
    assert.equal(await action("Replay").count(), 0);
    assert.equal(await page.locator("#bowling-newgame").getByRole("button", { name: "2 players", exact: true }).count(), 1);

    step = "the camera button sits in the lane's top corner";
    await press(named("Start game"));
    await named("Roll ball").waitFor();
    await stage.scrollIntoViewIfNeeded();
    const lane = await stage.boundingBox(), corner = await trigger.boundingBox();
    assert(within(corner, lane));
    assert(corner.height >= 38 && corner.width >= 38);
    assert(corner.y - lane.y < 20 && corner.x > lane.x + lane.width / 2);
    assert(!overlaps(corner, await named("Maximize").boundingBox()), "camera and maximize overlap");
    for (const text of await stage.locator("[data-lane-status] > *").all()) {
      assert(!overlaps(corner, await text.boundingBox()), "camera covers the lane status");
    }
    assert.equal(await trigger.getAttribute("aria-label"), "Camera: Classic");
    assert.equal(await trigger.getAttribute("aria-expanded"), "false");

    step = "stage actions: layout and state";
    await railReachable(name, false);
    assert.equal(await page.locator("#bowling-controls").getByRole("button", { name: /^(2 players|Solo|New game|Replay|Ball · .+|Sound (on|off))$/ }).count(), 0);
    assert(await action("Replay").isDisabled(), "replay enabled before first roll");
    await press(action("2 players"));
    await action("Solo").waitFor();
    assert.equal(await page.locator("#bowling-board > *").count(), 2);
    await press(action("Solo"));
    await action("2 players").waitFor();
    assert.equal(await page.locator("#bowling-board > *").count(), 1);

    await press(action("Sound on"));
    await action("Sound off").waitFor();
    await press(action("Ball · Violet"));
    await action("Ball · Ocean").waitFor();
    const centeredBeforeAction = await page.locator("#bowling-settings").getByText("Center", { exact: true }).count();
    await action("Ball · Ocean").focus();
    await page.keyboard.press("ArrowRight");
    assert.equal(await page.locator("#bowling-settings").getByText("Center", { exact: true }).count(), centeredBeforeAction, "arrow in action rail moved aim");
    await page.keyboard.press("Space");
    await action("Ball · Cherry").waitFor();
    assert.equal(await named("Rolling…").count(), 0, "Space on a stage action rolled the ball");
    await press(action("Ball · Cherry"));
    await action("Ball · Violet").waitFor();
    await stage.scrollIntoViewIfNeeded();

    step = "open and choose";
    await press(trigger);
    await menu.waitFor();
    assert.equal(await trigger.getAttribute("aria-expanded"), "true");
    assert.deepEqual(await menu.getByRole("menuitemradio").allTextContents(), angles);
    assert.equal(await option("Classic").getAttribute("aria-checked"), "true");
    await reachable(name);
    await highlighted("Classic");
    await page.screenshot({ path: "strike-camera-" + name + "-open.png" });
    await press(option("Above"));
    await closed();
    assert.equal(await trigger.getAttribute("aria-label"), "Camera: Above");
    const gap = await Promise.all([trigger, named("Maximize")].map(node => node.boundingBox()));
    assert(gap[1].x - gap[0].x - gap[0].width >= 4, "camera and maximize are too close to press apart");
    await page.screenshot({ path: "strike-camera-" + name + ".png" });

    step = "the button toggles the menu";
    await press(trigger);
    await menu.waitFor();
    assert.equal(await option("Above").getAttribute("aria-checked"), "true");
    assert.equal(await option("Classic").getAttribute("aria-checked"), "false");
    await highlighted("Above");
    await press(trigger);
    await closed();

    step = "pressing outside closes without choosing";
    await press(trigger);
    await menu.waitFor();
    const currentLane = await stage.boundingBox();
    const at = { x: currentLane.x + 14, y: currentLane.y + currentLane.height - 14 };
    await (touch ? page.touchscreen.tap(at.x, at.y) : page.mouse.click(at.x, at.y));
    await closed();
    assert.equal(await trigger.getAttribute("aria-label"), "Camera: Above");

    step = "keyboard";
    const aim = page.locator("#bowling-settings").getByText("Center", { exact: true });
    const centered = await aim.count();
    await trigger.focus();
    await page.keyboard.press("Enter");
    await menu.waitFor();
    await page.waitForFunction(() => document.activeElement?.textContent === "Above");
    await page.keyboard.press("ArrowRight");
    await page.waitForFunction(() => document.activeElement?.textContent === "Pins");
    assert.equal(await aim.count(), centered, "arrow keys in the menu moved the aim");
    await page.keyboard.press("Space");
    await closed();
    assert.equal(await trigger.getAttribute("aria-label"), "Camera: Pins");
    assert.equal(await named("Rolling…").count(), 0, "Space in the menu rolled the ball");
    assert(await trigger.evaluate(node => node === document.activeElement), "focus did not return to the camera button");
    await page.keyboard.press("Enter");
    await menu.waitFor();
    await page.keyboard.press("Escape");
    await closed();
    assert.equal(await trigger.getAttribute("aria-label"), "Camera: Pins");

    step = "maximized";
    // Fill the window without browser full screen, whose own Escape cannot be intercepted.
    await page.evaluate(() => { document.documentElement.requestFullscreen = undefined; });
    await press(named("Maximize"));
    await named("Minimize").waitFor();
    await railReachable(name + " maximized", true);
    await press(trigger);
    await menu.waitFor();
    await reachable(name + " maximized");
    await page.screenshot({ path: "strike-camera-" + name + "-max.png" });
    await page.keyboard.press("Escape");
    await closed();
    assert.equal(await named("Minimize").count(), 1, "Escape in the menu also left the maximized view");
    await page.keyboard.press("Escape");
    await named("Maximize").waitFor();

    step = "the roll and the chosen angle survive the menu";
    await press(named("Roll ball"));
    await named("Rolling…").waitFor();
    assert(await action("Replay").isDisabled());
    assert(await action("2 players").isDisabled());
    assert(await action("Ball · Violet").isDisabled());
    assert(await action("Sound off").isEnabled());
    await press(trigger);
    await press(option("Rail"));
    await closed();
    assert.equal(await trigger.getAttribute("aria-label"), "Camera: Rail");
    await named("Roll ball").waitFor();
    assert.equal(await trigger.getAttribute("aria-label"), "Camera: Rail");
    assert(await action("Replay").isEnabled(), "replay remains disabled after roll");
    assert(await action("New game").isEnabled(), "new game not accessible after roll");
    assert(await action("Ball · Violet").isEnabled());
    if (name === "desktop") {
      const scoreBeforeReplay = await page.locator("#bowling-board").innerText();
      await press(action("Replay"));
      await stage.getByText("REPLAY", { exact: true }).waitFor();
      await named("Roll ball").waitFor();
      assert.equal(await page.locator("#bowling-board").innerText(), scoreBeforeReplay, "Replay advanced the score");
    }
    await press(action("New game"));
    const chooser = page.locator("#bowling-newgame");
    await chooser.getByRole("button", { name: "Cancel", exact: true }).waitFor();
    assert.equal(await chooser.getByRole("button", { name: "2 players", exact: true }).count(), 1);
    assert.equal(await chooser.getByRole("button", { name: "Solo", exact: true }).count(), 1);
    assert(await action("New game").isDisabled());
    assert(await action("Replay").isDisabled());
    await press(chooser.getByRole("button", { name: "Cancel", exact: true }));
    await named("Roll ball").waitFor();
    assert(await action("Replay").isEnabled());
    assert.deepEqual(errors, []);
    console.log(name + " Strike Zone camera menu: passed");
  } catch (error) {
    console.error(name + " / " + step + ": " + error.message, errors);
    await page.screenshot({ path: "failure-strike-camera-" + name + ".png", timeout: 30000 }).catch(() => {});
    process.exitCode = 1;
  } finally {
    await context.close();
  }
}
try {
  for (const view of views.filter(view => !only || only.includes(view.name))) await test(view);
} finally {
  await browser.close();
}
