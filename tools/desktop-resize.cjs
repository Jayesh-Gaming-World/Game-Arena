// Run with Playwright and Chrome against an isolated local Docker preview.
const { chromium } = require("playwright");
const assert = require("node:assert/strict");
const site = new URL(process.argv[2]);
assert(site.protocol === "http:" && ["localhost", "127.0.0.1"].includes(site.hostname));
const games = {
  basketball: ["basketball", "#game-body > :first-child"],
  turbo: ["turbo-rush", "#turbo-stage"],
  galaxy: ["galaxy-blitz", "#galaxy-stage"],
  penalty: ["penalty-kings", "#penalty-stage"],
  hyperpuck: ["hyper-puck", "#hyperpuck-stage"],
  bullseye: ["bullseye", "#bullseye-stage"],
  bowling: ["strike-zone", "#bowling-stage"],
  cricket: ["cricket-smash", "#cricket-ground"],
};

async function check(browser, game, slug, selector) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  try {
    await page.addInitScript(() => {
      localStorage.setItem("mini-basketball-name", "ArenaTester");
      localStorage.setItem("arena-continue-as-guest", "1");
    });
    await page.goto(site.origin, { waitUntil: "domcontentloaded" });
    await page.locator("#arena-signin").waitFor();
    await page.locator("#arena-tile-" + slug).click();
    if (game === "cricket") await page.getByText(/^start match$/i).click();
    const stage = page.locator("#game-frame-" + game).locator(selector);
    await stage.waitFor({ timeout: 90000 });
    await page.locator("#game-loading").waitFor({ state: "hidden", timeout: 90000 });
    if (game === "basketball") await page.getByRole("button", { name: "Start game", exact: true }).click();
    const widths = [];
    for (const [width, height] of [[1280, 800], [1440, 900], [1920, 1080], [1280, 800]]) {
      await page.setViewportSize({ width, height });
      await page.waitForFunction(w => innerWidth === w, width);
      await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done(true)))));
      const box = await stage.boundingBox();
      assert(box && box.width > 0 && box.height > 0, game + " missing stage");
      widths.push(Math.round(box.width));
      console.log(game, width, height, Math.round(box.width), Math.round(box.height));
      assert(box.x >= -1 && box.x + box.width <= width + 1, game + " horizontal overflow");
      assert(box.y >= 0 && box.y + box.height <= height + 1, game + " stage clipped");
      if (game === "basketball") {
        const controls = await page.locator("#hoops-controls").boundingBox();
        assert(controls.y + controls.height <= height, "Shot controls clipped");
        assert(Math.abs(box.width / box.height - 16 / 9) < 0.01);
      }
    }
    assert(widths[2] > 940 && widths[2] > widths[1] && widths[1] > widths[0], game + " failed to expand");
    assert(Math.abs(widths[3] - widths[0]) <= 1, game + " failed to shrink");
  } finally {
    await page.close();
  }
}

async function main() {
  const browser = await chromium.launch({ channel: process.env.ARENA_BROWSER_CHANNEL || "chrome", headless: true, args: ["--enable-unsafe-swiftshader"] });
  try {
    for (const [game, [slug, selector]] of Object.entries(games)) {
      try { await check(browser, game, slug, selector); }
      catch (error) { console.error(game, error.message); process.exitCode = 1; }
    }
  } finally {
    await browser.close();
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
