// Two-window check for Club score duels (Arrow Legends, Mini Golf Paradise).
// Run against a disposable local preview: node tools/club-duel-final.browser.mjs http://127.0.0.1:8122
// Verifies the live HUD counts down, and that once the duel ends the HUD reads
// "Rival N · Final" instead of the stale remaining countdown, on desktop and phones.
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const site = new URL(process.argv[2] ?? "http://127.0.0.1:8122");
assert.ok(["127.0.0.1", "localhost", "[::1]"].includes(site.hostname) && site.protocol === "http:");
assert.ok(site.port && site.port !== "8000", "Use a separate test server and database.");
const { chromium } = createRequire(import.meta.url)("playwright");
const browser = await chromium.launch({
  args: ["--enable-unsafe-swiftshader", "--use-angle=swiftshader", "--ignore-gpu-blocklist"],
});
const button = (page, name) => page.getByRole("button", { name, exact: true }).first();
const text = (page) => page.evaluate(() => document.body.innerText.replace(/\n+/g, " / "));
const sizes = {
  desktop: { width: 1280, height: 800 },
  mobile: { width: 390, height: 844 },
};

async function player(who, size) {
  const mobile = size === "mobile";
  const context = await browser.newContext({ viewport: sizes[size], hasTouch: mobile, isMobile: mobile });
  const page = await context.newPage();
  page.setDefaultTimeout(30000);
  page.state = null;
  page.on("response", async (r) => {
    if (/\/queue$/.test(r.url()) && r.ok()) {
      try { page.state = await r.json(); } catch {}
    }
  });
  await page.addInitScript((name) => {
    localStorage.setItem("mini-basketball-cookie-choice", "declined");
    localStorage.setItem("arena_graphics_quality", "low");
    localStorage.setItem("mini-basketball-name", name);
  }, who);
  await page.goto(site.href, { waitUntil: "domcontentloaded" });
  return page;
}

async function openGame(page, slug) {
  await page.locator("#arena-tile-" + slug).click();
  await page.waitForTimeout(800);
  await page.locator("#game-loading").waitFor({ state: "hidden", timeout: 90000 }).catch(() => {});
}

async function findOpponent(page) {
  const find = button(page, "Find opponent");
  if (!(await find.isVisible().catch(() => false))) {
    const menu = page.getByRole("button", { name: /menu/i }).first();
    if (await menu.isVisible().catch(() => false)) await menu.click();
  }
  await button(page, "Find opponent").click();
}

async function pair(a, b) {
  await findOpponent(a);
  await a.waitForTimeout(400);
  await findOpponent(b);
  for (const p of [a, b]) {
    const join = p.getByRole("button", { name: /^Join / }).first();
    await join.waitFor({ timeout: 20000 });
    await join.click();
  }
  for (let i = 0; i < 120; i++) {
    if (a.state?.phase === "live" && b.state?.phase === "live") return;
    await a.waitForTimeout(500);
  }
  throw new Error("players did not pair");
}

const hudClock = /Rival \d+\s+·\s+(\d+s|Final)/;

async function duel(slug, size, action) {
  const a = await player("AliceFinal", size);
  const b = await player("BobFinal", size);
  try {
    await openGame(a, slug);
    await openGame(b, slug);
    await pair(a, b);
    await a.waitForTimeout(2000);
    for (const p of [a, b]) {
      const live = (await text(p)).match(hudClock);
      assert.ok(live && /\d+s/.test(live[1]), slug + " " + size + ": live HUD should count down, got " + live?.[0]);
    }
    const deadline = Date.now() + 240000;
    while (Date.now() < deadline) {
      for (const p of [a, b]) {
        const btn = button(p, action);
        if ((await btn.isVisible().catch(() => false)) && (await btn.isEnabled().catch(() => false)))
          await btn.click({ timeout: 1500 }).catch(() => {});
      }
      if (a.state?.phase === "end" && b.state?.phase === "end") break;
      await a.waitForTimeout(600);
    }
    assert.equal(a.state?.phase, "end", slug + " " + size + ": duel A did not end");
    assert.equal(b.state?.phase, "end", slug + " " + size + ": duel B did not end");
    await a.waitForTimeout(1500);
    for (const [who, p] of [["A", a], ["B", b]]) {
      const body = await text(p);
      const hud = body.match(hudClock);
      assert.ok(hud, slug + " " + size + " " + who + ": rival HUD missing on end screen: " + body.slice(0, 300));
      assert.equal(hud[1], "Final", slug + " " + size + " " + who + ": end screen still shows " + hud[0]);
      assert.doesNotMatch(body, /Rival \d+\s+·\s+\d+s/, slug + " " + size + " " + who + ": stale countdown on end screen");
      if (process.env.SHOTS) await p.screenshot({ path: process.env.SHOTS + "/" + slug + "-" + size + "-" + who + "-end.png" });
    }
    console.log("ok", slug, size, (await text(a)).match(hudClock)?.[0], "|", (await text(b)).match(hudClock)?.[0]);
  } finally {
    await a.context().close();
    await b.context().close();
  }
}

try {
  const only = process.env.ONLY;
  for (const [slug, action] of [["mini-golf-paradise", "Putt"], ["arrow-legends", "Release"]]) {
    for (const size of ["desktop", "mobile"]) {
      if (only && !only.includes(slug + "-" + size)) continue;
      await duel(slug, size, action);
    }
  }
} finally {
  await browser.close();
}
