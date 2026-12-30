// Developer > Test Suites UI verification across desktop (1280x800), mobile (390x844), and landscape (844x390).
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import { extname, resolve, sep } from "node:path";

const { chromium } = createRequire(import.meta.url)("playwright");
const web = resolve(import.meta.dirname, "../web");
const build = JSON.parse(readFileSync(resolve(web, "build-info.json"), "utf8"));
const site = "https://arena.test";
const screenshotDir = process.env.TEST_SUITES_SCREENSHOT_DIR || "";

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".webp": "image/webp",
  ".woff2": "font/woff2",
};

const nowIso = new Date().toISOString();
const hourAgoIso = new Date(Date.now() - 3600_000).toISOString();

const fixtureSuites = [
  {
    suite_name: "security",
    suite_type: "backend",
    type_label: "Backend",
    workflow_name: "Lobby startup",
    description: "Backend FastAPI, Postgres, auth, economy, feedback, and cache-header pytest suite.",
    test_count: 575,
    run_count: 10,
    pass_count: 9,
    fail_count: 1,
    skip_count: 0,
    pass_rate: 90.0,
    avg_duration_ms: 485000,
    p95_duration_ms: 540000,
    avg_queue_ms: 6200,
    last_status: "passed",
    last_run_at: nowIso,
    last_run_url: "https://github.com/Jayesh-Gaming-World/Game-Arena/actions/runs/9001",
    last_failure_at: hourAgoIso,
    last_failure_url: "https://github.com/Jayesh-Gaming-World/Game-Arena/actions/runs/8999",
  },
  {
    suite_name: "Node unit tests",
    suite_type: "unit",
    type_label: "Unit",
    workflow_name: "Lobby startup",
    description: "Node built-in unit tests covering client models, rules, CI planners, and docs.",
    test_count: 677,
    run_count: 10,
    pass_count: 10,
    fail_count: 0,
    skip_count: 0,
    pass_rate: 100.0,
    avg_duration_ms: 8600,
    p95_duration_ms: 10200,
    avg_queue_ms: 1200,
    last_status: "passed",
    last_run_at: nowIso,
    last_run_url: "https://github.com/Jayesh-Gaming-World/Game-Arena/actions/runs/9001",
    last_failure_at: null,
    last_failure_url: "",
  },
  {
    suite_name: "Lobby smoke",
    suite_type: "ui",
    type_label: "UI",
    workflow_name: "Lobby startup",
    description: "Playwright smoke check of the exported lobby shell and core navigation.",
    test_count: 12,
    run_count: 8,
    pass_count: 8,
    fail_count: 0,
    skip_count: 0,
    pass_rate: 100.0,
    avg_duration_ms: 42000,
    p95_duration_ms: 51000,
    avg_queue_ms: 4500,
    last_status: "passed",
    last_run_at: nowIso,
    last_run_url: "https://github.com/Jayesh-Gaming-World/Game-Arena/actions/runs/9001",
    last_failure_at: null,
    last_failure_url: "",
  },
  {
    suite_name: "two-players",
    suite_type: "multiplayer",
    type_label: "Multiplayer",
    workflow_name: "Multiplayer browser",
    description: "Two-browser live multiplayer duel, queue, join notice, and Turbo Live checks.",
    test_count: 11,
    run_count: 6,
    pass_count: 5,
    fail_count: 1,
    skip_count: 0,
    pass_rate: 83.3,
    avg_duration_ms: 95000,
    p95_duration_ms: 118000,
    avg_queue_ms: 8000,
    last_status: "passed",
    last_run_at: nowIso,
    last_run_url: "https://github.com/Jayesh-Gaming-World/Game-Arena/actions/runs/9002",
    last_failure_at: hourAgoIso,
    last_failure_url: "https://github.com/Jayesh-Gaming-World/Game-Arena/actions/runs/8995",
  },
];

const fixtureCategories = [
  { type: "backend", label: "Backend", suite_count: 1, test_count: 575, run_count: 10, pass_count: 9, fail_count: 1, pass_rate: 90.0, avg_duration_ms: 485000 },
  { type: "unit", label: "Unit", suite_count: 1, test_count: 677, run_count: 10, pass_count: 10, fail_count: 0, pass_rate: 100.0, avg_duration_ms: 8600 },
  { type: "ui", label: "UI", suite_count: 1, test_count: 12, run_count: 8, pass_count: 8, fail_count: 0, pass_rate: 100.0, avg_duration_ms: 42000 },
  { type: "multiplayer", label: "Multiplayer", suite_count: 1, test_count: 11, run_count: 6, pass_count: 5, fail_count: 1, pass_rate: 83.3, avg_duration_ms: 95000 },
  { type: "performance", label: "Performance", suite_count: 0, test_count: 0, run_count: 0, pass_count: 0, fail_count: 0, pass_rate: null, avg_duration_ms: 0 },
  { type: "rules_infra", label: "Rules / Infra", suite_count: 0, test_count: 0, run_count: 0, pass_count: 0, fail_count: 0, pass_rate: null, avg_duration_ms: 0 },
];

const fixtureDetail = {
  suite: fixtureSuites[0],
  recent_runs: [
    { id: 1, github_run_id: 9001, status: "passed", duration_ms: 472000, queue_ms: 5200, tests_total: 575, tests_passed: 575, tests_failed: 0, branch: "main", pr_number: 275, commit_sha: "abc1234", run_url: "https://github.com/Jayesh-Gaming-World/Game-Arena/actions/runs/9001", completed_at: nowIso },
    { id: 2, github_run_id: 8999, status: "failed", duration_ms: 510000, queue_ms: 7100, tests_total: 575, tests_passed: 574, tests_failed: 1, branch: "feat/test", pr_number: 274, commit_sha: "def5678", run_url: "https://github.com/Jayesh-Gaming-World/Game-Arena/actions/runs/8999", completed_at: hourAgoIso },
  ],
  tests: [
    {
      test_id: "backend/tests/test_dev_test_suites.py::test_dev_auth_enforced_on_all_read_and_sync_routes",
      test_name: "test_dev_auth_enforced_on_all_read_and_sync_routes",
      description: "Only allowlisted developers may read test suites, drill into a suite, or trigger GitHub sync.",
      file_path: "backend/tests/test_dev_test_suites.py",
      line_number: 26,
      github_url: "https://github.com/Jayesh-Gaming-World/Game-Arena/blob/main/backend/tests/test_dev_test_suites.py#L26",
      run_count: 10,
      pass_count: 10,
      fail_count: 0,
      skip_count: 0,
      pass_rate: 100.0,
      avg_duration_ms: 880,
      p95_duration_ms: 1050,
      last_status: "passed",
      last_run_at: nowIso,
      last_failure_at: null,
      last_failure_url: "",
      last_error_summary: null,
    },
    {
      test_id: "backend/tests/test_feedback_mcp.py::test_concurrent_close_and_retention",
      test_name: "test_concurrent_close_and_retention",
      description: "Verifies concurrent feedback closure and retention cleanup never deadlock.",
      file_path: "backend/tests/test_feedback_mcp.py",
      line_number: 184,
      github_url: "https://github.com/Jayesh-Gaming-World/Game-Arena/blob/main/backend/tests/test_feedback_mcp.py#L184",
      run_count: 10,
      pass_count: 9,
      fail_count: 1,
      skip_count: 0,
      pass_rate: 90.0,
      avg_duration_ms: 2150,
      p95_duration_ms: 3400,
      last_status: "passed",
      last_run_at: nowIso,
      last_failure_at: hourAgoIso,
      last_failure_url: "https://github.com/Jayesh-Gaming-World/Game-Arena/actions/runs/8999",
      last_error_summary: "DeadlockDetected: process waited for AccessExclusiveLock",
    },
  ],
  window_days: 14,
  repository: "Jayesh-Gaming-World/Game-Arena",
};

async function assertHeaderNoOverlap(page, label) {
  const report = await page.evaluate(() => {
    const heading = document.querySelector(".devts .devfb-heading");
    if (!heading) return { missing: true, items: [], overlaps: [], clipped: [] };
    const nodes = [
      ...heading.querySelectorAll(":scope > button, :scope > h1, :scope > .devfb-count"),
      ...heading.querySelectorAll(".devts-controls > button, .devts-controls > .devts-window"),
    ];
    const items = nodes.map((el) => {
      const box = el.getBoundingClientRect();
      const range = document.createRange();
      range.selectNodeContents(el);
      const text = range.getBoundingClientRect();
      const useText = text.width > 0 && text.height > 0;
      return {
        name: (el.innerText || el.getAttribute("aria-label") || el.className || el.tagName).replace(/\s+/g, " ").trim().slice(0, 48),
        x: box.x,
        y: box.y,
        w: box.width,
        h: box.height,
        tx: useText ? text.x : box.x,
        ty: useText ? text.y : box.y,
        tw: useText ? text.width : box.width,
        th: useText ? text.height : box.height,
        scrollW: el.scrollWidth,
        clientW: el.clientWidth,
      };
    });
    const overlaps = [];
    const intersects = (a, b, pad = 0.5) =>
      a.x < b.x + b.w - pad && a.x + a.w > b.x + pad && a.y < b.y + b.h - pad && a.y + a.h > b.y + pad;
    for (let i = 0; i < items.length; i++) {
      for (let j = i + 1; j < items.length; j++) {
        const a = items[i];
        const b = items[j];
        const boxHit = intersects({ x: a.x, y: a.y, w: a.w, h: a.h }, { x: b.x, y: b.y, w: b.w, h: b.h });
        const textHit = intersects({ x: a.tx, y: a.ty, w: a.tw, h: a.th }, { x: b.tx, y: b.ty, w: b.tw, h: b.th });
        if (boxHit || textHit) overlaps.push(`${a.name} <> ${b.name}`);
      }
    }
    const clipped = items
      .filter((item) => item.scrollW > item.clientW + 1)
      .map((item) => `${item.name} scroll ${item.scrollW} > client ${item.clientW}`);
    return { missing: false, items: items.map((item) => item.name), overlaps, clipped };
  });
  assert.equal(report.missing, false, label + " header missing");
  assert.ok(report.items.length >= 4, label + " header controls missing: " + JSON.stringify(report.items));
  assert.deepEqual(report.overlaps, [], label + " header overlap: " + JSON.stringify(report.overlaps));
  assert.deepEqual(report.clipped, [], label + " header label clipped: " + JSON.stringify(report.clipped));
}

async function assertNoHorizontalOverflow(page, label) {
  const metrics = await page.evaluate(() => {
    const dlg = document.querySelector(".devts");
    return {
      viewport: window.innerWidth,
      docScroll: document.documentElement.scrollWidth,
      dlgWidth: dlg ? dlg.clientWidth : 0,
      dlgScroll: dlg ? dlg.scrollWidth : 0,
    };
  });
  assert.ok(
    metrics.docScroll <= metrics.viewport + 1 && metrics.dlgScroll <= metrics.dlgWidth + 1,
    `${label} horizontal overflow: ${JSON.stringify(metrics)}`,
  );
}

async function exerciseViewport(browser, viewport, mobile, label) {
  const context = await browser.newContext({
    viewport,
    isMobile: mobile,
    hasTouch: mobile,
    deviceScaleFactor: 1,
    serviceWorkers: "block",
    reducedMotion: "reduce",
  });
  await context.addCookies([{ url: site, name: "mb_session", value: "test-suites-fixture", httpOnly: true, secure: true }]);
  const page = await context.newPage();
  page.setDefaultTimeout(15000);
  const errors = [];
  page.on("pageerror", (err) => errors.push(err.message));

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
      if (path === "/api/me") return route.fulfill({ json: { display_name: "ArenaTester", provider: "google", games_played: 0, best_score: 0, average_score: 0, progress_scope: "fixture", is_dev: true } });
      if (path === "/api/games/status") return route.fulfill({ json: { games: [] } });
      if (path === "/api/dev/active-players") return route.fulfill({ json: { summary: { total_online: 1, playing: 0, hanging_out: 1, solo: 0, dual: 0, one_v_one: 0, desktop: 1, mobile: 0, tablet: 0 }, players: [], active_window_seconds: 90 } });
      // The real web session is the HttpOnly cookie. A placeholder bearer would
      // override it in backend auth middleware and falsely require sign-in.
      if (path.startsWith("/api/dev/test-suites")) {
        const headers = await request.allHeaders();
        if (headers.authorization || !headers.cookie?.includes("mb_session=test-suites-fixture")) {
          return route.fulfill({ status: 401, json: { detail: "Sign in to use Developer mode" } });
        }
      }
      if (path === "/api/dev/test-suites") {
        const type = url.searchParams.get("type") || "all";
        const suites = type === "all" ? fixtureSuites : fixtureSuites.filter((s) => s.suite_type === type);
        return route.fulfill({
          json: {
            summary: {
              total_suites: suites.length,
              total_tests: suites.reduce((sum, s) => sum + s.test_count, 0),
              total_runs: suites.reduce((sum, s) => sum + s.run_count, 0),
              overall_pass_rate: 94.1,
              avg_total_duration_ms: 157650,
              avg_queue_ms: 4975,
              slowest_suite: { suite_name: "security", avg_duration_ms: 485000 },
              flakiest_test: { suite_name: "security", test_name: "test_concurrent_close_and_retention", pass_rate: 90.0, fail_count: 1 },
              window_days: Number(url.searchParams.get("window_days") || 14),
            },
            categories: fixtureCategories,
            suites,
            repository: "Jayesh-Gaming-World/Game-Arena",
          },
        });
      }
      if (path === "/api/dev/test-suites/security") {
        return route.fulfill({ json: fixtureDetail });
      }
      if (path === "/api/dev/test-suites/sync-github" && request.method() === "POST") {
        return route.fulfill({ json: { ok: true, runs_checked: 5, jobs_synced: 24, message: "Synced 24 job timings from 5 recent GitHub Actions runs." } });
      }
      return route.fulfill({ json: {} });
    }
    if (path === "/health") return route.fulfill({ json: { status: "ok" } });
    const file = resolve(web, path === "/" ? "index.html" : path.replace(/^\/+/, ""));
    if (!file.startsWith(web + sep) && file !== web) return route.fulfill({ status: 403 });
    try {
      const body = readFileSync(file);
      return route.fulfill({ status: 200, contentType: MIME[extname(file)] || "application/octet-stream", body });
    } catch {
      return route.fulfill({ status: 404 });
    }
  });

  await page.goto(site + "/", { waitUntil: "domcontentloaded" });
  const devBtn = page.getByRole("button", { name: /developer/i }).first();
  await devBtn.waitFor();
  await devBtn.click();

  const testSuitesBtn = page.getByRole("button", { name: /Test Suites/i }).first();
  await testSuitesBtn.waitFor();
  await testSuitesBtn.click();

  const dialog = page.getByRole("dialog", { name: "Developer Test Suites" });
  await dialog.waitFor();
  await dialog.locator('[data-suite-name="security"]').waitFor();
  await assertNoHorizontalOverflow(page, label + " overview");
  await assertHeaderNoOverlap(page, label + " overview");

  if (screenshotDir) {
    mkdirSync(screenshotDir, { recursive: true });
    await page.screenshot({ path: resolve(screenshotDir, `test-suites-${label}-overview.png`) });
  }

  // Exercise the authenticated sync endpoint using the same cookie-only session.
  await dialog.getByRole("button", { name: "Sync GitHub", exact: true }).click();
  await dialog.getByText("Synced 24 job timings from 5 recent GitHub Actions runs.", { exact: true }).waitFor();

  // Test type filter pill
  await dialog.locator(".devts-pills").getByRole("button", { name: /^Backend/i }).click();
  await dialog.locator('[data-suite-name="Lobby smoke"]').waitFor({ state: "detached" });
  assert.equal(await dialog.locator(".devts-suite-row").count(), 1, label + " Backend filter should show 1 suite");
  await dialog.locator(".devts-pills").getByRole("button", { name: /^All/i }).click();
  await dialog.locator('[data-suite-name="Lobby smoke"]').waitFor({ state: "visible" });
  assert.equal(await dialog.locator(".devts-suite-row").count(), 4, label + " All filter should show 4 suites");

  // Drill into security suite
  await dialog.locator('[data-suite-name="security"]').click();
  await dialog.locator('[data-test-name="test_concurrent_close_and_retention"]').waitFor();
  const detailText = await dialog.innerText();
  assert.ok(detailText.includes("Only allowlisted developers may read test suites"), label + " missing plain-English test description");
  assert.ok(detailText.includes("backend/tests/test_dev_test_suites.py:26"), label + " missing GitHub file:line link");
  await assertNoHorizontalOverflow(page, label + " detail");
  await assertHeaderNoOverlap(page, label + " detail");

  if (screenshotDir) {
    await page.screenshot({ path: resolve(screenshotDir, `test-suites-${label}-detail.png`) });
  }

  assert.deepEqual(errors, [], label + " page errors: " + JSON.stringify(errors));
  await context.close();
}

const browser = await chromium.launch();
try {
  await exerciseViewport(browser, { width: 1280, height: 800 }, false, "desktop");
  await exerciseViewport(browser, { width: 390, height: 844 }, true, "mobile");
  await exerciseViewport(browser, { width: 844, height: 390 }, true, "mobile-landscape");
  console.log("Test Suites browser verification passed on desktop (1280x800), mobile (390x844), and landscape (844x390).");
} finally {
  await browser.close();
}

// Run sequentially after closing this browser so only one Chromium runs at a time.
const child = spawnSync(process.execPath, [resolve(import.meta.dirname, "bot-actions.browser.mjs")], {
  stdio: "inherit", env: process.env,
});
if (child.error) throw child.error;
if (child.status !== 0) {
  throw new Error("tools/bot-actions.browser.mjs failed (" + (child.signal ?? child.status) + ")");
}
