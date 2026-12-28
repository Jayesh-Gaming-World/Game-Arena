// Developer > Reload AC in the exported app, with a deterministic mocked API.
// Checks the whitelist gating, search, granting and layout on desktop 1280x800, phone 390x844 and landscape.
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
// Set RELOAD_SHOTS to a folder to keep a picture of each screen.
const shots = process.env.RELOAD_SHOTS;
if (shots) mkdirSync(shots, { recursive: true });
const types = { ".js": "text/javascript", ".css": "text/css", ".html": "text/html", ".json": "application/json", ".png": "image/png", ".jpg": "image/jpeg", ".webp": "image/webp", ".svg": "image/svg+xml", ".ttf": "font/ttf", ".mp3": "audio/mpeg", ".glb": "model/gltf-binary" };

async function run(browser, { tag, viewport, mobile, whitelisted }) {
  const context = await browser.newContext({
    viewport, isMobile: mobile, hasTouch: mobile, serviceWorkers: "block", reducedMotion: "reduce",
  });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", error => errors.push(String(error)));
  const requests = [];
  const grants = [];
  const history = [];
  let refuse = false;
  const users = [
    { user_id: 7, display_name: "jayeshVenkat", email: "dev@example.com", providers: ["google"], balance: 120, is_self: true },
    { user_id: 12, display_name: "Rim Rattler With A Long Name", email: "a.very.long.player.address.for.layout@example-domain.com", providers: ["facebook", "google"], balance: 0, is_self: false },
  ];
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
    if (path.startsWith("/api/")) {
      if (path === "/api/version") return route.fulfill({ json: build });
      if (path === "/api/games/status") return route.fulfill({ json: gameCatalog() });
      if (path === "/api/me") return route.fulfill({ json: { display_name: "jayeshVenkat", provider: "google", games_played: 0, best_score: 0, average_score: 0, progress_scope: "x", is_dev: true, can_reload_ac: whitelisted } });
      if (path.startsWith("/api/dev/ac-reload")) {
        requests.push(path);
        if (!whitelisted || refuse) return route.fulfill({ status: 403, json: { detail: "AC reload access required." } });
        if (path.endsWith("/users")) {
          const q = (url.searchParams.get("q") ?? "").toLowerCase();
          return route.fulfill({ json: { users: users.filter(u => !q || String(u.user_id) === q || (u.display_name + " " + u.email).toLowerCase().includes(q)) } });
        }
        if (path.endsWith("/history")) return route.fulfill({ json: { reloads: history } });
        const grant = request.postDataJSON();
        grants.push(grant);
        const user = users.find(u => u.user_id === grant.target_user_id);
        user.balance += grant.amount_ac;
        const reload = { id: grants.length, admin_email: "dev@example.com", target_user_id: user.user_id, target_name: user.display_name, target_email: user.email, amount_ac: grant.amount_ac, balance_after: user.balance, note: grant.note ?? null, created_at: "2026-12-27T07:00:00Z" };
        history.unshift(reload);
        return route.fulfill({ json: { target_user_id: user.user_id, wallet_id: 1, balance: user.balance, amount_ac: grant.amount_ac, is_self: user.is_self, reload } });
      }
      if (path === "/api/dev/presence") return route.fulfill({ json: { summary: { total_online: 0 }, players: [] } });
      if (path.endsWith("/leaderboard")) return route.fulfill({ json: [] });
      if (path.startsWith("/api/wallet")) return route.fulfill({ json: { balance: users[0].balance, badges: [], newly_earned: [], newly_completed: [], challenges: [] } });
      return route.fulfill({ json: {} });
    }
    const file = resolve(web, "." + (path === "/" ? "/index.html" : decodeURIComponent(path)));
    if (!file.startsWith(web + sep)) return route.abort();
    try {
      return route.fulfill({ body: readFileSync(file), contentType: types[file.slice(file.lastIndexOf("."))] ?? "application/octet-stream" });
    } catch {
      return route.fulfill({ status: 404, body: "" });
    }
  });
  const shot = async name => { if (shots) await page.screenshot({ path: shots + "/" + tag + "-" + name + ".png" }); };

  // No horizontal overflow, clipped text or overlapping controls; every target is at least 44px.
  const layout = () => page.evaluate(() => {
    const root = document.getElementById("dev-reload-ac");
    const problems = [];
    for (const box of [root, ...root.querySelectorAll(".devac-columns, .devac-panel")]) {
      if (box.scrollWidth > box.clientWidth) problems.push("horizontal overflow in " + box.className);
    }
    for (const node of root.querySelectorAll("button, input")) {
      const r = node.getBoundingClientRect();
      if (r.width < 44 || r.height < 44) problems.push("small target " + (node.getAttribute("aria-label") || node.textContent) + " " + r.width + "x" + r.height);
      if (r.left < 0 || r.right > innerWidth) problems.push("off screen " + node.textContent);
    }
    for (const row of root.querySelectorAll(".devac-row, .devac-grant, .devac-presets, .devac-search")) {
      const parts = [...row.children].map(node => node.getBoundingClientRect());
      parts.forEach((a, i) => parts.slice(i + 1).forEach(b => {
        if (a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1) problems.push("overlap in " + row.className);
      }));
      for (const node of row.querySelectorAll("*")) {
        if (node.clientWidth && node.scrollWidth > node.clientWidth + 1 && node.tagName !== "INPUT") problems.push("clipped " + node.textContent);
      }
    }
    return problems;
  });

  try {
    await page.goto(site + "/", { waitUntil: "networkidle" });
    await page.locator("#arena-developer").click();
    const tool = page.locator("#developer-tool-reload");
    await tool.waitFor();
    await tool.scrollIntoViewIfNeeded();
    await page.waitForTimeout(500);
    await shot("developer-menu");

    if (!whitelisted) {
      assert(await tool.isDisabled(), tag + ": Reload AC must be disabled");
      assert((await tool.innerText()).includes("Whitelisted email only"));
      // Even a forced click opens nothing and asks the server for nothing.
      await tool.click({ force: true });
      await page.waitForTimeout(700);
      assert.equal(await page.locator("#dev-reload-ac").count(), 0);
      assert.deepEqual(requests, []);
      assert.deepEqual(errors, []);
      console.log("ok", tag, "non-whitelisted developer cannot open Reload AC");
      return;
    }

    assert(await tool.isEnabled());
    await tool.click();
    const root = page.locator("#dev-reload-ac");
    await root.locator(".devac-user").nth(1).waitFor();
    assert.deepEqual(await layout(), [], tag + " list");
    await shot("reload-list");

    const search = root.getByRole("searchbox");
    await search.fill("rattler");
    await page.waitForFunction(() => document.querySelectorAll(".devac-user").length === 1);
    await search.fill("nobody-here");
    await root.getByText("No signed-in player matches that search.").waitFor();
    await root.getByRole("button", { name: "Clear" }).click();
    await page.waitForFunction(() => document.querySelectorAll(".devac-user").length === 2);
    await search.fill("12");
    await page.waitForFunction(() => document.querySelectorAll(".devac-user").length === 1);

    const player = root.locator('.devac-user[data-user="12"]');
    await player.getByRole("button", { name: /^Add AC to/ }).click();
    const submit = player.locator('button[type="submit"]');
    const amount = player.getByPlaceholder("Custom amount");
    assert(await submit.isDisabled(), "no amount yet");
    for (const bad of ["0", "-10", "10001"]) {
      await amount.fill(bad);
      assert(await submit.isDisabled(), bad);
    }
    await player.getByRole("button", { name: "+500 AC" }).click();
    await submit.scrollIntoViewIfNeeded();
    assert.deepEqual(await layout(), [], tag + " grant panel");
    await shot("reload-grant");
    await submit.click();
    await root.getByRole("status").filter({ hasText: "Added +500 AC" }).waitFor();
    assert.equal(await player.locator(".devac-balance").innerText(), "500 AC");

    await amount.fill("275");
    await player.getByPlaceholder("Why, e.g. boost testing").fill("Boost testing");
    await submit.click();
    await root.getByRole("status").filter({ hasText: "New balance 775 AC" }).waitFor();
    assert.equal(await player.locator(".devac-balance").innerText(), "775 AC");
    assert.deepEqual(grants, [{ target_user_id: 12, amount_ac: 500 }, { target_user_id: 12, amount_ac: 275, note: "Boost testing" }]);
    const recent = root.locator("[data-reload]");
    assert.equal(await recent.count(), 2);
    assert((await recent.first().innerText()).includes("+275 AC"));
    assert((await recent.first().innerText()).includes("Boost testing"));
    await recent.first().scrollIntoViewIfNeeded();
    assert.deepEqual(await layout(), [], tag + " history");
    await shot("reload-history");

    // Adding to your own account refreshes the header wallet.
    await root.getByRole("button", { name: "Clear" }).click();
    const own = root.locator('.devac-user[data-user="7"]');
    await own.getByRole("button", { name: /^Add AC to/ }).click();
    await own.getByRole("button", { name: "+100 AC" }).click();
    const refreshed = page.waitForResponse(response => new URL(response.url()).pathname === "/api/wallet");
    await own.locator('button[type="submit"]').click();
    await refreshed;

    // If the server withdraws access, every grant control turns off.
    refuse = true;
    await own.getByRole("button", { name: "+100 AC" }).click();
    await own.locator('button[type="submit"]').click();
    await root.getByRole("alert").filter({ hasText: "whitelisted developer email" }).first().waitFor();
    for (const button of await root.locator(".devac-add, .devac-grant button").all()) assert(await button.isDisabled());
    assert.deepEqual(errors, []);
    console.log("ok", tag, "whitelisted developer searched and added AC");
  } catch (error) {
    await page.screenshot({ path: "failure-reload-ac-" + tag + ".png" }).catch(() => {});
    throw error;
  } finally {
    await context.close();
  }
}

const browser = await chromium.launch();
try {
  const scenarios = [
    { tag: "desktop", viewport: { width: 1280, height: 800 }, mobile: false },
    { tag: "phone", viewport: { width: 390, height: 844 }, mobile: true },
    { tag: "landscape", viewport: { width: 844, height: 390 }, mobile: true },
  ].flatMap(view => [false, true].map(whitelisted => ({ ...view, tag: view.tag + (whitelisted ? "" : "-locked"), whitelisted })));
  await runScenarios(scenarios, scenario => run(browser, scenario));
} finally {
  await browser.close();
}
