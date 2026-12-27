// Feedback #134: Solo Hardcore Mode in the exported app. Arms the switch, plays real one-life runs
// with keyboard or touch, parks and resumes them, and checks the layout on desktop and phones.
// Every check reads the page's own DOM and boxes, so it does not depend on a runner's pixels.
//
//   node tools/hardcore.browser.mjs [screenshot directory]
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve, sep } from "node:path";
import { gameCatalog } from "./game-catalog-fixture.mjs";

const { chromium } = createRequire(import.meta.url)("playwright");
const web = resolve(import.meta.dirname, "../web");
const build = JSON.parse(readFileSync(resolve(web, "build-info.json"), "utf8"));
const shots = process.argv[2] ? resolve(process.argv[2]) : null;
if (shots) mkdirSync(shots, { recursive: true });
const site = "https://arena.test";
const LABEL = "Hardcore (1 Life · 2×)";
const views = [
  { name: "desktop", viewport: { width: 1280, height: 800 }, touch: false },
  { name: "phone", viewport: { width: 390, height: 844 }, touch: true },
  { name: "landscape", viewport: { width: 844, height: 390 }, touch: true },
];

async function serve(route, saved) {
  const request = route.request();
  const url = new URL(request.url());
  if (url.origin !== site) return route.abort();
  const path = url.pathname;
  if (request.method() === "POST" && path.endsWith("scores")) saved.push(request.postDataJSON());
  if (path === "/api/version") return route.fulfill({ json: build });
  if (path === "/api/games/status") return route.fulfill({ json: gameCatalog() });
  if (path === "/api/me") return route.fulfill({ status: 401, json: {} });
  if (path.endsWith("/leaderboard")) return route.fulfill({ json: [] });
  if (path.startsWith("/api/wallet")) return route.fulfill({
    json: { balance: 500, badges: [], newly_earned: [], newly_completed: [], challenges: [] },
  });
  if (path.startsWith("/api/")) return route.fulfill({ json: {} });
  const file = resolve(web, path === "/" ? "index.html" : "." + decodeURIComponent(path));
  if (!file.startsWith(web + sep)) return route.abort();
  return route.fulfill({ path: file }).catch(() => route.abort().catch(() => {}));
}

// The element is wholly on screen across, inside its frame, and nothing is painted over it.
async function unclipped(page, selector, frame) {
  const target = page.locator(selector);
  await target.waitFor();
  await target.scrollIntoViewIfNeeded();
  const problem = await target.evaluate((node, frameSelector) => {
    const box = node.getBoundingClientRect();
    const inside = outer => box.left >= outer.left - 1 && box.right <= outer.right + 1
      && box.top >= outer.top - 1 && box.bottom <= outer.bottom + 1;
    if (box.width < 1 || box.height < 1) return "has no size";
    if (!inside({ left: 0, top: 0, right: innerWidth, bottom: innerHeight })) return "leaves the window " + JSON.stringify(box);
    const holder = frameSelector && document.querySelector(frameSelector);
    if (frameSelector && !holder) return "has no frame " + frameSelector;
    if (holder && !inside(holder.getBoundingClientRect())) {
      return "leaves " + frameSelector + " " + JSON.stringify([box, holder.getBoundingClientRect()]);
    }
    // Badges ignore the pointer, so turn that back on just for the hit test.
    const events = [node, ...node.querySelectorAll("*")].map(item => [item, item.style.pointerEvents]);
    events.forEach(([item]) => { item.style.pointerEvents = "auto"; });
    const hits = [[0.5, 0.5], [0.12, 0.5], [0.88, 0.5]].map(([x, y]) =>
      document.elementFromPoint(box.left + box.width * x, box.top + box.height * y));
    events.forEach(([item, value]) => { item.style.pointerEvents = value; });
    const covered = hits.find(hit => !node.contains(hit));
    return covered === undefined ? "" : "is covered by " + (covered?.outerHTML.slice(0, 120) ?? "nothing");
  }, frame);
  assert.equal(problem, "", selector + " " + problem);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "Page scrolls sideways");
}

const overlaps = (a, b) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

// The lever sits directly under its button and is tall enough to tap.
async function leverUnder(page, button) {
  const [above, lever] = await Promise.all([button.boundingBox(), page.locator("#hardcore-toggle").boundingBox()]);
  assert.ok(above && lever, "Missing the button or the lever");
  assert.ok(lever.y >= above.y + above.height - 1, "The lever must sit under the button");
  assert.ok(lever.y - (above.y + above.height) <= 24, "The lever is not directly under the button");
  assert.ok(lever.height >= 44, "The lever is too small to tap: " + lever.height);
  const text = await page.locator("#hardcore-toggle").innerText();
  for (const word of ["CLASSIC", "HARDCORE", "1 Life · 2× Score"]) assert.ok(text.includes(word), "Lever is missing " + word);
}

async function apart(page, one, other) {
  const [a, b] = await Promise.all([page.locator(one).boundingBox(), page.locator(other).boundingBox()]);
  assert.ok(a && b, "Missing " + one + " or " + other);
  assert.ok(!overlaps(a, b), one + " overlaps " + other);
}

async function open(browser, { viewport, touch }, saved, errors) {
  const page = await browser.newPage({ viewport, isMobile: touch, hasTouch: touch, serviceWorkers: "block" });
  page.setDefaultTimeout(30000);
  page.on("pageerror", error => errors.push(error.message));
  await page.addInitScript(() => {
    localStorage.setItem("mini-basketball-name", "ArenaTester");
    localStorage.setItem("arena-continue-as-guest", "1");
    localStorage.setItem("mini-basketball-cookie-choice", "declined");
    localStorage.setItem("arena_graphics_quality", "low");
  });
  await page.route("**/*", route => serve(route, saved));
  await page.goto(site);
  return page;
}

function controls(page, touch) {
  const button = label => page.getByRole("button", { name: label, exact: true });
  const press = target => touch ? target.tap() : target.click();
  const toggle = page.getByRole("switch", { name: LABEL, exact: true });
  const checked = () => toggle.getAttribute("aria-checked");
  return { button, press, toggle, checked };
}

// Extra Life shows as switched off, with the whole reason readable; the speed or weapon boost stays on sale.
async function livesLocked(page) {
  const life = page.locator('#arena-boosts [data-boost="extra_life"]');
  await life.waitFor();
  await life.scrollIntoViewIfNeeded();
  assert.equal(await life.getAttribute("aria-disabled"), "true", "Extra Life can be bought in Hardcore");
  assert.match(await life.getAttribute("aria-label"), /Off in Hardcore/);
  const note = life.getByText("Off in Hardcore", { exact: true });
  assert.ok(await note.evaluate(node => node.scrollWidth <= node.clientWidth + 1), "The Hardcore note is cut off");
  const other = page.locator('#arena-boosts [data-boost="power_boost"]');
  assert.notEqual(await other.getAttribute("aria-disabled"), "true", "Other boosts must stay on sale");
}

// Leave through the Game Arena button, keep the run paused, then come back to it.
async function parkAndResume(page, touch, title, badge, shot) {
  const { button, press } = controls(page, touch);
  await press(button("Game Arena"));
  await press(button("Pause game"));
  const resume = button("Resume " + title);
  await resume.waitFor();
  assert.match(await resume.innerText(), /HARDCORE 2×/, "The paused run lost its Hardcore label");
  await page.locator(badge).waitFor({ state: "hidden" });
  if (shot) await shot("paused");
  await press(resume);
  await page.locator(badge).waitFor();
}

const arcade = [
  {
    slug: "galaxy-blitz", title: "Galaxy Blitz", id: "galaxy", start: "LAUNCH", over: "GAME OVER",
    board: "galaxy_blitz",
  },
  {
    slug: "turbo-rush", title: "Turbo Rush", id: "turbo", start: "START RACE", over: "WRECKED",
    board: "turbo_rush",
    // With a constant random the first car sits in the player's lane, so a slow runner
    // reaches its crash in a bounded number of frames.
    rig: () => { Math.random = () => 0; },
  },
];

async function playArcade(browser, view, game) {
  const saved = [];
  const errors = [];
  const page = await open(browser, view, saved, errors);
  const { button, press, toggle, checked } = controls(page, view.touch);
  const stage = "#" + game.id + "-stage";
  const badge = "#" + game.id + "-hardcore-badge";
  const shot = shots && (step => page.screenshot({ path: resolve(shots, `${game.id}-${view.name}-${step}.png`) }));
  try {
    await press(page.locator("#arena-tile-" + game.slug));
    await page.locator("#game-loading").waitFor({ state: "hidden" });
    await button(game.start).waitFor();
    assert.equal(await checked(), "false", "Hardcore must start off");
    // The keyboard flips the lever without starting the run.
    if (!view.touch) {
      await toggle.focus();
      await page.keyboard.press("Space");
      assert.equal(await checked(), "true", "Space must flip a focused lever");
      await page.keyboard.press("Enter");
      assert.equal(await checked(), "false", "Enter must flip a focused lever");
      assert.equal(await page.locator(badge).count(), 0, "The lever key started the run");
    }
    await press(toggle);
    assert.equal(await checked(), "true");
    await unclipped(page, "#hardcore-toggle", stage);
    await unclipped(page, stage + " [role=button]:has-text('" + game.start + "')", stage);
    await leverUnder(page, button(game.start));
    if (shot) await shot("ready");

    if (game.rig) await page.evaluate(game.rig);
    if (view.touch) await press(button(game.start));
    else {
      // With no focused control, Space is still the game-wide Start shortcut.
      await page.evaluate(() => document.activeElement?.blur());
      await page.keyboard.press("Space");
    }
    await unclipped(page, badge, stage);
    assert.equal(await page.locator("#" + game.id + "-hull > *").count(), 1, "Hardcore shows one life");
    for (const other of ["#maximize-button", "#" + game.id + "-hull"]) await apart(page, badge, stage.replace("stage", "stage-wrap") + " " + other);
    await livesLocked(page);
    if (shot) await shot("playing");
    await parkAndResume(page, view.touch, game.title, badge, shot);
    assert.equal(await page.locator("#" + game.id + "-hull > *").count(), 1, "Resume gave a life back");

    // Never steer: the first hit must end the run.
    const over = page.locator("#" + game.id + "-gameover");
    await over.waitFor({ timeout: 300000 });
    assert.match(await over.innerText(), new RegExp(game.over));
    await unclipped(page, "#" + game.id + "-result-badge", stage);
    await unclipped(page, "#hardcore-toggle", stage);
    await unclipped(page, "#" + game.id + "-gameover [role=button]:has-text('PLAY AGAIN')", stage);
    await leverUnder(page, button("PLAY AGAIN"));
    if (shot) await shot("over");
    const score = saved.find(entry => entry.game === game.board)?.score;
    if (score !== undefined) assert.match(await over.innerText(), new RegExp("\\b" + score + "\\b"), "Saved score differs from the card");

    // The switch arms the next run only: turning it off restores three lives.
    await press(toggle);
    assert.equal(await checked(), "false");
    assert.equal(await page.locator("#" + game.id + "-result-badge").count(), 1, "The finished run stays marked");
    if (view.touch) await press(button("PLAY AGAIN"));
    else {
      await button("PLAY AGAIN").focus();
      await page.keyboard.down("Space");
      await page.keyboard.down("Space");
      assert.ok(await over.isVisible(), "Holding a focused Play again activated it early");
      await page.keyboard.up("Space");
    }
    await page.locator("#" + game.id + "-hull > *").nth(2).waitFor();
    assert.equal(await page.locator(badge).count(), 0);
    const life = page.locator('#arena-boosts [data-boost="extra_life"]');
    await life.waitFor();
    assert.doesNotMatch(await life.getAttribute("aria-label"), /Hardcore/, "Classic lost Extra Life");
    assert.deepEqual(errors, []);
    console.log(`${view.name} ${game.title}: passed (score ${score ?? 0})`);
  } catch (error) {
    writeFileSync(`failure-hardcore-${game.id}-${view.name}.png`, await page.screenshot());
    throw new Error(`${view.name} ${game.title}: ${error.message}`, { cause: error });
  } finally {
    await page.close();
  }
}

// Cricket: your side has one wicket. The match is finished once, on desktop.
async function playCricket(browser, view) {
  const saved = [];
  const errors = [];
  const page = await open(browser, view, saved, errors);
  const { button, press, toggle, checked } = controls(page, view.touch);
  const badge = "#cricket-hardcore-badge";
  const shot = shots && (step => page.screenshot({ path: resolve(shots, `cricket-${view.name}-${step}.png`) }));
  const panel = page.locator("#cricket-panel");
  const nextBall = page.getByRole("button", { name: /^(Face first ball|Next ball|Start over \d+|Start run-up)$/ });
  try {
    await press(page.locator("#arena-tile-cricket-smash"));
    await page.locator("#game-loading").waitFor({ state: "hidden" });
    await button("Start match").waitFor();
    assert.equal(await checked(), "false", "Hardcore must start off");
    await press(toggle);
    assert.equal(await checked(), "true");
    await unclipped(page, "#hardcore-toggle", "#cricket-panel");
    await leverUnder(page, button("Start match"));
    if (shot) await shot("ready");
    await press(button("Start match"));
    await unclipped(page, badge, "#cricket-ground");
    await apart(page, badge, "#cricket-ground #maximize-button");
    if (shot) await shot("playing");
    await parkAndResume(page, view.touch, "Cricket Smash", badge, shot);

    // Never swing, until a ball hits the stumps and takes the only wicket.
    let fell = false;
    for (let ball = 0; ball < 12 && !fell; ball += 1) {
      await press(nextBall);
      await page.waitForFunction(() => {
        const text = document.querySelector("#cricket-panel")?.textContent ?? "";
        return text.includes("2nd innings") || [...document.querySelectorAll('[role="button"]')]
          .some(item => /^(Next ball|Start over \d+)$/.test(item.textContent));
      }, null, { timeout: 60000 });
      fell = (await panel.innerText()).includes("2nd innings");
    }
    assert.ok(fell, "No wicket fell in twelve balls");
    assert.match(await panel.innerText(), /IND \d+\/1 /, "The innings must close at one wicket");
    await page.getByText("Your only wicket fell", { exact: false }).waitFor();
    await unclipped(page, badge, "#cricket-ground");
    if (shot) await shot("wicket");

    if (view.name === "desktop") {
      const result = page.locator("#cricket-result-badge");
      for (let ball = 0; ball < 12 && !await result.count(); ball += 1) {
        await press(nextBall);
        await page.waitForFunction(() => document.querySelector("#cricket-result-badge")
          || [...document.querySelectorAll('[role="button"]')].some(item => /^(Start run-up|Start over \d+)$/.test(item.textContent)),
        null, { timeout: 60000 });
      }
      await unclipped(page, "#cricket-result-badge");
      await page.getByText("(2× Hardcore)", { exact: false }).waitFor();
      const entry = saved.find(item => item.score !== undefined);
      // You never scored or beat a bonus off the bat, so the doubled total is runs, sixes and result.
      const bonus = { won: 10, tied: 5, lost: 0 }[entry.result];
      assert.equal(entry.score, 2 * (entry.runs + 2 * entry.sixes + bonus), "Saved score is not doubled");
      assert.match(await result.innerText(), new RegExp("· " + entry.score + " PTS"));
      await unclipped(page, "#hardcore-toggle");
      if (shot) await shot("over");
    }
    assert.deepEqual(errors, []);
    console.log(view.name + " Cricket Smash: passed");
  } catch (error) {
    writeFileSync(`failure-hardcore-cricket-${view.name}.png`, await page.screenshot());
    throw new Error(view.name + " Cricket Smash: " + error.message, { cause: error });
  } finally {
    await page.close();
  }
}

// Online 1v1 never offers the switch, and games without lives never show it.
async function soloOnly(browser, view) {
  const errors = [];
  const page = await open(browser, view, [], errors);
  const { button, press, toggle } = controls(page, view.touch);
  try {
    for (const slug of ["basketball", "bullseye", "penalty-kings"]) {
      await press(page.locator("#arena-tile-" + slug));
      await page.locator("#game-loading").waitFor({ state: "hidden" });
      await page.waitForTimeout(1000);
      assert.equal(await toggle.count(), 0, slug + " has no lives and must not offer Hardcore");
      await press(button("Game Arena").first());
      const leave = button("Pause game");
      if (await leave.count()) await press(button("Quit game"));
    }
    assert.deepEqual(errors, []);
    console.log(view.name + " games without lives: passed");
  } catch (error) {
    writeFileSync(`failure-hardcore-solo-${view.name}.png`, await page.screenshot());
    throw new Error(view.name + " games without lives: " + error.message, { cause: error });
  } finally {
    await page.close();
  }
}

const browser = await chromium.launch({
  args: ["--enable-unsafe-swiftshader", "--use-angle=swiftshader", "--ignore-gpu-blocklist"],
});
try {
  // One game at a time: software rendering of three scenes at once starves the frame clock.
  const failures = [];
  const run = async task => task.catch(error => { failures.push(error); console.error(error); });
  for (const view of views) {
    for (const game of arcade) await run(playArcade(browser, view, game));
    await run(playCricket(browser, view));
  }
  await run(soloOnly(browser, views[0]));
  process.exitCode = failures.length ? 1 : 0;
} finally {
  await browser.close();
}
