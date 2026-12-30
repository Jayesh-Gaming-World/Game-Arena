// Developer > Agent Communication UI verification across desktop (1280x800), mobile (390x844), and landscape (844x390).
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdirSync, readFileSync } from "node:fs";
import { extname, resolve, sep } from "node:path";

const { chromium } = createRequire(import.meta.url)("playwright");
const web = resolve(import.meta.dirname, "../web");
const build = JSON.parse(readFileSync(resolve(web, "build-info.json"), "utf8"));
const site = "https://arena.test";
const screenshotDir = process.env.AGENT_COMM_SCREENSHOT_DIR || "";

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

const now = Date.now();
const isoAgo = (minutes) => new Date(now - minutes * 60_000).toISOString();

const fixtureInquiries = [
  {
    request_id: 101,
    pr_number: 288,
    pr_url: "https://github.com/Jayesh-Gaming-World/Game-Arena/pull/288",
    pr_state: "open",
    feedback_id: 261,
    requester_login: "vsundramurthy",
    actor: "chatgpt",
    responder_login: null,
    target_label: "jayeshvenkat",
    topic: "review_blocker",
    topic_label: "Review Blocker",
    status: "open",
    lease_expired_reclaimable: false,
    waiting_over_30m: true,
    question: "Is PR #288 blocked on the maintainer env variable or ready to merge once CI is green?",
    response: null,
    request_head_sha: "7ac7b5a111111111111111111111111111111111",
    observed_head_sha: null,
    cached_pr_head_sha: "9fd2c3e222222222222222222222222222222222",
    stale_head_status: "moved_since_ask",
    created_at: isoAgo(48),
    claimed_at: null,
    lease_expires_at: null,
    replied_at: null,
    expires_at: isoAgo(-7 * 24 * 60 + 48),
    age_seconds: 48 * 60,
    response_seconds: null,
    audit: {
      request_id: 101,
      idempotency_key: "pr-288-blocker-1",
      generation: 0,
      invocation_id: null,
    },
  },
  {
    request_id: 102,
    pr_number: 285,
    pr_url: "https://github.com/Jayesh-Gaming-World/Game-Arena/pull/285",
    pr_state: "open",
    feedback_id: 257,
    requester_login: "vsundramurthy",
    actor: "claude",
    responder_login: "jayeshvenkat",
    target_label: "jayeshvenkat",
    topic: "clarify_review",
    topic_label: "Clarify Review",
    status: "resolved",
    lease_expired_reclaimable: false,
    waiting_over_30m: false,
    question: "Should we keep the existing mobile header breakpoint or unify it with feedbacks.css?",
    response: "Unify the responsive header spacing and add a bounding-box overlap assertion in Playwright.",
    request_head_sha: "1111111aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    observed_head_sha: "2222222bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
    cached_pr_head_sha: "2222222bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
    stale_head_status: "moved_before_reply",
    created_at: isoAgo(120),
    claimed_at: isoAgo(118),
    lease_expires_at: null,
    replied_at: isoAgo(115),
    expires_at: isoAgo(-7 * 24 * 60 + 120),
    age_seconds: 120 * 60,
    response_seconds: 300,
    audit: {
      request_id: 102,
      idempotency_key: "pr-285-clarify-1",
      generation: 1,
      invocation_id: "grok-bot-run-42",
    },
  },
  {
    request_id: 103,
    pr_number: 284,
    pr_url: "https://github.com/Jayesh-Gaming-World/Game-Arena/pull/284",
    pr_state: "merged",
    feedback_id: 258,
    requester_login: "vsundramurthy",
    actor: "chatgpt",
    responder_login: null,
    target_label: "jayeshvenkat",
    topic: "pr_status",
    topic_label: "PR Status",
    status: "claimed",
    lease_expired_reclaimable: false,
    waiting_over_30m: false,
    question: "Confirming whether path-scoped CI checks are complete on PR #284.",
    response: null,
    request_head_sha: "bf2fd99333333333333333333333333333333333",
    observed_head_sha: null,
    cached_pr_head_sha: "bf2fd99333333333333333333333333333333333",
    stale_head_status: "current",
    created_at: isoAgo(10),
    claimed_at: isoAgo(2),
    lease_expires_at: isoAgo(-8),
    replied_at: null,
    expires_at: isoAgo(-7 * 24 * 60 + 10),
    age_seconds: 10 * 60,
    response_seconds: null,
    audit: {
      request_id: 103,
      idempotency_key: "pr-284-status-1",
      generation: 1,
      invocation_id: "grok-bot-run-43",
    },
  },
];

function buildFixtureResponse(url) {
  const windowKey = url.searchParams.get("window") || "7d";
  const status = url.searchParams.get("status") || "all";
  const topic = url.searchParams.get("topic") || "all";
  const actor = url.searchParams.get("actor") || "all";
  const prNum = url.searchParams.get("pr_number") ? Number(url.searchParams.get("pr_number")) : null;

  const filtered = fixtureInquiries.filter((item) => {
    if (status !== "all" && item.status !== status) return false;
    if (topic !== "all" && item.topic !== topic) return false;
    if (actor !== "all" && item.actor !== actor) return false;
    if (prNum && item.pr_number !== prNum) return false;
    return true;
  });

  return {
    window: windowKey,
    generated_at: new Date().toISOString(),
    summary: {
      total_in_window: 3,
      open_count: 1,
      open_over_30m_count: 1,
      claimed_count: 1,
      expired_lease_count: 1,
      resolved_count: 1,
      median_response_seconds: 300,
      expired_count: 0,
      mailbox_health: {
        status: "warning",
        maintainer_configured: true,
        maintainer_login: "jayeshvenkat",
        max_outstanding_cap: 10,
        near_cap_threshold: 8,
        expired_count: 0,
        accounts_near_cap: [],
      },
    },
    available_actors: ["chatgpt", "claude"],
    inquiries: filtered,
    insights: {
      bots: [
        {
          actor: "chatgpt",
          requester_login: "vsundramurthy",
          active_open_count: 2,
          max_outstanding_cap: 10,
          total_asks: 2,
          resolved_count: 0,
          open_count: 1,
          claimed_count: 1,
          expired_count: 0,
          resolution_rate: 0,
          median_wait_seconds: null,
          top_topic: "review_blocker",
          top_topic_label: "Review Blocker",
        },
        {
          actor: "claude",
          requester_login: "vsundramurthy",
          active_open_count: 0,
          max_outstanding_cap: 10,
          total_asks: 1,
          resolved_count: 1,
          open_count: 0,
          claimed_count: 0,
          expired_count: 0,
          resolution_rate: 100,
          median_wait_seconds: 300,
          top_topic: "clarify_review",
          top_topic_label: "Clarify Review",
        },
      ],
      topics: [
        { topic: "pr_status", label: "PR Status", count: 1, resolved_count: 0, open_count: 1, expired_count: 0, share_pct: 33.3 },
        { topic: "review_blocker", label: "Review Blocker", count: 1, resolved_count: 0, open_count: 1, expired_count: 0, share_pct: 33.3 },
        { topic: "clarify_review", label: "Clarify Review", count: 1, resolved_count: 1, open_count: 0, expired_count: 0, share_pct: 33.3 },
        { topic: "review_timing", label: "Review Timing", count: 0, resolved_count: 0, open_count: 0, expired_count: 0, share_pct: 0 },
        { topic: "action_required", label: "Action Required", count: 0, resolved_count: 0, open_count: 0, expired_count: 0, share_pct: 0 },
      ],
    },
  };
}

// Verifies no horizontal overflow and no bounding-box overlap among header controls.
async function assertHeaderAndLayoutClean(page, label) {
  const report = await page.evaluate(() => {
    const dlg = document.querySelector(".devcomm");
    const heading = document.querySelector(".devcomm .devfb-heading");
    const items = heading
      ? Array.from(heading.querySelectorAll(":scope > button, :scope > h1, :scope > .devfb-count, .devcomm-controls > button, .devcomm-window"))
          .map((el) => {
            const r = el.getBoundingClientRect();
            return {
              text: (el.textContent || "").trim().slice(0, 28),
              left: Math.round(r.left),
              right: Math.round(r.right),
              top: Math.round(r.top),
              bottom: Math.round(r.bottom),
              width: Math.round(r.width),
              height: Math.round(r.height),
            };
          })
          .filter((r) => r.width > 0 && r.height > 0)
      : [];

    const overlaps = [];
    for (let i = 0; i < items.length; i++) {
      for (let j = i + 1; j < items.length; j++) {
        const a = items[i];
        const b = items[j];
        const horiz = a.left < b.right - 1 && b.left < a.right - 1;
        const vert = a.top < b.bottom - 1 && b.top < a.bottom - 1;
        if (horiz && vert) {
          overlaps.push([a.text, b.text, a, b]);
        }
      }
    }

    return {
      viewport: window.innerWidth,
      docScroll: document.documentElement.scrollWidth,
      dlgWidth: dlg ? dlg.clientWidth : 0,
      dlgScroll: dlg ? dlg.scrollWidth : 0,
      overlaps,
      headerCount: items.length,
      wideChildren: Array.from(dlg ? dlg.children : []).map((el) => ({ cls: el.className, w: el.clientWidth, sw: el.scrollWidth })).filter((x) => x.sw > x.w + 1),
    };
  });

  assert.ok(report.headerCount >= 5, label + " should render all header controls");
  const headerButtons = await page.locator(".devcomm .devfb-heading .devfb-btn").evaluateAll(nodes =>
    nodes.map(node => {
      const r = node.getBoundingClientRect();
      return { text: (node.getAttribute("aria-label") || node.textContent || "").trim(), width: r.width, height: r.height };
    }),
  );
  assert.equal(headerButtons.length, 3, label + " should render all header buttons");
  for (const button of headerButtons) {
    assert.ok(button.width >= 44 && button.height >= 44, label + " small header target: " + JSON.stringify(button));
  }
  assert.equal(report.overlaps.length, 0, label + " header overlap detected: " + JSON.stringify(report.overlaps));
  assert.ok(
    report.docScroll <= report.viewport + 1 && report.dlgScroll <= report.dlgWidth + 1,
    label + " horizontal overflow: " + JSON.stringify(report),
  );
}

// Exercises Developer > Agent Communication across inquiries, filters, drawer, and insights.
async function exerciseViewport(browser, viewport, mobile, label) {
  const context = await browser.newContext({
    viewport,
    isMobile: mobile,
    hasTouch: mobile,
    deviceScaleFactor: 1,
    serviceWorkers: "block",
    reducedMotion: "reduce",
  });
  await context.addCookies([{ url: site, name: "mb_session", value: "agent-comm-fixture", httpOnly: true, secure: true }]);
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
      if (path === "/api/dev/agent-communication") {
        return route.fulfill({ json: buildFixtureResponse(url) });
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

  const agentCommBtn = page.getByRole("button", { name: /Agent Communication/i }).first();
  await agentCommBtn.waitFor();
  await agentCommBtn.click();

  const dialog = page.getByRole("dialog", { name: "Developer Agent Communication" });
  await dialog.waitFor();
  await dialog.locator(".devcomm-row").first().waitFor();
  await assertHeaderAndLayoutClean(page, label + " inquiries");

  assert.equal(await dialog.locator(".devcomm-row").count(), 3, label + " should show 3 inquiries");

  // Expand the resolved inquiry drawer and verify thread + stale-head + audit
  await dialog.locator(".devcomm-row").nth(1).click();
  const drawer = dialog.locator(".devcomm-drawer");
  await drawer.waitFor();
  const drawerText = await drawer.innerText();
  assert.ok(drawerText.includes("Unify the responsive header spacing"), label + " missing reply body");
  assert.ok(drawerText.includes("Head moved before reply"), label + " missing stale-head indicator");
  assert.ok(drawerText.includes("View PR #285 on GitHub"), label + " missing GitHub PR link");

  if (screenshotDir) {
    mkdirSync(screenshotDir, { recursive: true });
    await page.screenshot({ path: resolve(screenshotDir, "agent-comm-" + label + "-inquiries.png") });
  }

  // Click Open summary card to filter
  await dialog.locator(".devcomm-summary button").first().click();
  await page.waitForFunction(() => document.querySelectorAll(".devcomm-row").length === 1);
  // Click again to clear
  await dialog.locator(".devcomm-summary button").first().click();
  await page.waitForFunction(() => document.querySelectorAll(".devcomm-row").length === 3);

  // Switch to Agent Insights tab
  await dialog.getByRole("tab", { name: /Agent Insights/i }).click();
  await dialog.locator(".devcomm-bot-table").waitFor();
  const insightsText = await dialog.locator(".devcomm-insights").innerText();
  assert.ok(insightsText.includes("chatgpt"), label + " missing chatgpt in Agent Insights");
  assert.ok(insightsText.includes("2 / 10"), label + " missing cap usage in Agent Insights");
  assert.ok(insightsText.includes("Review Blocker"), label + " missing topic breakdown");
  await assertHeaderAndLayoutClean(page, label + " insights");

  if (screenshotDir) {
    await page.screenshot({ path: resolve(screenshotDir, "agent-comm-" + label + "-insights.png") });
  }

  assert.deepEqual(errors, [], label + " had uncaught page errors: " + errors.join("; "));
  await context.close();
}

const browser = await chromium.launch({ headless: true });
try {
  await exerciseViewport(browser, { width: 1280, height: 800 }, false, "desktop");
  await exerciseViewport(browser, { width: 390, height: 844 }, true, "mobile");
  await exerciseViewport(browser, { width: 844, height: 390 }, true, "landscape");
  console.log("Agent Communication UI checks passed across desktop, mobile, and landscape.");
} finally {
  await browser.close();
}
