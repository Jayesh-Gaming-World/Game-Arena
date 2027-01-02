// Gamer ID in the exported app with a deterministic mocked API: first sign-in picker, the lobby's
// edit button and the editor, on desktop, phones and landscape.
// Run after `npm run build`: NODE_PATH=<dir with playwright>/node_modules node tools/gamer-id.browser.mjs
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdirSync, readFileSync } from "node:fs";
import { resolve, sep } from "node:path";
import { gameCatalog } from "./game-catalog-fixture.mjs";
import { runScenarios } from "./browser-suite-pool.mjs";

const { chromium } = createRequire(import.meta.url)("playwright");
const web = resolve(import.meta.dirname, "../web");
const build = JSON.parse(readFileSync(resolve(web, "build-info.json"), "utf8"));
const site = "https://arena.test";
// Set GAMER_ID_SHOTS to a folder to keep a picture of each screen.
const shots = process.env.GAMER_ID_SHOTS;
if (shots) mkdirSync(shots, { recursive: true });
const TAKEN = "TakenTiger";
const LONGEST = "WWWWWWWWWWWWWWWWWWWW";

async function run(browser, { tag, viewport, mobile }) {
  const context = await browser.newContext({
    viewport, isMobile: mobile, hasTouch: mobile, serviceWorkers: "block", reducedMotion: "reduce",
  });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", error => errors.push(String(error)));
  const profile = {
    progress_scope: "x", display_name: "Player-1A2B", provider: "google", games_played: 0, best_score: 0,
    average_score: 0, is_dev: false, gamer_id: null, needs_gamer_id: true,
    gamer_id_changes_remaining: 5, gamer_id_next_change_at: null,
  };
  const saves = [];
  let generated = 0;
  await page.addInitScript(() => localStorage.setItem("mini-basketball-cookie-choice", "declined"));
  await page.route("**/*", async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== site) return route.abort();
    const path = url.pathname;
    if (path.startsWith("/api/")) {
      if (path === "/api/version") return route.fulfill({ json: build });
      if (path === "/api/games/status") return route.fulfill({ json: gameCatalog() });
      if (path === "/api/me") return route.fulfill({ json: profile });
      if (path === "/api/account/gamer-id/suggestions") {
        const count = Number(url.searchParams.get("count"));
        const suggestions = count === 1 ? ["CosmicOtter" + ++generated]
          : ["SolarComet", "SwiftFalcon", "NeonPebble", "AmberKite"];
        return route.fulfill({ json: { suggestions } });
      }
      if (path === "/api/account/gamer-id/check") {
        const value = url.searchParams.get("gamer_id");
        const taken = value.toLowerCase() === TAKEN.toLowerCase();
        return route.fulfill({ json: { gamer_id: value, valid: true, available: !taken, reason: taken ? "That Gamer ID is already taken" : "" } });
      }
      if (path === "/api/account/gamer-id") {
        const value = request.postDataJSON().gamer_id;
        saves.push(value);
        if (value === "Refused") return route.fulfill({ status: 422, json: { detail: "That Gamer ID is not allowed" } });
        if (value === "FlakySave" && saves.filter(id => id === value).length === 1) {
          return route.fulfill({ status: 503, json: { detail: "Service unavailable" } });
        }
        if (value === "RacedAway") return route.fulfill({ status: 409, json: { detail: "That Gamer ID is already taken" } });
        if (!profile.needs_gamer_id) profile.gamer_id_changes_remaining -= 1;
        Object.assign(profile, { gamer_id: value, display_name: value, needs_gamer_id: false });
        return route.fulfill({ json: { player: profile } });
      }
      if (path.endsWith("/leaderboard")) return route.fulfill({ json: [] });
      if (path.startsWith("/api/wallet")) return route.fulfill({ json: { balance: 12500, badges: [], newly_earned: [], newly_completed: [], challenges: [] } });
      return route.fulfill({ json: {} });
    }
    const file = resolve(web, path === "/" ? "index.html" : "." + decodeURIComponent(path));
    if (!file.startsWith(web + sep)) return route.abort();
    return route.fulfill({ path: file }).catch(() => route.abort().catch(() => {}));
  });

  const dialog = page.locator("#arena-gamer-id-dialog");
  const input = page.locator("#arena-gamer-id-input");
  const status = page.locator("#arena-gamer-id-status");
  const save = page.locator("#arena-gamer-id-save");
  const name = page.locator("#arena-player-name");
  const edit = page.getByRole("button", { name: "Edit Gamer ID", exact: true });
  const shot = async label => {
    if (!shots) return;
    await page.waitForTimeout(600); // The dialog fades in.
    await page.screenshot({ path: shots + "/" + tag + "-" + label + ".png" });
  };
  const disabled = async () => (await save.getAttribute("aria-disabled")) === "true";

  // The card and every control sit inside the screen without scrolling the page sideways or overlapping.
  async function checkDialog(label) {
    const report = await page.evaluate(() => {
      const card = document.getElementById("arena-gamer-id-dialog");
      const problems = [];
      const box = card.getBoundingClientRect();
      if (box.left < 0 || box.top < 0 || box.right > innerWidth || box.bottom > innerHeight) problems.push("card off screen");
      for (const node of [card, ...card.querySelectorAll("*")]) {
        const style = getComputedStyle(node);
        if (style.overflowX === "auto" && node.scrollWidth > node.clientWidth + 1) problems.push("sideways scroll");
      }
      const controls = [...card.querySelectorAll('[role="button"], button, input')];
      const boxes = controls.map(node => node.getBoundingClientRect());
      for (const [i, a] of boxes.entries()) {
        if (a.left < box.left - 1 || a.right > box.right + 1) problems.push("control wider than card " + controls[i].textContent);
        for (const b of boxes.slice(i + 1)) {
          if (a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1) {
            // Controls scrolled behind the fixed footer do not overlap visually.
            if (!card.querySelector("#arena-gamer-id-save")?.isSameNode(controls[i])) problems.push("overlap " + controls[i].textContent);
          }
        }
      }
      if (document.documentElement.scrollWidth > innerWidth) problems.push("page overflow");
      return problems;
    });
    // A short phone may scroll the picker's body; every other size shows it whole.
    const real = viewport.height < 600 && viewport.width < 600 ? report.filter(p => !p.startsWith("overlap")) : report;
    assert.deepEqual(real, [], tag + " " + label);
    const saveBox = await save.boundingBox();
    assert(saveBox.y + saveBox.height <= viewport.height, tag + " " + label + ": Save is below the fold");
  }

  async function checkDock(label) {
    const report = await page.evaluate(() => {
      const ids = ["arena-player-badge", "arena-signin", "arena-wallet", "settings-button", "arena-title"];
      const found = ids.map(id => [id, document.getElementById(id)?.getBoundingClientRect()]).filter(([, r]) => r?.width);
      const problems = [];
      for (const [i, [id, a]] of found.entries()) {
        if (a.left < 0 || a.right > innerWidth) problems.push(id + " off screen");
        for (const [other, b] of found.slice(i + 1)) {
          if (a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1) problems.push(id + " overlaps " + other);
        }
      }
      const text = document.getElementById("arena-player-name");
      if (text.scrollWidth > text.clientWidth + 1 || text.scrollHeight > text.clientHeight + 1) problems.push("name clipped");
      if (document.documentElement.scrollWidth > innerWidth) problems.push("page overflow");
      return problems;
    });
    assert.deepEqual(report, [], tag + " " + label);
    const badge = await page.locator("#arena-player-badge").boundingBox();
    assert(badge.x <= 24 && badge.y <= 24, tag + ": the name is not at the top left");
  }

  try {
    await page.goto(site + "/", { waitUntil: "networkidle" });
    await dialog.waitFor();
    assert.equal(await page.locator("#arena-gamer-id-suggestion").count(), 4);
    assert(await disabled(), tag + ": nothing chosen yet");
    assert.equal(await edit.count(), 0, tag + ": no edit button before the first choice");
    await page.locator("#arena-gamer-id-suggestion").first().waitFor();
    await shot("onboarding");
    await checkDialog("onboarding");

    await page.locator("#arena-gamer-id-suggestion").nth(1).click();
    await status.filter({ hasText: "✓ Available" }).waitFor();
    assert.equal(await input.inputValue(), "SwiftFalcon");
    assert(!(await disabled()));
    await input.fill(TAKEN);
    await status.filter({ hasText: "Already taken — try another or generate a random one" }).waitFor();
    assert(await disabled(), tag + ": a taken ID cannot be saved");
    await shot("onboarding-taken");
    await input.fill("RacedAway");
    await status.filter({ hasText: "✓ Available" }).waitFor();
    await save.click();
    await status.filter({ hasText: "Already taken" }).waitFor();
    assert(await disabled(), tag + ": an ID taken during the save cannot be sent again");
    await input.fill("Refused");
    await status.filter({ hasText: "✓ Available" }).waitFor();
    await save.click();
    await status.filter({ hasText: "That Gamer ID is not allowed" }).waitFor();
    assert(await disabled(), tag + ": a refused ID cannot be sent again");
    await page.locator("#arena-gamer-id-random").click();
    await status.filter({ hasText: "✓ Available" }).waitFor();
    assert.equal(await input.inputValue(), "CosmicOtter1");
    await checkDialog("onboarding-available");
    await save.click();
    await dialog.waitFor({ state: "detached" });
    await name.filter({ hasText: "CosmicOtter1" }).waitFor();
    await checkDock("lobby");
    await shot("lobby");

    await edit.click();
    await dialog.waitFor();
    await dialog.getByText("5 of 5 changes left this month").waitFor();
    assert(await disabled(), tag + ": unchanged ID cannot be saved");
    await shot("edit");
    await checkDialog("edit");
    // Feedback #289: a temporary failure keeps the same ID ready to save again.
    await input.fill("FlakySave");
    await status.filter({ hasText: "✓ Available" }).waitFor();
    await save.click();
    await status.filter({ hasText: "Could not save. Try again." }).waitFor();
    assert(!(await disabled()), tag + ": Save works again after a temporary failure");
    await checkDialog("edit-retry");
    await shot("edit-retry");
    await save.click();
    await dialog.waitFor({ state: "detached" });
    await name.filter({ hasText: "FlakySave" }).waitFor();
    await edit.click();
    await dialog.getByText("4 of 5 changes left this month").waitFor();
    await input.fill(LONGEST);
    await status.filter({ hasText: "✓ Available" }).waitFor();
    await save.click();
    await dialog.waitFor({ state: "detached" });
    await name.filter({ hasText: LONGEST }).waitFor();
    await checkDock("lobby-longest-name");
    await shot("lobby-longest-name");
    await edit.click();
    await dialog.getByText("3 of 5 changes left this month").waitFor();
    await page.locator("#arena-gamer-id-close").click();
    await dialog.waitFor({ state: "detached" });

    Object.assign(profile, { gamer_id_changes_remaining: 0, gamer_id_next_change_at: "2027-01-25T18:00:00Z" });
    await page.reload({ waitUntil: "networkidle" });
    await edit.click();
    await dialog.getByText("0 of 5 changes left this month — next change available Jan 25, 2027").waitFor();
    assert(await disabled(), tag + ": the limit disables saving");
    assert.equal(await input.isEditable(), false);
    await checkDialog("edit-limit");
    await shot("edit-limit");
    assert.deepEqual(saves, ["RacedAway", "Refused", "CosmicOtter1", "FlakySave", "FlakySave", LONGEST]);
    assert.deepEqual(errors, [], tag);
  } finally {
    await shot("last");
    await context.close();
  }
}

const browser = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
try {
  await runScenarios([
    { tag: "desktop", viewport: { width: 1280, height: 800 }, mobile: false },
    { tag: "phone", viewport: { width: 390, height: 844 }, mobile: true },
    { tag: "short-phone", viewport: { width: 320, height: 568 }, mobile: true },
    { tag: "landscape", viewport: { width: 844, height: 390 }, mobile: true },
  ], async screen => {
    await run(browser, screen);
    console.log("ok " + screen.tag);
  });
} finally {
  await browser.close();
}
