// Developer > Test Suites UI verification across desktop (1280x800), mobile (390x844), and landscape (844x390).
import assert from "node:assert/strict";
import { createRequire } from "node:module";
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
  const adminWrites = [];
  let adminLoads = 0;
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
      if (path === "/api/dev/agent-communication/admin-actions") {
        if (request.method() !== "GET") adminWrites.push(request.method());
        adminLoads++;
        return route.fulfill({json: { actions: [{id: "ci_rerun", category: "ci", description: "Request an infrastructure-only CI rerun", rules: ["Test assertions never qualify."], approver:"grok-bot",owner_bot:"grok-bot",type:"admin"}, {id:"deploy",category:"deploy",description:"Request a reviewed deployment",rules:["Never bypass approval."],approver:"grok-bot",owner_bot:"grok-bot",type:"admin"}], requests: [{request_id:1,action_id:"ci_rerun",pr_number:296,requester_login:"vsundramurthy",actor:"chatgpt",request_head_sha:"a".repeat(40),reason:"Runner disconnected",details:"run 123 / security",status:"pending",created_at:nowIso,decided_at:null,decision_reason:null,decider_login:null},{request_id:2,action_id:"deploy",pr_number:300,requester_login:"contributor",actor:"claude",request_head_sha:"b".repeat(40),reason:"Deploy latest",details:"",status:"denied",created_at:nowIso,decided_at:nowIso,decision_reason:"Needs maintainer review",decider_login:"jayeshVenkat"}] }});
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

  if (screenshotDir) {
    mkdirSync(screenshotDir, { recursive: true });
    await page.screenshot({ path: resolve(screenshotDir, `test-suites-${label}-overview.png`) });
  }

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

  if (screenshotDir) {
    await page.screenshot({ path: resolve(screenshotDir, `test-suites-${label}-detail.png`) });
  }

  // Developer Agent Communication is read-only, with responsive catalog and audited requests.
  await dialog.getByRole("button", { name: "Close test suites", exact: true }).click();
  await dialog.waitFor({state:"hidden"});
  await devBtn.click();
  await page.getByRole("button", {name:"Agent Communication", exact:true}).click();
  const comm = page.getByRole("dialog", {name:"Agent Communication", exact:true});
  await comm.getByText("Test assertions never qualify.").waitFor();
  await comm.getByLabel("Category").selectOption("ci");
  assert.equal(await comm.locator(".devagent-card").count(), 1);
  await comm.getByRole("button", {name:/Request log/}).click();
  await comm.getByText("Runner disconnected").waitFor();
  await comm.getByLabel("Decision status").selectOption("denied");
  await comm.getByText("Needs maintainer review").waitFor();
  assert.equal(await comm.locator(".devagent-card").count(), 1);
  await comm.getByLabel("Search requests").fill("#296");
  await comm.getByText("No matching requests.").waitFor();
  await comm.getByLabel("Decision status").selectOption("");
  await comm.getByText("Runner disconnected").waitFor();
  assert.equal(await comm.locator(".devagent-card").count(), 1);
  const bounds = await comm.evaluate(el => ({ client:el.clientWidth, scroll:el.scrollWidth }));
  assert.ok(bounds.scroll <= bounds.client + 1, label + " agent dialog must not overflow");
  if(screenshotDir) await page.screenshot({path:resolve(screenshotDir, `agent-communication-${label}.png`)});
  assert.ok(adminLoads > 0);
  assert.deepEqual(adminWrites, [], label + " no admin mutations");
  await comm.getByRole("button", {name:"Back to Developer", exact:true}).click();
  await comm.waitFor({state:"hidden"});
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
