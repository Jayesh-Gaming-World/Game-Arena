// Exercise the exported app in Chromium without contacting production or creating accounts.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve, sep } from "node:path";

const { chromium } = createRequire(import.meta.url)("playwright");
const web = resolve(import.meta.dirname, "../web");
const build = JSON.parse(readFileSync(resolve(web, "build-info.json"), "utf8"));
const site = "https://arena.test";
const smoke = process.argv.includes("--smoke");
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
  const message = page.getByLabel("Message", { exact: true });
  const feedbackReplies = [];
  let step = "lobby startup";
  let navigations = 0;
  let interruptCricket = !smoke;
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
    // Block the selected screen, including any speculative hover download.
    if (interruptCricket && /\/CricketSmash-[^/]+\.js$/.test(path)) return route.abort();
    if (path.startsWith("/api/")) {
      if (path === "/api/version") return route.fulfill({ json: build });
      if (path === "/api/me") return route.fulfill({ status: 401, json: {} });
      if (path === "/api/feedback/mine" && request.method() === "GET") return route.fulfill({ json: reports });
      if (path === "/api/feedback/private" && request.method() === "POST" && feedbackReplies.length) {
        if (request.postDataJSON().message !== draft) errors.push("Wrong draft submitted");
        return route.fulfill(await feedbackReplies.shift());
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

  try {
    await page.goto(site, { waitUntil: "domcontentloaded" });
    await visible(page.locator("#arena-signin"));
    assert.equal(await page.evaluate(() => window.innerWidth), viewport.width);
    assert.equal(await page.evaluate(() => navigator.maxTouchPoints > 0), mobile);
    for (const slug of ["basketball", "bullseye", "galaxy-blitz", "turbo-rush", "penalty-kings",
      "strike-zone", "cricket-smash", "hyper-puck", "pool-masters", "spin-clash", "arrow-legends",
      "mini-golf-paradise"]) await visible(page.locator("#arena-tile-" + slug));

    const feedback = page.locator("#arena-feedback-send");
    const send = button("Send arena feedback");
    const resume = button("Resume feedback draft");
    await visible(send);
    if (smoke) {
      step = "open and close lobby feedback";
      await press(feedback);
      await dismiss("Close feedback", "button");
      await visible(feedback);
    } else {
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
      step = "back to the lobby and retry a failed screen download without reloading";
      const cricket = page.locator("#arena-tile-cricket-smash");
      await press(cricket);
      await visible(button("Retry"));
      await press(button("Back to lobby"));
      await visible(resume);
      await press(cricket);
      await visible(button("Retry"));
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
        if (mobile) await press(button("Game menu"));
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
      await dismiss("Close feedback", "button");
      await visible(selected);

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
    }
    assert.equal(navigations, 1, "Unexpected startup retry or reload");
    assert.deepEqual(errors, []);
    console.log(name, smoke ? "lobby smoke passed" : "dialog regressions passed");
  } catch (error) {
    await page.screenshot({ path: "failure-" + name + ".png" }).catch(() => {});
    throw new Error(name + " / " + step, { cause: error });
  } finally {
    await page.close();
  }
}

const browser = await chromium.launch();
try {
  const layouts = smoke ? [false] : [false, true];
  const results = await Promise.allSettled(layouts.map(mobile => exercise(browser, mobile)));
  const failures = results.filter(result => result.status === "rejected");
  if (failures.length) throw new AggregateError(failures.map(result => result.reason), "Dialog checks failed");
} finally {
  await browser.close();
}
