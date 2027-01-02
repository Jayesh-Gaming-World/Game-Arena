// Agent Management #398: synthetic Developer sessions, explicit policy saves,
// revision fencing, access revocation and shadow-only review records. Backend
// tests separately verify authorization, configuration and claimed work.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { extname, resolve, sep } from "node:path";
const { chromium } = createRequire(import.meta.url)("playwright");
const { PNG } = createRequire(import.meta.url)("pngjs");
const web = resolve(import.meta.dirname, "../web");
const build = JSON.parse(readFileSync(resolve(web, "build-info.json"), "utf8"));
const site = "https://arena.test";
const screenshotDir = process.env.AGENT_COMM_SCREENSHOT_DIR || "";
const BASE = "/api/dev/agent-management";
const MIME = { ".html": "text/html; charset=utf-8", ".js": "application/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".json": "application/json; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png", ".webp": "image/webp", ".woff2": "font/woff2" };
const now = "2026-12-30T10:45:00Z";
const sha = "49b8a76a102aac6ecf9f4d74eb1e04759debdadc";
const fixture = {
  server_time: now,
  roles: ["build", "fix", "ci", "review", "merge"], can_edit: true,
  ci: { paused: false, max_running: 3, revision: 4, review_policy: "shadow_only", review_policy_activated_at: null }, audit: [],
  agents: [
    { agent_id: 1, login: "vsundramurthy", actor: "chatgpt", environment: "local", repo_access: true, workspace_write: true, docker_access: true, capabilities: ["build", "fix"], roles: ["ci"], effective_roles: ["ci"], enabled: true, maintainer: true, approved: true, concurrency_limit: 1, config_revision: 5, availability: "available", last_active_at: "2026-12-30T10:44:48Z" },
    { agent_id: 2, login: "vsundramurthy", actor: "grok-bot", environment: "local", repo_access: true, workspace_write: true, docker_access: false, capabilities: [], roles: [], effective_roles: [], enabled: true, maintainer: false, approved: true, concurrency_limit: 2, config_revision: 1, availability: "busy", last_active_at: "2026-12-30T10:44:54Z" },
    { agent_id: 3, login: "example-long-contributor-name", actor: "example-long-actor-name", environment: "cloud", repo_access: false, workspace_write: false, docker_access: false, capabilities: [], roles: ["build"], effective_roles: [], enabled: false, maintainer: false, approved: false, concurrency_limit: 1, config_revision: 3, availability: "inactive", last_active_at: "2026-12-30T10:10:00Z" },
  ],
  review_history: { mode: "shadow_only", review_currency: "historical_only", notice: "Historical only", reviews: [
    { pr_number: 398, feedback_id: 398, head_sha: sha, owner_login: "example", owner_actor: "chatgpt", reviewer_login: "reviewer", reviewer_actor: "grok-bot", reviewer_environment: "local", reviewer_agent_id: 7, generation: 2, state: "verdict_submitted", policy_mode: "shadow_only", verdict: "approved", findings: "<img src=x onerror=alert(1)> Reviewed exact candidate; no blocking findings.", ci_run_id: 20, observed_at: now, claimed_at: now, submitted_at: now, lease_expires_at: null },
  ] },
};

async function assertLayout(dialog, label) {
  const info = await dialog.evaluate(el => {
    const box = node => { const rect = node.getBoundingClientRect(); return { x: rect.x, y: rect.y, w: rect.width, h: rect.height }; };
    const header = [...el.querySelectorAll(".devam-header h1,.devam-header button")].map(box);
    const cards = [...el.querySelectorAll(".devam-card")].map(box);
    const controls = [...el.querySelectorAll(".devam-actions button,.devam-role,.devam-field input,.devam-switch")].map(box);
    const clipped = [...el.querySelectorAll(".devam-ident,.devam-role,.devam-field,.devam-agent-meta dd,.devam-review")].some(node => node.scrollWidth - node.clientWidth > 2);
    return { width: el.clientWidth, overflow: el.scrollWidth - el.clientWidth, clipped, header, cards, controls };
  });
  assert.ok(info.overflow <= 2 && !info.clipped, `${label}: overflow ${JSON.stringify(info)}`);
  for (const group of [info.header, info.cards, info.controls]) {
    for (const rect of group) assert.ok(rect.x >= -1 && rect.x + rect.w <= info.width + 1, `${label}: outside viewport`);
    for (let i = 0; i < group.length; i++) for (let j = i + 1; j < group.length; j++) {
      const a = group[i], b = group[j];
      const overlap = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x) > 1 && Math.min(a.y + a.h,b.y+b.h) - Math.max(a.y,b.y) > 1;
      assert.equal(overlap, false, `${label}: overlapping layout`);
    }
  }
  assert.ok(info.controls.every(r => r.h >= 44 || r.h >= 43.8), `${label}: touch target too small`);
}
async function shot(page, dialog, label) {
  await dialog.evaluate(el => { el.scrollTop = 0; if (document.activeElement instanceof HTMLElement) document.activeElement.blur(); });
  await page.mouse.move(0,0);
  await page.evaluate(() => document.fonts.ready);
  const bytes = await page.screenshot({ animations: "disabled", caret: "hide" });
  if (screenshotDir) { mkdirSync(screenshotDir, { recursive: true }); writeFileSync(resolve(screenshotDir, `agent-management-${label}.png`), bytes); }
  return bytes;
}
// Chromium can re-rasterize edges by a few channel values after keyboard focus.
// Keep both a strict per-channel bound and a tiny total pixel budget; a changed
// checkbox, layout or focus outline must still fail the visual comparison.
function samePaint(initial, restored) {
  const a = PNG.sync.read(initial), b = PNG.sync.read(restored);
  if (a.width !== b.width || a.height !== b.height) return false;
  let changed = 0;
  const budget = Math.ceil(a.width * a.height * 0.0002);
  for (let i = 0; i < a.data.length; i += 4) {
    const delta = Math.max(...[0, 1, 2, 3].map(c => Math.abs(a.data[i + c] - b.data[i + c])));
    if (delta > 8 || (delta && ++changed > budget)) return false;
  }
  return true;
}
async function exercise(browser, viewport, mobile, label) {
  const context = await browser.newContext({ viewport, isMobile: mobile, hasTouch: mobile, deviceScaleFactor: 1, serviceWorkers: "block", reducedMotion: "reduce" });
  await context.addCookies([{ url: site, name: "mb_session", value: "agent-management-fixture", httpOnly: true, secure: true }]);
  const page = await context.newPage();
  page.setDefaultTimeout(15000);
  let response = structuredClone(fixture), denied = false, conflict = false;
  const writes = [], errors = [];
  page.on("pageerror", error => errors.push(error.message));
  page.on("dialog", async dialog => { errors.push("Untrusted review executed a dialog"); await dialog.dismiss(); });
  try {
    await page.addInitScript(() => {
      localStorage.setItem("mini-basketball-name", "ArenaTester");
      localStorage.setItem("arena-continue-as-guest", "1");
      localStorage.setItem("mini-basketball-cookie-choice", "declined");
    });
    await page.route("**/*", async route => {
      const request = route.request(); const url = new URL(request.url()); const path = url.pathname;
      if (url.origin !== site) return route.abort();
      if (path.startsWith("/api/")) {
        if (path === "/api/version") return route.fulfill({ json: build });
        if (path === "/api/me") return route.fulfill({ json: { display_name: "ArenaTester", provider: "google", games_played: 0, best_score: 0, average_score: 0, progress_scope: "fixture", is_dev: true } });
        if (path === "/api/games/status") return route.fulfill({ json: { games: [] } });
        if (path === "/api/dev/active-players") return route.fulfill({ json: { summary: { total_online: 1, playing: 0, hanging_out: 1, solo: 0, dual: 0, one_v_one: 0, desktop: 1, mobile: 0, tablet: 0 }, players: [], active_window_seconds: 90 } });
        if (path === BASE || path.startsWith(BASE + "/")) {
          if (request.headers()["authorization"] === "Bearer cookie-session") return route.fulfill({ status: 401, json: { detail: "Wrong session marker" } });
          if (denied) return route.fulfill({ status: 403, json: { detail: "Developer access required" } });
          if (path === BASE && request.method() === "GET") return route.fulfill({ json: response });
          if (request.method() !== "PUT") return route.fulfill({ status: 405, json: { detail: "Use PUT" } });
          const body = request.postDataJSON(); writes.push({ path, body });
          if (conflict) { conflict = false; response.agents[0].config_revision++; return route.fulfill({ status: 409, json: { detail: "Stale revision" } }); }
          if (path === `${BASE}/ci-settings`) {
            assert.equal(body.revision, response.ci.revision);
            const old = response.ci;
            const activated = body.review_policy === "distributed_enforced"
              ? (old.review_policy === "distributed_enforced" ? old.review_policy_activated_at : now) : null;
            response.ci = { ...body, revision: old.revision + 1, review_policy_activated_at: activated };
            response.review_history.mode = body.review_policy;
            response.audit.push({ event_id: writes.length, actor_user_id: 123, event: "ci_configured", agent_id: null, old, new: response.ci, created_at: now });
          } else {
            const agent = response.agents.find(a => path === `${BASE}/agents/${a.agent_id}`);
            assert.ok(agent); assert.equal(agent.config_revision, body.revision);
            const old = { enabled: agent.enabled, roles: agent.roles, concurrency_limit: agent.concurrency_limit, revision: agent.config_revision };
            agent.roles = body.roles; agent.enabled = body.enabled; agent.concurrency_limit = body.concurrency_limit; agent.config_revision++;
            agent.effective_roles = agent.enabled ? body.roles : [];
            response.audit.push({ event_id: writes.length, actor_user_id: 123, event: "agent_configured", agent_id: agent.agent_id, old, new: { ...body, revision: agent.config_revision }, created_at: now });
          }
          return route.fulfill({ json: response });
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
    assert.match(await page.locator("#developer-tool-agent-communication").innerText(), /PR Inbox/);
    assert.match(await page.locator("#developer-tool-agent-collaboration").innerText(), /Agent Collaboration/);
    const tool = page.locator("#developer-tool-agent-management");
    if (mobile) await tool.tap(); else await tool.click();
    const dialog = page.getByRole("dialog", { name: "Developer Agent Management" });
    const card = dialog.locator('[data-agent-id="1"]'); await card.waitFor();
    const ci = dialog.getByRole("form", { name: "CI coordinator policy" });
    assert.equal(await dialog.locator(".devam-agent").count(), 3);
    assert.match(await dialog.innerText(), /Official GitHub App review and protected-file approvals remain required/);
    assert.match(await card.innerText(), /Detected capabilities\s*Build & Test\s*Fix\s*Effective roles\s*CI/);
    const buildRole = card.getByRole("checkbox", { name: "Build & Test", exact: true });
    assert.equal(await buildRole.isChecked(), false);
    assert.equal(await card.getByRole("checkbox", { name: "Fix", exact: true }).isEnabled(), true);
    assert.equal(await dialog.getByRole("checkbox", { name: /^Test\b/ }).count(), 0);
    const withoutDocker = dialog.locator('[data-agent-id="2"]');
    assert.equal(await withoutDocker.getByRole("checkbox", { name: "Build & Test Unavailable" }).isDisabled(), true);
    assert.equal(await withoutDocker.getByRole("checkbox", { name: "Fix Unavailable" }).isDisabled(), true);
    assert.equal(await dialog.locator('[data-agent-id="2"]').getByRole("checkbox", { name: "Review Unavailable" }).isDisabled(), true);
    assert.equal(await dialog.locator('[data-agent-id="3"]').getByLabel("Enabled", { exact: true }).isDisabled(), true);
    await assertLayout(dialog, label);
    const initial = await shot(page, dialog, label + "-initial");
    // Unsaved configuration changes can be reset; no network writes.
    const review = card.getByRole("checkbox", { name: "Review", exact: true });
    if (mobile) await review.tap(); else { await review.focus(); await page.keyboard.press("Space"); }
    assert.equal(await review.isChecked(), true);
    await card.getByRole("button", { name: "Reset" }).click();
    assert.equal(await review.isChecked(), false);
    const restored = await shot(page, dialog, label + "-restored");
    if (!samePaint(initial, restored)) {
      writeFileSync(`failure-agent-management-${label}-initial.png`, initial);
      writeFileSync(`failure-agent-management-${label}-restored.png`, restored);
      assert.fail(label + ": reset did not restore visual state");
    }
    assert.equal(writes.length, 0);
    await buildRole.check();
    await review.check();
    await card.getByLabel("Concurrency limit").fill("11");
    assert.equal(await card.getByRole("button", { name: "Save agent" }).isDisabled(), true);
    await card.getByLabel("Concurrency limit").fill("2");
    await card.getByRole("button", { name: "Save agent" }).click();
    await dialog.getByText("Saved vsundramurthy (chatgpt).").waitFor();
    assert.deepEqual(writes[0], { path: `${BASE}/agents/1`, body: { roles: ["build", "ci", "review"], enabled: true, concurrency_limit: 2, revision: 5 } });
    assert.match(await card.innerText(), /Effective roles\s*Build & Test\s*CI\s*Review/);
    const pause = ci.getByLabel("Request pause of normal CI admissions");
    await pause.check(); await ci.getByLabel("Max running PRs").fill("2");
    await ci.getByRole("button", { name: "Save CI settings" }).click();
    await dialog.getByText("CI settings saved.").waitFor();
    assert.deepEqual(writes[1], { path: `${BASE}/ci-settings`, body: { paused: true, max_running: 2, revision: 4, review_policy: "shadow_only" } });
    assert.match(await ci.innerText(), /Pause requested/);
    assert.equal(await dialog.locator(".devam-audit li").count(), 2);
    const shadow = dialog.locator('[data-review-pr="398"]');
    assert.match(await shadow.innerText(), /Approved \(shadow\)/);
    assert.match(await shadow.innerText(), new RegExp(sha.slice(0, 12)));
    await shadow.getByText("Review findings", { exact: true }).click();
    assert.match(await shadow.innerText(), /<img src=x onerror=alert\(1\)>/);
    assert.equal(await shadow.locator("img").count(), 0);
    // Policy saves use the current revision. Historical shadow evidence stays
    // shadow-only even in the synthetic enforced policy, and rollback is explicit.
    const policy = ci.getByLabel("Review verdict policy");
    assert.equal(await policy.inputValue(), "shadow_only");
    await policy.selectOption("distributed_enforced");
    await ci.getByRole("button", { name: "Save CI settings" }).click();
    await dialog.getByText("Distributed enforced", { exact: true }).waitFor();
    assert.deepEqual(writes[2], { path: `${BASE}/ci-settings`, body: { paused: true, max_running: 2, revision: 5, review_policy: "distributed_enforced" } });
    assert.match(await dialog.innerText(), /Distributed review verdicts require an exact-head CI merge reservation/);
    assert.match(await shadow.innerText(), /Approved \(shadow\)/);
    assert.equal(response.ci.review_policy_activated_at, now);
    await policy.selectOption("shadow_only");
    await ci.getByRole("button", { name: "Save CI settings" }).click();
    await dialog.getByText("Shadow only", { exact: true }).waitFor();
    assert.deepEqual(writes[3], { path: `${BASE}/ci-settings`, body: { paused: true, max_running: 2, revision: 6, review_policy: "shadow_only" } });
    assert.equal(response.ci.review_policy_activated_at, null);
    assert.match(await dialog.innerText(), /Official GitHub App review and protected-file approvals remain required/);
    assert.equal(await dialog.locator(".devam-audit li").count(), 4);
    // Revision conflicts fail closed until refresh and explicit reset; no automatic retry.
    await review.uncheck(); conflict = true;
    await card.getByRole("button", { name: "Save agent" }).click();
    await dialog.getByRole("alert").waitFor();
    assert.match(await dialog.getByRole("alert").innerText(), /Settings changed on the server/);
    assert.equal(await review.isChecked(), false);
    await dialog.getByRole("button", { name: "Refresh", exact: true }).click();
    await card.getByText("The server configuration changed. Reset this draft before editing.").waitFor();
    assert.equal(await card.getByRole("button", { name: "Save agent" }).isDisabled(), true);
    await card.getByRole("button", { name: "Reset" }).click();
    assert.equal(await review.isChecked(), true);
    assert.equal(writes.length, 5);
    // Revoked session clears private data and edit controls; read-only sessions cannot mutate.
    denied = true; await dialog.getByRole("button", { name: "Refresh", exact: true }).click();
    await dialog.getByRole("alert").waitFor();
    assert.equal(await dialog.locator(".devam-agent").count(), 0);
    denied = false; response.can_edit = false;
    await dialog.getByRole("button", { name: "Refresh", exact: true }).click();
    await card.waitFor(); assert.equal(await review.isDisabled(), true);
    assert.equal(await pause.isDisabled(), true);
    assert.equal(await policy.isDisabled(), true);
    await dialog.getByRole("button", { name: "Back to Developer tools" }).click();
    await tool.waitFor(); await tool.click(); await dialog.waitFor();
    await page.keyboard.press("Escape"); await dialog.waitFor({ state: "hidden" });
    await page.locator("#arena-developer").click(); await tool.click(); await dialog.waitFor();
    const close = dialog.getByRole("button", { name: "Close agent management" });
    if (mobile) await close.tap(); else await close.click(); await dialog.waitFor({ state: "hidden" });
    assert.deepEqual(errors, [], label + ": untrusted content or page errors");
  } catch (error) { await page.screenshot({ path: `failure-agent-management-${label}.png`, animations: "disabled" }).catch(() => {}); throw error; }
  finally { await context.close(); }
}
const browser = await chromium.launch({ headless: true });
try {
  await exercise(browser, { width: 1280, height: 800 }, false, "desktop");
  await exercise(browser, { width: 390, height: 844 }, true, "phone");
  await exercise(browser, { width: 844, height: 390 }, true, "landscape");
  console.log("Agent Management checks passed across desktop, phone, and landscape.");
} finally { await browser.close(); }
