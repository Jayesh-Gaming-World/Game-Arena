// Developer workspaces: browser, viewport and visual checks with deterministic mocked data.
// Runs the exported web app in Chromium at desktop 1280x800 and phone 390x844.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve, sep } from "node:path";

const { chromium } = createRequire(import.meta.url)("playwright");
const web = resolve(import.meta.dirname, "../web");
const build = JSON.parse(readFileSync(resolve(web, "build-info.json"), "utf8"));
const site = "https://arena.test";

const player = (overrides) => ({
  session_id: overrides.session_id,
  user_id: null,
  display_name: "Guest",
  account_type: "guest",
  provider_label: null,
  activity_state: "hanging_out",
  activity_label: "Lobby",
  game_slug: null,
  game_mode: "none",
  device_type: "desktop",
  os_name: "macOS",
  browser_name: "Chrome",
  viewport_width: 1280,
  viewport_height: 800,
  screen_width: 1440,
  screen_height: 900,
  pixel_ratio: 2,
  cpu_cores: 8,
  memory_gb: 16,
  touch_points: 0,
  network_type: null,
  gpu_renderer: null,
  session_started_at: "2026-12-26T20:00:00+00:00",
  activity_started_at: "2026-12-26T20:10:00+00:00",
  last_seen_at: "2026-12-26T20:14:20+00:00",
  session_duration_seconds: 862,
  activity_duration_seconds: 250,
  last_seen_seconds_ago: 4,
  ...overrides,
});

const players = [
  player({ session_id: "p1", display_name: "Noah", activity_state: "playing", activity_label: "Fast Hoops", game_slug: "basketball", game_mode: "1v1", device_type: "mobile", os_name: "Android", viewport_width: 412, viewport_height: 915, screen_width: 412, screen_height: 915, pixel_ratio: 2.625, cpu_cores: 8, memory_gb: 8, touch_points: 5, network_type: "4g" }),
  player({ session_id: "p2", display_name: "Kai", activity_state: "playing", activity_label: "Hyper Puck", game_slug: "hyper_puck", game_mode: "1v1", gpu_renderer: "Apple M2" }),
  player({ session_id: "p3", display_name: "Aria", activity_state: "playing", activity_label: "Strike Zone", game_slug: "strike_zone", game_mode: "dual", device_type: "tablet", os_name: "iPadOS", browser_name: "Safari", viewport_width: 820, viewport_height: 1180, screen_width: 820, screen_height: 1180, cpu_cores: null, memory_gb: null, touch_points: 5 }),
  player({ session_id: "p4", display_name: "Leo", activity_state: "playing", activity_label: "Bullseye", game_slug: "bullseye", game_mode: "solo", os_name: "Windows", browser_name: "Edge", pixel_ratio: 1.25, cpu_cores: 12, memory_gb: 32 }),
  player({ session_id: "p5", user_id: 7, display_name: "jayeshVenkat", account_type: "google", provider_label: "Google", oauth_name: "Jayesh Venkatesan", email: "jayesh.player@example.com", activity_label: "Developer", session_duration_seconds: 95, activity_duration_seconds: 12, last_seen_seconds_ago: 1 }),
  // #193: signed in before oauth_name was stored, so the email stands in as the actual name.
  player({ session_id: "p7", user_id: 8, display_name: "PixelFox", account_type: "facebook", provider_label: "Facebook", oauth_name: null, email: "legacy.fox@example.org", activity_label: "Lobby" }),
  // #193: long in-game and OAuth names must wrap instead of clipping or covering the account badge.
  player({ session_id: "p8", user_id: 9, display_name: "SupercalifragilisticExpialidocious", account_type: "google", provider_label: "Google", oauth_name: "Alexandria Montgomery-Worthington", email: "alexandria.montgomery.worthington@example.com", activity_state: "playing", activity_label: "Turbo Rush", game_slug: "turbo_rush", game_mode: "solo", device_type: "mobile", os_name: "Android" }),
  player({ session_id: "p6", display_name: "Maya", activity_label: "Lobby", device_type: "mobile", os_name: "iOS", browser_name: "Safari", viewport_width: 390, viewport_height: 844, screen_width: 390, screen_height: 844, pixel_ratio: 3, cpu_cores: null, memory_gb: null, touch_points: 5, network_type: "4g", last_seen_seconds_ago: 12 }),
];

const summary = {
  total_online: 8, playing: 5, hanging_out: 3, solo: 2, dual: 1, one_v_one: 2, desktop: 4, mobile: 3, tablet: 1,
};
const gameSlugs = [
  "basketball", "bullseye", "galaxy-blitz", "turbo-rush", "penalty-kings", "strike-zone",
  "cricket-smash", "hyper-puck", "pool-masters", "spin-clash", "arrow-legends", "mini-golf-paradise",
];
const trackedSince = "2026-12-26T20:00:00Z";

// Screenshots are saved as failure-<name>.png only when an assertion fails, so CI uploads them as artifacts.
const shots = [];
async function capture(page, name) {
  shots.push([name, await page.screenshot({ caret: "hide" })]);
}

function overlaps(a, b) {
  return a.x < b.x + b.width - 1 && b.x < a.x + a.width - 1 && a.y < b.y + b.height - 1 && b.y < a.y + a.height - 1;
}

async function boxes(page, selector) {
  const all = await page.locator(selector).all();
  const result = [];
  for (const item of all) {
    if (!(await item.isVisible())) continue;
    const box = await item.boundingBox();
    if (box) result.push(box);
  }
  return result;
}

/** Every visible element of selector is inside the viewport horizontally and none overlap each other. */
async function noClipOrOverlap(page, selector, label) {
  const width = page.viewportSize().width;
  const list = await boxes(page, selector);
  assert.ok(list.length > 0, label + " " + selector + " is not visible");
  for (const box of list) {
    assert.ok(box.x >= -1 && box.x + box.width <= width + 1, label + " " + selector + " is clipped horizontally: " + JSON.stringify(box));
    assert.ok(box.width > 0 && box.height > 0, label + " " + selector + " has no size");
  }
  for (let i = 0; i < list.length; i++) {
    for (let j = i + 1; j < list.length; j++) {
      assert.ok(!overlaps(list[i], list[j]), label + " " + selector + " elements overlap");
    }
  }
  return list;
}

/** Text inside an element is not cut off (unless it deliberately ellipsizes a long name). */
async function textFits(page, selector, label) {
  const clipped = await page.locator(selector).evaluateAll((nodes) => nodes
    .filter((node) => node.clientWidth > 0 && node.scrollWidth > node.clientWidth + 1 && getComputedStyle(node).textOverflow !== "ellipsis")
    .map((node) => (node.textContent ?? "").trim()));
  assert.deepEqual(clipped, [], label + " text clipped in " + selector);
}

async function noOverflow(page, label) {
  const sizes = await page.evaluate(() => {
    const list = document.querySelector(".devap-list");
    const root = document.querySelector("#dev-active-players");
    return {
      doc: document.documentElement.scrollWidth,
      win: window.innerWidth,
      list: list ? [list.scrollWidth, list.clientWidth] : null,
      root: root ? [root.scrollWidth, root.clientWidth] : null,
    };
  });
  assert.ok(sizes.doc <= sizes.win, label + " page overflows horizontally: " + JSON.stringify(sizes));
  if (sizes.list) assert.ok(sizes.list[0] <= sizes.list[1] + 1, label + " list overflows: " + JSON.stringify(sizes));
  if (sizes.root) assert.ok(sizes.root[0] <= sizes.root[1] + 1, label + " view overflows: " + JSON.stringify(sizes));
}

async function inside(page, selector, label) {
  const box = await page.locator(selector).first().boundingBox();
  const width = page.viewportSize().width;
  assert.ok(box, label + " is not visible");
  assert.ok(box.x >= -1 && box.x + box.width <= width + 1, label + " is clipped horizontally");
}

async function run(browser, mobile) {
  const viewport = mobile ? { width: 390, height: 844 } : { width: 1280, height: 800 };
  const tag = mobile ? "phone" : "desktop";
  const context = await browser.newContext({ viewport, isMobile: mobile, hasTouch: mobile, deviceScaleFactor: 1, serviceWorkers: "block", reducedMotion: "reduce" });
  const page = await context.newPage();
  openPage = page;
  const errors = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  let mode = "ok";
  const reviewKnowledgeWrites = [];
  const gameStatuses = new Map(gameSlugs.map(slug => [slug, slug === "pool-masters" ? "suspended" : "active"]));
  const patchRequests = [];
  let rejectSave = false;
  let rejectStats = false;
  const feedbackItem = { kind: "feature", priority: "P2", message: "Add a replay option", platform: "web", reporter: "Tester",
    source: "game", status: "open", created_at: trackedSince };
  const feedbackRows = [
    { ...feedbackItem, id: 42, reported_game: "basketball", game: "pool_masters", implementation: "Added the replay button and verified it",
      scope: "single_game", tags: ["replay", "hud"] },
    { ...feedbackItem, id: 41, source: "arena", message: "Legacy lobby report" },
  ];
  const feedbackPatches = [];
  await page.addInitScript(() => {
    localStorage.setItem("mini-basketball-name", "ArenaTester");
    localStorage.setItem("arena-continue-as-guest", "1");
    localStorage.setItem("mini-basketball-cookie-choice", "declined");
  });
  await page.route("**/*", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== site) return route.abort();
    const path = url.pathname;
    if (path.startsWith("/api/")) {
      if (path === "/api/version") return route.fulfill({ json: build });
      if (path === "/api/me") return route.fulfill({ json: { display_name: "jayeshVenkat", provider: "google", games_played: 0, best_score: 0, average_score: 0, progress_scope: "x", is_dev: true } });
      if (path === "/api/dev/review-knowledge") {
        if(request.method()!=="GET")reviewKnowledgeWrites.push(request.method());
        const rules=[{id:31,rule:"Never show a zero balance for unknown wallet state.",paths:["client/src/App.tsx"],scope:"arena_shell",game:null,tags:["wallet","errors"],hit_count:9,sources:[{kind:"feedback",feedback_id:291}]},{id:32,rule:"Use exact head verification before claiming a PR.",paths:["backend/app/pr_lifecycle.py"],scope:"arena_shell",game:null,tags:["ci"],hit_count:3,sources:[{kind:"review",pr_number:244,review_id:6529305453,url:"https://github.com/Jayesh-Gaming-World/Game-Arena/pull/244#pullrequestreview-6529305453"}]}].filter(r=>(!url.searchParams.get("q")||r.rule.toLowerCase().includes(url.searchParams.get("q").toLowerCase()))&&(!url.searchParams.get("tag")||r.tags.includes(url.searchParams.get("tag"))));
        const weekly=[{week:"2026-12-21",actor:"overall",prs:4,completed_prs:3,timed_follow_ups:2,timed_first_requests:2,average_review_rounds:1.7,first_pass_approval_rate:0.5,average_follow_up_seconds:1800,average_first_requested_changes_seconds:600,repeat_rule_hits:2},{week:"2026-12-28",actor:"chatgpt",prs:1,completed_prs:0,timed_follow_ups:0,timed_first_requests:0,average_review_rounds:null,first_pass_approval_rate:null,average_follow_up_seconds:null,average_first_requested_changes_seconds:null,repeat_rule_hits:0}];
        return route.fulfill({json:{rules,weekly,total:rules.length,coverage:{recorded_reviews:5,recorded_prs:4,note:"Observed reviews only"}}});
      }
      if (path === "/api/dev/active-players") {
        if (mode === "error") return route.fulfill({ status: 500, json: { detail: "boom" } });
        if (mode === "empty") return route.fulfill({ json: { summary: { total_online: 0, playing: 0, hanging_out: 0, solo: 0, dual: 0, one_v_one: 0, desktop: 0, mobile: 0, tablet: 0 }, players: [], active_window_seconds: 90 } });
        return route.fulfill({ json: { summary, players, active_window_seconds: 90 } });
      }
      if (path === "/api/dev/feedback") {
        return route.fulfill({ json: { total: feedbackRows.length, feedback: feedbackRows } });
      }
      if (path.startsWith("/api/dev/feedback/") && request.method() === "PATCH") {
        const id = Number(path.split("/").at(-1));
        const body = request.postDataJSON();
        feedbackPatches.push({ id, body });
        const index = feedbackRows.findIndex((row) => row.id === id);
        if (index < 0) return route.fulfill({ status: 404, json: { detail: "Feedback not found" } });
        feedbackRows[index] = { ...feedbackRows[index], ...body };
        return route.fulfill({ json: { feedback: feedbackRows[index] } });
      }
      if (path === "/api/games/status") {
        return route.fulfill({ json: { games: [...gameStatuses].map(([slug, status]) => ({ slug, status })) } });
      }
      if (path === "/api/dev/games/stats") {
        if (rejectStats) return route.fulfill({ status: 503, json: { detail: "Unavailable" } });
        const period = url.searchParams.get("period");
        return route.fulfill({ json: {
          period, tracked_since: trackedSince,
          games: gameSlugs.map(slug => ({
            slug, active_players: 4, play_seconds: 3670, unique_players: period === "7d" ? 64 : 14,
            longest_session_seconds: 1200, median_session_seconds: 192, sessions: 20,
            returning_players: 9, ac_earned: 17, ac_spent: null,
          })),
        } });
      }
      if (path.startsWith("/api/dev/games/") && request.method() === "PATCH") {
        const slug = path.split("/").at(-1);
        const body = request.postDataJSON();
        patchRequests.push({ slug, body });
        if (rejectSave) return route.fulfill({ status: 503, json: { detail: "Unavailable" } });
        gameStatuses.set(slug, body.status);
        return route.fulfill({ json: { slug, status: body.status, updated_at: trackedSince } });
      }
      if (path.startsWith("/api/presence/")) return route.fulfill({ json: { ok: true } });
      if (path.endsWith("/leaderboard")) return route.fulfill({ json: [] });
      if (path.startsWith("/api/wallet")) return route.fulfill({ json: { balance: 0, badges: [], newly_earned: [], newly_completed: [], challenges: [] } });
      return route.fulfill({ json: {} });
    }
    const file = resolve(web, path === "/" ? "index.html" : "." + decodeURIComponent(path));
    if (!file.startsWith(web + sep)) return route.abort();
    try {
      await route.fulfill({ path: file });
    } catch {
      await route.abort().catch(() => {});
    }
  });

  await page.goto(site + "/", { waitUntil: "networkidle" });
  const dev = page.locator("#arena-developer");
  await dev.waitFor({ timeout: 20000 });
  await dev.click();
  const tool = page.locator("#developer-tool-players");
  await tool.waitFor();
  await page.waitForFunction(() => /\d/.test(document.querySelector("#developer-tool-players")?.textContent ?? ""));
  assert.match(await tool.innerText(), /Active Players[\s\S]*8/, tag + " Developer menu shows the online count");
  await inside(page, "#developer-tool-players", tag + " Active Players button");
  await page.waitForTimeout(700);
  await capture(page, tag + "-developer-menu");
  // #188: keep every developer action visible and reachable in the responsive menu.
  async function checkDeveloperMenu(label, columns, mustFit) {
    const selector = '[id^="developer-tool-"]';
    const ids = ["feedbacks", "git-workflow", "code-review", "review-knowledge", "players", "games", "boosts", "reload", "economy", "contributors", "test-suites", "agent-skillset", "bot-actions", "agent-communication", "agent-collaboration", "agent-management", "startup"];
    const menu = page.locator(selector);
    assert.deepEqual(await menu.evaluateAll(nodes => nodes.map(node => node.id)),
      ids.map(id => "developer-tool-" + id), label + " all developer actions remain in order");
    const menuBoxes = await noClipOrOverlap(page, selector, label);
    assert.equal(menuBoxes.length, ids.length, label + " all developer actions are laid out");
    const modal = await page.locator("#arena-modal").boundingBox();
    assert.ok(modal, label + " developer panel is visible");
    for (let i = 0; i < menuBoxes.length; i++) {
      const tile = menuBoxes[i];
      assert.ok(tile.x >= modal.x && tile.x + tile.width <= modal.x + modal.width + 1,
        label + " action stays inside panel horizontally: " + ids[i]);
      assert.ok(tile.height >= 44, label + " action retains a usable target: " + ids[i]);
      if (i % columns !== 0) {
        const previous = menuBoxes[i - 1];
        assert.ok(Math.abs(tile.y - previous.y) <= 1 && tile.x > previous.x,
          label + " actions share a two-column row");
      } else if (i > 0) {
        const lastRow = menuBoxes.slice(i - columns, i);
        assert.ok(Math.abs(tile.x - menuBoxes[0].x) <= 1 &&
          tile.y >= Math.max(...lastRow.map(box => box.y + box.height)) - 1,
          label + " next row aligns without overlap");
      }
    }
    const scroll = await menu.first().evaluate(node => {
      let el = node.parentElement;
      while (el && !/auto|scroll/.test(getComputedStyle(el).overflowY)) el = el.parentElement;
      if (!el) throw Error("Developer action scroll container not found");
      return { height: el.clientHeight, content: el.scrollHeight };
    });
    if (mustFit) {
      assert.ok(scroll.content <= scroll.height + 1, label + " all actions fit without vertical scrolling: " + JSON.stringify(scroll));
      for (const tile of menuBoxes) {
        assert.ok(tile.y >= modal.y && tile.y + tile.height <= modal.y + modal.height + 1,
          label + " all actions are visible inside the panel");
      }
    } else {
      for (const action of await menu.all()) {
        await action.scrollIntoViewIfNeeded();
        const viewport = page.viewportSize();
        const tile = await action.boundingBox();
        assert.ok(tile && tile.y >= -1 && tile.y + tile.height <= viewport.height + 1,
          label + " every action is reachable even when the panel scrolls");
      }
      await menu.first().scrollIntoViewIfNeeded();
    }
    await textFits(page, selector + ", " + selector + " [dir=auto]", label + " action text");
    assert.equal(await page.locator("#developer-tool-reload").getAttribute("aria-disabled"), "true",
      label + " permission-restricted Reload AC stays disabled");
  }
  await checkDeveloperMenu(tag + " Developer menu", mobile ? 1 : 2, !mobile);
  if (mobile) {
    await page.setViewportSize({ width: 844, height: 390 });
    await page.waitForTimeout(350);
    await capture(page, "landscape-developer-menu");
    await checkDeveloperMenu("landscape Developer menu", 2, false);
    await page.setViewportSize(viewport);
    await page.waitForTimeout(350);
  }

  await tool.click();
  await page.locator("#dev-active-players").waitFor();
  await page.locator(".devap-card").first().waitFor();
  assert.equal(await page.locator(".devap-card").count(), 8, tag + " lists every active player");
  const text = (await page.locator("#dev-active-players").innerText()).replace(/\s+/g, " ");
  for (const expected of ["Active Players Online", "Playing · Fast Hoops · 1v1", "Playing · Strike Zone · Dual", "Playing · Bullseye · Solo", "Hanging out · Developer", "Session 14m 22s", "In game 4m 10s", "Android · Chrome", "8 cores"]) {
    assert.ok(text.toLowerCase().includes(expected.toLowerCase()), tag + " missing " + expected + " in " + text.slice(0, 900));
  }
  await noOverflow(page, tag);
  for (const selector of [".devap-stats", ".devap-filters", ".devap-card"]) await inside(page, selector, tag + " " + selector);
  await page.waitForTimeout(700);
  await capture(page, tag + "-active-players");
  await noClipOrOverlap(page, ".devap-card", tag);
  await noClipOrOverlap(page, ".devap-stat", tag);
  await noClipOrOverlap(page, ".devap-pill", tag);
  await noClipOrOverlap(page, ".devap-controls .devfb-btn, .devfb-back", tag + " header controls");
  const title = (await boxes(page, ".devap-heading h1"))[0];
  for (const control of await boxes(page, ".devap-controls .devfb-btn")) {
    assert.ok(!overlaps(title, control), tag + " header control overlaps the title");
  }
  await textFits(page, ".devap-badge, .devap-stat-label, .devap-session, .devap-activity, .devap-os, .devap-pill", tag);
  const statText = (await page.locator(".devap-stats").innerText()).replace(/\s+/g, " ");
  for (const expected of ["Total Online 8", "Playing Now 5", "Solo 2 · Dual 1 · 1v1 2", "Hanging Out 3", "Desktop 4 · Mobile 3 · Tablet 1"]) {
    assert.ok(statText.toLowerCase().includes(expected.toLowerCase()), tag + " summary missing " + expected + " in " + statText);
  }
  const firstCard = (await page.locator(".devap-card").first().innerText()).replace(/\s+/g, " ");
  for (const expected of ["Noah", "Guest", "Mobile", "412×915", "8 GB", "4g", "Touch"]) {
    assert.ok(firstCard.includes(expected), tag + " first card missing " + expected + " in " + firstCard);
  }

  // Filters and search.
  await page.getByRole("button", { name: "1v1", exact: true }).click();
  assert.equal(await page.locator(".devap-card").count(), 2, tag + " 1v1 filter");
  await page.getByRole("button", { name: "Dual", exact: true }).click();
  assert.equal(await page.locator(".devap-card").count(), 1, tag + " Dual filter");
  await page.getByRole("button", { name: "Hanging Out", exact: true }).click();
  assert.equal(await page.locator(".devap-card").count(), 3, tag + " Hanging Out filter");
  await page.getByRole("button", { name: "All", exact: true }).click();
  await page.getByPlaceholder("Search name, OAuth name, email, game, device, OS or browser").fill("safari");
  assert.equal(await page.locator(".devap-card").count(), 2, tag + " search");
  await page.getByPlaceholder("Search name, OAuth name, email, game, device, OS or browser").fill("nobody-matches");
  await page.getByText("No players match this filter").waitFor();
  await page.getByRole("button", { name: "Clear filters" }).click();
  assert.equal(await page.locator(".devap-card").count(), 8, tag + " clear filters");


  // #193: "game name (actual name)" with the email on hover/focus of the actual name; guests unchanged.
  async function checkIdentity(label) {
    const cardFor = (name) => page.locator(".devap-card").filter({ has: page.locator(".devap-game-name", { hasText: new RegExp("^" + name + "$") }) });
    const named = cardFor("jayeshVenkat");
    assert.equal((await named.locator(".devap-name").innerText()).replace(/\s+/g, " ").trim(), "jayeshVenkat (Jayesh Venkatesan)", label + " signed-in player shows game name (OAuth name)");
    const fallback = cardFor("PixelFox");
    assert.equal((await fallback.locator(".devap-name").innerText()).replace(/\s+/g, " ").trim(), "PixelFox (legacy.fox@example.org)", label + " missing OAuth name falls back to email");
    for (const guestName of ["Noah", "Maya"]) {
      const guest = cardFor(guestName);
      assert.equal((await guest.locator(".devap-name").innerText()).trim(), guestName, label + " guest stays just the game name");
      assert.equal(await guest.locator(".devap-actual").count(), 0, label + " guest has no parenthesised identity");
    }
    const actual = named.locator(".devap-actual");
    assert.equal(await actual.getAttribute("title"), "jayesh.player@example.com", label + " actual name carries the email as title");
    assert.equal(await page.locator(".devap-email-tip").count(), 0, label + " no tooltip before hover");
    await page.mouse.move(2, 2);
    await actual.hover();
    const tip = page.locator(".devap-email-tip");
    await tip.waitFor();
    assert.match(await tip.innerText(), /jayesh\.player@example\.com/, label + " hover shows the email");
    assert.equal(await tip.getAttribute("role"), "tooltip", label + " tooltip is accessible");
    const tipBox = await tip.boundingBox();
    const view = page.viewportSize();
    assert.ok(tipBox && tipBox.x >= 0 && tipBox.x + tipBox.width <= view.width + 1 && tipBox.y >= 0 && tipBox.y + tipBox.height <= view.height + 1,
      label + " email tooltip stays inside the viewport: " + JSON.stringify(tipBox));
    const tipClipped = await tip.evaluate((el) => el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1);
    assert.equal(tipClipped, false, label + " email tooltip text is not clipped");
    await capture(page, label.replace(/\s+/g, "-") + "-email-tooltip");
    await page.mouse.move(2, 2);
    await tip.waitFor({ state: "detached" });
    // Keyboard focus reveals the same email.
    await actual.focus();
    await tip.waitFor();
    assert.match(await tip.innerText(), /jayesh\.player@example\.com/, label + " focus shows the email");
    await page.locator(".devap-search input").focus();
    await tip.waitFor({ state: "detached" });
    // Email fallback: hovering the parenthesised email shows the email too.
    const fallbackActual = fallback.locator(".devap-actual");
    assert.equal(await fallbackActual.getAttribute("title"), "legacy.fox@example.org", label + " fallback actual name title");
    await fallbackActual.hover();
    await tip.waitFor();
    assert.match(await tip.innerText(), /legacy\.fox@example\.org/, label + " fallback hover shows the email");
    await page.mouse.move(2, 2);
    await tip.waitFor({ state: "detached" });

    // Long names wrap or ellipsize without clipping the card or covering the account badge.
    for (const card of await page.locator(".devap-card").all()) {
      const name = await card.locator(".devap-name").boundingBox();
      const badge = await card.locator(".devap-account").boundingBox();
      const who = await card.locator(".devap-who").boundingBox();
      const cardBox = await card.boundingBox();
      assert.ok(name && badge && who && cardBox, label + " name layout is measurable");
      assert.ok(!overlaps(name, badge), label + " player name overlaps the account badge");
      assert.ok(name.x >= cardBox.x - 1 && name.x + name.width <= cardBox.x + cardBox.width + 1, label + " player name is clipped by its card");
      assert.ok(name.x + name.width <= who.x + who.width + 1, label + " player name overflows its column");
    }
    await noClipOrOverlap(page, ".devap-actual", label + " actual names");
    await textFits(page, ".devap-actual", label);
    await noOverflow(page, label + " identity");
  }
  await checkIdentity(tag + " identity");
  if (mobile) {
    await page.setViewportSize({ width: 844, height: 390 });
    await page.waitForTimeout(350);
    await checkIdentity("landscape identity");
    await capture(page, "landscape-active-players");
    await page.setViewportSize(viewport);
    await page.waitForTimeout(350);
  }

  // #193: search matches the OAuth name and the email.
  const searchBox = page.getByPlaceholder("Search name, OAuth name, email, game, device, OS or browser");
  await searchBox.fill("venkatesan");
  assert.equal(await page.locator(".devap-card").count(), 1, tag + " search by OAuth name");
  await searchBox.fill("legacy.fox@");
  assert.equal(await page.locator(".devap-card").count(), 1, tag + " search by email");
  await searchBox.fill("montgomery.worthington@");
  assert.equal(await page.locator(".devap-card").count(), 1, tag + " search by long email");
  await searchBox.fill("");
  assert.equal(await page.locator(".devap-card").count(), 8, tag + " search cleared");

  // Auto-refresh toggle.
  const auto = page.locator(".devap-auto");
  assert.equal(await auto.getAttribute("aria-pressed"), "true");
  await auto.click();
  assert.equal(await auto.getAttribute("aria-pressed"), "false");
  await auto.click();

  // Escape returns to the Developer menu; Back does the same; Close closes Developer tools.
  await page.keyboard.press("Escape");
  await tool.waitFor();
  assert.equal(await page.locator("#dev-active-players").count(), 0, tag + " Escape leaves Active Players");
  await tool.click();
  await page.locator("#dev-active-players").waitFor();
  await page.getByRole("button", { name: "Back to Developer tools" }).click();
  await tool.waitFor();
  await tool.click();
  await page.locator("#dev-active-players").waitFor();
  await page.getByRole("button", { name: "Close developer tools" }).click();
  await dev.waitFor();
  assert.equal(await page.locator("#dev-active-players").count(), 0, tag + " Close closes Developer tools");

  // Games Control keeps live measurements and status editing in the same workspace.
  await dev.click();
  const gamesTool = page.getByRole("button", { name: "Games Control", exact: true });
  if (mobile) await gamesTool.tap();
  else await gamesTool.click();
  const gamesControl = page.locator("#dev-games-control");
  const hoops = gamesControl.locator('[data-game="basketball"]');
  await hoops.waitFor();
  const rows = gamesControl.getByRole("listitem");
  const search = gamesControl.getByRole("searchbox", { name: "Search games" });
  const statusFilter = gamesControl.getByLabel("Filter by status");
  const noMatches = gamesControl.getByText("No games match these filters.", { exact: true });
  const clearFilters = gamesControl.getByRole("button", { name: "Clear filters" });
  assert.equal(await rows.count(), gameSlugs.length, tag + " all games stay manageable");

  await search.fill("  FAST hoops  ");
  assert.deepEqual(await rows.locator("h2").allTextContents(), ["Fast Hoops"]);
  await statusFilter.selectOption("suspended");
  await noMatches.waitFor();
  assert.equal(await rows.count(), 0, tag + " search and saved status filters combine");
  await clearFilters.click();
  assert.equal(await search.inputValue(), "");
  assert.equal(await statusFilter.inputValue(), "all");
  assert.equal(await rows.count(), gameSlugs.length);

  await statusFilter.selectOption("suspended");
  assert.deepEqual(await rows.locator("h2").allTextContents(), ["Pool Masters"]);
  await gamesControl.getByRole("button", { name: "Back to Developer tools" }).click();
  await gamesTool.click();
  await rows.first().waitFor();
  assert.equal(await statusFilter.inputValue(), "suspended", tag + " status filter survives reopening Games Control");
  assert.deepEqual(await rows.locator("h2").allTextContents(), ["Pool Masters"]);
  await statusFilter.selectOption("all");

  async function checkGameRows(label) {
    await noClipOrOverlap(page, ".devgc-toolbar input, .devgc-toolbar select, .devgc-toolbar button", label + " toolbar");
    const rowBoxes = await noClipOrOverlap(page, ".devgc-row", label + " list");
    for (let i = 1; i < rowBoxes.length; i++) {
      const first = rowBoxes[0];
      const previous = rowBoxes[i - 1];
      const current = rowBoxes[i];
      assert.ok(Math.abs(current.x - first.x) < 1 && Math.abs(current.width - first.width) < 1
        && current.y >= previous.y + previous.height - 1, label + " games must stack in one column");
    }
    await textFits(page, ".devgc-game-title, .devgc-metrics dt, .devgc-metrics dd, .devgc-actions", label + " metrics and actions");
  }
  const metric = name => hoops.locator(`[data-metric="${name}"] dd`);
  await metric("unique_players").getByText("14", { exact: true }).waitFor();
  assert.equal(await metric("play_seconds").textContent(), "1h 01m");
  assert.equal(await metric("longest_session_seconds").textContent(), "20m 00s");
  assert.equal(await metric("median_session_seconds").textContent(), "3m 12s");
  assert.equal(await metric("ac_earned").textContent(), "17 AC");
  assert.match(await metric("ac_spent").textContent(), /Unavailable/);
  assert.equal(await gamesControl.locator('[data-game="pool-masters"] a').count(), 0, tag + " suspended games show no play link");
  await checkGameRows(tag + " Games Control");
  await capture(page, tag + "-games-control");

  await gamesControl.getByLabel("Stats period").selectOption("7d");
  await metric("unique_players").getByText("64", { exact: true }).waitFor();
  const refresh = gamesControl.getByRole("button", { name: "Refresh game statistics" });
  rejectStats = true;
  await refresh.click();
  await gamesControl.getByText("Could not load statistics. Try again.", { exact: true }).waitFor();
  await metric("unique_players").getByText("64", { exact: true }).waitFor();
  rejectStats = false;
  await refresh.click();
  await gamesControl.getByText("Could not load statistics. Try again.", { exact: true }).waitFor({ state: "hidden" });

  const status = hoops.getByLabel("Fast Hoops status", { exact: true });
  const save = hoops.getByRole("button", { name: "Save Fast Hoops status" });
  assert.equal(await save.isDisabled(), true);
  await status.selectOption("archived");
  await statusFilter.selectOption("archived");
  await noMatches.waitFor();
  await statusFilter.selectOption("active");
  await search.fill("Bullseye");
  await hoops.waitFor({ state: "hidden" });
  await search.fill("Fast Hoops");
  await hoops.waitFor();
  assert.equal(await status.inputValue(), "archived", tag + " changing search and status filters preserves the draft");
  assert.equal(await save.isEnabled(), true);
  assert.equal(patchRequests.length, 0, tag + " setting a draft does not update production");
  const activeChip = hoops.locator('[data-game-status="active"]');
  await activeChip.waitFor();
  const activePaint = await activeChip.screenshot({ animations: "disabled" });
  rejectSave = true;
  if (mobile) await save.tap();
  else await save.click();
  await hoops.getByText("Could not save the status. Try again.", { exact: true }).waitFor();
  await hoops.locator('[data-game-status="active"]').waitFor();
  assert.equal(await status.inputValue(), "archived", tag + " failed save keeps the draft");
  rejectSave = false;
  if (mobile) await save.tap();
  else await save.click();
  await noMatches.waitFor();
  await statusFilter.selectOption("archived");
  const archiveChip = hoops.locator('[data-game-status="archived"]');
  await archiveChip.waitFor();
  const archivePaint = await archiveChip.screenshot({ animations: "disabled" });
  assert.ok(!activePaint.equals(archivePaint), tag + " published status is visibly distinct");
  assert.equal(await hoops.getByRole("link").getAttribute("href"), "/?game=basketball");
  assert.deepEqual(patchRequests, [
    { slug: "basketball", body: { status: "archived" } },
    { slug: "basketball", body: { status: "archived" } },
  ], tag + " only Save writes the selected game status");
  await capture(page, tag + "-games-control-archive");
  await search.fill("");
  await statusFilter.selectOption("all");
  if (mobile) {
    await page.setViewportSize({ width: 844, height: 390 });
    await checkGameRows("landscape Games Control");
    await status.scrollIntoViewIfNeeded();
    const statusBox = await status.boundingBox();
    assert.ok(statusBox && statusBox.y >= 0 && statusBox.y + statusBox.height <= 390,
      "landscape status editor is reachable by scrolling");
    await capture(page, "landscape-games-control");
    await page.setViewportSize(viewport);
  }

  await status.selectOption("suspended");
  if (mobile) await save.tap();
  else await save.click();
  await hoops.locator('[data-game-status="suspended"]').waitFor();
  assert.equal(await hoops.getByRole("link").count(), 0, tag + " suspending removes the play link");
  await status.selectOption("active");
  if (mobile) await save.tap();
  else await save.click();
  await activeChip.waitFor();
  assert.deepEqual(patchRequests.slice(-2), [
    { slug: "basketball", body: { status: "suspended" } },
    { slug: "basketball", body: { status: "active" } },
  ], tag + " Games Control can suspend and restore games");

  await gamesControl.getByRole("button", { name: "Back to Developer tools" }).click();
  await gamesTool.waitFor();

  // Reported game stays visible separately from developer learning metadata.
  await page.locator("#developer-tool-feedbacks").click();
  const feedbackRow = page.getByRole("row").filter({ hasText: "Add a replay option" });
  // #215: the page opens on In progress. These fixtures are all Open, so it says so and offers every report.
  const showAllReports = page.locator("#dev-feedbacks").getByRole("button", { name: "Show all reports", exact: true });
  await showAllReports.waitFor();
  await page.locator("#dev-feedbacks").getByText("No reports are in progress.").waitFor();
  assert.equal(await feedbackRow.count(), 0, tag + " open reports are hidden by the In progress default");
  await noClipOrOverlap(page, "#dev-feedbacks .devfb-empty .devfb-btn", tag + " empty In progress list");
  await capture(page, tag + "-feedback-none-in-progress");
  await (mobile ? showAllReports.tap() : showAllReports.click());
  await feedbackRow.waitFor();
  // #150: triage tags (scope, game, tags) start collapsed behind a "Tags (N)" toggle in the Message column.
  const tagsToggle = feedbackRow.locator("td.devfb-message button.devfb-tagstoggle");
  await tagsToggle.waitFor();
  assert.equal(await tagsToggle.getAttribute("aria-label"), "Show tags for report 42", tag + " tags toggle is labeled");
  assert.equal((await tagsToggle.innerText()).replace(/\s+/g, " ").trim().startsWith("Tags (4)"), true,
    tag + " tags toggle counts the scope, game and tag chips");
  assert.equal(await tagsToggle.getAttribute("aria-expanded"), "false", tag + " triage tags start collapsed");
  const triageChips = feedbackRow.locator('td.devfb-message .devfb-chip:is([data-chip="scope"], [data-chip="game"], [data-chip="tag"])');
  assert.equal(await triageChips.count(), 0, tag + " triage chips are hidden while collapsed");
  await capture(page, tag + "-feedback-message-collapsed");
  // #147: a dedicated Reported from column shows the captured game, or a dash when there is none.
  const feedbackHeaders = await page.locator("#dev-feedbacks thead th").allInnerTexts();
  const reportedFromIndex = feedbackHeaders.findIndex((text) => text.trim().toLowerCase() === "reported from");
  assert.equal(reportedFromIndex, feedbackHeaders.findIndex((text) => text.trim().toLowerCase() === "message") + 1,
    tag + " Reported from column sits right after Message");
  const reportedCell = feedbackRow.locator("td").nth(reportedFromIndex);
  assert.equal((await reportedCell.innerText()).trim(), "Fast Hoops", tag + " populated reported_game shows the game name");
  const legacyRow = page.getByRole("row").filter({ hasText: "Legacy lobby report" });
  assert.equal((await legacyRow.locator("td").nth(reportedFromIndex).innerText()).trim(), "—",
    tag + " missing reported_game shows a dash");
  // #150: the Message column no longer repeats the game as a "Reported from" subtitle.
  assert.equal(await feedbackRow.locator("td.devfb-message").getByText(/Reported from/).count(), 0,
    tag + " Message column does not repeat Reported from");
  assert.equal(await page.locator("#dev-feedbacks td.devfb-message").getByText(/Implementation notes/).count(), 0,
    tag + " Message column does not show Implementation notes");
  // #150: expanding the toggle reveals every triage chip without clipping, and collapsing hides them again.
  if (mobile) await tagsToggle.tap(); else await tagsToggle.click();
  assert.equal(await tagsToggle.getAttribute("aria-expanded"), "true", tag + " tags toggle expands");
  assert.deepEqual((await triageChips.allInnerTexts()).map((text) => text.trim()), ["Single game", "Pool Masters", "#replay", "#hud"],
    tag + " expanded toggle shows all triage tags");
  assert.equal(await page.getByRole("dialog", { name: "Edit report 42" }).count(), 0, tag + " tags toggle does not open the editor");
  // On phones the table scrolls horizontally, so bring the Message cell into view before checking.
  await feedbackRow.locator("td.devfb-message").scrollIntoViewIfNeeded();
  await noClipOrOverlap(page, "td.devfb-message .devfb-chip", tag + " expanded triage tags");
  for (const chip of await triageChips.all()) {
    assert.equal(await chip.evaluate((el) => el.scrollWidth > el.clientWidth + 1), false, tag + " triage chip is not clipped");
  }
  await capture(page, tag + "-feedback-message-tags-expanded");
  if (mobile) await tagsToggle.tap(); else await tagsToggle.click();
  assert.equal(await tagsToggle.getAttribute("aria-expanded"), "false", tag + " tags toggle collapses again");
  assert.equal(await triageChips.count(), 0, tag + " triage chips hide again when collapsed");
  for (const cell of [reportedCell, legacyRow.locator("td").nth(reportedFromIndex)]) {
    const clipped = await cell.evaluate((el) => el.scrollWidth > el.clientWidth + 1);
    assert.equal(clipped, false, tag + " Reported from cell is not clipped");
  }
  await capture(page, tag + "-feedback-reported-from");

  // #149: a Reported from filter narrows the list by the captured game of origin.
  const feedbackPanel = page.locator("#dev-feedbacks");
  const filtersToggle = feedbackPanel.locator(".devfb-toggle");
  const openFilters = async () => {
    if (await filtersToggle.isVisible() && (await filtersToggle.getAttribute("aria-expanded")) !== "true") await filtersToggle.click();
  };
  await openFilters();
  const reportedFromFilter = feedbackPanel.locator(".devfb-toolbar").getByRole("combobox", { name: "Reported from", exact: true });
  await reportedFromFilter.waitFor();
  assert.equal(await reportedFromFilter.inputValue(), "", tag + " Reported from filter starts on All games");
  const filterOptions = (await reportedFromFilter.locator("option").allInnerTexts()).map((text) => text.trim());
  assert.equal(filterOptions[0], "All games", tag + " Reported from filter defaults to All games");
  assert.equal(filterOptions.at(-1), "Not set", tag + " Reported from filter offers Not set");
  assert.equal(filterOptions.length, 18, tag + " Reported from filter lists every Arena game plus All games and Not set");
  for (const name of ["Fast Hoops", "Turbo Rush", "Pool Masters", "Cricket Smash", "Mini Golf Paradise",
    "Sunken Signal", "Ember Circuit", "Skybound Courier", "Echoes of the Archive"]) {
    assert.ok(filterOptions.includes(name), tag + " Reported from filter lists " + name);
  }
  await reportedFromFilter.scrollIntoViewIfNeeded();
  await noClipOrOverlap(page, "#dev-feedbacks .devfb-toolbar .devfb-field", tag + " feedback filters");
  await capture(page, tag + "-feedback-reported-from-filter");
  const feedbackRowsShown = () => feedbackPanel.locator("tbody tr").count();
  await reportedFromFilter.selectOption("basketball");
  await legacyRow.waitFor({ state: "hidden" });
  assert.equal(await feedbackRowsShown(), 1, tag + " Fast Hoops shows only reports filed from Fast Hoops");
  assert.equal(await feedbackRow.count(), 1, tag + " Fast Hoops keeps the report filed from Fast Hoops");
  // The learning Game filter still matches the learning game; Reported from does not.
  await reportedFromFilter.selectOption("pool-masters");
  await feedbackRow.waitFor({ state: "hidden" });
  assert.equal(await feedbackRowsShown(), 0, tag + " Reported from ignores the learning game");
  await reportedFromFilter.selectOption("none");
  await legacyRow.waitFor();
  assert.equal(await feedbackRowsShown(), 1, tag + " Not set shows only reports without a game of origin");
  // Combines with search.
  const feedbackSearch = feedbackPanel.getByRole("searchbox", { name: "Search" });
  await feedbackSearch.fill("replay");
  await legacyRow.waitFor({ state: "hidden" });
  assert.equal(await feedbackRowsShown(), 0, tag + " Not set combines with search");
  await feedbackSearch.fill("");
  await legacyRow.waitFor();
  if (mobile) assert.match(await filtersToggle.innerText(), /Filters · 1/, tag + " mobile Filters badge counts Reported from");
  await feedbackPanel.getByRole("button", { name: "Clear filters" }).click();
  await feedbackRow.waitFor();
  assert.equal(await reportedFromFilter.inputValue(), "", tag + " Clear filters resets Reported from");
  assert.equal(await feedbackRowsShown(), 2, tag + " Clear filters shows every report again");

  await page.getByRole("searchbox", { name: "Search" }).fill("Fast Hoops");
  await page.getByText("Legacy lobby report", { exact: true }).waitFor({ state: "hidden" });
  await feedbackRow.getByRole("button", { name: "Edit report 42" }).click();
  const editor = page.getByRole("dialog", { name: "Edit report 42" });
  await editor.getByRole("combobox", { name: "Reported from", exact: true }).waitFor();
  // #148: the stored game of origin is the dropdown's selected option.
  assert.equal(await editor.getByRole("combobox", { name: "Reported from", exact: true }).locator("option:checked").innerText(), "Fast Hoops",
    tag + " triage drawer shows the stored Reported from game");
  assert.equal(await editor.getByLabel("Game", { exact: true }).inputValue(), "pool_masters");
  // #150: Implementation stays editable in the triage drawer even though the table no longer shows it.
  assert.equal(await editor.getByPlaceholder("What changed and how it was verified").inputValue(), "Added the replay button and verified it",
    tag + " triage drawer still shows the stored Implementation");

  // #148: the triage drawer has an editable Reported from dropdown that saves reported_game.
  const reportedFrom = editor.getByRole("combobox", { name: "Reported from", exact: true });
  const saveChanges = editor.getByRole("button", { name: "Save Changes" });
  const activate = async (locator) => { if (mobile) await locator.tap(); else await locator.click(); };
  assert.equal(await reportedFrom.evaluate((el) => el.tagName), "SELECT", tag + " Reported from is a dropdown");
  assert.equal(await reportedFrom.inputValue(), "basketball", tag + " dropdown starts on the stored game");
  const reportedOptions = await reportedFrom.locator("option").allInnerTexts();
  assert.equal(reportedOptions[0].trim(), "Not set", tag + " dropdown offers Not set");
  for (const name of ["Fast Hoops", "Turbo Rush", "Pool Masters", "Cricket Smash", "Mini Golf Paradise",
    "Sunken Signal", "Ember Circuit", "Skybound Courier", "Echoes of the Archive"]) {
    assert.ok(reportedOptions.map((text) => text.trim()).includes(name), tag + " dropdown lists " + name);
  }
  assert.equal(reportedOptions.length, 17, tag + " dropdown lists every Arena game plus Not set");
  assert.equal(await saveChanges.isDisabled(), true, tag + " Save starts disabled");
  await reportedFrom.scrollIntoViewIfNeeded();
  await noClipOrOverlap(page, ".devfb-drawer select, .devfb-drawer input", tag + " triage drawer fields");
  await capture(page, tag + "-feedback-triage-reported-from");

  await reportedFrom.selectOption("turbo-rush");
  assert.equal(await saveChanges.isEnabled(), true, tag + " changing Reported from enables Save");
  await activate(saveChanges);
  await editor.getByText("Saved. The table is up to date.").waitFor();
  assert.deepEqual(feedbackPatches.at(-1), { id: 42, body: { reported_game: "turbo-rush" } },
    tag + " saving sends only reported_game");
  assert.equal(await editor.getByLabel("Game", { exact: true }).inputValue(), "pool_masters",
    tag + " learning Game is unchanged by Reported from");
  await activate(editor.getByRole("button", { name: "Close report editor" }));
  await editor.waitFor({ state: "hidden" });
  // The search "Fast Hoops" no longer matches report 42 once its game of origin changed.
  await page.getByRole("searchbox", { name: "Search" }).fill("");
  await legacyRow.waitFor();
  assert.equal((await reportedCell.innerText()).trim(), "Turbo Rush", tag + " table column shows the saved game");
  assert.equal(await feedbackRow.locator("td.devfb-message").getByText(/Reported from/).count(), 0,
    tag + " Message column still does not repeat Reported from after saving");

  // The saved value survives a reload.
  await page.reload({ waitUntil: "networkidle" });
  await page.locator("#arena-developer").click();
  await page.locator("#developer-tool-feedbacks").click();
  await (mobile ? showAllReports.tap() : showAllReports.click());
  await feedbackRow.waitFor();
  assert.equal((await reportedCell.innerText()).trim(), "Turbo Rush", tag + " saved Reported from persists across reload");

  // Backfill an older report that has no game of origin.
  assert.equal((await legacyRow.locator("td").nth(reportedFromIndex).innerText()).trim(), "—");
  await legacyRow.getByRole("button", { name: "Edit report 41" }).click();
  const legacyEditor = page.getByRole("dialog", { name: "Edit report 41" });
  const legacySelect = legacyEditor.getByRole("combobox", { name: "Reported from", exact: true });
  await legacySelect.waitFor();
  assert.equal(await legacySelect.inputValue(), "", tag + " older report starts on Not set");
  await legacySelect.selectOption("pool-masters");
  await activate(legacyEditor.getByRole("button", { name: "Save Changes" }));
  await legacyEditor.getByText("Saved. The table is up to date.").waitFor();
  assert.deepEqual(feedbackPatches.at(-1), { id: 41, body: { reported_game: "pool-masters" } },
    tag + " backfill sends the chosen catalog slug");
  await activate(legacyEditor.getByRole("button", { name: "Close report editor" }));
  await legacyEditor.waitFor({ state: "hidden" });
  assert.equal((await legacyRow.locator("td").nth(reportedFromIndex).innerText()).trim(), "Pool Masters",
    tag + " backfilled report shows its game in the column");

  // Clearing Reported from sends null and the column goes back to a dash.
  await feedbackRow.getByRole("button", { name: "Edit report 42" }).click();
  await reportedFrom.waitFor();
  assert.equal(await reportedFrom.inputValue(), "turbo-rush", tag + " reopened drawer shows the saved game");
  await reportedFrom.selectOption("");
  await activate(saveChanges);
  await editor.getByText("Saved. The table is up to date.").waitFor();
  assert.deepEqual(feedbackPatches.at(-1), { id: 42, body: { reported_game: null } }, tag + " clearing sends null");
  await capture(page, tag + "-feedback-triage-reported-from-cleared");
  await activate(editor.getByRole("button", { name: "Close report editor" }));
  await editor.waitFor({ state: "hidden" });
  assert.equal((await reportedCell.innerText()).trim(), "—", tag + " cleared Reported from shows a dash");
  await capture(page, tag + "-feedback-reported-from-saved");
  await page.locator("#dev-feedbacks").getByRole("button", { name: "Close production feedbacks" }).click();

  // Empty and error states.
  mode = "empty";
  await dev.click();
  await tool.click();
  await page.getByText("No players online right now").waitFor();
  await noOverflow(page, tag + " empty");
  await page.waitForTimeout(700);
  await capture(page, tag + "-empty");
  await inside(page, ".devap-empty", tag + " empty state");
  mode = "error";
  await page.getByRole("button", { name: "Refresh active players" }).click();
  await page.getByRole("alert").waitFor();
  assert.match(await page.getByRole("alert").innerText(), /Could not load active players/);
  await noOverflow(page, tag + " error");

  // Review Knowledge: search, source links, unknown metrics, actor filter and responsive layout.
  await page.getByRole("button", {name:"Back to Developer tools"}).click();
  await activate(page.locator("#developer-tool-review-knowledge"));
  const knowledge=page.getByRole("dialog",{name:"Review Knowledge",exact:true});
  await knowledge.getByText("Never show a zero balance for unknown wallet state.").waitFor();
  assert.equal(await knowledge.locator("[data-rule-id]").first().getAttribute("data-rule-id"),"31");
  await knowledge.getByText("Feedback #291", {exact:true}).waitFor();
  await knowledge.getByLabel("Search rules").fill("exact head");
  await knowledge.getByText("Use exact head verification before claiming a PR.").waitFor();
  assert.equal(await knowledge.locator("[data-rule-id]").count(),1);
  assert.equal(await knowledge.locator("a.devfb-prlink").getAttribute("href"),"https://github.com/Jayesh-Gaming-World/Game-Arena/pull/244#pullrequestreview-6529305453");
  await knowledge.getByLabel("Search rules").fill("");
  await knowledge.getByText("Never show a zero balance for unknown wallet state.").waitFor();
  await activate(knowledge.getByRole("button",{name:"Review trends",exact:true}));
  await knowledge.getByText("50%",{exact:true}).waitFor();
  await knowledge.getByLabel("Actor").selectOption("chatgpt");
  await knowledge.getByText("Unknown",{exact:true}).first().waitFor();
  const verifyKnowledge=async(label)=>{const m=await knowledge.evaluate(el=>({width:el.clientWidth,scroll:el.scrollWidth}));assert.ok(m.scroll<=m.width+1,label+" knowledge has no horizontal overflow");await noClipOrOverlap(page,".devrk-card",label+" knowledge cards");await page.screenshot({path:"review-knowledge-"+label+".png",animations:"disabled",caret:"hide"});};
  await verifyKnowledge(tag);
  if(mobile){await page.setViewportSize({width:844,height:390});await page.waitForTimeout(350);await verifyKnowledge("landscape");await page.setViewportSize(viewport);}
  await activate(knowledge.getByRole("button",{name:"Back to Developer",exact:true}));
  await knowledge.waitFor({state:"hidden"});
  assert.deepEqual(reviewKnowledgeWrites,[], tag+" knowledge is read-only");
  assert.deepEqual(errors, [], tag + " page errors");
  await context.close();
  console.log("ok", tag);
}

const browser = await chromium.launch();
let current = null;
let openPage = null;
try {
  for (const mobile of [false, true]) {
    current = mobile ? "phone" : "desktop";
    shots.length = 0;
    await run(browser, mobile);
  }
} catch (error) {
  for (const [name, buffer] of shots) writeFileSync("failure-" + name + ".png", buffer);
  if (openPage) await openPage.screenshot({ path: "failure-" + (current ?? "page") + "-at-failure.png", caret: "hide" }).catch(() => {});
  console.error("Active Players UI check failed on", current);
  throw error;
} finally {
  await browser.close();
}
