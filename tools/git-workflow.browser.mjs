// Read-only Developer > Feedbacks > Git Workflow regression. Every request is
// intercepted; no GitHub, real credentials, production feedback or writes.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { resolve, sep } from "node:path";

const { chromium } = createRequire(import.meta.url)("playwright");
const web = resolve(import.meta.dirname, "../web");
const build = JSON.parse(readFileSync(resolve(web, "build-info.json"), "utf8"));
const site = "https://arena.test";
const fixedNow = Date.parse("2026-12-28T03:04:00Z");
const time = seconds => new Date(fixedNow + seconds * 1000).toISOString();
const snapshot = () => ({
  server_time: time(0), github_status: "ok", github_complete: true, github_observed_at: time(-10), total: reports.length, rows: reports,
});
const claim = (overrides) => ({
  pr_number: 244, actor: "chatgpt", owner_login: "vsundramurthy",
  job_type: "post_merge_verification", worker_id: "local-primary", generation: 1,
  head_sha: "a".repeat(40), eligible_at: time(-600), claimed_at: time(-402),
  last_renewed_at: time(-156), lease_expires_at: time(744), active_action: null,
  action_started_at: null, completed_at: null, updated_at: time(-156),
  checkpoint: "Desktop checks passed. Mobile browser verification running.", last_verified_action: "sync_fork",
  recovery_eligible_at: null, status: "active", ...overrides,
});
const report = (id, title, stage, pr, overrides = {}) => ({
  feedback_id: id, message: title, feedback_status: "in_progress", stage,
  pr_number: pr, pr_state: pr ? (stage === "pr_draft" ? "draft" : stage === "pr_ready" ? "ready" : "merged") : null,
  pr_url: pr ? "https://github.com/Jayesh-Gaming-World/Game-Arena/pull/" + pr : null,
  owner_login: "vsundramurthy", actor: "chatgpt", claims: [], ...overrides,
});
const reports = [
  report(206, "Responsive lobby verification", "post_merge", 244, { feedback_status: "fixed",
    owner_login: "vsundramurthy", claims: [claim({}), claim({
      job_type: "ready_for_review", worker_id: null, generation: 1, claimed_at: null,
      last_renewed_at: null, lease_expires_at: null, completed_at: time(-800),
      last_verified_action: "mark_ready", checkpoint: "Verified PR is ready.", status: "completed",
    })] }),
  report(207, "Mobile controls improvement", "pr_draft", 245, { owner_login: "vsundramurthy", claims: [claim({
    pr_number: 245, job_type: "ready_for_review", worker_id: "cloud-standby", generation: 1,
    claimed_at: time(-78), last_renewed_at: time(-48), lease_expires_at: time(252), active_action: "mark_ready",
    action_started_at: time(-18), last_verified_action: null,
    checkpoint: "Four gates passed. Awaiting GitHub readback.",
  })] }),
  report(204, "Multiplayer browser checks", "post_merge", 242, { feedback_status: "fixed",
    owner_login: "jayeshVenkat", actor: "grok-bot", claims: [claim({
      pr_number: 242, owner_login: "jayeshVenkat", actor: "grok-bot", worker_id: "cloud-standby",
      generation: 2, claimed_at: time(-1060), last_renewed_at: time(-1060),
      active_action: "sync_fork", action_started_at: time(-962), lease_expires_at: time(-160),
      recovery_eligible_at: time(-62), updated_at: time(-962), status: "recovery_needed",
      checkpoint: "Action remains locked. Verify fork state before any retry.", last_verified_action: "mark_fixed",
    })] }),
  report(203, "Improve scoreboard layout", "merged", 241, { feedback_status: "fixed" }),
  report(208, "Practice mode improvements", "pr_ready", 246, { owner_login: "jayeshVenkat", actor: "claude" }),
  report(209, "Controller accessibility", "in_progress", null),
  report(210, "Improve game instructions", "open", null, { feedback_status: "open", owner_login: null, actor: null }),
  report(202, "Feedback dialog accessibility", "closed", 240, { feedback_status: "closed", claims: [claim({
    pr_number: 240, worker_id: null, lease_expires_at: null, claimed_at: null,
    last_renewed_at: null, completed_at: time(-210), last_verified_action: "close_feedback",
    checkpoint: "Verified feedback closed.", status: "completed",
  })] }),
  report(201, "Recover completed item bookkeeping", "closed", 239, { feedback_status: "closed",
    owner_login: "jayeshVenkat", actor: "grok-bot", claims: [claim({
      pr_number: 239, actor: "grok-bot", owner_login: "jayeshVenkat", worker_id: "cloud-standby",
      claimed_at: time(-1060), last_renewed_at: time(-1060), lease_expires_at: time(-160),
      action_started_at: time(-960), active_action: "close_feedback", recovery_eligible_at: time(-60),
      checkpoint: "Closure may have succeeded. Read back before finishing.", status: "recovery_needed",
    })] }),
  report(211, "Unverified PR association", "unknown", null, { pr_state: "unknown" }),
];
const gameSlugs = [
  "basketball", "bullseye", "galaxy-blitz", "turbo-rush", "penalty-kings", "strike-zone",
  "cricket-smash", "hyper-puck", "pool-masters", "spin-clash", "arrow-legends", "mini-golf-paradise",
];
const feedback = reports.map(({ feedback_id, message, feedback_status }) => ({
  id: feedback_id, priority: "P2", kind: "feature", message, platform: "web",
  reporter: "Browser Fixture", source: "mcp", status: feedback_status, created_at: time(-3000),
}));

function noCollision(a, b) {
  return !(a.x < b.x + b.width - 1 && b.x < a.x + a.width - 1 &&
    a.y < b.y + b.height - 1 && b.y < a.y + a.height - 1);
}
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
      // A control below a vertical scroll boundary is reachable but not
      // painted on top of the sticky header. Compare only painted portions.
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
    // Select values may intentionally truncate inside a native select. Check
    // rendered button labels and filter input reachability separately.
    if (await control.evaluate(n => n.tagName === "BUTTON")) {
      assert.ok(await control.evaluate(n => n.scrollWidth <= n.clientWidth + 1),
        label + " button contents clipped: " + await control.innerText());
    }
  }
}
async function exercise(browser, mobile) {
  const size = mobile ? { width: 390, height: 844 } : { width: 1280, height: 800 };
  const label = mobile ? "phone" : "desktop";
  const context = await browser.newContext({ viewport: size, isMobile: mobile, hasTouch: mobile,
    deviceScaleFactor: 1, serviceWorkers: "block", reducedMotion: "reduce" });
  await context.addCookies([{ url: site, name: "mb_session", value: "git-workflow-browser-fixture", httpOnly: true, secure: true }]);
  const page = await context.newPage();
  page.setDefaultTimeout(15000);
  const press = target => mobile ? target.tap() : target.click();
  const errors = [];
  const writes = [];
  const requests = [];
  let state = snapshot();
  let denied = false;
  page.on("pageerror", error => errors.push(error.message));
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
    if (path.startsWith("/api/dev/") && request.method() !== "GET") {
      writes.push({ path, method: request.method() });
      return route.fulfill({ status: 405, json: { detail: "Read-only fixture" } });
    }
    if (path.startsWith("/api/")) {
      if (path === "/api/version") return route.fulfill({ json: build });
      if (path === "/api/me") return route.fulfill({ json: { display_name: "ArenaTester", provider: "google",
        games_played: 0, best_score: 0, average_score: 0, progress_scope: "fixture", is_dev: true } });
      if (path === "/api/dev/feedback") return route.fulfill({ json: { total: feedback.length, feedback } });
      if (path === "/api/games/status") return route.fulfill({ json: { games: gameSlugs.map(slug => ({ slug, status: "active" })) } });
      if (path === "/api/dev/git-workflow") {
        const headers = await request.allHeaders();
        if (!headers.cookie?.includes("mb_session=git-workflow-browser-fixture")) {
          errors.push("Git Workflow request missing synthetic developer session");
          return route.fulfill({ status: 401, json: { detail: "Sign in" } });
        }
        requests.push(url.searchParams.get("feedback_id"));
        if (denied) return route.fulfill({ status: 403, json: { detail: "Developer access required" } });
        const wanted = url.searchParams.get("feedback_id");
        const matching = state.rows.filter(r => !wanted || Number(wanted) === r.feedback_id);
        const offset = Number(url.searchParams.get("offset") || 0);
        const limit = Number(url.searchParams.get("limit") || 200);
        return route.fulfill({ json: { ...state, total: matching.length, rows: matching.slice(offset, offset + limit) } });
      }
      if (path === "/api/dev/active-players") return route.fulfill({ json: {
        summary: { total_online: 0, playing: 0, hanging_out: 0, solo: 0, dual: 0, one_v_one: 0, desktop: 0, mobile: 0, tablet: 0 },
        players: [], active_window_seconds: 90,
      } });
      if (path.startsWith("/api/presence/")) return route.fulfill({ json: { ok: true } });
      if (path.endsWith("/leaderboard")) return route.fulfill({ json: [] });
      if (path.startsWith("/api/wallet")) return route.fulfill({ json: { balance: 0, badges: [], newly_earned: [], newly_completed: [], challenges: [] } });
      return route.fulfill({ json: {} });
    }
    if (path === "/health") return route.fulfill({ json: { status: "ok" } });
    const file = resolve(web, path === "/" ? "index.html" : "." + decodeURIComponent(path));
    if (!file.startsWith(web + sep)) return route.abort();
    try { await route.fulfill({ path: file }); } catch { await route.abort().catch(() => {}); }
  });
  const monitor = page.locator("#dev-git-workflow");
  const row = id => monitor.locator('.devgw-row[data-feedback-id="' + id + '"]');
  const stage = name => monitor.getByRole("button", { name, exact: true });
  const inspect = id => monitor.getByRole("button", { name: "Inspect feedback #" + id, exact: true });
  const status = (id, value) => row(id).locator('[data-claim-status="' + value + '"]');
  const button = name => monitor.getByRole("button", { name, exact: true });
  const filter = name => monitor.getByRole("combobox", { name, exact: true });
  const feedbackId = monitor.getByLabel("Feedback ID", { exact: true });
  const details = monitor.locator("#devgw-detail");
  const expand = async id => {
    const target = inspect(id);
    await target.waitFor();
    if (await target.getAttribute("aria-expanded") !== "true") await press(target);
    await details.getByRole("heading", { name: "Feedback #" + id, exact: true }).waitFor();
  };
  const count = async n => page.waitForFunction(expected => document.querySelectorAll("#dev-git-workflow .devgw-row").length === expected, n);
  const refresh = async (expectedStatus = 200) => {
    const response = page.waitForResponse(res => new URL(res.url()).pathname === "/api/dev/git-workflow" && res.status() === expectedStatus);
    await press(button("Refresh workflow"));
    await response;
  };
  try {
    await page.goto(site + "/", { waitUntil: "networkidle" });
    await press(page.locator("#arena-developer"));
    await press(page.locator("#developer-tool-feedbacks"));
    await page.locator("#dev-feedbacks").waitFor();
    await press(page.getByRole("button", { name: "Git Workflow", exact: true }));
    await monitor.waitFor();
    await row(206).waitFor();
    await count(reports.length);
    assert.ok(requests.length, label + " requested monitor API");
    await monitor.getByRole("heading", { name: "Git Workflow", exact: true }).waitFor();
    for (const report of reports) assert.equal(await row(report.feedback_id).getAttribute("data-stage"), report.stage,
      label + " stage of feedback " + report.feedback_id);
    await status(206, "active").first().waitFor();
    await status(207, "active").first().waitFor();
    await status(204, "recovery_needed").first().waitFor();
    await status(201, "recovery_needed").first().waitFor(); // even when report already closed
    await status(202, "completed").first().waitFor();
    assert.match(await row(206).innerText(), /chatgpt/i);
    assert.match(await row(206).innerText(), /local[ -]primary/i);
    assert.match(await row(207).innerText(), /cloud[ -]standby/i);
    assert.match(await row(204).innerText(), /sync[ _-]fork/i);
    assert.match(await row(204).innerText(), /recover|expired/i);
    const safeLink = row(206).getByRole("link", { name: "Open PR #244 on GitHub" }).first();
    assert.equal(await safeLink.getAttribute("href"), "https://github.com/Jayesh-Gaming-World/Game-Arena/pull/244");
    await assertLayout(page, monitor, label + " workflow");
    await page.screenshot({ path: "git-workflow-" + label + "-overview.png", animations: "disabled", caret: "hide" });

    // Feedback / PR rows start collapsed; the developer clicks to expand or collapse.
    const assertAllCollapsed = async why => {
      assert.equal(await details.count(), 0, label + " no row expanded " + why);
      assert.equal(await monitor.locator('.devgw-row[data-selected="true"]').count(), 0, label + " no row selected " + why);
      for (const report of reports) assert.equal(await inspect(report.feedback_id).getAttribute("aria-expanded"), "false",
        label + " feedback " + report.feedback_id + " collapsed " + why);
    };
    const cursorOf = locator => locator.evaluate(n => getComputedStyle(n).cursor);
    await assertAllCollapsed("on initial load");
    for (const report of reports) assert.equal(await cursorOf(inspect(report.feedback_id)), "pointer",
      label + " Feedback / PR trigger shows the pointer cursor for " + report.feedback_id);
    assert.equal(await cursorOf(safeLink), "pointer", label + " PR link shows the pointer cursor");
    if (!mobile) {
      // Match the finger pointer used by clickable rows on Production Feedbacks.
      await press(button("Back to Production Feedbacks"));
      const feedbacks = page.locator("#dev-feedbacks");
      await feedbacks.waitFor();
      const feedbackRow = feedbacks.locator("tbody tr").first();
      await feedbackRow.waitFor();
      assert.equal(await cursorOf(feedbackRow), "pointer", label + " Production Feedbacks rows use the pointer cursor");
      await press(page.getByRole("button", { name: "Git Workflow", exact: true }));
      await monitor.waitFor();
      await count(reports.length);
      await assertAllCollapsed("after reopening the monitor");
    }
    await press(inspect(207));
    await details.getByRole("heading", { name: "Feedback #207", exact: true }).waitFor();
    assert.equal(await inspect(207).getAttribute("aria-expanded"), "true", label + " click expands the row");
    assert.equal(await details.count(), 1, label + " only the clicked row expands");
    assert.equal(await cursorOf(inspect(207)), "pointer", label + " expanded trigger keeps the pointer cursor");
    await assertLayout(page, monitor, label + " workflow expanded by click");
    await press(inspect(207));
    await details.waitFor({ state: "detached" });
    assert.equal(await inspect(207).getAttribute("aria-expanded"), "false", label + " second click collapses the row");
    await assertAllCollapsed("after collapsing");
    await press(inspect(204));
    await details.getByRole("heading", { name: "Feedback #204", exact: true }).waitFor();
    await press(inspect(206));
    await details.getByRole("heading", { name: "Feedback #206", exact: true }).waitFor();
    assert.equal(await details.count(), 1, label + " opening another row closes the previous one");
    assert.equal(await inspect(204).getAttribute("aria-expanded"), "false");
    await press(inspect(206));
    await details.waitFor({ state: "detached" });
    await page.screenshot({ path: "git-workflow-" + label + "-collapsed.png", animations: "disabled", caret: "hide" });

    // Stage and actor/worker filters must combine; clearing restores all
    // rows, including a closed feedback item with an unresolved lock.
    // A deterministic screenshot of a stage control proves selection has a
    // visible effect and clearing restores its original paint. This excludes
    // the live timers; full overview/detail screenshots are retained in CI.
    const stagePaint = async () => {
      if (!mobile) await page.mouse.move(0, 0);
      return stage("Post merge").screenshot({ animations: "disabled", caret: "hide" });
    };
    const neutralPaint = await stagePaint();
    await press(stage("Post merge"));
    const selectedPaint = await stagePaint();
    assert.ok(!neutralPaint.equals(selectedPaint), label + " stage selection is visibly distinct");
    await count(2);
    assert.equal(await stage("Post merge").getAttribute("aria-pressed"), "true");
    await filter("Actor").selectOption("grok-bot");
    await count(1);
    await row(204).waitFor();
    await filter("Worker").selectOption("cloud-standby");
    await count(1);
    await filter("Claim status").selectOption("active");
    await count(0);
    await filter("Claim status").selectOption("recovery_needed");
    await count(1);
    await press(button("Clear filters"));
    await count(reports.length);
    await row(201).waitFor();
    await assertAllCollapsed("after clearing filters");
    const clearedPaint = await stagePaint();
    if (!mobile) assert.ok(neutralPaint.equals(clearedPaint), label + " clearing restores stage control paint");

    // Inspect a live, locked action as well as a verification-only claim.
    await expand(207);
    await details.waitFor();
    await details.getByText("Latest checkpoint", { exact: true }).first().waitFor();
    const lockedText = await details.innerText();
    assert.match(lockedText, /mark ready/i, label + " active action visible");
    assert.match(lockedText, /Action elapsed[^\d]*(?:[1-5]\d)s/i, label + " active action age visible");

    // Feedback ID filter is a server request, not limited to loaded rows.
    await feedbackId.fill("-1");
    await monitor.getByText(/Enter a valid positive feedback ID/i).waitFor();
    assert.equal(requests.includes("-1"), false, label + " invalid ID is never sent");
    const absentReply = page.waitForResponse(res => new URL(res.url()).pathname === "/api/dev/git-workflow" && new URL(res.url()).searchParams.get("feedback_id") === "99999");
    await feedbackId.fill("99999");
    await absentReply;
    await count(0);
    assert.ok(requests.includes("99999"), label + " absent feedback ID reaches server");
    await feedbackId.fill("");
    await count(reports.length);
    await feedbackId.focus();
    const exactReply = page.waitForResponse(res => new URL(res.url()).pathname === "/api/dev/git-workflow" && new URL(res.url()).searchParams.get("feedback_id") === "206");
    await feedbackId.pressSequentially("206");
    await exactReply;
    await page.waitForFunction(() => document.querySelectorAll("#dev-git-workflow .devgw-row").length === 1);
    assert.ok(requests.includes("206"), label + " exact backend feedback ID filter");
    await row(206).waitFor();
    await expand(206);
    await details.waitFor();
    await details.getByText("Latest checkpoint", { exact: true }).first().waitFor();
    const detailText = await details.innerText();
    for (const text of ["Claim held for", "Action elapsed", "Lease expires", "Last renewal", "Claim generation",
      "Current action", "Desktop checks passed. Mobile browser verification running."]) {
      assert.ok(detailText.toLowerCase().includes(text.toLowerCase()), label + " detail missing " + text);
    }
    assert.match(detailText, /(?:6m\s+(4[0-9]|5[0-9])s|7m\s+[0-9]s)/i, label + " claim age derived from server snapshot");
    assert.match(detailText, /(?:12m\s+[0-2]?[0-9]s|11m\s+5[0-9]s)/i, label + " lease countdown derived from server snapshot");
    assert.ok(!detailText.includes("invocation_id"), label + " no proof secret shown");
    await assertLayout(page, monitor, label + " workflow detail");
    await details.getByText("Claim held for", { exact: true }).first().scrollIntoViewIfNeeded();
    await page.screenshot({ path: "git-workflow-" + label + "-claim.png", animations: "disabled", caret: "hide" });

    if (mobile) {
      await page.setViewportSize({ width: 844, height: 390 });
      await assertLayout(page, monitor, "landscape workflow");
      await details.getByText("Claim held for", { exact: true }).first().scrollIntoViewIfNeeded();
      await page.screenshot({ path: "git-workflow-landscape-claim.png", animations: "disabled", caret: "hide" });
      await page.setViewportSize(size);
      await assertLayout(page, monitor, label + " restored portrait");
    }

    // Change server clock past lease expiry but deliberately leave the
    // returned status active. The browser must not keep showing a live lease.
    // Also exercise stale GitHub snapshots independently from claim status.
    state = { ...state, server_time: time(900), github_status: "stale", github_observed_at: time(-10),
      rows: reports.map(r => ["open", "closed"].includes(r.stage) ? r : { ...r, stage: "unknown" }) };
    await refresh();
    await status(206, "expired").first().waitFor();
    assert.equal(await status(206, "active").count(), 0, label + " expired claim not misrepresented as active");
    await monitor.getByText(/GitHub.*stale|stale.*GitHub/i).first().waitFor();
    assert.equal(await row(206).getAttribute("data-stage"), "unknown", label + " stale PR state is not inferred from a lease");
    await press(button("Clear filters"));
    await count(reports.length);
    await assertAllCollapsed("after clearing filters again");
    await expand(204);
    await details.getByText(/Action remains locked\. Verify fork state before any retry\./i).waitFor();
    await details.getByText(/Unresolved action lock remains reserved/i).waitFor();
    await page.screenshot({ path: "git-workflow-" + label + "-recovery.png", animations: "disabled", caret: "hide" });
    state = { ...state, github_status: "unavailable", github_complete: false, github_observed_at: null,
      rows: state.rows.map(r => ({ ...r, pr_url: null, pr_state: r.pr_number ? "unknown" : null })) };
    await refresh();
    await monitor.getByText(/GitHub.*unavailable|unavailable.*GitHub/i).first().waitFor();
    await status(201, "recovery_needed").first().waitFor();
    assert.equal(await monitor.getByRole("button", { name: /release|force|retry action|acquire claim|mark ready|close feedback/i }).count(), 0,
      label + " monitor exposes no mutation controls");
    // On explicit access denial, previously loaded privileged data is hidden.
    denied = true;
    await refresh(403);
    await monitor.getByText(/account does not have developer access/i).first().waitFor();
    await count(0);
    denied = false;
    state = snapshot();
    await press(button("Try again"));
    await count(reports.length);
    await press(button("Back to Production Feedbacks"));
    await page.locator("#dev-feedbacks").waitFor();
    await monitor.waitFor({ state: "hidden" });
    await press(page.getByRole("button", { name: "Git Workflow", exact: true }));
    await monitor.waitFor();
    await press(button("Close Git Workflow"));
    await monitor.waitFor({ state: "hidden" });
    assert.deepEqual(writes, [], label + " monitor performed no dev mutations");
    assert.deepEqual(errors, [], label + " no browser errors");
    console.log(label + " Git Workflow read-only navigation, lifecycle filters, claim timing, recovery and layout passed");
  } catch (error) {
    await page.screenshot({ path: "failure-git-workflow-" + label + ".png", animations: "disabled", caret: "hide" }).catch(() => {});
    throw error;
  } finally {
    await context.close();
  }
}
const browser = await chromium.launch({ headless: true });
try {
  await exercise(browser, false);
  await exercise(browser, true);
} finally {
  await browser.close();
}
