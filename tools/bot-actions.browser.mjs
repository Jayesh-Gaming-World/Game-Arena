// Developer > Bot Actions (Agent Communication catalog, Feedback #299) across desktop (1280x800),
// mobile (390x844), and landscape (844x390). Checks layout overlap/clipping with assertLayout.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdirSync, readFileSync } from "node:fs";
import { extname, resolve, sep } from "node:path";

const { chromium } = createRequire(import.meta.url)("playwright");
const web = resolve(import.meta.dirname, "../web");
const build = JSON.parse(readFileSync(resolve(web, "build-info.json"), "utf8"));
const site = "https://arena.test";
const screenshotDir = process.env.BOT_ACTIONS_SCREENSHOT_DIR || "";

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

const ago = (minutes) => new Date(Date.now() - minutes * 60_000).toISOString();
const action = (action_id, bot_type, category, category_label, title, rules, publisher_actor) => ({
  action_id, bot_type, category, category_label, title, description: title + " description.", rules,
  approver: bot_type === "admin" ? "Admin bots (queue manager, grok-bot)" : "Offered by the publishing contributor bot",
  publisher_actor, publisher_login: null, builtin: bot_type === "admin", updated_at: ago(60),
});
const fixture = {
  categories: [
    { category_id: "general_update_sharing", label: "General update sharing", description: "", builtin: true },
    { category_id: "ci_reruns", label: "CI reruns", description: "", builtin: true },
    { category_id: "vercel_deploys", label: "Vercel deploys", description: "", builtin: true },
    { category_id: "ci_queue_priority", label: "CI queue/priority", description: "", builtin: true },
    { category_id: "pr_lifecycle", label: "PR lifecycle", description: "", builtin: true },
    { category_id: "admin_handoffs", label: "Admin-only handoffs", description: "", builtin: true },
  ],
  actions: [
    action("ci_rerun_infra", "admin", "ci_reruns", "CI reruns", "Infra-only CI rerun", "Once per head SHA, failed job only.", "grok-bot"),
    action("set_priority_label", "admin", "ci_queue_priority", "CI queue/priority", "Set priority:high or priority:critical", "Dependency order.", "grok-bot"),
    action("vercel_rollback", "admin", "vercel_deploys", "Vercel deploys", "Roll back a Vercel deployment", "Logged with reason.", "grok-bot"),
    action("mark_ready_or_merge", "admin", "pr_lifecycle", "PR lifecycle", "Mark ready or merge a PR", "All checks must pass.", "grok-bot"),
    action("protected_file_change", "admin", "admin_handoffs", "Admin-only handoffs", "Change a protected file (e.g. AGENTS.md policy activation)", "Request via bot communication MCP.", "grok-bot"),
    action("chatgpt_overall_status", "contributor", "general_update_sharing", "General update sharing", "Overall status for chatgpt", "", "chatgpt"),
  ],
  bots: [
    { actor: "grok-bot", owner_login: "jayeshvenkat", bot_type: "admin", updated_at: ago(30) },
    { actor: "chatgpt", owner_login: "second-writer", bot_type: "contributor", updated_at: ago(20) },
  ],
  requests: [
    {
      request_id: 7, action_id: "ci_rerun_infra", action_title: "Infra-only CI rerun", category: "ci_reruns",
      requester_login: "second-writer", requester_actor: "chatgpt", requester_bot_type: "contributor",
      pr_number: 296, head_sha: "0fd335ad2ca02ca6a3d7c54a068a42693740d81f", run_id: 52399102424, job: "security",
      failure_kind: "infra", reason: "Runner lost communication before tests ran", details: "", status: "accepted",
      decision_reason: "Logs confirm lost runner", decided_by_login: "jayeshvenkat", created_at: ago(40), updated_at: ago(10),
      audit: [
        { from_status: null, to_status: "pending", actor_login: "second-writer", actor_bot_type: "contributor", note: "Runner lost communication before tests ran", created_at: ago(40) },
        { from_status: "pending", to_status: "accepted", actor_login: "jayeshvenkat", actor_bot_type: "admin", note: "Logs confirm lost runner", created_at: ago(10) },
      ],
    },
    {
      request_id: 6, action_id: "set_priority_label", action_title: "Set priority:high or priority:critical", category: "ci_queue_priority",
      requester_login: "vsundramurthy", requester_actor: "claude", requester_bot_type: "contributor",
      pr_number: 292, head_sha: null, run_id: null, job: null, failure_kind: null, reason: "Blocks feedback closure",
      details: "", status: "pending", decision_reason: null, decided_by_login: null, created_at: ago(15), updated_at: ago(15),
      audit: [{ from_status: null, to_status: "pending", actor_login: "vsundramurthy", actor_bot_type: "contributor", note: "Blocks feedback closure", created_at: ago(15) }],
    },
  ],
  request_counts: { pending: 1, accepted: 1, done: 0, declined: 0 },
  generated_at: new Date().toISOString(),
};

function noCollision(a, b) {
  return !(a.x < b.x + b.width - 1 && b.x < a.x + a.width - 1 &&
    a.y < b.y + b.height - 1 && b.y < a.y + a.height - 1);
}
// Same overlap/clipping checks as the Git Workflow UI suite.
async function assertLayout(page, monitor, label) {
  const horizontal = await monitor.evaluate(el => ({
    width: el.clientWidth, scrollWidth: el.scrollWidth,
    viewport: innerWidth, document: document.documentElement.scrollWidth,
  }));
  assert.ok(horizontal.scrollWidth <= horizontal.width + 1 && horizontal.document <= horizontal.viewport + 1,
    label + " page clips horizontally: " + JSON.stringify(horizontal));
  const selector = "button, [role=button], input, select";
  const controls = await monitor.locator(selector).evaluateAll(nodes => nodes
    .filter(n => n.getBoundingClientRect().height > 0 && getComputedStyle(n).visibility !== "hidden")
    .map(n => {
      const r = n.getBoundingClientRect();
      let top = Math.max(0, r.top), bottom = Math.min(innerHeight, r.bottom);
      for (let p = n.parentElement; p; p = p.parentElement) {
        if (/auto|scroll|hidden|clip/.test(getComputedStyle(p).overflowY)) {
          const bounds = p.getBoundingClientRect();
          top = Math.max(top, bounds.top); bottom = Math.min(bottom, bounds.bottom);
        }
      }
      return { x: r.x, y: r.y, width: r.width, height: r.height, top, bottom,
        label: n.getAttribute("aria-label") || n.textContent || n.name };
    }));
  for (const control of controls) {
    assert.ok(control.x >= -1 && control.x + control.width <= page.viewportSize().width + 1,
      label + " clipped horizontal control " + JSON.stringify(control));
    assert.ok(control.width > 0 && control.height > 0, label + " collapsed control");
  }
  const onScreen = controls.filter(c => c.bottom > c.top + 1)
    .map(c => ({ ...c, y: c.top, height: c.bottom - c.top }));
  for (let i = 0; i < onScreen.length; ++i) for (let j = i + 1; j < onScreen.length; ++j) {
    assert.ok(noCollision(onScreen[i], onScreen[j]), label + " overlapping controls: " +
      JSON.stringify([onScreen[i], onScreen[j]]));
  }
  for (const control of await monitor.locator(selector).all()) {
    if (!await control.isVisible()) continue;
    if (await control.evaluate(n => n.tagName === "BUTTON")) {
      assert.ok(await control.evaluate(n => n.scrollWidth <= n.clientWidth + 1),
        label + " button contents clipped: " + await control.innerText());
    }
  }
  // Cards and headings must not spill outside the panel or be clipped by it.
  const spill = await monitor.evaluate(el => {
    const box = el.getBoundingClientRect();
    return Array.from(el.querySelectorAll(".devba-card, .devba-card-head, h1, h2"))
      .filter(n => { const r = n.getBoundingClientRect(); return r.width > 0 && (r.left < box.left - 1 || r.right > box.right + 1 || n.scrollWidth > n.clientWidth + 1); })
      .map(n => (n.textContent || "").trim().slice(0, 40));
  });
  assert.deepEqual(spill, [], label + " clipped cards or headings: " + JSON.stringify(spill));
}

async function screenshot(page, name) {
  if (!screenshotDir) return;
  mkdirSync(screenshotDir, { recursive: true });
  await page.screenshot({ path: resolve(screenshotDir, name + ".png") });
}

async function exerciseViewport(browser, viewport, mobile, label) {
  const context = await browser.newContext({
    viewport, isMobile: mobile, hasTouch: mobile, deviceScaleFactor: 1,
    serviceWorkers: "block", reducedMotion: "reduce",
  });
  await context.addCookies([{ url: site, name: "mb_session", value: "bot-actions-fixture", httpOnly: true, secure: true }]);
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
    const url = new URL(route.request().url());
    if (url.origin !== site) return route.abort();
    const path = url.pathname;
    if (path.startsWith("/api/")) {
      if (path === "/api/version") return route.fulfill({ json: build });
      if (path === "/api/me") return route.fulfill({ json: { display_name: "ArenaTester", provider: "google", games_played: 0, best_score: 0, average_score: 0, progress_scope: "fixture", is_dev: true } });
      if (path === "/api/games/status") return route.fulfill({ json: { games: [] } });
      if (path === "/api/dev/active-players") return route.fulfill({ json: { summary: { total_online: 1, playing: 0, hanging_out: 1, solo: 0, dual: 0, one_v_one: 0, desktop: 1, mobile: 0, tablet: 0 }, players: [], active_window_seconds: 90 } });
      if (path === "/api/dev/agent-communication/actions") return route.fulfill({ json: fixture });
      return route.fulfill({ json: {} });
    }
    if (path === "/health") return route.fulfill({ json: { status: "ok" } });
    const file = resolve(web, path === "/" ? "index.html" : path.replace(/^\/+/, ""));
    if (!file.startsWith(web + sep) && file !== web) return route.fulfill({ status: 403 });
    try {
      return route.fulfill({ status: 200, contentType: MIME[extname(file)] || "application/octet-stream", body: readFileSync(file) });
    } catch {
      return route.fulfill({ status: 404 });
    }
  });

  await page.goto(site + "/", { waitUntil: "domcontentloaded" });
  await page.getByRole("button", { name: /developer/i }).first().click();
  await page.getByRole("button", { name: "Bot Actions", exact: true }).first().click();
  const dialog = page.getByRole("dialog", { name: "Developer Agent Communication: Bot Actions" });
  await dialog.waitFor();
  await dialog.locator(".devba-card").first().waitFor();

  assert.equal(await dialog.locator(".devba-card").count(), 6, label + " catalog lists every action");
  const catalogText = await dialog.innerText();
  for (const text of ["Admin actions", "Contributor actions", "Infra-only CI rerun", "Overall status for chatgpt", "grok-bot (admin)", "chatgpt (contributor)", "Admin-only handoffs"]) {
    assert.ok(catalogText.includes(text), label + " catalog missing " + text);
  }
  await assertLayout(page, dialog, label + " catalog");
  await screenshot(page, "bot-actions-" + label + "-catalog");

  await dialog.getByRole("button", { name: "CI reruns", exact: true }).click();
  await page.waitForFunction(() => document.querySelectorAll(".devba-card").length === 1);
  await assertLayout(page, dialog, label + " category filter");
  await dialog.getByRole("button", { name: "All categories", exact: true }).click();
  await page.waitForFunction(() => document.querySelectorAll(".devba-card").length === 6);

  await dialog.getByRole("tab", { name: "Requests" }).click();
  await dialog.locator(".devba-request").first().waitFor();
  assert.equal(await dialog.locator(".devba-request").count(), 2, label + " lists requests");
  await dialog.locator(".devba-request-toggle").first().click();
  const audit = dialog.locator(".devba-audit");
  await audit.waitFor();
  const auditText = await audit.innerText();
  assert.ok(auditText.includes("pending → accepted") && auditText.includes("Logs confirm lost runner"),
    label + " audit trail missing: " + auditText);
  await assertLayout(page, dialog, label + " requests");
  await screenshot(page, "bot-actions-" + label + "-requests");

  await dialog.getByRole("button", { name: /^pending/ }).click();
  await page.waitForFunction(() => document.querySelectorAll(".devba-request").length === 1);
  await assertLayout(page, dialog, label + " status filter");

  await dialog.getByRole("button", { name: "← Developer" }).click();
  await page.getByRole("button", { name: "Bot Actions", exact: true }).first().waitFor();

  assert.deepEqual(errors, [], label + " had uncaught page errors: " + errors.join("; "));
  await context.close();
}

const browser = await chromium.launch({ headless: true });
try {
  await exerciseViewport(browser, { width: 1280, height: 800 }, false, "desktop");
  await exerciseViewport(browser, { width: 390, height: 844 }, true, "mobile");
  await exerciseViewport(browser, { width: 844, height: 390 }, true, "landscape");
  console.log("Bot Actions UI checks passed across desktop, mobile, and landscape.");
} finally {
  await browser.close();
}
