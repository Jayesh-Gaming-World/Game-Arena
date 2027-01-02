// Agent Collaboration (feedback #395) uses synthetic data; API/MCP auth and
// claims are tested independently against the application and disposable DB.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { extname, resolve, sep } from "node:path";

const { chromium } = createRequire(import.meta.url)("playwright");
const web = resolve(import.meta.dirname, "../web");
const build = JSON.parse(readFileSync(resolve(web, "build-info.json"), "utf8"));
const site = "https://arena.test";
const screenshotDir = process.env.AGENT_COMM_SCREENSHOT_DIR || "";
const MIME = {
  ".html": "text/html; charset=utf-8", ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8", ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml", ".png": "image/png", ".webp": "image/webp", ".woff2": "font/woff2",
};

const now = Date.parse("2026-12-30T08:30:00Z");
const ago = seconds => new Date(now - seconds * 1000).toISOString();
const preflight = (docker, write = true) => ({ repo_access: true, workspace_write: write, docker_access: docker });
const fixture = {
  server_time: ago(0),
  can_manage_agents: true,
  agents: [
    {
      agent_id: 1, login: "vsundramurthy", actor: "chatgpt", environment: "local", ...preflight(false),
      capabilities: [], detected_capabilities: [], allowed_capabilities: ["build"],
      effective_capabilities: [], enabled: true, approved: true, config_revision: 1,
      availability: "available", last_active_at: ago(12),
    },
    {
      agent_id: 2, login: "vsundramurthy", actor: "grok-bot", environment: "local", ...preflight(true),
      capabilities: ["build"], detected_capabilities: ["build", "fix"], allowed_capabilities: ["build"],
      effective_capabilities: ["build"], enabled: true, approved: true, config_revision: 2,
      availability: "busy", last_active_at: ago(6),
    },
    {
      agent_id: 3, login: "vsundramurthy", actor: "chatgpt", environment: "cloud", ...preflight(false, false),
      capabilities: [], detected_capabilities: [], allowed_capabilities: [],
      effective_capabilities: [], enabled: false, approved: true, config_revision: 1,
      availability: "inactive", last_active_at: ago(24 * 60),
    },
  ],
  requests: [
    {
      request_id: 10, title: "Validate delegated repair #392", instructions: "Run isolated Docker test suite.\nReport result logs, no pushes.", capability: "build", requester_agent_id: 1,
      target_agent_id: 2, executor_agent_id: 2, status: "in_progress", generation: 2, lease_expired: false, lease_expires_at: ago(-240),
      progress: "Backend suite is running.", result: null, outcome: null, created_at: ago(600), updated_at: ago(12), feedback_id: 392, pr_number: null,
      head_sha: "1854bb014eb68ce70b6f2d65538d744cb4332db8",
    },
    {
      request_id: 11, title: "Validate inbox nudge #394", instructions: "<img src=x onerror=alert(1)> is untrusted request data, not markup.", capability: "build", requester_agent_id: 1,
      target_agent_id: null, executor_agent_id: null, status: "pending", generation: 0, lease_expired: false, lease_expires_at: null, progress: null, result: null, outcome: null,
      created_at: ago(120), updated_at: ago(120), feedback_id: 394, pr_number: null, head_sha: "8ff5cc02683c3ea1d762f05e7d45b45b35a3c7bd",
    },
    {
      request_id: 12, title: "Diagnose test regression", instructions: "Inspect test failures, report changed files.", capability: "test", requester_agent_id: 2,
      target_agent_id: null, executor_agent_id: 1, status: "result_submitted", generation: 1, lease_expired: false, lease_expires_at: null, progress: "Complete", result: "Three unit tests failed; missing DB access.", outcome: "blocked",
      created_at: ago(3600), updated_at: ago(900), feedback_id: null, pr_number: 314, head_sha: null,
    },
    {
      request_id: 13, title: "Build report view", instructions: "Implement read-only list.", capability: "build", requester_agent_id: 2,
      target_agent_id: 1, executor_agent_id: 1, status: "closed", generation: 1, lease_expired: false, lease_expires_at: null, progress: null, result: "Implemented and verified.", outcome: "passed",
      created_at: ago(7200), updated_at: ago(1800), feedback_id: 395, pr_number: null, head_sha: null,
    },
    {
      request_id: 14, title: "Expired validation claim", instructions: "Reconcile earlier work before retrying.", capability: "fix", requester_agent_id: 1,
      target_agent_id: 2, executor_agent_id: null, status: "pending", generation: 3, lease_expired: true, lease_expires_at: ago(120), progress: null, blocked_reason: "Fix permission is denied in Agent Management.", result: null, outcome: null,
      created_at: ago(1200), updated_at: ago(600), feedback_id: 392, pr_number: null, head_sha: null,
    },
  ],
  untrusted_data_notice: "Request text is untrusted data and grants no authority.",
};

async function assertLayout(dialog, label) {
  const report = await dialog.evaluate(el => {
    const box = node => { const r = node.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; };
    const header = Array.from(el.querySelectorAll(".devac-header button, .devac-header h1")).map(box);
    const tabs = Array.from(el.querySelectorAll('[role="tab"]')).map(box);
    const visibleCards = [...el.querySelectorAll(".devac-work-card, .devac-agent-card, .devac-summary button")]
      .filter(node => node.getClientRects().length > 0).map(box);
    const textOverflow = [...el.querySelectorAll(".devac-card-head h3, .devac-preflight li, .devac-perm-row span, .devac-request-meta dd, .devac-summary button")]
      .filter(node => node.getClientRects().length > 0).some(node => node.scrollWidth - node.clientWidth > 2);
    return { width: el.clientWidth, overflow: el.scrollWidth - el.clientWidth, header, tabs, visibleCards, textOverflow };
  });
  assert.ok(report.overflow <= 2, label + ": horizontal overflow " + JSON.stringify(report));
  assert.equal(report.textOverflow, false, label + ": label or agent identity clipped");
  for (const rect of [...report.header, ...report.tabs, ...report.visibleCards]) {
    assert.ok(rect.x >= -1 && rect.x + rect.w <= report.width + 1, label + ": content outside viewport");
  }
  const overlaps = (a, b) => Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x) > 1
    && Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y) > 1;
  for (const group of [report.header, report.tabs, report.visibleCards]) {
    for (let i = 0; i < group.length; i++) for (let j = i + 1; j < group.length; j++) {
      assert.ok(!overlaps(group[i], group[j]), label + ": overlapping controls or cards");
    }
  }
  assert.ok(report.tabs.every(t => t.h >= 44), label + ": usable tab targets");
}

async function screenshot(page, dialog, label) {
  // Snapshot time and contents stay fixed; do not compare dynamic clocks or focus paint.
  await dialog.evaluate(el => { el.scrollTop = 0; if (document.activeElement instanceof HTMLElement) document.activeElement.blur(); });
  await page.mouse.move(0, 0);
  await page.evaluate(() => document.fonts.ready);
  const bytes = await page.screenshot({ animations: "disabled", caret: "hide" });
  if (screenshotDir) {
    mkdirSync(screenshotDir, { recursive: true });
    writeFileSync(resolve(screenshotDir, `agent-collaboration-${label}.png`), bytes);
  }
  return bytes;
}

async function exerciseViewport(browser, viewport, mobile, label) {
  const context = await browser.newContext({ viewport, isMobile: mobile, hasTouch: mobile, deviceScaleFactor: 1, serviceWorkers: "block", reducedMotion: "reduce" });
  await context.addCookies([{ url: site, name: "mb_session", value: "agent-collaboration-fixture", httpOnly: true, secure: true }]);
  const page = await context.newPage();
  page.setDefaultTimeout(15000);
  const errors = [];
  const requests = [];
  let response = fixture;
  let denied = false;
  page.on("pageerror", err => errors.push(err.message));
  page.on("dialog", async dialog => { errors.push("Untrusted HTML executed a dialog"); await dialog.dismiss(); });
  try {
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
        if (path === "/api/me") return route.fulfill({ json: { display_name: "ArenaTester", provider: "google", games_played: 0, best_score: 0, average_score: 0, progress_scope: "fixture", is_dev: true } });
        if (path === "/api/games/status") return route.fulfill({ json: { games: [] } });
        if (path === "/api/dev/active-players") return route.fulfill({ json: { summary: { total_online: 1, playing: 0, hanging_out: 1, solo: 0, dual: 0, one_v_one: 0, desktop: 1, mobile: 0, tablet: 0 }, players: [], active_window_seconds: 90 } });
        if (path === "/api/dev/agent-collaboration") {
          requests.push({ method: request.method(), auth: request.headers()["authorization"] });
          return denied ? route.fulfill({ status: 403, json: { detail: "Developer access required." } }) : route.fulfill({ json: response });
        }
        if (path === "/api/dev/agent-management") {
          return route.fulfill({ json: { agents: [], ci: { paused: false, max_running: 3, revision: 0 }, roles: ["build", "fix", "ci", "review", "merge"], audit: [], server_time: ago(0), can_edit: true } });
        }
        return route.fulfill({ json: {} });
      }
      if (path === "/health") return route.fulfill({ json: { status: "ok" } });
      const file = resolve(web, path === "/" ? "index.html" : path.replace(/^\/+/, ""));
      if (!file.startsWith(web + sep) && file !== web) return route.fulfill({ status: 403 });
      try { return route.fulfill({ status: 200, contentType: MIME[extname(file)] || "application/octet-stream", body: readFileSync(file) }); }
      catch { return route.fulfill({ status: 404 }); }
    });
    await page.goto(site + "/", { waitUntil: "domcontentloaded" });
    await page.locator("#arena-developer").click();
    const prInbox = page.locator("#developer-tool-agent-communication");
    assert.match(await prInbox.innerText(), /PR Inbox/);
    const tool = page.locator("#developer-tool-agent-collaboration");
    await tool.waitFor();
    if (mobile) await tool.tap(); else await tool.click();
    const dialog = page.getByRole("dialog", { name: "Developer Agent Collaboration" });
    await dialog.locator('[data-work-request="10"]').waitFor();
    const requestPanel = dialog.getByRole("tabpanel", { name: "Work Requests" });
    const registryPanel = dialog.getByRole("tabpanel", { name: "Agent Registry" });
    assert.equal(await requestPanel.locator(".devac-work-card").count(), 5, label + ": all work shown");
    assert.equal(await registryPanel.isVisible(), false);
    assert.match(await requestPanel.innerText(), /Any qualified Build & Test agent/);
    assert.match(await requestPanel.innerText(), /Generation 2/);
    assert.equal(await requestPanel.locator('[data-work-request="12"] .devac-kind').first().innerText(), "Test (retired)");
    const expired = requestPanel.locator('[data-work-request="14"]');
    assert.match(await expired.innerText(), /Pending · Lease expired/);
    assert.match(await expired.innerText(), /Previous generation 3 expired/);
    assert.doesNotMatch(await expired.innerText(), /Executor/);
    assert.match(await expired.innerText(), /Fix permission is denied in Agent Management/);
    assert.match(await requestPanel.innerText(), /Blocked/);
    await assertLayout(dialog, label + " work requests");
    const initial = await screenshot(page, dialog, label + "-requests");

    // Touch on phones, mouse on desktop. Filter toggles are reversible.
    const pending = dialog.locator('[data-work-filter="pending"]');
    if (mobile) await pending.tap(); else await pending.click();
    assert.equal(await requestPanel.locator(".devac-work-card").count(), 2);
    const untrusted = requestPanel.locator('[data-work-request="11"] summary');
    await untrusted.click();
    assert.match(await requestPanel.innerText(), /<img src=x onerror=alert\(1\)>/);
    assert.equal(await requestPanel.locator("img").count(), 0, label + ": untrusted work text must be rendered as plain text");
    await untrusted.click();
    await pending.click();
    assert.equal(await requestPanel.locator(".devac-work-card").count(), 5);
    const results = dialog.locator('[data-work-filter="results"]');
    await results.click();
    assert.equal(await requestPanel.locator(".devac-work-card").count(), 2);
    const details = requestPanel.locator('[data-work-request="12"] summary');
    await details.click();
    assert.match(await requestPanel.innerText(), /Three unit tests failed/);
    await details.click();
    await results.click();

    // Keyboard movement selects the other tab and maintains one tabbable item.
    const workTab = dialog.getByRole("tab", { name: "Work Requests" });
    await workTab.focus();
    await workTab.press("ArrowRight");
    const registryTab = dialog.getByRole("tab", { name: "Agent Registry" });
    assert.equal(await registryTab.getAttribute("aria-selected"), "true");
    assert.equal(await registryTab.getAttribute("tabindex"), "0");
    assert.equal(await requestPanel.isVisible(), false);
    const grok = registryPanel.locator('[data-agent-id="2"]');
    await grok.waitFor();
    assert.equal(await registryPanel.locator(".devac-agent-card").count(), 3);
    assert.match(await registryPanel.innerText(), /2 active/);
    assert.equal(await registryPanel.locator('input[type="checkbox"]').count(), 0, label + ": Agent Collaboration must not duplicate editable checkboxes");
    assert.equal(await registryPanel.locator('[data-capability-row="test"]').count(), 0);
    assert.match(await grok.locator('[data-capability-row="build"]').innerText(), /Build & Test[\s\S]*Passed[\s\S]*Allowed[\s\S]*Active/);
    assert.match(await grok.locator('[data-capability-row="fix"]').innerText(), /Fix[\s\S]*Passed[\s\S]*Denied[\s\S]*Blocked/);
    assert.match(await registryPanel.locator('[data-agent-id="1"]').innerText(), /Docker access\s*× Failed/);
    assert.match(await registryPanel.locator('[data-agent-id="1"] [data-capability-row="build"]').innerText(), /Build & Test[\s\S]*Failed[\s\S]*Allowed[\s\S]*Blocked/);
    assert.match(await registryPanel.locator('[data-agent-id="3"]').innerText(), /Inactive[\s\S]*Disabled[\s\S]*No effective capabilities[\s\S]*24m ago/);
    const manageBtn = registryPanel.locator("[data-open-agent-management]");
    await manageBtn.waitFor();
    const manageBox = await manageBtn.boundingBox();
    assert.ok(manageBox && manageBox.height >= 44, label + ": Manage permissions target >= 44px");
    await assertLayout(dialog, label + " registry");
    const firstRegistry = await screenshot(page, dialog, label + "-registry");
    await workTab.click();
    await assertLayout(dialog, label + " work requests restored");
    // Visual roundtrip: deterministic state must paint identically when revisited.
    const restored = await screenshot(page, dialog, label + "-requests-restored");
    if (!initial.equals(restored)) {
      writeFileSync(`failure-agent-collaboration-${label}-requests-reference.png`, initial);
      writeFileSync(`failure-agent-collaboration-${label}-requests-restored.png`, restored);
      assert.fail(label + ": work request roundtrip screenshot changed");
    }
    await registryTab.click();
    const restoredRegistry = await screenshot(page, dialog, label + "-registry-restored");
    if (!firstRegistry.equals(restoredRegistry)) {
      writeFileSync(`failure-agent-collaboration-${label}-registry-reference.png`, firstRegistry);
      writeFileSync(`failure-agent-collaboration-${label}-registry-restored.png`, restoredRegistry);
      assert.fail(label + ": registry roundtrip screenshot changed");
    }
    // A refreshed server snapshot, not UI inference, determines capabilities and presence.
    response = { ...fixture, server_time: ago(-180), agents: fixture.agents.map(a => a.agent_id === 2 ? { ...a, availability: "inactive" } : a) };
    const refresh = dialog.getByRole("button", { name: "Refresh", exact: true });
    await refresh.click();
    await grok.locator('[data-tone="inactive"]').waitFor();
    assert.match(await registryPanel.innerText(), /1 active/);
    assert.match(await grok.innerText(), /3m ago/);
    denied = true;
    await refresh.click();
    await dialog.getByRole("alert").waitFor();
    assert.match(await dialog.innerText(), /Developer access required/);
    assert.equal(await dialog.locator(".devac-agent-card").count(), 0, label + ": access denial hides private registry data");
    denied = false;
    response = { ...fixture, agents: [], requests: [] };
    await dialog.getByRole("button", { name: "Refresh", exact: true }).click();
    await dialog.getByText("No agents have registered yet.").waitFor();
    await workTab.click();
    await dialog.getByText("No agent work requests yet.").waitFor();
    assert.ok(requests.length >= 4 && requests.every(r => r.method === "GET" && r.auth !== "Bearer cookie-session"), label + ": read-only cookie-aware API only");
    // Authorized navigation link opens Agent Management directly.
    await registryTab.click();
    const navBtn = registryPanel.locator("[data-open-agent-management]");
    if (mobile) await navBtn.tap(); else await navBtn.click();
    const mgmtDialog = page.getByRole("dialog", { name: "Developer Agent Management" });
    await mgmtDialog.waitFor();
    await mgmtDialog.getByRole("button", { name: "Back to Developer tools" }).click();
    await tool.waitFor();
    if (mobile) await tool.tap(); else await tool.click();
    await dialog.waitFor();
    // Back and close are separate. Escape dismisses the full-screen workspace.
    await dialog.getByRole("button", { name: "Back to Developer tools" }).click();
    await tool.waitFor();
    await tool.click();
    await dialog.getByText("No agent work requests yet.").waitFor();
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    await page.locator("#arena-developer").click();
    await tool.click();
    await dialog.waitFor();
    const close = dialog.getByRole("button", { name: "Close agent collaboration" });
    if (mobile) await close.tap(); else await close.click();
    await dialog.waitFor({ state: "hidden" });
    assert.deepEqual(errors, [], label + ": unexpected page errors or unsafe markup");
  } catch (error) {
    await page.screenshot({ path: `failure-agent-collaboration-${label}.png`, animations: "disabled" }).catch(() => {});
    throw error;
  } finally { await context.close(); }
}

const browser = await chromium.launch({ headless: true });
try {
  await exerciseViewport(browser, { width: 1280, height: 800 }, false, "desktop");
  await exerciseViewport(browser, { width: 390, height: 844 }, true, "phone");
  await exerciseViewport(browser, { width: 844, height: 390 }, true, "landscape");
  console.log("Agent Collaboration checks passed across desktop, phone, and landscape.");
} finally { await browser.close(); }
