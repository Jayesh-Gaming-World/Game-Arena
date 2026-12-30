// Developer > Agent Skillset UI verification across desktop (1280x800), mobile (390x844), and landscape (844x390).
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdirSync, readFileSync } from "node:fs";
import { extname, resolve, sep } from "node:path";
import { gameCatalog } from "./game-catalog-fixture.mjs";

const { chromium } = createRequire(import.meta.url)("playwright");
const web = resolve(import.meta.dirname, "../web");
const build = JSON.parse(readFileSync(resolve(web, "build-info.json"), "utf8"));
const site = "https://arena.test";
const screenshotDir = process.env.AGENT_SKILLSET_SCREENSHOT_DIR || "";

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

const CAPS = {
  approved_contributor: ["Approved contributor", "runtime_checked"],
  feedback_mcp: ["Feedback MCP", "runtime_checked"],
  bot_collab_mcp: ["Bot Collaboration MCP", "runtime_checked"],
  maintainer_review_role: ["Maintainer review role", "runtime_checked"],
  github_pr_write: ["GitHub PR write", "admin_attested"],
  github_actions_write: ["GitHub Actions write", "admin_attested"],
  browser_visual_verify: ["Browser visual verification", "admin_attested"],
};

const SKILLS = [
  ["separate-pr-per-feedback", "Separate PR per feedback", "pr_review", "PR Review", ["approved_contributor", "feedback_mcp", "github_pr_write"]],
  ["pr-review-auto-merge", "PR review and auto-merge", "pr_review", "PR Review", ["approved_contributor", "github_pr_write", "feedback_mcp", "maintainer_review_role"]],
  ["post-merge-visual-verification", "Post-merge visual verification", "verification", "Verification", ["approved_contributor", "feedback_mcp", "browser_visual_verify"]],
  ["github-runner-queue-management", "GitHub runner queue management", "ci_cd", "CI / CD", ["approved_contributor", "github_actions_write", "github_pr_write"]],
  ["bot-collaboration-inquiries", "Bot collaboration inquiries", "collaboration", "Collaboration", ["approved_contributor", "bot_collab_mcp"]],
  ["require-feedback-item-for-all-work", "Require feedback item for all work", "operations", "Operations", ["approved_contributor", "feedback_mcp"]],
].map(([id, name, category, category_label, required_capabilities]) => ({
  id, name, category, category_label, required_capabilities,
  description: name + " workflow for Game Arena agents.",
  portable: true, created_at: null, updated_at: null,
}));

function check(key, status, notes) {
  const [label, provenance] = CAPS[key];
  return {
    key, label, provenance, status,
    detail: notes || (status === "granted" ? "Granted." : status === "missing" ? "Missing." : "Not attested yet."),
    remediation: status === "granted" ? null : "Grant " + label + " to this agent, then mark it granted here.",
    attested_by: null, attested_at: null,
  };
}

// In-memory fixture state, reset per viewport, mutated by the write routes.
function createState() {
  return {
    bots: [
      { bot_key: "jayeshvenkat/grok-bot", login: "jayeshVenkat", actor: "grok-bot", role: "owner", status: "active",
        skills: SKILLS.map((s) => s.id), grants: {} },
      { bot_key: "vsundramurthy/chatgpt", login: "vsundramurthy", actor: "chatgpt", role: "contributor", status: "active",
        skills: ["separate-pr-per-feedback", "pr-review-auto-merge"], grants: { github_pr_write: "granted" } },
      { bot_key: "y3shw8nth/claude", login: "y3shw8nth", actor: "claude", role: "contributor", status: "active",
        skills: [], grants: {} },
    ],
    skills: SKILLS.map((s) => ({ ...s })),
  };
}

function runtimeStatus(bot, key) {
  if (key === "maintainer_review_role") return bot.role === "owner" ? "granted" : "missing";
  return bot.status === "active" ? "granted" : "missing";
}

function capFor(bot, key) {
  const provenance = CAPS[key][1];
  if (provenance === "runtime_checked") return check(key, runtimeStatus(bot, key));
  return check(key, bot.grants[key] || "unknown");
}

function readiness(caps) {
  if (caps.some((c) => c.status === "missing")) return "blocked";
  if (caps.some((c) => c.status === "unknown")) return "partial";
  return "ready";
}

function overview(state) {
  const totals = { ready: 0, partial: 0, blocked: 0 };
  const counts = Object.fromEntries(state.skills.map((s) => [s.id, { assigned_count: 0, ready_count: 0, partial_count: 0, blocked_count: 0 }]));
  const bots = state.bots.map((bot) => {
    const assignments = state.skills.filter((s) => bot.skills.includes(s.id)).map((s) => {
      const caps = s.required_capabilities.map((k) => capFor(bot, k));
      const r = readiness(caps);
      totals[r] += 1;
      counts[s.id].assigned_count += 1;
      counts[s.id][r + "_count"] += 1;
      return {
        skill_id: s.id, name: s.name, category: s.category, category_label: s.category_label,
        assigned_by: "system", assigned_at: null, readiness: r, capabilities: caps,
        missing_capabilities: caps.filter((c) => c.status === "missing").map((c) => c.key),
        unknown_capabilities: caps.filter((c) => c.status === "unknown").map((c) => c.key),
      };
    });
    const order = { blocked: 0, partial: 1, ready: 2 };
    return {
      bot_key: bot.bot_key, login: bot.login, actor: bot.actor, label: bot.login + " / " + bot.actor,
      account_role: bot.role, account_status: bot.status, sources: ["fixture"],
      readiness: assignments.length ? assignments.map((a) => a.readiness).sort((a, b) => order[a] - order[b])[0] : "none",
      assignments,
      unassigned_skill_ids: state.skills.filter((s) => !bot.skills.includes(s.id)).map((s) => s.id),
      capabilities: Object.keys(CAPS).map((k) => capFor(bot, k)),
    };
  });
  return {
    generated_at: new Date().toISOString(),
    summary: {
      total_skills: state.skills.length, tracked_bots: bots.length,
      total_assignments: totals.ready + totals.partial + totals.blocked,
      ready_assignments: totals.ready, partial_assignments: totals.partial, blocked_assignments: totals.blocked,
      access_gaps: totals.partial + totals.blocked,
    },
    categories: [
      { id: "ci_cd", label: "CI / CD" }, { id: "pr_review", label: "PR Review" }, { id: "verification", label: "Verification" },
      { id: "collaboration", label: "Collaboration" }, { id: "operations", label: "Operations" },
    ],
    capabilities: Object.entries(CAPS).map(([key, [label, provenance]]) => ({ key, label, provenance, description: label, toggleable: provenance === "admin_attested" })),
    maintainer_mailbox_configured: true,
    skills: state.skills.map((s) => ({ ...s, ...counts[s.id] })),
    bots,
  };
}

async function assertHeaderAndLayoutClean(page, label) {
  const report = await page.evaluate(() => {
    const dlg = document.querySelector(".devsk");
    const heading = document.querySelector(".devsk .devfb-heading");
    const items = heading
      ? Array.from(heading.querySelectorAll(":scope > button, :scope > h1, :scope > .devfb-count, .devsk-controls > button, .devsk-tabs"))
          .map((el) => {
            const r = el.getBoundingClientRect();
            return { text: (el.textContent || "").trim().slice(0, 28), left: Math.round(r.left), right: Math.round(r.right), top: Math.round(r.top), bottom: Math.round(r.bottom), width: Math.round(r.width), height: Math.round(r.height) };
          })
          .filter((r) => r.width > 0 && r.height > 0)
      : [];
    const overlaps = [];
    for (let i = 0; i < items.length; i++) {
      for (let j = i + 1; j < items.length; j++) {
        const a = items[i];
        const b = items[j];
        if (a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1) overlaps.push([a.text, b.text]);
      }
    }
    const cards = Array.from(document.querySelectorAll(".devsk-card")).map((el) => el.getBoundingClientRect());
    const cardOverlaps = [];
    for (let i = 0; i < cards.length; i++) {
      for (let j = i + 1; j < cards.length; j++) {
        const a = cards[i];
        const b = cards[j];
        if (a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1) cardOverlaps.push([i, j]);
      }
    }
    const clipped = Array.from(document.querySelectorAll(".devsk-bot, .devsk-pill, .devsk-catalog-row, .devsk-cap"))
      .filter((el) => el.scrollWidth > el.clientWidth + 1).map((el) => el.className);
    return {
      viewport: window.innerWidth,
      docScroll: document.documentElement.scrollWidth,
      dlgWidth: dlg ? dlg.clientWidth : 0,
      dlgScroll: dlg ? dlg.scrollWidth : 0,
      overlaps, cardOverlaps, clipped, headerCount: items.length, cardCount: cards.length,
    };
  });
  assert.ok(report.headerCount >= 5, label + " should render all header controls");
  assert.equal(report.cardCount, 4, label + " should render 4 KPI cards");
  assert.equal(report.overlaps.length, 0, label + " header overlap detected: " + JSON.stringify(report.overlaps));
  assert.equal(report.cardOverlaps.length, 0, label + " KPI card overlap detected: " + JSON.stringify(report.cardOverlaps));
  assert.deepEqual(report.clipped, [], label + " clipped content: " + JSON.stringify(report.clipped));
  assert.ok(
    report.docScroll <= report.viewport + 1 && report.dlgScroll <= report.dlgWidth + 1,
    label + " horizontal overflow: " + JSON.stringify(report),
  );
}

async function assertMobileEditorLayout(page, editor, label) {
  await editor.evaluate((el) => { el.scrollTop = 0; });
  const report = await page.evaluate(() => {
    const dlg = document.querySelector(".devsk");
    const ed = dlg.querySelector(".devsk-editor");
    const rect = (el) => {
      const r = el.getBoundingClientRect();
      return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height };
    };
    const visible = (el) => {
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== "hidden";
    };
    const e = rect(ed);
    const overlaps = [];
    const others = dlg.querySelectorAll(
      ".devfb-bar, .devsk-banner, .devsk-summary, .devsk-filters, .devsk-catalog > .devsk-scroll, .devsk-catalog-row",
    );
    for (const el of others) {
      if (!visible(el)) continue;
      const r = rect(el);
      if (e.left < r.right - 1 && r.left < e.right - 1 && e.top < r.bottom - 1 && r.top < e.bottom - 1) {
        overlaps.push(el.className);
      }
    }
    const fields = Array.from(ed.children).filter(visible).map(rect);
    const internalOverlaps = fields.slice(1).filter((r, i) => r.top < fields[i].bottom - 1).length;
    return {
      editor: e, viewport: { width: window.innerWidth, height: window.innerHeight },
      overlaps, internalOverlaps, overflowY: getComputedStyle(ed).overflowY,
      scrollHeight: ed.scrollHeight, clientHeight: ed.clientHeight,
      horizontal: ed.scrollWidth > ed.clientWidth + 1,
    };
  });
  const detail = label + ": " + JSON.stringify(report);
  assert.ok(report.editor.height >= report.viewport.height * 0.6, "Mobile editor is too short; " + detail);
  assert.deepEqual(report.overlaps, [], "Mobile editor overlaps other content; " + detail);
  assert.equal(report.internalOverlaps, 0, "Mobile editor fields overlap; " + detail);
  assert.ok(
    report.editor.top >= 0 && report.editor.left >= 0 &&
    report.editor.bottom <= report.viewport.height + 1 && report.editor.right <= report.viewport.width + 1,
    "Mobile editor is outside the viewport; " + detail,
  );
  assert.equal(report.horizontal, false, "Mobile editor has horizontal overflow; " + detail);

  const reachable = async (locator, name) => {
    const hit = await locator.evaluate((el) => {
      const r = el.getBoundingClientRect();
      const ed = el.closest(".devsk-editor").getBoundingClientRect();
      const x = r.left + r.width / 2, y = r.top + r.height / 2;
      const target = document.elementFromPoint(x, y);
      return r.top >= ed.top && r.bottom <= ed.bottom && r.left >= ed.left && r.right <= ed.right &&
        !!target && (target === el || el.contains(target));
    });
    assert.ok(hit, label + ": " + name + " is not reachable");
  };
  await reachable(editor.getByLabel("Name"), "name field");
  await reachable(editor.getByRole("button", { name: "Close skill editor" }), "editor close button");

  const box = await editor.boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.wheel(0, 2000);
  const submit = editor.locator('button[type="submit"]');
  await submit.scrollIntoViewIfNeeded();
  await reachable(submit, "save button");
  await reachable(editor.getByRole("button", { name: "Cancel" }), "cancel button");
  if (report.scrollHeight > report.clientHeight + 1) {
    assert.ok(["auto", "scroll"].includes(report.overflowY), "Mobile editor must scroll; " + detail);
  }
  await editor.evaluate((el) => { el.scrollTop = 0; });
}

async function shot(page, name) {
  if (!screenshotDir) return;
  mkdirSync(screenshotDir, { recursive: true });
  await page.screenshot({ path: resolve(screenshotDir, name + ".png") });
}

async function exerciseViewport(browser, viewport, mobile, label) {
  const state = createState();
  const writes = [];
  const context = await browser.newContext({
    viewport, isMobile: mobile, hasTouch: mobile, deviceScaleFactor: 1, serviceWorkers: "block", reducedMotion: "reduce",
  });
  await context.addCookies([{ url: site, name: "mb_session", value: "agent-skillset-fixture", httpOnly: true, secure: true }]);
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
      if (path === "/api/games/status") return route.fulfill({ json: gameCatalog() });
      if (path === "/api/dev/active-players") return route.fulfill({ json: { summary: { total_online: 1, playing: 0, hanging_out: 1, solo: 0, dual: 0, one_v_one: 0, desktop: 1, mobile: 0, tablet: 0 }, players: [], active_window_seconds: 90 } });
      if (path === "/api/dev/agent-skillset" && request.method() === "GET") return route.fulfill({ json: overview(state) });
      if (path.startsWith("/api/dev/agent-skillset/")) {
        const body = request.postDataJSON() || {};
        writes.push({ method: request.method(), path, body });
        if (path === "/api/dev/agent-skillset/assignments") {
          const bot = state.bots.find((b) => b.bot_key === body.bot_key);
          bot.skills = bot.skills.filter((id) => id !== body.skill_id);
          if (body.enabled) bot.skills.push(body.skill_id);
        } else if (path === "/api/dev/agent-skillset/capabilities") {
          state.bots.find((b) => b.bot_key === body.bot_key).grants[body.capability_key] = body.status;
        } else if (path === "/api/dev/agent-skillset/skills" && request.method() === "POST") {
          state.skills.push({ ...body, category_label: body.category, created_at: null, updated_at: null });
        }
        return route.fulfill({ json: overview(state) });
      }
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
  const devBtn = page.getByRole("button", { name: /developer/i }).first();
  await devBtn.waitFor();
  await devBtn.click();
  const toolBtn = page.locator("#developer-tool-agent-skillset");
  await toolBtn.waitFor();
  await toolBtn.click();

  const dialog = page.getByRole("dialog", { name: "Developer Agent Skillset" });
  await dialog.waitFor();
  await dialog.locator(".devsk-bot").first().waitFor();
  await assertHeaderAndLayoutClean(page, label + " agents");
  assert.equal(await dialog.locator(".devsk-bot").count(), 3, label + " should list 3 bots");
  assert.equal(await dialog.getByRole("tab", { name: "Agent Assignments" }).getAttribute("aria-selected"), "true", label + " Agent Assignments is default");

  const grok = dialog.locator('[data-bot-key="jayeshvenkat/grok-bot"]');
  const grokPills = grok.locator(".devsk-pills .devsk-pill");
  assert.equal(await grokPills.count(), 6, label + " grok-bot shows 6 assigned skills");
  assert.equal(await grok.locator('.devsk-pill[data-readiness="partial"]').count(), 4, label + " unattested GitHub/browser access is partial");
  assert.equal(await grok.locator('.devsk-pill[data-readiness="ready"]').count(), 2, label + " runtime-only skills are ready");
  const chatgpt = dialog.locator('[data-bot-key="vsundramurthy/chatgpt"]');
  assert.equal(await chatgpt.locator('.devsk-pill[data-skill-id="pr-review-auto-merge"]').getAttribute("data-readiness"), "blocked", label + " collaborator review skill is blocked");
  await shot(page, "agent-skillset-" + label + "-bots");

  // KPI card filters to access gaps.
  await dialog.locator(".devsk-card", { hasText: "Access Gaps" }).click();
  await page.waitForFunction(() => document.querySelectorAll('[data-bot-key="y3shw8nth/claude"]').length === 0);
  await dialog.locator(".devsk-card", { hasText: "Access Gaps" }).click();
  await grok.locator(".devsk-bot-row").waitFor();
  await page.waitForFunction(() => document.querySelectorAll(".devsk-bot").length === 3);

  // Readiness filter: blocked only.
  await dialog.getByLabel("Filter by readiness").selectOption("blocked");
  await page.waitForFunction(() => document.querySelectorAll(".devsk-bot").length === 1);
  assert.equal(await dialog.locator(".devsk-bot").getAttribute("data-bot-key"), "vsundramurthy/chatgpt", label + " blocked filter");
  await dialog.getByRole("button", { name: "Clear filters" }).click();
  await page.waitForFunction(() => document.querySelectorAll(".devsk-bot").length === 3);

  // Expand grok-bot drawer: capability checklist with provenance and remediation.
  await grok.locator(".devsk-bot-row").click();
  const drawer = grok.locator(".devsk-drawer");
  await drawer.waitFor();
  const drawerText = await drawer.innerText();
  assert.ok(/runtime/i.test(drawerText), label + " drawer shows Runtime provenance");
  assert.ok(/attested/i.test(drawerText), label + " drawer shows Attested provenance");
  assert.ok(drawerText.includes("Fix:"), label + " drawer shows remediation hint");
  await assertHeaderAndLayoutClean(page, label + " drawer");
  await shot(page, "agent-skillset-" + label + "-drawer");

  // Attested capability toggle: unknown -> granted for GitHub PR write.
  const access = drawer.getByRole("list", { name: "jayeshVenkat / grok-bot capability access" });
  await access.locator(".devsk-cap", { hasText: "GitHub PR write" }).locator(".devsk-toggle").click();
  await page.waitForFunction(() => {
    const row = document.querySelector('[data-bot-key="jayeshvenkat/grok-bot"] .devsk-drawer-col:last-child .devsk-cap .devsk-toggle[data-status="granted"]');
    return !!row;
  });
  assert.ok(writes.some((w) => w.path.endsWith("/capabilities") && w.body.capability_key === "github_pr_write" && w.body.status === "granted"), label + " capability toggle sent granted");
  assert.equal(await grok.locator('.devsk-pill[data-skill-id="separate-pr-per-feedback"]').getAttribute("data-readiness"), "ready", label + " attesting PR write makes Separate PR ready");

  // Unassign and assign.
  await drawer.getByRole("button", { name: "Unassign GitHub runner queue management from jayeshVenkat / grok-bot" }).click();
  await page.waitForFunction(() => !document.querySelector('[data-bot-key="jayeshvenkat/grok-bot"] .devsk-pills .devsk-pill[data-skill-id="github-runner-queue-management"]:not(.devsk-pill-add)'));
  await grok.getByRole("button", { name: "Assign GitHub runner queue management to jayeshVenkat / grok-bot" }).click();
  await grok.locator('.devsk-pills .devsk-pill[data-skill-id="github-runner-queue-management"]:not(.devsk-pill-add)').waitFor();
  assert.ok(writes.some((w) => w.path.endsWith("/assignments") && w.body.enabled === false), label + " unassign sent");
  assert.ok(writes.some((w) => w.path.endsWith("/assignments") && w.body.enabled === true), label + " assign sent");
  await assertHeaderAndLayoutClean(page, label + " after edits");

  // Stale refreshes must not replace the result of a later write, whether they succeed or fail.
  function deferred() {
    let resolvePromise;
    const promise = new Promise((done) => { resolvePromise = done; });
    return { promise, resolve: resolvePromise };
  }
  const refreshControl = dialog.locator(".devsk-controls > button", { hasText: /^(Refresh|Loading…)$/ });
  const prAccess = access.locator(".devsk-cap", { hasText: "GitHub PR write" });
  for (const staleOutcome of ["success", "failure"]) {
    const stale = overview(state);
    const readStarted = deferred(), releaseRead = deferred(), readDone = deferred();
    const writeStarted = deferred(), releaseWrite = deferred();
    const readUrl = site + "/api/dev/agent-skillset";
    const writeUrl = readUrl + "/capabilities";

    await page.route(readUrl, async (route) => {
      readStarted.resolve();
      await releaseRead.promise;
      try {
        if (staleOutcome === "success") await route.fulfill({ json: stale });
        else await route.fulfill({ status: 500, json: { detail: "Stale refresh failed." } });
      } finally {
        readDone.resolve();
      }
    });
    await page.route(writeUrl, async (route) => {
      writeStarted.resolve();
      await releaseWrite.promise;
      await route.fallback();
    });

    await refreshControl.click();
    await readStarted.promise;
    await prAccess.locator(".devsk-toggle").click();
    await writeStarted.promise;
    assert.equal(await refreshControl.count(), 1, label + " refresh control exists");
    assert.equal(await refreshControl.isDisabled(), true, label + " Refresh is disabled during a write");
    const writeResponse = page.waitForResponse((response) => response.url() === writeUrl);
    releaseWrite.resolve();
    await (await writeResponse).finished();
    await dialog.getByRole("button", { name: "Refresh", exact: true }).waitFor();
    const expectedStatus = state.bots[0].grants.github_pr_write;
    await page.waitForFunction((status) => {
      const rows = Array.from(document.querySelectorAll('[data-bot-key="jayeshvenkat/grok-bot"] .devsk-cap'));
      return rows.some((row) => row.textContent.includes("GitHub PR write") && row.getAttribute("data-status") === status);
    }, expectedStatus);

    const readResponse = page.waitForResponse((response) => response.url() === readUrl && response.request().method() === "GET");
    releaseRead.resolve();
    await (await readResponse).finished();
    await readDone.promise;
    await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
    assert.equal(await prAccess.getAttribute("data-status"), expectedStatus, label + " stale " + staleOutcome + " refresh keeps the later write");
    assert.equal(await dialog.getByText("Stale refresh failed.").count(), 0, label + " stale refresh error is ignored");
    assert.equal(await refreshControl.isEnabled(), true, label + " Refresh is enabled after the write");
    await page.unroute(readUrl);
    await page.unroute(writeUrl);
  }

  // A fresh refresh after writing still loads the current server state.
  const freshResponse = page.waitForResponse((response) => response.url() === site + "/api/dev/agent-skillset" && response.request().method() === "GET");
  await refreshControl.click();
  await (await freshResponse).finished();
  await dialog.getByRole("button", { name: "Refresh", exact: true }).waitFor();

  // Skills Catalog tab.
  await dialog.getByRole("tab", { name: "Skills Catalog" }).click();
  await dialog.locator(".devsk-catalog-row").first().waitFor();
  assert.equal(await dialog.locator(".devsk-catalog-row").count(), 6, label + " catalog lists 6 skills");
  const runnerRow = await dialog.locator('.devsk-catalog-row[data-skill-id="github-runner-queue-management"]').innerText();
  assert.ok(runnerRow.includes("GitHub Actions write") && /assigned/.test(runnerRow), label + " catalog shows capabilities and counts");
  await assertHeaderAndLayoutClean(page, label + " catalog");
  await shot(page, "agent-skillset-" + label + "-catalog");

  await dialog.getByRole("button", { name: "+ New skill" }).click();
  const editor = dialog.getByRole("form", { name: "New skill" });
  await editor.waitFor();
  if (label === "mobile") await assertMobileEditorLayout(page, editor, label + " new skill");
  await editor.getByLabel("Name").fill("Release notes");
  if (label === "mobile") {
    await editor.getByLabel("Approved contributor").scrollIntoViewIfNeeded();
    await editor.getByLabel("Approved contributor").tap();
    assert.ok(await editor.getByLabel("Approved contributor").isChecked());
  } else {
    await editor.getByLabel("Approved contributor").check();
  }
  await assertHeaderAndLayoutClean(page, label + " editor");
  await shot(page, "agent-skillset-" + label + "-editor");
  await editor.getByRole("button", { name: "Create skill" }).click();
  await dialog.locator('.devsk-catalog-row[data-skill-id="release-notes"]').waitFor();
  assert.ok(writes.some((w) => w.method === "POST" && w.path.endsWith("/skills") && w.body.id === "release-notes"), label + " create skill sent");


  // Editing an existing skill uses the same full-height mobile editor, and closing it restores the catalog.
  if (label === "mobile") {
    const originalEdit = dialog.getByRole("button", { name: "Edit Separate PR per feedback", exact: true });
    await originalEdit.tap();
    const edit = dialog.getByRole("form", { name: "Edit skill" });
    await edit.waitFor();
    await assertMobileEditorLayout(page, edit, label + " edit skill");
    assert.equal(await edit.getByLabel("Name").inputValue(), "Separate PR per feedback");
    await edit.getByRole("button", { name: "Close skill editor" }).tap();
    await edit.waitFor({ state: "hidden" });
    await assertHeaderAndLayoutClean(page, label + " catalog restored");
    for (const selector of [".devsk-summary", ".devsk-filters", '[aria-label="Skills catalog"]']) {
      assert.ok(await dialog.locator(selector).isVisible(), label + " restores " + selector);
    }

    await dialog.getByRole("button", { name: "+ New skill" }).tap();
    await editor.waitFor();
    await editor.getByLabel("Name").fill("Unsaved draft");
    await editor.getByLabel("Description").tap();
    assert.equal(await editor.getByLabel("Name").inputValue(), "Unsaved draft", "inside interaction preserves the draft");
    await page.setViewportSize({ width: 320, height: 640 });
    assert.equal(await editor.getByLabel("Name").inputValue(), "Unsaved draft", "resizing preserves the draft");
    await assertMobileEditorLayout(page, editor, "small mobile new skill");
    await editor.getByRole("button", { name: "Cancel" }).scrollIntoViewIfNeeded();
    await editor.getByRole("button", { name: "Cancel" }).tap();
    await editor.waitFor({ state: "hidden" });
    await page.setViewportSize(viewport);
  }

  assert.deepEqual(errors, [], label + " had uncaught page errors: " + errors.join("; "));
  await context.close();
}

const browser = await chromium.launch({ headless: true });
try {
  await exerciseViewport(browser, { width: 1280, height: 800 }, false, "desktop");
  await exerciseViewport(browser, { width: 390, height: 844 }, true, "mobile");
  await exerciseViewport(browser, { width: 844, height: 390 }, true, "landscape");
  console.log("Agent Skillset UI checks passed across desktop, mobile, and landscape.");
} finally {
  await browser.close();
}
