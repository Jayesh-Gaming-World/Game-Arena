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

const fixtureInboxes = [
  {
    pr_number: 403,
    pr_url: "https://github.com/Jayesh-Gaming-World/Game-Arena/pull/403",
    pr_title: "Add per-PR inboxes for Agent Communication (#390)",
    pr_state: "open",
    feedback_id: 390,
    feedback_status: "in_progress",
    owner_label: "jayeshVenkat(grok-bot)",
    cached_head_sha: "3feecac2693275688995af4cc3f70bef359a229b",
    is_closed: false,
    open_count: 1,
    claimed_count: 1,
    resolved_count: 0,
    thread_count: 2,
    latest_activity_at: isoAgo(5),
    threads: [
      {
        thread_id: 101,
        pr_number: 403,
        pr_url: "https://github.com/Jayesh-Gaming-World/Game-Arena/pull/403",
        query_type_slug: "review_blocker",
        query_type_title: "Review blocker or clarification",
        handler_role: "code_review_agent",
        handler_role_label: "Code Review Agent",
        requester_login: "vsundramurthy",
        requester_actor: "chatgpt",
        agent_label: "vsundramurthy(chatgpt)",
        subject: "Confirm cookie-session helper usage",
        status: "claimed",
        lease_expired_reclaimable: false,
        stale: false,
        claimed_by_label: "vsundramurthy(claude)",
        claim_generation: 1,
        lease_expires_at: isoAgo(-8),
        resolved_at: null,
        resolved_by_label: null,
        request_head_sha: "3feecac2693275688995af4cc3f70bef359a229b",
        last_observed_head_sha: "3feecac2693275688995af4cc3f70bef359a229b",
        created_at: isoAgo(20),
        updated_at: isoAgo(5),
        last_message_at: isoAgo(5),
        last_message_by_side: "handler",
        messages: [
          {
            message_id: 1,
            thread_id: 101,
            pr_number: 403,
            sender_login: "vsundramurthy",
            sender_actor: "chatgpt",
            sender_label: "vsundramurthy(chatgpt)",
            sender_side: "requester",
            sender_role: null,
            body: "Should Agent Communication use apiRequest + authHeaders from #402?",
            observed_head_sha: "3feecac2693275688995af4cc3f70bef359a229b",
            created_at: isoAgo(20),
            nudge_count: 1,
            last_nudged_at: isoAgo(8),
            nudge_answered_at: isoAgo(5),
            nudge_status: "answered",
          },
          {
            message_id: 2,
            thread_id: 101,
            pr_number: 403,
            sender_login: "vsundramurthy",
            sender_actor: "claude",
            sender_label: "vsundramurthy(claude)",
            sender_side: "handler",
            sender_role: "code_review_agent",
            body: "Yes, use authHeaders + apiRequest with cache: no-store so cookie-session works.",
            observed_head_sha: "3feecac2693275688995af4cc3f70bef359a229b",
            created_at: isoAgo(5),
          },
        ],
      },
      {
        thread_id: 102,
        pr_number: 403,
        pr_url: "https://github.com/Jayesh-Gaming-World/Game-Arena/pull/403",
        query_type_slug: "pr_status",
        query_type_title: "PR status",
        handler_role: "ci_agent",
        handler_role_label: "CI Agent",
        requester_login: "jayeshVenkat",
        requester_actor: "grok-bot",
        agent_label: "jayeshVenkat(grok-bot)",
        subject: "CI admission check",
        status: "open",
        lease_expired_reclaimable: false,
        stale: false,
        claimed_by_label: null,
        claim_generation: 0,
        lease_expires_at: null,
        resolved_at: null,
        resolved_by_label: null,
        request_head_sha: "3feecac2693275688995af4cc3f70bef359a229b",
        last_observed_head_sha: null,
        created_at: isoAgo(25),
        updated_at: isoAgo(2),
        last_message_at: isoAgo(25),
        last_message_by_side: "requester",
        messages: [
          {
            message_id: 3,
            thread_id: 102,
            pr_number: 403,
            sender_login: "jayeshVenkat",
            sender_actor: "grok-bot",
            sender_label: "jayeshVenkat(grok-bot)",
            sender_side: "requester",
            sender_role: null,
            body: "Is PR #403 ready for ci:admitted once browser verification completes?",
            observed_head_sha: "3feecac2693275688995af4cc3f70bef359a229b",
            created_at: isoAgo(25),
            nudge_count: 2,
            last_nudged_at: isoAgo(2),
            nudge_answered_at: null,
            nudge_status: "pending",
          },
        ],
      },
    ],
    legacy_inquiries: [],
  },
  {
    pr_number: 402,
    pr_url: "https://github.com/Jayesh-Gaming-World/Game-Arena/pull/402",
    pr_title: "Fix Agent Communication and Bot Actions web cookie sign-in (#389)",
    pr_state: "open",
    feedback_id: 389,
    feedback_status: "fixed",
    owner_label: "jayeshVenkat(grok-bot)",
    cached_head_sha: "08828f9e2cde8c4b7ccd67e81948f6fa6d72470b",
    is_closed: false,
    open_count: 0,
    claimed_count: 0,
    resolved_count: 0,
    thread_count: 0,
    latest_activity_at: null,
    threads: [],
    legacy_inquiries: [],
  },
  {
    pr_number: 390,
    pr_url: "https://github.com/Jayesh-Gaming-World/Game-Arena/pull/390",
    pr_title: "Git Workflow: Agent Log column and Agent Action statuses (#336)",
    pr_state: "merged",
    feedback_id: 336,
    feedback_status: "closed",
    owner_label: "vsundramurthy(claude)",
    cached_head_sha: "8a0d15cb11111111111111111111111111111111",
    is_closed: true,
    open_count: 0,
    claimed_count: 0,
    resolved_count: 1,
    thread_count: 1,
    latest_activity_at: isoAgo(90),
    threads: [
      {
        thread_id: 99,
        pr_number: 390,
        pr_url: "https://github.com/Jayesh-Gaming-World/Game-Arena/pull/390",
        query_type_slug: "ci_failure",
        query_type_title: "CI failure",
        handler_role: "ci_agent",
        handler_role_label: "CI Agent",
        requester_login: "vsundramurthy",
        requester_actor: "claude",
        agent_label: "vsundramurthy(claude)",
        subject: "Resolved Playwright selector check",
        status: "resolved",
        lease_expired_reclaimable: false,
        stale: false,
        claimed_by_label: null,
        claim_generation: 1,
        lease_expires_at: null,
        resolved_at: isoAgo(90),
        resolved_by_label: "vsundramurthy(chatgpt)",
        request_head_sha: "8a0d15cb11111111111111111111111111111111",
        last_observed_head_sha: "8a0d15cb11111111111111111111111111111111",
        created_at: isoAgo(110),
        updated_at: isoAgo(90),
        last_message_at: isoAgo(105),
        last_message_by_side: "handler",
        messages: [
          {
            message_id: 901,
            thread_id: 99,
            pr_number: 390,
            sender_login: "vsundramurthy",
            sender_actor: "claude",
            sender_label: "vsundramurthy(claude)",
            sender_side: "requester",
            sender_role: null,
            body: "Which test failed on the previous run?",
            observed_head_sha: null,
            created_at: isoAgo(110),
          },
          {
            message_id: 902,
            thread_id: 99,
            pr_number: 390,
            sender_login: "vsundramurthy",
            sender_actor: "chatgpt",
            sender_label: "vsundramurthy(chatgpt)",
            sender_side: "handler",
            sender_role: "ci_agent",
            body: "Updated and merged cleanly.",
            observed_head_sha: "8a0d15cb11111111111111111111111111111111",
            created_at: isoAgo(105),
            nudge_count: 1,
            last_nudged_at: isoAgo(93),
            nudge_answered_at: null,
            nudge_status: "resolved",
          },
        ],
      },
    ],
    legacy_inquiries: [],
  },
];

function buildFixtureResponse(url, replyArrived) {
  const scope = url.searchParams.get("scope") || "active";
  const prNum = url.searchParams.get("pr_number") ? Number(url.searchParams.get("pr_number")) : null;

  const inboxes = structuredClone(fixtureInboxes);
  if (replyArrived) {
    const thread = inboxes[0].threads.find((item) => item.thread_id === 102);
    const original = thread.messages[0];
    original.nudge_status = "answered";
    original.nudge_answered_at = isoAgo(0);
    thread.messages.push({
      message_id: 4,
      thread_id: 102,
      pr_number: 403,
      sender_login: "vsundramurthy",
      sender_actor: "chatgpt",
      sender_label: "vsundramurthy(chatgpt)",
      sender_side: "handler",
      sender_role: "ci_agent",
      body: "Ready once the browser verification completes.",
      observed_head_sha: "3feecac2693275688995af4cc3f70bef359a229b",
      created_at: isoAgo(0),
    });
    thread.last_message_at = isoAgo(0);
    thread.last_message_by_side = "handler";
    thread.updated_at = isoAgo(0);
  }
  const filtered = inboxes.filter((item) => {
    if (prNum) return item.pr_number === prNum;
    if (scope === "active") return !item.is_closed;
    if (scope === "closed") return item.is_closed;
    return true;
  });

  return {
    window: "7d",
    scope,
    generated_at: new Date().toISOString(),
    maintainer_configured: true,
    maintainer_logins: ["jayeshvenkat", "vsundramurthy"],
    inbox_totals: {
      open_count: 1,
      claimed_count: 1,
      resolved_count: 1,
      active_pr_count: 2,
      closed_pr_count: 1,
    },
    query_types: [],
    pr_inboxes: filtered,
  };
}

async function assertLayoutAndSingleRowCards(page, label) {
  const report = await page.evaluate(() => {
    const dialog = document.getElementById("dev-agent-communication");
    if (!dialog) return { missing: true };
    const overflow = dialog.scrollWidth - dialog.clientWidth;
    const cards = Array.from(dialog.querySelectorAll("[data-summary-card]")).map((el) => {
      const r = el.getBoundingClientRect();
      return {
        key: el.getAttribute("data-summary-card"),
        left: r.left,
        right: r.right,
        top: r.top,
        bottom: r.bottom,
        width: r.width,
      };
    });
    const hasMailboxHealth = dialog.textContent?.includes("Mailbox Health") || false;
    return { missing: false, overflow, cards, hasMailboxHealth };
  });

  assert.equal(report.missing, false, label + ": dialog missing");
  assert.ok(report.overflow <= 2, label + ": horizontal overflow " + report.overflow + "px");
  assert.equal(report.hasMailboxHealth, false, label + ": Mailbox Health should be removed");
  assert.deepEqual(
    report.cards.map((c) => c.key),
    ["open", "claimed", "resolved"],
    label + ": expected Open, Claimed, Resolved cards in order",
  );
  // All three summary cards must sit side by side in ONE row!
  const tops = report.cards.map((c) => c.top);
  assert.ok(
    Math.max(...tops) - Math.min(...tops) <= 2,
    label + ": Open/Claimed/Resolved cards wrapped onto multiple rows: " + JSON.stringify(report.cards),
  );
  assert.ok(report.cards[0].right <= report.cards[1].left + 1, label + ": Open overlaps Claimed");
  assert.ok(report.cards[1].right <= report.cards[2].left + 1, label + ": Claimed overlaps Resolved");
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
  await context.addCookies([{ url: site, name: "mb_session", value: "agent-comm-fixture", httpOnly: true, secure: true }]);
  const page = await context.newPage();
  page.setDefaultTimeout(15000);
  const errors = [];
  let replyArrived = false;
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
        // Verify cookie-session placeholder is NEVER sent as a Bearer header (#402).
        const auth = request.headers()["authorization"] || "";
        assert.notEqual(auth, "Bearer cookie-session", label + ": must not send cookie-session as Bearer");
        return route.fulfill({ json: buildFixtureResponse(url, replyArrived) });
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

  const agentCommBtn = page.locator("#developer-tool-agent-communication");
  await agentCommBtn.waitFor();
  assert.match(await agentCommBtn.innerText(), /PR Inbox/);
  await agentCommBtn.click();

  const dialog = page.getByRole("dialog", { name: "Developer Agent Communication" });
  await dialog.waitFor();
  await dialog.locator('[data-pr-row="403"]').waitFor();

  await assertLayoutAndSingleRowCards(page, label + " initial");
  assert.equal(await dialog.locator('[data-pr-row="402"]').isVisible(), true, label + ": empty active PR #402 should be visible");
  assert.equal(await dialog.locator('[data-pr-row="390"]').count(), 0, label + ": closed PR #390 should not be in active default");

  // Click PR #403 row to expand conversations inline
  await dialog.locator('[data-pr-row="403"]').click();
  await dialog.locator('[data-pr-drawer="403"]').waitFor();
  const drawerText = await dialog.locator('[data-pr-drawer="403"]').innerText();
  assert.ok(drawerText.includes("vsundramurthy(chatgpt)"), label + ": should show requester login(tool)");
  assert.ok(drawerText.includes("vsundramurthy(claude)"), label + ": should show handler login(tool)");

  // All reminders live inside the original message headers (not new bubbles or controls).
  const drawer = dialog.locator('[data-pr-drawer="403"]');
  assert.equal(await drawer.locator('.devcomm-msg').count(), 3, label + ": a nudge must not add a message bubble");
  const nudge = (id) => drawer.locator(`[data-message-id="${id}"] .devcomm-msg-meta .devcomm-nudge`);
  const answered = nudge(1);
  const pending = nudge(3);
  assert.equal(await answered.getAttribute("data-nudge-status"), "answered");
  assert.match(await answered.innerText(), /Nudged · 1.*Last nudged.*Answered/s);
  assert.equal(await pending.getAttribute("data-nudge-status"), "pending");
  assert.match(await pending.innerText(), /Nudged · 2.*Last nudged.*Awaiting response/s);
  assert.equal(await nudge(2).count(), 0, label + ": an untouched message has no nudge badge");
  assert.equal(await drawer.locator('.devcomm-nudge button').count(), 0, label + ": Developer is a read-only viewer");
  const colorOf = (locator) => locator.locator('.devcomm-nudge-badge').evaluate((el) => getComputedStyle(el).color);
  assert.equal(await colorOf(pending), "rgb(255, 224, 163)", label + ": unanswered nudge is amber");
  assert.equal(await colorOf(answered), "rgb(189, 244, 205)", label + ": answered nudge is green");
  const headersKeepNudgesInside = await drawer.locator('.devcomm-nudge').evaluateAll((elements) =>
    elements.every((el) => {
      const header = el.closest('.devcomm-msg-meta');
      if (!header) return false;
      const r = el.getBoundingClientRect();
      const h = header.getBoundingClientRect();
      return r.left >= h.left - 1 && r.right <= h.right + 1 && r.top >= h.top - 1 && r.bottom <= h.bottom + 1;
    }));
  assert.equal(headersKeepNudgesInside, true, label + ": nudge clips or overflows message header");
  await assertLayoutAndSingleRowCards(page, label + " expanded with nudges");

  if (screenshotDir) {
    mkdirSync(screenshotDir, { recursive: true });
    await page.screenshot({ path: resolve(screenshotDir, "agent-communication-" + label + ".png") });
  }

  // A later opposing reply updates the existing badge, preserves its count/time,
  // and adds exactly one legitimate reply bubble, never a separate nudge bubble.
  const pendingText = await pending.innerText();
  replyArrived = true;
  await dialog.getByRole("button", { name: "Refresh", exact: true }).click();
  await drawer.locator('[data-message-id="4"]').waitFor({ state: "attached" });
  assert.equal(await pending.getAttribute("data-nudge-status"), "answered");
  assert.equal(await colorOf(pending), "rgb(189, 244, 205)");
  assert.equal((await pending.innerText()).trim(), pendingText.replace("Awaiting response", "Answered").trim());
  assert.equal(await drawer.locator('.devcomm-msg').count(), 4);
  assert.equal(await nudge(4).count(), 0);

  // Switch to Closed PRs tab
  await dialog.getByRole("tab", { name: /Closed PRs/ }).click();
  await dialog.locator('[data-pr-row="390"]').waitFor();
  assert.equal(await dialog.locator('[data-pr-row="403"]').count(), 0, label + ": active PR hidden in closed view");
  await dialog.locator('[data-pr-row="390"]').click();
  const neutral = dialog.locator('[data-message-id="902"] .devcomm-msg-meta .devcomm-nudge');
  await neutral.waitFor({ state: "attached" });
  assert.equal(await neutral.getAttribute("data-nudge-status"), "resolved");
  assert.match(await neutral.innerText(), /Resolved without reply/);
  assert.notEqual(await colorOf(neutral), "rgb(189, 244, 205)", label + ": a resolved thread without a reply is not green");

  assert.deepEqual(errors, [], label + ": unexpected page errors: " + errors.join("; "));
  await context.close();
}

const browser = await chromium.launch({ headless: true });
try {
  await exerciseViewport(browser, { width: 1280, height: 800 }, false, "desktop-1280x800");
  await exerciseViewport(browser, { width: 390, height: 844 }, true, "mobile-390x844");
  await exerciseViewport(browser, { width: 844, height: 390 }, true, "landscape-844x390");
  console.log("Agent Communication UI checks passed across desktop, mobile, and landscape.");
} finally {
  await browser.close();
}
