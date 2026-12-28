// Play the exported Arena campaigns end-to-end with a synthetic guest and intercepted APIs.
// These explicit routes exercise the real controls (not injected model state).
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { resolve, sep } from "node:path";
import { gameCatalog } from "./game-catalog-fixture.mjs";

const { chromium } = createRequire(import.meta.url)("playwright");
const web = resolve(import.meta.dirname, "../web");
const build = JSON.parse(readFileSync(resolve(web, "build-info.json"), "utf8"));
const site = "https://arena.test";

const games = [
  {
    slug: "sunken-signal", stage: "#sunken-signal-stage",
    paths: [
      "rrrrrddddd", "ddddrrrrruuuuddddd", "dddduurrrruuddddd",
      "ddrrdd luru ru rr uu lr dd ldrd".replaceAll(" ", ""),
      "rdllddrrruuruddd",
    ].map(path => Array.from(path, move => "Move " + ({ u:"up", d:"down", l:"left", r:"right" })[move])),
  },
  {
    slug: "ember-circuit", stage: "#ember-circuit-stage",
    paths: [
      "22 23 23 23 33 33", "22 22 23 32 32 32 42 42 42 43",
      "22 22 23 23 23 32 34 43 43 44 44 44",
      "21 23 31 31 32 32 32 33 33 33 34 42 42 43 44 44 52 52 52 54 54 54",
      "21 22 22 23 23 23 24 25 25 25 32 32 34 34 34 41 42 42 42 43 43 43 44 44 44 45 45 45",
    ].map(path => path.split(" ").map(tile => "#ember-tile-" + tile[0] + "-" + tile[1])),
  },
  {
    slug: "skybound-courier", stage: "#skybound-stage",
    paths: [
      "Glide Climb Glide Dive", "Glide Glide Glide Climb Glide Dive",
      "Glide Climb Glide Boost Glide Glide Dive",
      "Glide Dive Climb Boost Glide Dive Glide Glide",
      "Glide Climb Glide Glide Glide Climb Glide Climb Glide Glide",
    ].map(path => path.split(" ")),
  },
  {
    slug: "echoes-archive", stage: "#archive-evidence",
    paths: [
      "Bell Ink Letter", "Lantern Gate Key Footprint", "Stamp Receipt Map Clock Thread",
      "Ribbon Compass Ticket Mirror Photograph Seal", "Chime Parcel Pass Ledger Cipher Beacon Journal",
    ].map(path => [...path.split(" ").map(item => "Add " + item), "Submit chronology"]),
  },
];

const statuses = Object.fromEntries(games.map(({ slug }) => [slug, "active"]));
const views = [
  { name: "desktop", viewport: { width: 1280, height: 800 }, touch: false },
  { name: "phone", viewport: { width: 390, height: 844 }, touch: true },
];
const only = process.env.STORY_VIEWS?.split(",");
const browser = await chromium.launch();
async function routeRequest(route, catalog) {
  const request = route.request(), url = new URL(request.url());
  if (url.origin !== site) return route.abort();
  const path = url.pathname;
  if (path === "/health") return route.fulfill({ json: { status: "ok" } });
  if (path === "/api/version") return route.fulfill({ json: build });
  if (path === "/api/games/status") return route.fulfill({ json: gameCatalog(catalog), headers: { "Cache-Control": "no-store" } });
  if (path === "/api/me") return route.fulfill({ status: 401, json: {} });
  if (path === "/api/wallet/boosts") return route.fulfill({ json: { catalog: {} } });
  if (path.startsWith("/api/wallet")) return route.fulfill({ json: { balance: 500, badges: [], newly_earned: [], newly_completed: [], challenges: [], history: [] } });
  if (path.startsWith("/api/")) return route.fulfill({ json: {} });
  const file = resolve(web, path === "/" ? "index.html" : "." + decodeURIComponent(path));
  if (!file.startsWith(web + sep) || request.method() !== "GET") return route.abort();
  return route.fulfill({ path: file }).catch(() => route.abort().catch(() => {}));
}

const overlaps = (a,b) => a.x < b.x+b.width-1 && b.x < a.x+a.width-1
  && a.y < b.y+b.height-1 && b.y < a.y+a.height-1;

async function exercise({ name, viewport, touch }) {
  const context = await browser.newContext({
    viewport, hasTouch: touch, isMobile: touch, serviceWorkers: "block", reducedMotion: "reduce",
  });
  const page = await context.newPage();
  page.setDefaultTimeout(20000);
  const errors = [];
  let catalog = {};
  let step = "archived titles hidden";
  page.on("pageerror", error => errors.push(error.message));
  await context.routeWebSocket("**/*", ws => ws.close());
  await page.route("**/*", route => routeRequest(route, catalog));
  await page.addInitScript(() => {
    localStorage.setItem("mini-basketball-name", "StoryTester");
    localStorage.setItem("arena-continue-as-guest", "1");
    localStorage.setItem("mini-basketball-cookie-choice", "declined");
    localStorage.setItem("arena_graphics_quality", "low");
    // Fixed synthetic guest identity, not an existing account; preserves ownership across reloads.
    localStorage.setItem("arena-guest-id", "af4da7e5-db1f-4a83-9c11-23f1be829100");
  });
  const press = target => touch ? target.tap() : target.click();
  const named = label => page.getByRole("button", { name: label, exact: true });
  const text = value => page.getByText(value, { exact: true });
  const tile = slug => page.locator("#arena-tile-" + slug);
  const frame = slug => page.locator("#story-" + slug);
  const action = value => value.startsWith("#") ? page.locator(value) : named(value);

  async function openGame(game) {
    await page.goto(site, { waitUntil: "domcontentloaded" });
    await tile(game.slug).waitFor();
    await press(tile(game.slug));
    await frame(game.slug).waitFor();
    await page.locator("#game-loading").waitFor({ state: "hidden" });
  }

  // Vertical scrolling is supported and expected. Check each gameplay control has
  // a touch-sized hitbox, stays within the horizontally visible playfield, does
  // not overlap another control, and is reachable after legitimate scrolling.
  async function checkStage(game) {
    const stage = page.locator(game.stage);
    await stage.waitFor();
    const stageBox = await stage.boundingBox();
    assert(stageBox && stageBox.width > 100 && stageBox.height > 100, "gameplay area collapsed");
    assert(stageBox.x >= -1 && stageBox.x + stageBox.width <= viewport.width + 1, "playfield horizontally clipped");
    const buttons = await stage.getByRole("button").all();
    assert(buttons.length >= 3, "missing gameplay controls");
    const boxes = [];
    for (const button of buttons) {
      const box = await button.boundingBox();
      assert(box && box.width >= 43 && box.height >= 43, "control is hidden or too small");
      assert(box.x >= stageBox.x - 1 && box.x + box.width <= stageBox.x + stageBox.width + 1, "control overflows the stage");
      assert(boxes.every(previous => !overlaps(box, previous)), "game controls overlap");
      boxes.push(box);
    }
    // The complete path ahead exercises targeting for every required input.
    // Also verify that one currently enabled control really receives pointer input at its center.
    for (const button of buttons) {
      if (!await button.isEnabled()) continue;
      await button.scrollIntoViewIfNeeded();
      assert(await button.evaluate(node => {
        const r = node.getBoundingClientRect();
        return node.contains(document.elementFromPoint(r.x+r.width/2, r.y+r.height/2));
      }), "game control covered");
      break;
    }
  }

  try {
    await page.goto(site, { waitUntil: "domcontentloaded" });
    await tile("basketball").waitFor();
    for (const game of games) assert.equal(await tile(game.slug).count(), 0, "archived campaign leaked into lobby");
    catalog = statuses;
    for (const game of games) {
      step = game.slug + " opens from the active lobby";
      await openGame(game);
      await named("Start story").waitFor();
      const second = frame(game.slug).getByRole("button", { name: /^Chapter 2:.*\(locked\)$/ });
      assert(await second.isDisabled(), "future chapter must be locked");
      await press(named("Start story"));
      await text("CHAPTER 1 / 5").waitFor();
      await checkStage(game);
      await page.screenshot({ path: `story-${name}-${game.slug}-first.png`, animations: "disabled" });

      if (game.slug === "skybound-courier") {
        step = game.slug + " invalid flight crashes then retry starts clean";
        await press(named("Boost"));
        await text("Try again").waitFor();
        assert.equal(await page.getByText(/Too high at Harbor mouth/).count(), 1);
        await press(named("Retry chapter"));
        await text("CHAPTER 1 / 5").waitFor();
        await checkStage(game);
      }
      if (game.slug === "sunken-signal") {
        assert(await named("Move up").isDisabled(), "boundary movement should be disabled");
      }
      if (game.slug === "echoes-archive") {
        assert(await named("Submit chronology").isDisabled(), "incomplete chronology should be disabled");
        await press(named("Add Bell"));
        await press(named("Undo evidence"));
        assert(await named("Submit chronology").isDisabled());
      }

      const limit = touch ? 1 : game.paths.length;
      for (let chapter = 0; chapter < limit; chapter++) {
        step = game.slug + " plays chapter " + (chapter + 1);
        await text(`CHAPTER ${chapter + 1} / 5`).waitFor();
        for (const [index, move] of game.paths[chapter].entries()) {
          const target = action(move);
          // Real keyboard activation of the first enabled control in every desktop campaign.
          // Native focus semantics, not a window shortcut or injected state.
          if (!touch && chapter === 0 && index === 0) await target.press("Enter");
          else await press(target);
        }
        const last = chapter === game.paths.length - 1;
        await text(last ? "Story complete" : "Chapter complete").waitFor();
        await text(`${chapter + 1} of 5 chapters completed`).waitFor();
        if (chapter + 1 < limit) {
          await press(named("Next chapter"));
          await page.locator(game.stage).waitFor();
          await checkStage(game);
        }
      }

      step = game.slug + " checkpoint survives fresh navigation";
      // Current account stays fixed; no storage injection of progress. Return to
      // the lobby through a fresh document to ensure the save actually reloads.
      await openGame(game);
      await text(`${limit} of 5 chapters completed`).waitFor();
      if (touch) {
        await named("Continue story").waitFor();
        await press(named("Continue story"));
        await text("CHAPTER 2 / 5").waitFor();
        await checkStage(game);
        await press(named("Chapter map"));
        await named("Continue story").waitFor();
        await text("1 of 5 chapters completed").waitFor();
      } else {
        await named("Replay story").waitFor();
        await press(named("Replay story"));
        await text("CHAPTER 1 / 5").waitFor();
        await press(named("Chapter map"));
        await named("Replay story").waitFor();
        await text("5 of 5 chapters completed").waitFor();
      }
      assert.deepEqual(errors, [], "uncaught browser error");
      console.log(`${name}: ${game.slug} — ${limit} chapters, checkpoint, layout and controls passed`);
    }
    assert.deepEqual(errors, []);
  } catch (error) {
    console.error(name + " / " + step + ": " + error.message, errors);
    await page.screenshot({ path: `failure-story-${name}.png`, timeout: 30000 }).catch(() => {});
    process.exitCode = 1;
  } finally {
    await context.close();
  }
}
try {
  for (const view of views.filter(view => !only || only.includes(view.name))) await exercise(view);
} finally {
  await browser.close();
}
