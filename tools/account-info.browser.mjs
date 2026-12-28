// Feedback #219: exported Settings account information, with synthetic account data only.
// Exercise real desktop clicks and mobile taps, the on-demand API, and private email masking.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { resolve, sep } from "node:path";
import { gameCatalog } from "./game-catalog-fixture.mjs";

const { chromium } = createRequire(import.meta.url)("playwright");
const web = resolve(import.meta.dirname, "../web");
const build = JSON.parse(readFileSync(resolve(web, "build-info.json"), "utf8"));
const site = "https://arena.test";
const EMAIL = "player.long.fixture.address@example.com";
const gamerId = "SparkComet";
const profile = {
  progress_scope: "account-info-fixture", display_name: gamerId, gamer_id: gamerId,
  provider: "google", games_played: 0, best_score: 0, average_score: 0,
  is_dev: false, needs_gamer_id: false, gamer_id_changes_remaining: 3,
  gamer_id_next_change_at: null,
};
const account = {
  gamer_id: gamerId, provider: "google", email: EMAIL,
  member_since: "2026-12-20T12:00:00Z", session_started_at: "2026-12-27T15:12:00Z",
  gamer_id_changes_remaining: 3, gamer_id_next_change_at: null,
};
const wallet = { balance: 125, badges: [], newly_earned: [], newly_completed: [], challenges: [] };

async function run(browser, { tag, viewport, mobile }, signedIn) {
  const context = await browser.newContext({
    viewport, isMobile: mobile, hasTouch: mobile, serviceWorkers: "block",
    reducedMotion: "reduce", timezoneId: "UTC", locale: "en-US",
  });
  const page = await context.newPage();
  page.setDefaultTimeout(12000);
  const errors = [];
  page.on("pageerror", error => errors.push(String(error)));
  await page.addInitScript(() => {
    localStorage.setItem("mini-basketball-name", "ArenaGuest");
    localStorage.setItem("arena-continue-as-guest", "1");
    localStorage.setItem("mini-basketball-cookie-choice", "declined");
  });
  if (signedIn) await context.addCookies([{ name: "mb_session", value: "account-info-fixture", url: site, httpOnly: true }]);

  let infoRequests = 0;
  let detailChunks = 0;
  let response = "success";
  let releaseHeld;
  let held;
  let heldFinished;
  let finishHeld;
  const staleEmail = "old.owner@example.net";
  const mismatchEmail = "changed.owner@example.net";
  const mismatchGamerId = "DifferentGamer";
  let step = "lobby";
  await page.route("**/*", async route => {
    const request = route.request(), url = new URL(request.url()), path = url.pathname;
    if (path.includes("/AccountInfoDetails-")) detailChunks++;
    if (url.origin !== site) return route.abort();
    if (path.startsWith("/api/")) {
      if (path === "/api/version") return route.fulfill({ json: build });
      if (path === "/api/games/status") return route.fulfill({ json: gameCatalog() });
      if (path === "/api/me") return signedIn
        ? route.fulfill({ json: profile }) : route.fulfill({ status: 401, json: {} });
      if (path === "/api/account/info") {
        infoRequests++;
        const headers = await request.allHeaders();
        // No user ID, token marker or other account selector in the URL or request body.
        if (!signedIn || request.method() !== "GET" || url.search || request.postData() ||
            !headers.cookie?.includes("mb_session=account-info-fixture") || headers.authorization) {
          errors.push("Invalid account-info request");
          return route.fulfill({ status: 401, json: {} });
        }
        if (response === "error") return route.fulfill({ status: 503, json: { detail: "Unavailable" } });
        if (response === "mismatch") return route.fulfill({ json: {
          ...account, gamer_id: mismatchGamerId, email: mismatchEmail, provider: "apple",
        } });
        if (response === "held") {
          await held;
          // If a close aborted this request, a late response must not reopen or repopulate Settings.
          await route.fulfill({ json: { ...account, email: staleEmail } }).catch(() => {});
          finishHeld?.();
          return;
        }
        return route.fulfill({ headers: { "Cache-Control": "no-store" }, json: {
          ...account, email: response === "missing" ? null : EMAIL,
        } });
      }
      if (path.startsWith("/api/wallet")) return route.fulfill({ json: wallet });
      if (path.endsWith("/leaderboard")) return route.fulfill({ json: [] });
      // Do not send any test writes to production, and ensure Settings does not fetch the entire export.
      if (path === "/api/account/data" || path === "/api/account/delete") errors.push("Unexpected account data operation");
      return route.fulfill({ json: {} });
    }
    const file = resolve(web, path === "/" ? "index.html" : "." + decodeURIComponent(path));
    if (!file.startsWith(web + sep)) return route.abort();
    return route.fulfill({ path: file }).catch(() => route.abort().catch(() => {}));
  });

  const button = label => page.getByRole("button", { name: label, exact: true });
  const press = target => mobile ? target.tap() : target.click();
  const panel = page.locator("#settings-panel");
  const info = panel.locator("#settings-account-info");
  const row = name => info.locator("#account-info-" + name);
  const email = row("email");
  const waitText = (target, value) => target.filter({ hasText: value }).waitFor({ state: "visible" });
  const absent = async () => {
    const leaked = await page.evaluate(addresses => {
      const text = document.body.textContent || "";
      const metadata = [...document.querySelectorAll("[aria-label], [title]")]
        .map(el => [el.getAttribute("aria-label"), el.getAttribute("title")].join(" ")).join(" ");
      return addresses.some(address => text.includes(address) || metadata.includes(address));
    }, [EMAIL, staleEmail, mismatchEmail]);
    assert.equal(leaked, false, "Unmasked email must not remain in document text or accessible labels");
    if (await panel.isVisible()) {
      const accessibility = await panel.ariaSnapshot();
      assert(!accessibility.includes(EMAIL) && !accessibility.includes(staleEmail) && !accessibility.includes(mismatchEmail), "Unmasked email in accessibility tree");
    }
  };
  const afterFrames = () => page.evaluate(() => new Promise(resolve =>
    requestAnimationFrame(() => requestAnimationFrame(resolve))));

  async function reachable(target) {
    await target.scrollIntoViewIfNeeded();
    const box = await target.boundingBox();
    const card = await panel.boundingBox();
    assert(box && card && box.x >= Math.max(0, card.x) - 1 &&
      box.x + box.width <= Math.min(viewport.width, card.x + card.width) + 1 &&
      box.y >= Math.max(0, card.y) - 1 &&
      box.y + box.height <= Math.min(viewport.height, card.y + card.height) + 1,
      "Settings row/control is clipped at " + tag + " (" + await target.textContent() + ")");
  }

  async function checkWidth() {
    const problems = await info.evaluate(el => {
      const limits = el.getBoundingClientRect();
      const invalid = [];
      for (const node of [el, ...el.querySelectorAll("*")]) {
        const r = node.getBoundingClientRect();
        if (r.width > 0 && (r.left < limits.left - 1 || r.right > limits.right + 1))
          invalid.push("row overflows account card");
        if (r.width > 0 && node.scrollWidth > node.clientWidth + 2)
          invalid.push("row requires horizontal scrolling");
      }
      return invalid;
    });
    assert.deepEqual(problems, [], tag + " account info layout");
  }

  async function open() {
    await press(button("Settings"));
    await panel.waitFor({ state: "visible" });
    await info.waitFor({ state: "visible" });
    await reachable(info.getByText("Account Info", { exact: true }));
  }

  async function close(method = "button") {
    const closeButton = button("Close settings");
    const box = await closeButton.boundingBox();
    assert(box && box.y >= 0 && box.y + box.height <= viewport.height, "Close control must remain reachable");
    if (method === "escape") await page.keyboard.press("Escape");
    else if (method === "outside") {
      // Aim beyond the rounded corner so touch target adjustment cannot select a row.
      const backdrop = page.locator("#settings-backdrop");
      await backdrop.tap({ position: { x: 3, y: 3 } });
    }
    else await press(closeButton);
    await panel.waitFor({ state: "hidden" });
    await absent();
  }

  try {
    await page.goto(site + "/", { waitUntil: "domcontentloaded" });
    await page.locator("#arena-tile-basketball").waitFor();
    // Only signed-in players have a Gamer ID. Guest badges are hidden on narrow phones.
    if (signedIn) await waitText(page.locator("#arena-player-name"), gamerId);
    else {
      await button("Sign in").waitFor();
      assert.equal(await page.locator("#arena-player-name").count(), 0);
    }
    await page.getByText("125 AC", { exact: true }).waitFor();
    await afterFrames();
    assert.equal(infoRequests, 0, "Account Info must not load during lobby startup");
    assert.equal(detailChunks, 0, "Keep private account code out of lobby startup");
    await absent();

    step = "open settings";
    await open();
    if (!signedIn) {
      await waitText(row("type"), "Guest player");
      await reachable(row("type"));
      assert.equal(detailChunks, 0, "Guests do not need private account code");
      assert.equal(infoRequests, 0, "Guests must not request private account info");
      assert.equal(await button("Show email").count(), 0);
      await absent();
      await reachable(panel.locator("#settings-name-input"));
      await close();
      assert.deepEqual(errors, [], tag + " guest browser errors");
      return;
    }

    await waitText(row("gamer-id"), gamerId);
    await waitText(row("type"), "Registered player");
    await waitText(row("provider"), "Google");
    await waitText(row("member-since"), "Dec 20, 2026");
    await waitText(row("session-started"), "Dec 27, 2026");
    await waitText(row("changes"), /\b3\b/);
    await waitText(email, "pl••••@example.com");
    assert.equal(detailChunks, 1, "Load a separate details chunk for signed-in Settings");
    assert.equal(infoRequests, 1, "One on-demand account request per open");
    for (const id of ["type", "gamer-id", "provider", "member-since", "session-started", "changes", "email"]) {
      await reachable(row(id));
    }
    await absent();
    await checkWidth();
    await page.screenshot({ path: "account-info-" + tag + ".png", animations: "disabled" });

    step = "show and hide email";
    await reachable(button("Show email"));
    await press(button("Show email"));
    await waitText(email, EMAIL);
    await reachable(row("email"));
    await checkWidth();
    await press(button("Hide email"));
    await waitText(email, "pl••••@example.com");
    await absent();

    step = "reopen resets revealed state and preserves existing controls";
    await press(button("Show email"));
    await waitText(email, EMAIL);
    await close(mobile ? "outside" : "escape");
    await open();
    await waitText(email, "pl••••@example.com");
    await absent();
    assert.equal(infoRequests, 2, "Reopening requests fresh account info");
    for (const id of ["settings-gamer-id", "settings-download-data", "settings-delete-account"]) {
      await reachable(panel.locator("#" + id));
    }
    await close();

    step = "failure and retry without stale email";
    response = "error";
    await open();
    await button("Retry account info").waitFor();
    await absent();
    assert.equal(infoRequests, 3);
    response = "missing";
    await reachable(button("Retry account info"));
    await press(button("Retry account info"));
    await waitText(email, "Not shared");
    await waitText(row("provider"), "Google");
    assert.equal(infoRequests, 4);
    assert.equal(await button("Show email").count(), 0, "No reveal control without email");
    await absent();
    await checkWidth();
    await close();

    step = "close pending request and ignore its late response";
    response = "held";
    held = new Promise(resolve => { releaseHeld = resolve; });
    heldFinished = new Promise(resolve => { finishHeld = resolve; });
    await open();
    await waitText(info, "Loading account info…");
    const requestLimit = Date.now() + 10000;
    while (infoRequests < 5) {
      assert(Date.now() < requestLimit, "Expected held account request");
      await page.waitForTimeout(25);
    }
    await close();
    response = "missing";
    await open();
    await waitText(email, "Not shared");
    releaseHeld();
    await heldFinished;
    await afterFrames();
    await waitText(email, "Not shared");
    await absent();
    assert.equal(infoRequests, 6);
    await close();

    step = "cookie identity changed while the lobby still shows the previous gamer";
    response = "mismatch";
    await open();
    await waitText(info.locator("#account-info-mismatch"), "Account info changed. Reload the page or sign in again.");
    assert.equal(infoRequests, 7);
    for (const id of ["provider", "member-since", "session-started", "changes", "email"]) {
      assert.equal(await row(id).count(), 0, "Private rows must not render for the wrong profile");
    }
    assert.equal(await button("Show email").count(), 0);
    assert.equal(await button("Retry account info").count(), 0);
    await waitText(row("gamer-id"), gamerId);
    assert(!(await info.textContent()).includes(mismatchGamerId));
    await absent();
    await close();
    assert.deepEqual(errors, [], tag + " browser errors");
  } catch (error) {
    await page.screenshot({ path: "failure-account-info-" + tag + (signedIn ? "" : "-guest") + ".png", animations: "disabled" }).catch(() => {});
    throw new Error(tag + " / " + step, { cause: error });
  } finally {
    releaseHeld?.();
    await context.close();
  }
}

const browser = await chromium.launch();
try {
  for (const screen of [
    { tag: "desktop", viewport: { width: 1280, height: 800 }, mobile: false },
    { tag: "phone", viewport: { width: 390, height: 844 }, mobile: true },
    { tag: "short-phone", viewport: { width: 320, height: 568 }, mobile: true },
    { tag: "landscape", viewport: { width: 844, height: 390 }, mobile: true },
  ]) {
    await run(browser, screen, true);
    await run(browser, screen, false);
    console.log("Account Info passed:", screen.tag);
  }
} finally {
  await browser.close();
}
