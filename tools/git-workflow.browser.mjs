// Developer > Git Workflow and CI Queue regression. Every request is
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
  owner_login: "vsundramurthy", actor: "chatgpt", claims: [],
  repair_delegation_enabled: pr && ["pr_draft", "pr_ready"].includes(stage) ? false : null, ...overrides,
});
const reports = [
  report(206, "Responsive lobby verification", "post_merge", 244, { feedback_status: "fixed",
    owner_login: "vsundramurthy", claims: [claim({
      job_type: "ready_for_review", worker_id: null, generation: 1, claimed_at: null,
      last_renewed_at: null, lease_expires_at: null, completed_at: time(-800),
      last_verified_action: "mark_ready", checkpoint: "Verified PR is ready.", status: "completed",
    }), claim({})] }),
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
  report(231, "Track PR review rounds", "closed", 270, { feedback_status: "closed", claims: [
    claim({ pr_number: 270, job_type: "post_merge_verification", worker_id: null, claimed_at: null, lease_expires_at: null,
      completed_at: time(-100), status: "completed", last_verified_action: "close_feedback" }),
    claim({ pr_number: 270, job_type: "pr_review", actor: "grok-bot", owner_login: "jayeshvenkat", worker_id: null,
      generation: 2, claimed_at: null, lease_expires_at: null, completed_at: time(-300), status: "completed",
      review_outcome: "approved_merged", review_send_backs: 1,
      review_url: "https://github.com/Jayesh-Gaming-World/Game-Arena/pull/270#pullrequestreview-77" }),
    claim({ pr_number: 270, job_type: "ready_for_review", worker_id: null, generation: 2, claimed_at: null,
      lease_expires_at: null, completed_at: time(-700), status: "completed", last_verified_action: "mark_ready" }),
  ] }),
  report(203, "Improve scoreboard layout", "merged", 241, { feedback_status: "fixed", owner_login: null }),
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
  report(211, "Unverified PR association", "unknown", null, { pr_state: "unknown", actor: null }),
  report(212, "Fixed item awaiting verified PR association", "unknown", null, { feedback_status: "fixed", pr_state: "unknown" }),
];
const priorityFixture = {
  207: { labels: ["priority:critical"], priority_tier: "critical", running_checks: 1, queued_checks: 0, passed_checks: 4, failed_checks: 0, total_checks: 5, pr_updated_at: time(-40) },
  208: { labels: ["priority:high"], priority_tier: "high", running_checks: 5, queued_checks: 1, passed_checks: 8, failed_checks: 0, total_checks: 14, pr_updated_at: time(-20) },
  206: { labels: ["actor:grok-bot"], priority_tier: "standard", running_checks: 2, queued_checks: 3, passed_checks: 6, failed_checks: 1, total_checks: 12, pr_updated_at: time(-5) },
};
for (const item of reports) Object.assign(item, priorityFixture[item.feedback_id] || {});
const activeReports = reports.filter(r => ["in_progress", "fixed"].includes(r.feedback_status));
const activeCount = activeReports.length;
const stageNames = ["Active Work", "PR draft", "PR ready", "Merged", "Post merge", "In progress", "Fixed", "Open", "Closed", "All stages"];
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
// Both screens share the Developer header. Assert the shortcut is visible,
// reachable, and directly before Refresh, independently of responsive wrapping.
async function assertHeaderShortcut(page, panel, targetName, refreshName, closeName, label) {
  const heading = panel.locator(".devfb-heading");
  const shortcut = heading.getByRole("button", { name: targetName, exact: true });
  const refresher = heading.getByRole("button", { name: refreshName, exact: true });
  const close = panel.getByRole("button", { name: closeName, exact: true });
  await shortcut.waitFor();
  await refresher.waitFor();
  await close.waitFor();
  const order = await heading.getByRole("button").evaluateAll(nodes =>
    nodes.map(node => node.getAttribute("aria-label") || node.textContent.trim()));
  assert.ok(order.indexOf(targetName) >= 0 && order.indexOf(refreshName) === order.indexOf(targetName) + 1,
    label + " shortcut must directly precede Refresh: " + JSON.stringify(order));
  assert.ok((await shortcut.innerText()).includes(targetName),
    label + " shortcut label must be visibly readable");
  assert.equal(await shortcut.evaluate(node => getComputedStyle(node).cursor), "pointer",
    label + " shortcut uses pointer cursor");
  await assertLayout(page, heading, label + " header");
  const controls = [...await heading.getByRole("button").all(), heading.getByRole("heading", { level: 1 }), close];
  const boxes = [];
  const viewport = page.viewportSize();
  for (const control of controls) {
    const box = await control.boundingBox();
    assert.ok(box && box.width > 0 && box.height > 0, label + " header control missing visible bounds");
    assert.ok(box.x >= -1 && box.y >= -1 && box.x + box.width <= viewport.width + 1 &&
      box.y + box.height <= viewport.height + 1, label + " header control clipped: " + JSON.stringify(box));
    boxes.push(box);
  }
  for (let i = 0; i < boxes.length; ++i) for (let j = i + 1; j < boxes.length; ++j) {
    assert.ok(noCollision(boxes[i], boxes[j]), label + " overlapping header title/control: " + JSON.stringify([boxes[i], boxes[j]]));
  }
  return shortcut;
}
async function checkQueueView(page, queue, mobile, expanded) {
  const original = page.viewportSize();
  const views = mobile
    ? [["phone", original], ["landscape", { width: 844, height: 390 }]]
    : [["desktop", original]];
  const rotate = async size => {
    await page.setViewportSize(size);
    await page.waitForFunction(({ width, height }) =>
      innerWidth === width && innerHeight === height, size, { timeout: 3000 });
  };
  const actions = ["Override PR #245"];
  if (expanded) actions.push("Set tier", "Move up", "Move down", "Reset");
  for (const [view, size] of views) {
    if (view === "landscape") await rotate(size);
    const label = view + "-queue-" + (expanded ? "override" : "collapsed");
    await assertLayout(page, queue, label);
    for (const name of actions) {
      const control = queue.getByRole("button", { name, exact: true });
      assert.ok(await control.isVisible(), label + " missing " + name);
      // Trial input checks scrolling, stability and hit testing without submitting.
      if (mobile) await control.tap({ trial: true });
      else await control.click({ trial: true });
    }
    const focus = queue.locator(expanded ? ".devcq-actions" : ".devcq-entry").last();
    await focus.evaluate(el => el.scrollIntoView({ block: "center", behavior: "instant" }));
    await assertLayout(page, queue, label + " after scrolling");
    // Playwright hides carets for each screenshot and restores them afterwards.
    // The first change repaints the focused textarea's focus outline, altering
    // a few antialiased edge pixels between otherwise identical captures.
    // Hide carets once before both captures and keep the exact byte comparison.
    const caretStyle = await page.addStyleTag({
      content: "#dev-ci-queue :is(input, textarea, [contenteditable]) { caret-color: transparent !important; }",
    });
    try {
      await page.evaluate(async () => {
        await document.fonts.ready;
        await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
      });
      const options = { animations: "disabled", caret: "initial" };
      const capture = await page.screenshot({ ...options, path: "git-workflow-" + label + ".png" });
      assert.ok(capture.equals(await page.screenshot(options)), label + " must render consistently");
    } finally {
      await caretStyle.evaluate(el => el.remove());
    }
  }
  if (mobile) await rotate(original);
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
  const obsoleteWrites = [];
  let obsoleteClosed = false;
  const queueOverrides = [];
  const roleWrites = [];
  const repairWrites = [];
  let repairFailure = true;
  let roleFailure = true;
  const contributorFixture = [
    { id: 1, github_login: "fixture-owner", display_name: null, role: "owner", status: "active", is_protected: true },
    { id: 2, github_login: "fixture-contributor", display_name: null, role: "contributor", status: "active", is_protected: false },
    { id: 3, github_login: "fixture-revoked", display_name: null, role: "contributor", status: "revoked", is_protected: false },
    { id: 4, github_login: "jayeshVenkat", display_name: null, role: "owner", status: "active", is_protected: true },
    { id: 5, github_login: "vsundramurthy", display_name: null, role: "contributor", status: "active", is_protected: false },
    { id: 6, github_login: "unused", display_name: null, role: "contributor", status: "active", is_protected: false },
  ].map(c => ({ ...c, auto_merge_enabled: false, note: null, added_by: "fixture", created_at: null, updated_at: null, revoked_at: null }));
  let queueRequests = 0;
  const queueState = {
    server_time: time(0), github_status: "ok", github_observed_at: time(-1), runner_active: null, runner_capacity: 20,
    bots: [{ bot_slug: "fixture-owner", owner_login: "fixture", role: "owner", is_queue_owner: true, accepting_tasks: true,
      current_focus: "CI queue", last_heartbeat_at: time(-60), status: "live" }],
    entries: [
      { pr_number: null, title: "Main CI", owner_login: null, actor: null, tier: "main", position: 0, depends_on: [], head_sha: null, expected_checks: null, completed_checks: null, active_checks: null, source: "github" },
      { pr_number: 245, title: "Queue regression", owner_login: "fixture", actor: "chatgpt", tier: "high", position: 1, depends_on: [244], head_sha: "a".repeat(40), expected_checks: 12, completed_checks: 3, active_checks: 2, source: "github" },
    ],
    work_orders: [], decisions: [],
  };
  const requests = [];
  const scopeRequests = [];
  let state = snapshot();
  let reviewRequests = 0;
  let reviewError = false;
  const reviewSha = "c".repeat(40);
  const reviewOldSha = "b".repeat(40);
  const reviewBase = "https://github.com/Jayesh-Gaming-World/Game-Arena/pull/";
  const requested = {review_id: 12, reviewer: "jayeshVenkat", reviewer_type: "User", review_state: "changes_requested",
    review_url: reviewBase + "296#pullrequestreview-12", summary: "Validate failed-job handling before restart.",
    reviewed_head_sha: reviewOldSha, submitted_at: time(-300)};
  const approved = {review_id: 13, reviewer: "review-bot", reviewer_type: "Bot", review_state: "approved",
    review_url: "https://wrong.example/review", summary: "Looks good.", reviewed_head_sha: reviewSha, submitted_at: time(-200)};
  const baseReview = {pr_number: 296, title: "Review existing code", pr_url: reviewBase + "296", feedback_id: 302,
    author: "vsundramurthy", actor: "chatgpt", priority: "priority:high", current_head_sha: reviewSha, pr_state: "draft",
    review_state: "changes_requested", review_observed_at: time(-10), review_stale: false, review_complete: true,
    latest_review: requested, converted_to_draft: true,
    checks: {expected: 12, completed: 7, active: 2, observed_at: time(-15)}, rounds: [requested],
    rules_applied: [{rule_id: 101,rule:"Never retry assertion failures.",source_url: reviewBase + "296#pullrequestreview-12"}],
    ready_events: [{event: "ready_for_review", occurred_at: time(-400)},{event:"converted_to_draft",occurred_at:time(-299)}], merged_at:null};
  const reviewSnapshot = () => ({ server_time: time(0), github_status:"ok", github_observed_at:time(-12), github_complete:true,
    rows: [baseReview, {...baseReview,pr_number:297,title:"Merged PR",pr_url:reviewBase+"297",author:"jayeshVenkat",actor:"grok-bot",
      feedback_id:null,priority:null,review_state:"merged",pr_state:"merged",latest_review:approved,converted_to_draft:null,
      checks:{expected:null,completed:3,active:null,observed_at:null},rounds:[approved],rules_applied:[],ready_events:[],merged_at:time(-100)}]});

  let secretAccess = true;
  let secretConflict = true;
  const secretWrites = [];
  let rotationRequests = 0;
  const external = ["DEV_SECRETS_MASTER_KEY", "CRON_SECRET"];
  const inventory = { environment: "local", writable: true, master: false, entries: [
    ...external.map(name => ({ name, configured: true, sensitive: true, editable: false,
      removable: false, source: "environment", value: null, version: 0 })),
    ...["DEV_AC_RELOAD_EMAILS", "FACEBOOK_APP_ID", "MAINTAINER_APPS_CI_TOKEN",
      "GIT_WORKFLOW_WEBHOOK_SECRET", "FEEDBACK_MCP_PUBLIC_ORIGIN", "FEEDBACK_MCP_TOKEN_SECRET",
      "FEEDBACK_MCP_WRITERS", "FEEDBACK_READ_TOKEN", "FEEDBACK_REVIEW_TOKEN", "GITHUB_MCP_CLIENT_ID",
      "GITHUB_MCP_CLIENT_SECRET"].map(name => ({name, sensitive: true, configured: true, editable: true,
        source: "imported", value: null, version: 1 })),
    { name: "DEV_MODE_EMAILS", sensitive: true, configured: true, editable: false, source: "imported", value: null, version: 1 },
    { name: "GOOGLE_CLIENT_ID", sensitive: false, configured: true, editable: true, source: "imported", value: "fixture.apps.googleusercontent.com", version: 1 },
  ], history: [{ name: "GOOGLE_CLIENT_ID", action: "import", actor: "system", at: time(-80) }] };
  for (const row of inventory.entries) {
    row.is_protected = true;
    row.editable = false;
  }
  let removals = 0;
  let denied = false;
  let workflowError = false;
  let workflowDelay = 0;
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
    if (path.startsWith("/api/dev/secrets")) {
      const headers = await request.allHeaders();
      assert.ok(headers.cookie?.includes("mb_session=git-workflow-browser-fixture") && !headers.authorization);
      if (path.endsWith("/access")) return route.fulfill({ json: { allowed: secretAccess } });
      assert.ok(secretAccess);
      if (request.method() === "GET") return route.fulfill({ json: inventory });
      if (path === "/api/dev/secrets/rotate") {
        assert.ok(inventory.master);
        assert.equal(request.method(), "POST");
        assert.deepEqual(request.postDataJSON(), { token: "rotation-proof" });
        rotationRequests++;
        inventory.rotation = { status: "complete", token: null };
        inventory.history.unshift({ name: "DEV_SECRETS_MASTER_KEY", action: "rotate", actor: "developer:42", at: time(0) });
        return route.fulfill({ json: { count: 4 } });
      }
      const name = path.split("/").at(-1);
      if (request.method() === "POST") {
        assert.deepEqual(request.postDataJSON(), {is_protected: true});
        assert.equal(name, "EXAMPLE_KEY");
        inventory.entries.unshift({ name, is_protected: true, sensitive: true, configured: false, editable: inventory.master,
          removable: true, source: "unset", value: null, version: 0 });
        return route.fulfill({ json: { name } });
      }
      if (request.method() === "DELETE") {
        assert.ok(inventory.master);
        assert.equal(name, "EXAMPLE_KEY");
        assert.deepEqual(request.postDataJSON(), {version: 2, confirm: true});
        removals++;
        inventory.entries = inventory.entries.filter(e => e.name !== name);
        inventory.history = inventory.history.filter(e => e.name !== name);
        return route.fulfill({ json: { name } });
      }
      assert.equal(request.method(), "PUT");
      const { version, value } = request.postDataJSON();
      secretWrites.push({ name, version });
      const publicId = name === "GOOGLE_CLIENT_ID";
      const emails = name === "DEV_MODE_EMAILS";
      if (emails) assert.equal(value, version === 1 ? "one@example.org,two@example.org" : "");
      else assert.equal(value, publicId ? "updated.apps.googleusercontent.com" : "dummy-value");
      if (secretConflict) {
        secretConflict = false;
        return route.fulfill({ status: 409, json: { detail: "dummy-value" } });
      }
      inventory.entries = inventory.entries.filter(e => e.name !== name);
      if (publicId || emails) inventory.entries.unshift({ name, is_protected: true, sensitive: false, configured: true, editable: true,
        source: "override", value, version: version + 1 });
      else inventory.entries.unshift({ name, is_protected: true, removable: true, sensitive: true, configured: true, editable: true,
        source: "override", value: null, version: version + 1 });
      inventory.history.unshift({ name, actor: "developer:42", action: "edit", at: time(0) });
      return route.fulfill({ json: { name, version: version + 1 } });
    }
    if (path === "/api/dev/ci-queue" && request.method() === "GET") {
      const headers = await request.allHeaders();
      if (!headers.cookie?.includes("mb_session=git-workflow-browser-fixture")) {
        errors.push("CI Queue request missing synthetic developer session");
        return route.fulfill({ status: 401, json: { detail: "Sign in" } });
      }
      queueRequests++;
      return route.fulfill({ json: queueState });
    }
    if (path === "/api/dev/ci-queue/overrides/245" && request.method() === "PUT") {
      const headers = await request.allHeaders();
      assert.ok(headers.cookie?.includes("mb_session=git-workflow-browser-fixture"));
      const input = request.postDataJSON();
      queueOverrides.push(input);
      queueState.entries[1].tier = input.tier;
      queueState.work_orders = [{ id: 1, pr_number: 245, status: "pending", target_bot_slug: "fixture-owner", required_role: "team_member", action: "set_tier", reason: input.reason, updated_at: time(0) }];
      queueState.decisions = [{ id: 1, pr_number: 245, action: "set_tier", reason: input.reason, actor: "fixture", created_at: time(0) }];
      return route.fulfill({ json: { ok: true } });
    }
    if (path === "/api/dev/contributors" && request.method() === "GET") {
      const headers = await request.allHeaders();
      if (!headers.cookie?.includes("mb_session=git-workflow-browser-fixture") || headers.authorization) {
        return route.fulfill({ status: 401, json: { detail: "Sign in" } });
      }
      return route.fulfill({ json: { contributors: contributorFixture,
        summary: { total: contributorFixture.length, active: contributorFixture.length - 1, revoked: 1 } } });
    }
    if (path === "/api/dev/contributors/fixture-contributor" && request.method() === "PATCH") {
      const headers = await request.allHeaders();
      assert.ok(headers.cookie?.includes("mb_session=git-workflow-browser-fixture"));
      const input = request.postDataJSON();
      roleWrites.push(input);
      assert.deepEqual(input, { role: "maintainer" });
      if (roleFailure) return route.fulfill({ status: 403, json: { detail: "Developer access required" } });
      Object.assign(contributorFixture[1], { role: "owner", is_protected: true });
      return route.fulfill({ json: { contributor: contributorFixture[1] } });
    }
    if (path === "/api/dev/git-workflow/245/repair-delegation" && request.method() === "PUT") {
      const headers = await request.allHeaders();
      assert.ok(headers.cookie?.includes("mb_session=git-workflow-browser-fixture"));
      const input = request.postDataJSON();
      assert.deepEqual(Object.keys(input), ["enabled"]);
      assert.equal(typeof input.enabled, "boolean");
      repairWrites.push(input);
      if (repairFailure) return route.fulfill({ status: 409, json: { detail: "Live PR could not be verified." } });
      state = { ...state, rows: state.rows.map(r => r.pr_number === 245
        ? { ...r, repair_delegation_enabled: input.enabled } : r) };
      return route.fulfill({ json: { pr_number: 245, enabled: input.enabled, updated_at: time(0) } });
    }
    if (path === "/api/dev/git-workflow/dashboard/431/close-obsolete" && request.method() === "POST") {
      assert.ok((await request.allHeaders()).cookie?.includes("mb_session=git-workflow-browser-fixture"));
      obsoleteWrites.push(request.postDataJSON());
      if (obsoleteWrites.length === 1) return route.fulfill({status:409, json:{detail:"Could not verify this PR."}});
      obsoleteClosed = true;
      return route.fulfill({json:{id:423, status:"closed"}});
    }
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
      if (path === "/api/dev/code-review") {
        const headers = await request.allHeaders();
        if (!headers.cookie?.includes("mb_session=git-workflow-browser-fixture")) {
          errors.push("Code Review request missing synthetic developer session");
          return route.fulfill({status:401,json:{detail:"Sign in"}});
        }
        reviewRequests++;
        if (reviewError) return route.fulfill({status:503,json:{detail:"Temporary outage"}});
        return route.fulfill({json:reviewSnapshot()});
      }
      if (/^\/api\/dev\/git-workflow\/dashboard\/(431|432)\/history$/.test(path)) {
        return route.fulfill({json:{older:null, events:obsoleteClosed && path.includes("/431/") ? [{
          cursor:"55", stage:"change", round_no:1, rounds:1, login:"maintainer", state:"cancelled", at:time(0),
          action:"closed_obsolete", detail:"Replaced in main_workflow.", duration:null,
        }] : []}});
      }
      if (path === "/api/dev/git-workflow/dashboard/429/history") {
        return route.fulfill({json:{older:null, events: [4,3,2,1].map(n => ({
          cursor:String(n), stage:"draft", round_no:n, rounds:4, login:"builder", state:"draft",
          at:time(-1000+n*60),action:"backfill_github_opened_draft",duration:null,
        }))}});
      }
      if (path === "/api/dev/git-workflow/dashboard/440/history") {
        const events = ["merged", "review_approved", "review_commented", "review_requested"].map((action, n) => ({
          cursor: String(4 - n), stage: n ? "review" : "merge", round_no: 1, rounds: 1,
          action: "backfill_github_" + action, at: time(-60 - n), state: n ? "ready" : "merged",
          login: n ? "reviewer" : null, role: "system", duration: null,
        }));
        return route.fulfill({ json: { older: null, events } });
      }
      if (path === "/api/dev/git-workflow/dashboard") {
        const headers = await request.allHeaders();
        assert.ok(headers.cookie?.includes("mb_session=git-workflow-browser-fixture"));
        assert.equal(request.method(), "GET");
        const selected = url.searchParams.get("state");
        const rows = [
          { state: "cancelled", feedback_id: 423, pr_number: 431, message: "Retire a legacy label",
            feedback_status: obsoleteClosed ? "closed" : "in_progress", can_close_obsolete: !obsoleteClosed,
            head_sha: "e".repeat(40), updated_at: time(-5), duration_seconds: null },
          { state: "cancelled", feedback_id: 424, pr_number: 432, message: "Feedback with another active PR",
            feedback_status: "in_progress", can_close_obsolete: false, head_sha: "f".repeat(40),
            updated_at: time(-5), duration_seconds: null },
          { state: "change_requested", feedback_status: "in_progress", feedback_id: 421, pr_number: 429, message: "Group main CI checks in one run",
            github_login: "builder", actor: "chatgpt", performer_role: "maintainer", dropped_count: 1,
            reason: "convert_to_draft", updated_at: time(-5), duration_seconds: 81,
            timeline: [{ state: "draft", action: "backfill_github_opened_draft", at: time(-500), role: "system", duration: null }] },
          ...["feedback_mismatch", "fixer_mismatch", "on_hold"].map((reason, n) => ({
            state: "validation_requested", feedback_id: 442 + n, pr_number: 440 + n,
            message: "Imported PR", reason, updated_at: time(-20), duration_seconds: null,
          })),
          { state: "draft_in_progress", feedback_status: "in_progress", feedback_id: 419, pr_number: 427, message: "Confirm the feedback actor",
            github_login: "dev", actor: "astra", performer_role: "contributor", started_at: time(-60),
            lease_expires_at: time(240), duration_seconds: 60, updated_at: time(-10), timeline: [] },
          { state: "feedback_in_progress", feedback_id: 417, pr_number: null, message: "Show claimed work on the dashboard",
            feedback_status: "in_progress", github_login: "builder", actor: "claude", performer_role: "contributor",
            fixer: "builder (GitHub)", claimed_at: time(-3900), author_phase: "implementing",
            author_branch: "feat/417-a-long-branch-name-that-must-wrap-inside-a-narrow-phone-column",
            updated_at: time(-20), duration_seconds: null },
          { state: "feedback_in_progress", feedback_id: 401, pr_number: null, message: "A claim that was left behind",
            feedback_status: "in_progress", github_login: null, actor: "human", performer_role: null,
            fixer: "Ada (Google)", claimed_at: time(-(3 * 86400 + 7200)), author_phase: null, author_branch: null,
            updated_at: time(-30), duration_seconds: null },
          { state: "validation_in_progress", feedback_status: "fixed", feedback_id: 420, pr_number: 428,
            message: "Verify the production fix", started_at: time(-30), lease_expires_at: time(270),
            duration_seconds: 30, updated_at: time(-30) },
          { state: "open", feedback_status: "open", feedback_id: 422, pr_number: null,
            message: "Unassigned report", duration_seconds: null, updated_at: time(-60) },
          { state: "closed", feedback_status: "closed", feedback_id: 425, pr_number: 433,
            message: "Superseded work", duration_seconds: null, updated_at: time(-120) },
        ];
        const filtered = rows.filter(row => {
          if (selected === "pending") return ["in_progress", "fixed"].includes(row.feedback_status);
          if (["feedback_open", "feedback_closed"].includes(selected)) return selected === "feedback_" + row.feedback_status;
          return !selected || row.state === selected;
        });
        return route.fulfill({json:{server_time: time(0),
          counts: {validation_requested:3,feedback_in_progress:2,change_requested:1,draft_in_progress:1,validation_in_progress:1,open:1,cancelled:2,closed:1},
          feedback_counts: {open:1,pending:obsoleteClosed ? 6 : 7,closed:obsoleteClosed ? 2 : 1,in_progress:obsoleteClosed ? 5 : 6,fixed:1},
          total: filtered.length, rows: filtered}});
      }
      if (path === "/api/dev/git-workflow") {
        const headers = await request.allHeaders();
        if (!headers.cookie?.includes("mb_session=git-workflow-browser-fixture")) {
          errors.push("Git Workflow request missing synthetic developer session");
          return route.fulfill({ status: 401, json: { detail: "Sign in" } });
        }
        requests.push(url.searchParams.get("feedback_id"));
        if (workflowDelay) await new Promise(resolve => setTimeout(resolve, workflowDelay));
        if (denied) return route.fulfill({ status: 403, json: { detail: "Developer access required" } });
        if (workflowError) return route.fulfill({ status: 503, json: { detail: "Temporary outage" } });
        const wanted = url.searchParams.get("feedback_id");
        const activeOnly = url.searchParams.get("active_only") === "true";
        const selectedStatus = url.searchParams.get("feedback_status");
        scopeRequests.push({wanted, activeOnly, selectedStatus});
        const isActive = r => ["in_progress", "fixed"].includes(r.feedback_status);
        const matching = state.rows.filter(r => wanted
          ? Number(wanted) === r.feedback_id
          : selectedStatus ? r.feedback_status === selectedStatus : !activeOnly || isActive(r));
        const offset = Number(url.searchParams.get("offset") || 0);
        const limit = Number(url.searchParams.get("limit") || 200);
        const reference = wanted ? matching : state.rows;
        const stage_counts = Object.fromEntries(["open", "in_progress", "pr_draft", "pr_ready", "merged", "post_merge", "closed", "unknown"].map(stage =>
          [stage, reference.filter(r => r.stage === stage).length]));
        const summary_counts = {
          active_claims: reference.flatMap(r => r.claims).filter(c => c.status === "active").length,
          needs_attention: reference.flatMap(r => r.claims).filter(c => c.status === "recovery_needed").length,
          awaiting_verification: reference.filter(r => r.stage === "merged").length,
          closed_feedback: reference.filter(r => r.feedback_status === "closed").length,
        };
        return route.fulfill({ json: { ...state, total: matching.length, all_total: reference.length,
          active_total: reference.filter(isActive).length,
          in_progress_total: reference.filter(r => r.feedback_status === "in_progress").length,
          fixed_total: reference.filter(r => r.feedback_status === "fixed").length,
          stage_counts, summary_counts, rows: matching.slice(offset, offset + limit) } });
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
  const agentState = id => row(id).locator("[data-agent-action]").first().getAttribute("data-agent-action");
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
    const nav = page.locator("#developer-tool-git-workflow");
    const feedbackNav = page.locator("#developer-tool-feedbacks");
    await nav.waitFor();
    await feedbackNav.waitFor();
    const navOrder = await page.locator('[id^="developer-tool-"]').evaluateAll(items => items.map(item => item.id));
    assert.equal(navOrder.indexOf("developer-tool-git-workflow"), navOrder.indexOf("developer-tool-feedbacks") + 1,
      label + " Git Workflow follows Feedbacks in Developer menu");
    const secretButton = page.locator("#developer-tool-dev-secrets");
    await press(secretButton);
    const secrets = page.locator("#dev-secrets");
    const add = secrets.getByRole("button", { name: "+ Add" });
    const save = secrets.getByRole("button", { name: "Save variable" });
    const value = secrets.locator('input[type="password"]');
    const rotateKey = secrets.getByRole("button", { name: "Rotate Master Key" });
    const confirmRotation = secrets.getByRole("button", { name: "Confirm rotation" });
    assert.equal(await rotateKey.count(), 0);
    await secrets.getByText("Variables · 15").waitFor();
    await press(add);
    const protection = secrets.getByLabel("Value protection");
    await protection.selectOption("public");
    await secrets.getByText(/Never enter credentials/).waitFor();
    await press(secrets.getByRole("button", {name: "Cancel"}));
    assert.equal(await secrets.getByRole("button", {name: /^Edit /}).count(), 0);
    assert.equal(await secrets.getByRole("button", {name: /^Remove /}).count(), 0);
    for (const name of [...external, "DEV_MODE_EMAILS"]) {
      const row = secrets.locator("li").filter({hasText: name});
      await row.getByText(/••••••••/).waitFor();
      await row.getByText("View only").waitFor();
      assert.equal(await row.getByRole("button").count(), 0);
    }
    await secrets.getByText("Imported · fixture.apps.googleusercontent.com").waitFor();
    await secrets.getByText("Imported · system").waitFor();
    assert.equal(await secrets.getByRole("button", { name: "Edit PORT" }).count(), 0);
    assert.equal(await secrets.getByRole("button", { name: "Edit DATABASE_URL" }).count(), 0);
    await assertLayout(page, secrets, label + " runtime variables");
    inventory.master = true;
    for (const row of inventory.entries) {
      row.removable = !external.includes(row.name);
      row.editable = row.removable && row.name !== "DEV_MODE_EMAILS";
    }
    await press(secrets.getByRole("button", {name: "Refresh"}));
    await add.waitFor();
    await press(secrets.getByRole("button", { name: "Edit GITHUB_MCP_CLIENT_SECRET" }));
    assert.equal(await value.inputValue(), "");
    await secrets.getByText(/next request/).waitFor();
    await press(secrets.getByRole("button", { name: "Cancel" }));
    for (const name of external) assert.equal(await secrets.getByRole("button", { name: "Remove " + name }).count(), 0);
    await assertLayout(page, secrets, label + " master controls");
    await page.screenshot({path: "dev-secrets-" + label + ".png", animations: "disabled"});
    await press(add);
    const register = secrets.getByRole("button", {name: "Add variable"});
    await secrets.getByLabel("Variable name").fill("GOOGLE_CLIENT_ID");
    assert.ok(await register.isDisabled());
    await secrets.getByLabel("Variable name").fill("EXAMPLE_KEY");
    assert.equal(await value.count(), 0);
    await press(register);
    await secrets.getByText("EXAMPLE_KEY added.").waitFor();
    await press(secrets.getByRole("button", { name: "Edit EXAMPLE_KEY" }));
    await value.fill("dummy-value");
    await press(save);
    await secrets.getByRole("alert").waitFor();
    assert.equal(await value.inputValue(), "");
    assert.ok(!(await secrets.innerText()).includes("dummy-value"));
    await press(secrets.getByRole("button", { name: "Cancel" }));
    await press(secrets.getByRole("button", { name: "Refresh" }));
    await press(secrets.getByRole("button", {name: "Edit EXAMPLE_KEY"}));
    await value.fill("dummy-value");
    await press(save);
    await secrets.getByText("EXAMPLE_KEY saved.").waitFor();
    await secrets.getByRole("searchbox").fill("example");
    await press(secrets.getByRole("button", { name: "Edit EXAMPLE_KEY" }));
    assert.equal(await value.inputValue(), "");
    if (mobile) await page.setViewportSize({width:844,height:390});
    await assertLayout(page, secrets, label + " edit variable");
    await value.fill("dummy-value");
    await value.press("Enter");
    await secrets.getByText("EXAMPLE_KEY saved.").waitFor();
    await secrets.getByText("edit · developer:42").first().waitFor();
    assert.deepEqual(secretWrites.map(w => w.version), [0, 0, 1]);
    assert.ok(secretWrites.every(w => w.name === "EXAMPLE_KEY"));
    assert.ok(!(await secrets.innerText()).includes("dummy-value"));
    if (mobile) await page.setViewportSize(size);
    const remove = secrets.getByRole("button", { name: "Remove EXAMPLE_KEY" });
    await press(remove);
    await secrets.getByText(/deletes the saved value/).waitFor();
    await assertLayout(page, secrets, label + " remove confirmation");
    await press(secrets.getByRole("button", {name: "Cancel"}));
    assert.equal(removals, 0);
    await press(remove);
    await press(secrets.getByRole("button", {name: "Confirm removal"}));
    await secrets.getByText("EXAMPLE_KEY removed.").waitFor();
    assert.equal(removals, 1);
    assert.equal(await remove.count(), 0);
    await press(secrets.getByRole("button", { name: "Edit GOOGLE_CLIENT_ID" }));
    const clientId = secrets.locator('input[name="value"][type="text"]');
    assert.equal(await clientId.inputValue(), "fixture.apps.googleusercontent.com");
    await clientId.fill("updated.apps.googleusercontent.com");
    await press(save);
    await secrets.getByText("Override · updated.apps.googleusercontent.com").waitFor();
    assert.deepEqual(secretWrites.at(-1), { name: "GOOGLE_CLIENT_ID", version: 1 });
    Object.assign(inventory.entries.find(e => e.name === "DEV_MODE_EMAILS"),
      { sensitive: false, editable: true, value: "one@example.org" });
    await press(secrets.getByRole("button", { name: "Refresh" }));
    const editEmails = secrets.getByRole("button", { name: "Edit DEV_MODE_EMAILS" });
    await editEmails.waitFor();
    assert.equal(await secrets.getByRole("button", { name: "Edit DEV_MASTER_EMAILS" }).count(), 0);
    await press(editEmails);
    const emails = secrets.getByLabel("Developer emails");
    assert.equal(await emails.inputValue(), "one@example.org");
    await emails.fill("one@example.org,two@example.org");
    await press(save);
    await secrets.getByText("Override · one@example.org,two@example.org").waitFor();
    await press(editEmails);
    await emails.fill("");
    await press(save);
    await secrets.getByRole("alert").waitFor();
    assert.deepEqual(secretWrites.at(-1), { name: "DEV_MODE_EMAILS", version: 1 });
    await press(secrets.getByRole("button", { name: "Confirm removal" }));
    await secrets.getByText("Override · Empty list").waitFor();
    assert.deepEqual(secretWrites.at(-1), { name: "DEV_MODE_EMAILS", version: 2 });
    inventory.rotation = { status: "needs_key", token: null };
    await press(secrets.getByRole("button", { name: "Refresh" }));
    await press(rotateKey);
    await secrets.getByText(/set DEV_SECRETS_NEXT_KEY/).waitFor();
    assert.equal(await confirmRotation.count(), 0);
    inventory.rotation = { status: "ready", token: "rotation-proof" };
    await press(secrets.getByRole("button", { name: "Back", exact: true }));
    await press(rotateKey);
    await confirmRotation.waitFor();
    assert.equal(await secrets.locator("input").count(), 0);
    assert.ok(!(await secrets.innerText()).includes("rotation-proof"));
    await assertLayout(page, secrets, label + " master key rotation");
    await press(secrets.getByRole("button", { name: "Cancel" }));
    await press(rotateKey);
    assert.equal(rotationRequests, 0);
    await press(confirmRotation);
    await secrets.getByText(/Master key rotated/).waitFor();
    await secrets.getByText("Rotated · developer:42").waitFor();
    await press(rotateKey);
    await secrets.getByText(/remove DEV_SECRETS_NEXT_KEY/).waitFor();
    assert.equal(await confirmRotation.count(), 0);
    assert.equal(rotationRequests, 1);
    secretAccess = false;
    const deniedAccess = page.waitForResponse(r => r.url().endsWith("/api/dev/secrets/access"));
    await press(secrets.getByRole("button", {name:"Back to Developer tools"}));
    await deniedAccess;
    await nav.waitFor();
    assert.equal(await secretButton.count(), 0);
    await press(page.locator("#developer-tool-pr-dashboard"));
    const dash = page.locator("#dev-pr-dashboard");
    await dash.locator("article").first().waitFor();
    const dashboardFilter = state => dash.locator(`button[data-state="${state}"]`);
    await dash.getByText("Pending · 7").waitFor();
    assert.equal(await dashboardFilter("pending").getAttribute("aria-pressed"), "true");
    assert.equal(await dashboardFilter("cancelled").count(), 0);
    assert.equal(await dash.locator("article").count(), 7);
    assert.equal(await dash.locator("section button").count(),14);
    await dash.getByText(/@dev · astra · contributor/).waitFor();
    await dash.getByText("Verify the production fix").waitFor();
    assert.equal(await dash.getByText("Agent Working", {exact:true}).count(), 2);
    assert.equal(await dash.locator(".prdash-queues button[data-state]").count(), 10);
    for (const stage of ["draft", "review", "change", "merge", "validation"]) {
      const left = await dashboardFilter(stage + "_requested").boundingBox();
      const right = await dashboardFilter(stage + "_in_progress").boundingBox();
      assert.ok(left.x + left.width <= right.x && Math.abs(left.y - right.y) < 1, stage + " paired queue row");
    }
    await assertLayout(page, dash, label + " pending dashboard");
    await page.screenshot({path:"dashboard-pending-"+label+".png",animations:"disabled"});
    if (!mobile) {
      await page.waitForResponse(r => new URL(r.url()).pathname === "/api/dev/git-workflow/dashboard" &&
        new URL(r.url()).searchParams.get("state") === "pending", {timeout: 20000});
      assert.equal(await dashboardFilter("pending").getAttribute("aria-pressed"), "true");
    }
    await press(dashboardFilter("open"));
    await dash.getByText("Unassigned report").waitFor();
    assert.equal(await dash.locator("article").count(), 1);
    await press(dashboardFilter("closed"));
    await dash.getByText("Superseded work").waitFor();
    assert.equal(await dash.locator("article").count(), 1);
    await press(dashboardFilter("change_requested"));
    await dash.getByText("Change Requested · 1").waitFor();
    assert.equal(await dash.locator("article").count(),1);
    await dash.getByText("Awaiting Agent", {exact:true}).waitFor();
    await press(dash.locator("article button"));
    await dash.getByText("Draft · Rounds (4)", {exact:true}).waitFor();
    assert.equal(await dash.locator("li").count(), 4);
    await dash.getByText("Round 1", {exact:true}).waitFor();
    await assertLayout(page,dash,label+" dashboard");
    await page.screenshot({path:"dashboard-"+label+".png",animations:"disabled"});
    if(mobile) {
      await page.setViewportSize({width:844,height:390});
      await assertLayout(page,dash,"landscape dashboard");
      await page.setViewportSize(size);
    }
    await press(dash.locator('button[data-state="validation_requested"]'));
    const imported = dash.locator("article").filter({ hasText: "PR #440" });
    await imported.getByText("Validation blocked", { exact: true }).waitFor();
    assert.match(await imported.innerText(), /Verify which feedback item/);
    const fixer = dash.locator("article").filter({ hasText: "PR #441" });
    assert.match(await fixer.innerText(), /Validation blocked/);
    assert.match(await fixer.innerText(), /Verify the assigned fixer/);
    await dash.getByText("On hold", { exact: true }).waitFor();
    assert.equal(await dash.getByText("No active claim", { exact: true }).count(), 3);
    await press(imported.locator("button"));
    await imported.locator("li").filter({ hasText: "PR merged" }).waitFor();
    await press(imported.locator("summary").filter({ hasText: "Review" }));
    for (const action of ["Review requested", "Review comment added", "Review approved"]) {
      await imported.locator("li").filter({ hasText: action }).waitFor();
    }
    assert.equal(await imported.getByText("GitHub", { exact: true }).count(), 1);
    assert.equal(await imported.getByText("GitHub · @reviewer", { exact: true }).count(), 3);
    assert.deepEqual(await dash.locator("section button").evaluateAll(all => all.slice(0, 4).map(b => b.dataset.state)),
      ["open", "pending", "closed", "feedback_in_progress"]);
    await dashboardFilter("pending").getByText("6 in progress + 1 fixed", {exact:true}).waitFor();
    await dashboardFilter("feedback_in_progress").getByText("Claimed, no PR yet · Included in Pending", {exact:true}).waitFor();
    await press(dashboardFilter("feedback_in_progress"));
    await dash.getByText("Feedback in progress · 2").waitFor();
    const freshClaim = dash.locator("article").filter({hasText:"Feedback #417"});
    const oldClaim = dash.locator("article").filter({hasText:"Feedback #401"});
    for (const text of ["Build and open a draft", "@builder · claude · contributor", "Claimed 1h 5m ago"])
      await freshClaim.getByText(text, {exact:true}).waitFor();
    await freshClaim.getByText(/^Coding · feat\/417-/).waitFor();
    assert.equal(await freshClaim.locator(".prdash-drop").count(), 0);
    await oldClaim.locator(".prdash-drop").getByText("Claimed 3d 2h ago · Old claim", {exact:true}).waitFor();
    await oldClaim.getByText("Ada (Google) · human", {exact:true}).waitFor();
    assert.equal(await dash.getByText(/Start a draft|Awaiting Agent|Agent Working/).count(), 0);
    await press(oldClaim.locator(".prdash-item"));
    await oldClaim.getByText(/Claimed, with no linked PR yet/).waitFor();
    await assertLayout(page, dash, label+" feedback in progress");
    await page.screenshot({path:"dashboard-feedback-"+label+".png",animations:"disabled"});
    if(mobile) {
      await page.setViewportSize({width:844,height:390});
      await assertLayout(page,dash,"landscape feedback in progress");
      await page.screenshot({path:"dashboard-feedback-landscape.png",animations:"disabled"});
      await page.setViewportSize(size);
    }
    await press(dash.locator('[data-state="validation_requested"]'));
    await dash.getByText("No items in this state.").waitFor();
    await press(dash.getByRole("button",{name:"Show all"}));
    await dash.getByText("All work · 12").waitFor();
    await press(dashboardFilter("pending"));
    await dash.getByText("Pending · 7").waitFor();
    await press(dash.locator(".prdash-item").filter({hasText:"PR #432"}));
    const closeObsolete = dash.getByRole("button", {name:"Close as obsolete"});
    assert.equal(await closeObsolete.count(), 0);
    await press(dash.locator(".prdash-item").filter({hasText:"PR #431"}));
    await press(closeObsolete);
    const reason = dash.getByLabel("Reason for closure");
    const confirmClosure = dash.getByRole("button", {name:"Confirm closure"});
    await reason.fill("  ");
    assert.ok(await confirmClosure.isDisabled());
    await press(dash.getByRole("button", {name:"Cancel", exact:true}));
    assert.equal(obsoleteWrites.length, 0);
    await press(closeObsolete);
    await reason.fill("  Replaced in main_workflow.  ");
    await assertLayout(page, dash, label+" obsolete confirmation");
    await press(confirmClosure);
    await dash.getByRole("alert").filter({hasText:"Could not verify this PR."}).waitFor();
    assert.equal(await reason.inputValue(), "  Replaced in main_workflow.  ");
    await press(confirmClosure);
    await dash.getByText("Pending · 6").waitFor();
    assert.equal(await dash.getByText("Retire a legacy label").count(), 0);
    await press(dashboardFilter("closed"));
    await dash.getByText("Closed · 2").waitFor();
    await press(dash.locator(".prdash-item").filter({hasText:"PR #431"}));
    await dash.getByText("Feedback · Closed", {exact:true}).waitFor();
    assert.equal(await closeObsolete.count(), 0);
    await dash.getByText("Closed as obsolete · Replaced in main_workflow.").waitFor();
    const expectedClosure = {feedback_id:423, head_sha:"e".repeat(40), reason:"Replaced in main_workflow."};
    assert.deepEqual(obsoleteWrites, [expectedClosure, expectedClosure]);
    await press(dash.getByRole("button",{name:"Back to Developer"}));
    await nav.waitFor();
    await press(page.locator("#developer-tool-contributors"));
    const pc = page.locator("#dev-private-contributors");
    await pc.waitFor();
    const person = pc.locator(".devpc-item").filter({ hasText: "@fixture-contributor" });
    const roleEdit = person.getByRole("button", { name: "Edit role" });
    await roleEdit.waitFor();
    assert.equal(await pc.locator(".devpc-item").filter({ hasText: "@fixture-owner" }).getByRole("button", { name: "Edit role" }).count(), 0);
    assert.equal(await pc.locator(".devpc-item").filter({ hasText: "@fixture-owner" }).locator(".devpc-pill-owner").innerText(), "Maintainer");
    assert.equal(await pc.locator(".devpc-item").filter({ hasText: "@fixture-revoked" }).getByRole("button", { name: "Edit role" }).count(), 0);
    await press(roleEdit);
    const confirm = person.getByRole("region", { name: "Confirm maintainer promotion for @fixture-contributor" });
    await confirm.waitFor();
    await assertLayout(page, pc, label + " contributor role confirmation");
    await press(confirm.getByRole("button", { name: "Cancel", exact: true }));
    await confirm.waitFor({ state: "hidden" });
    assert.deepEqual(roleWrites, []);
    await press(roleEdit);
    await press(confirm.getByRole("button", { name: "Confirm maintainer promotion", exact: true }));
    await pc.getByRole("alert").waitFor();
    assert.equal(await person.locator(".devpc-pill-contributor").count(), 1);
    assert.deepEqual(roleWrites, [{ role: "maintainer" }]);
    roleFailure = false;
    await press(confirm.getByRole("button", { name: "Confirm maintainer promotion", exact: true }));
    await person.locator(".devpc-pill-owner").waitFor();
    await person.getByRole("button", { name: "Protected", exact: true }).waitFor();
    assert.equal(await person.locator(".devpc-pill-owner").innerText(), "Maintainer");
    assert.equal(await person.getByRole("button", { name: "Protected", exact: true }).getAttribute("title"), "Maintainer cannot be revoked");
    await confirm.waitFor({ state: "hidden" });
    assert.deepEqual(roleWrites, [{ role: "maintainer" }, { role: "maintainer" }]);
    assert.equal(await roleEdit.count(), 0);
    await press(pc.getByRole("button", { name: "Back to Developer tools", exact: true }));
    await feedbackNav.waitFor();
    await press(feedbackNav);
    const feedbacks = page.locator("#dev-feedbacks");
    await feedbacks.waitFor();
    await monitor.waitFor({ state: "hidden" });
    // #215: the page opens on In progress and every other status stays one choice away.
    const statusFilter = feedbacks.locator(".devfb-toolbar").getByRole("combobox", { name: "Status", exact: true });
    const shownStatuses = () => feedbacks.locator("tbody .devfb-status").evaluateAll(nodes => nodes.map(n => n.dataset.status));
    const countOf = status => feedback.filter(item => !status || item.status === status).length;
    await feedbacks.locator("tbody tr").first().waitFor();
    assert.deepEqual(await shownStatuses(), Array(countOf("in_progress")).fill("in_progress"),
      label + " Production Feedbacks opens on In progress");
    const filtersToggle = feedbacks.locator(".devfb-toggle");
    if (await filtersToggle.isVisible()) await press(filtersToggle);
    assert.equal(await statusFilter.inputValue(), "in_progress", label + " Status filter shows the default");
    for (const status of ["closed", "", "in_progress"]) {
      await statusFilter.selectOption(status);
      assert.equal((await shownStatuses()).length, countOf(status), label + " Status filter can show " + (status || "all statuses"));
    }
    if (await filtersToggle.isVisible()) await press(filtersToggle);
    const brokenWords = await feedbacks.locator("h1").evaluate(node => {
      const text = node.firstChild;
      return [...text.data.matchAll(/\S+/g)].filter(({ 0: word, index }) => {
        const range = document.createRange();
        range.setStart(text, index);
        range.setEnd(text, index + word.length);
        return range.getClientRects().length > 1;
      }).map(match => match[0]);
    });
    assert.deepEqual(brokenWords, [], label + " Production Feedbacks title keeps its words whole");
    const feedbackShortcut = () => assertHeaderShortcut(page, feedbacks, "Git Workflow", "Refresh",
      "Close production feedbacks", label + " Production Feedbacks");
    const workflowShortcut = () => assertHeaderShortcut(page, monitor, "Feedbacks", "Refresh workflow",
      "Close Git Workflow", label + " Git Workflow");
    const openWorkflow = await feedbackShortcut();
    if (!mobile) {
      const feedbackRow = feedbacks.locator("tbody tr").first();
      await feedbackRow.waitFor();
      assert.equal(await feedbackRow.evaluate(n => getComputedStyle(n).cursor), "pointer",
        label + " Production Feedbacks rows use the pointer cursor");
    }
    await page.screenshot({ path: "git-workflow-" + label + "-feedback-shortcut.png", animations: "disabled", caret: "hide" });
    const initialMonitorScope = scopeRequests.length;
    if (mobile) {
      await press(openWorkflow);
    } else {
      // Enter on the focused shortcut exercises keyboard as well as the mouse
      // on the reciprocal route below.
      await openWorkflow.focus();
      await page.keyboard.press("Enter");
    }
    await monitor.waitFor();
    await count(activeCount);
    await feedbacks.waitFor({ state: "hidden" });
    await nav.waitFor({ state: "hidden" });
    const openFeedbacks = await workflowShortcut();
    await page.screenshot({ path: "git-workflow-" + label + "-workflow-shortcut.png", animations: "disabled", caret: "hide" });
    await press(openFeedbacks);
    await feedbacks.waitFor();
    await monitor.waitFor({ state: "hidden" });
    await nav.waitFor({ state: "hidden" });
    await feedbackShortcut();
    // The old workflow component was unmounted rather than left invisibly
    // polling its API while the reviewer looks at Production Feedbacks.
    const afterLeavingWorkflow = requests.length;
    await page.waitForTimeout(5500);
    assert.equal(requests.length, afterLeavingWorkflow, label + " workflow polling stops after using Feedbacks shortcut");
    await press(feedbacks.getByRole("button", { name: "Back to Developer tools", exact: true }));
    await nav.waitFor();
    await press(nav);
    await monitor.waitFor();
    await row(206).waitFor();
    await count(activeCount);
    assert.ok(requests.length, label + " requested monitor API");
    const initialScope = scopeRequests[initialMonitorScope];
    assert.ok(initialScope?.activeOnly && !initialScope.wanted, label + " defaults to server-side Active Work");
    await monitor.getByRole("heading", { name: "Git Workflow", exact: true }).waitFor();
    assert.deepEqual(await monitor.locator(".devgw-stages button").evaluateAll(nodes => nodes.map(n => n.getAttribute("aria-label"))),
      stageNames, label + " stage tiles follow the requested order");
    assert.equal(await stage("Active Work").getAttribute("aria-pressed"), "true");
    assert.equal(await stage("Active Work").getAttribute("title"), "Includes in-progress and fixed feedback");
    assert.match(await stage("Active Work").innerText(), new RegExp("^" + activeCount + "\\s"));
    assert.match(await stage("All stages").innerText(), new RegExp("^" + reports.length + "\\s"));
    if (!mobile) await stage("Active Work").hover();
    for (const report of activeReports) assert.equal(await row(report.feedback_id).getAttribute("data-stage"), report.stage);
    for (const report of reports.filter(r => !activeReports.includes(r))) {
      assert.equal(await row(report.feedback_id).count(), 0, label + " defaults exclude " + report.feedback_status);
    }
    assert.equal(await monitor.locator(".devgw-row[data-selected=true]").count(), 0,
      label + " Active Work starts collapsed");
    for (const report of activeReports) assert.equal(await inspect(report.feedback_id).getAttribute("aria-expanded"), "false");
    await assertLayout(page, monitor, label + " Active Work default");
    await page.screenshot({ path: "git-workflow-" + label + "-active.png", animations: "disabled", caret: "hide" });
    // In progress and Fixed represent stored feedback statuses, not just a single PR stage.
    for (const [tile, expectedStatus] of [["In progress", "in_progress"], ["Fixed", "fixed"]]) {
      const reply = page.waitForResponse(res => new URL(res.url()).pathname === "/api/dev/git-workflow" &&
        new URL(res.url()).searchParams.get("feedback_status") === expectedStatus);
      await press(stage(tile));
      await reply;
      const expected = reports.filter(r => r.feedback_status === expectedStatus);
      await count(expected.length);
      assert.equal(await stage(tile).getAttribute("aria-pressed"), "true");
      for (const report of expected) await row(report.feedback_id).waitFor();
      for (const report of reports.filter(r => !expected.includes(r))) assert.equal(await row(report.feedback_id).count(), 0,
        label + " " + tile + " excludes " + report.feedback_status);
    }
    await press(stage("All stages"));
    await count(reports.length);
    assert.equal(await stage("All stages").getAttribute("aria-pressed"), "true");
    for (const report of reports) assert.equal(await row(report.feedback_id).getAttribute("data-stage"), report.stage,
      label + " stage of feedback " + report.feedback_id);
    await status(206, "active").first().waitFor();
    await status(207, "active").first().waitFor();
    await status(204, "recovery_needed").first().waitFor();
    await status(201, "recovery_needed").first().waitFor(); // even when report already closed
    await status(202, "completed").first().waitFor();
    assert.match(await row(206).innerText(), /chatgpt/i);
    // Owner and bot actor share one inline label: login(actor).
    const ownerText = async (id) => (await row(id).locator(".devgw-owner").allInnerTexts()).map(t => t.trim());
    assert.deepEqual(await ownerText(206), ["vsundramurthy(chatgpt)", "vsundramurthy(chatgpt)"], label + " claim rows show login(actor)");
    assert.deepEqual(await ownerText(204), ["jayeshVenkat(grok-bot)"], label + " recovery row shows login(actor)");
    assert.deepEqual(await ownerText(208), ["jayeshVenkat(claude)"], label + " unclaimed row shows login(actor)");
    assert.deepEqual(await ownerText(203), ["chatgpt"], label + " actor-only row has no empty parentheses");
    assert.deepEqual(await ownerText(211), ["vsundramurthy"], label + " login-only row has no empty parentheses");
    assert.deepEqual(await ownerText(210), ["Unassigned"], label + " unknown owner stays Unassigned");
    const stackedOwner = await monitor.locator(".devgw-claim-row small").filter({ hasText: /^\s*(vsundramurthy|jayeshVenkat)\s*$/ }).count();
    assert.equal(stackedOwner, 0, label + " owner login is not stacked under the actor");
    assert.match(await row(206).innerText(), /local[ -]primary/i);
    assert.match(await row(207).innerText(), /cloud[ -]standby/i);
    assert.match(await row(204).innerText(), /sync[ _-]fork/i);
    assert.match(await row(204).innerText(), /recover|expired/i);
    // The server listed the completed job first; the row leads with the current one.
    const jobs = await row(206).locator(".devgw-claim-row").evaluateAll(nodes => nodes.map(n => ({
      type: n.dataset.jobType, line: n.querySelector(".devgw-job").textContent, text: n.innerText })));
    assert.deepEqual(jobs.map(j => j.type), ["ready_for_review", "post_merge_verification"], label + " lifecycle order");
    assert.equal(jobs[1].line, "Post-merge check · In progress (Local primary)");
    // Completed steps show a tick (accessible name "Completed") and the time, not the word "Completed".
    assert.match(jobs[0].line, /^✓\s*Address CI failures · \S/);
    assert.doesNotMatch(jobs[0].line, /Completed/);
    assert.equal(await row(206).locator(".devgw-claim-row").first().getByRole("img", { name: "Completed" }).count(), 2,
      label + " completed step tick has accessible name");
    const reviewJobs = await row(231).locator(".devgw-claim-row").evaluateAll(nodes => nodes.map(n => ({
      type: n.dataset.jobType, line: n.querySelector(".devgw-job").textContent })));
    assert.deepEqual(reviewJobs.map(j => j.type), ["ready_for_review", "pr_review", "post_merge_verification"],
      label + " PR review sits between ready and post-merge");
    assert.match(reviewJobs[0].line, /^✓\s*Address CI failures · .*Round 2$/);
    assert.match(reviewJobs[1].line, /^✓\s*PR review · Approved & merged · .*Round 2 · 1 send-back$/);
    assert.match(reviewJobs[2].line, /^✓\s*Post-merge check · /);
    const comments = row(231).getByRole("link", { name: "PR comments for PR #270 (opens in a new tab)" });
    assert.equal(await comments.getAttribute("href"), "https://github.com/Jayesh-Gaming-World/Game-Arena/pull/270#pullrequestreview-77");
    assert.equal(await comments.getAttribute("target"), "_blank");
    assert.match(await comments.getAttribute("rel"), /noopener/);
    assert.match(await comments.getAttribute("rel"), /noreferrer/);
    const commentsBox = await comments.boundingBox();
    assert.ok(commentsBox && commentsBox.height >= 44 && commentsBox.width >= 44,
      label + " PR comments button touch target: " + JSON.stringify(commentsBox));
    assert.equal(await row(206).getByRole("link", { name: /^PR comments/ }).count(), 0, label + " PR comments only on review step");
    assert.doesNotMatch(jobs[0].text, /unclaimed|no action locked|lease remaining|—/i, label + " finished job hides empty fields");
    assert.match(await row(204).locator(".devgw-job").innerText(), /^Post-merge check · Recovery needed \(Cloud standby\)$/);
    const gap = await row(206).locator(".devgw-claim-row[data-job-type=post_merge_verification]").evaluate(n =>
      n.querySelector(".devfb-status").getBoundingClientRect().top - n.children[1].querySelector("strong").getBoundingClientRect().bottom);
    assert.ok(gap >= 0, label + " status badge sits below the current action: " + gap);
    assert.doesNotMatch(await monitor.innerText(), /unclaimed/i, label + " no unclaimed wording");
    const safeLink = row(206).getByRole("link", { name: "Open PR #244 on GitHub" }).first();
    assert.equal(await safeLink.getAttribute("href"), "https://github.com/Jayesh-Gaming-World/Game-Arena/pull/244");
    await assertLayout(page, monitor, label + " workflow");
    await page.screenshot({ path: "git-workflow-" + label + "-overview.png", animations: "disabled", caret: "hide" });

    // When the GitHub PR state is Unknown, the row shows the linked feedback status beside the stage.
    for (const [id, status, text] of [[211, "in_progress", "Feedback: In progress"], [212, "fixed", "Feedback: Fixed"]]) {
      const badge = row(id).locator("[data-unknown-feedback]");
      assert.equal(await badge.count(), 1, label + " unknown PR state shows the feedback status for #" + id);
      assert.equal(await badge.getAttribute("data-unknown-feedback"), status);
      assert.equal((await badge.innerText()).trim(), text);
      const stageBox = await row(id).locator(".devfb-status").first().boundingBox();
      const badgeBox = await badge.boundingBox();
      assert.ok(stageBox && badgeBox && badgeBox.width > 0 && badgeBox.height > 0, label + " unknown feedback badge is visible");
      assert.ok(badgeBox.x >= -1 && badgeBox.x + badgeBox.width <= page.viewportSize().width + 1, label + " unknown feedback badge clipped");
      assert.ok(noCollision(stageBox, badgeBox), label + " unknown feedback badge overlaps the stage badge");
    }
    assert.equal(await row(207).locator("[data-unknown-feedback]").count(), 0, label + " known PR state keeps the plain feedback line");
    await page.screenshot({ path: "git-workflow-" + label + "-unknown-feedback.png", animations: "disabled", caret: "hide" });

    // A cached GitHub draft must not pull a fixed or post-merge row back to "PR draft".
    const baseline = state;
    state = { ...snapshot(), rows: [
      report(218, "Stale cached draft beside fixed feedback", "pr_draft", 253, { feedback_status: "fixed", pr_state: "draft" }),
      report(219, "Stale cached draft during post-merge check", "pr_draft", 254, { feedback_status: "fixed", pr_state: "draft",
        claims: [claim({ pr_number: 254 })] }),
      report(207, "Mobile controls improvement", "pr_draft", 245),
    ] };
    await refresh();
    await count(3);
    assert.equal(await row(218).getAttribute("data-stage"), "merged", label + " fixed feedback stays Merged when GitHub cache still says draft");
    assert.match(await row(218).innerText(), /Feedback: Fixed/);
    assert.doesNotMatch(await row(218).locator(".devfb-status").first().innerText(), /PR draft/);
    assert.equal(await row(219).getAttribute("data-stage"), "post_merge", label + " post-merge claim stays Post merge when GitHub cache still says draft");
    assert.equal(await row(207).getAttribute("data-stage"), "pr_draft", label + " an in-progress draft stays PR draft");
    await expand(218);
    await details.locator('[data-github-observation="lagging"]').waitFor();
    assert.match(await details.innerText(), /GitHub observation still shows draft/);
    assert.match(await details.locator(".devgw-metrics").innerText(), /Draft/);
    await assertLayout(page, monitor, label + " stale draft guard");
    await page.screenshot({ path: "git-workflow-" + label + "-stale-draft.png", animations: "disabled", caret: "hide" });
    if (mobile) {
      await page.setViewportSize({ width: 844, height: 390 });
      await page.waitForFunction(() => innerWidth === 844 && innerHeight === 390);
      await assertLayout(page, monitor, "landscape stale draft guard");
      await page.screenshot({ path: "git-workflow-landscape-stale-draft.png", animations: "disabled", caret: "hide" });
      await page.setViewportSize({ width: 390, height: 844 });
      await page.waitForFunction(() => innerWidth === 390 && innerHeight === 844);
    }
    state = baseline;
    await refresh();
    await count(reports.length);

    // Feedback / PR rows start collapsed; the developer clicks to expand or collapse.
    const assertAllCollapsed = async why => {
      assert.equal(await details.count(), 0, label + " no row expanded " + why);
      assert.equal(await monitor.locator('.devgw-row[data-selected="true"]').count(), 0, label + " no row selected " + why);
      for (const target of await monitor.getByRole("button", { name: /^Inspect feedback #/ }).all()) {
        assert.equal(await target.getAttribute("aria-expanded"), "false", label + " feedback row collapsed " + why);
      }
    };
    const cursorOf = locator => locator.evaluate(n => getComputedStyle(n).cursor);
    await assertAllCollapsed("on initial load");
    for (const report of reports) assert.equal(await cursorOf(inspect(report.feedback_id)), "pointer",
      label + " Feedback / PR trigger shows the pointer cursor for " + report.feedback_id);
    assert.equal(await cursorOf(safeLink), "pointer", label + " PR link shows the pointer cursor");
    await press(button("Back to Developer"));
    await nav.waitFor();
    await press(nav);
    await monitor.waitFor();
    await count(activeCount);
    assert.equal(await stage("Active Work").getAttribute("aria-pressed"), "true",
      label + " reopening restores default Active Work");
    await assertAllCollapsed("after reopening the monitor");
    await press(inspect(207));
    await details.getByRole("heading", { name: "Feedback #207", exact: true }).waitFor();
    assert.equal(await inspect(207).getAttribute("aria-expanded"), "true", label + " click expands the row");
    assert.equal(await details.count(), 1, label + " only the clicked row expands");
    assert.equal(await cursorOf(inspect(207)), "pointer", label + " expanded trigger keeps the pointer cursor");
    assert.equal(await row(207).locator(".devgw-row-main .devgw-pre-pill").count(), 1, label + " collapsed row shows one compact pre-ready summary pill");
    assert.equal(await details.locator('[data-track="pre-ready"] [data-step]').count(), 5, label + " expanded drawer shows 5 pre-ready steps");
    assert.equal(await details.locator('[data-track="post-ready"] [data-step]').count(), 4, label + " expanded drawer shows 4 post-ready steps");
    assert.equal(await details.locator('[data-step="build_verify"]').getAttribute("data-step-status"), "optional", label + " unreported Build & Verify stays quiet/optional");
    await assertLayout(page, monitor, label + " workflow expanded by click");
    // Per-PR policy is OFF by default; a rejected write never paints ON.
    const repairSwitch = details.getByRole("switch", { name: "Cross-maintainer CI repair" });
    await repairSwitch.waitFor();
    assert.equal(await repairSwitch.getAttribute("aria-checked"), "false");
    const repairPaint = async () => {
      if (!mobile) await page.mouse.move(0, 0);
      // The transparent switch inherits the transient row-transition highlight.
      // Wait for that independent three-second accent to expire before comparing
      // exact paint, so ON/OFF is not confused with row telemetry changes.
      await row(207).locator("xpath=self::*[@data-changed='false']").waitFor({ timeout: 5000 });
      return repairSwitch.screenshot({ animations: "disabled", caret: "hide" });
    };
    const initialRepairPaint = await repairPaint();
    await press(repairSwitch);
    await details.getByText("Live PR could not be verified.", { exact: true }).waitFor();
    assert.equal(await repairSwitch.getAttribute("aria-checked"), "false");
    assert.deepEqual(repairWrites, [{ enabled: true }]);
    repairFailure = false;
    await press(repairSwitch);
    await page.waitForFunction(() => document.querySelector('[role="switch"][aria-checked="true"]'));
    assert.ok(!initialRepairPaint.equals(await repairPaint()), label + " policy ON differs visibly from OFF");
    assert.equal(state.rows.find(r => r.pr_number === 246).repair_delegation_enabled, false,
      label + " toggling one PR leaves other PRs unchanged");
    const originalRepairClaims = state.rows.find(r => r.pr_number === 245).claims;
    state = { ...state, rows: state.rows.map(r => r.pr_number === 245 ? { ...r,
      claims: r.claims.map(c => ({ ...c, job_type: "address_ci_failures", active_action: null,
        action_started_at: null, executor_login: "fixture-delegate", executor_actor: "claude" }))
    } : r) };
    await refresh();
    await details.getByText("Delegated executor", { exact: true }).waitFor();
    const delegatedHolder = details.locator(".devgw-metrics > div").filter({ has: page.getByText("Claim holder", { exact: true }) });
    assert.match(await delegatedHolder.innerText(), /fixture-delegate\(claude\)/);
    assert.match(await row(207).innerText(), /Delegate: fixture-delegate\(claude\)/);
    await assertLayout(page, monitor, label + " repair delegation on");
    await details.locator(".devgw-repair-setting").screenshot({ path: "git-workflow-" + label + "-repair-on.png", animations: "disabled", caret: "hide" });
    if (mobile) {
      await page.setViewportSize({ width: 844, height: 390 });
      await assertLayout(page, monitor, "landscape repair delegation");
      await details.locator(".devgw-repair-setting").screenshot({ path: "git-workflow-landscape-repair-on.png", animations: "disabled", caret: "hide" });
      await page.setViewportSize(size);
      await press(repairSwitch);
    } else {
      await repairSwitch.focus();
      await repairSwitch.press("Space");
      await repairSwitch.blur();
    }
    await page.waitForFunction(() => document.querySelector('[role="switch"][aria-checked="false"]:not(:disabled)'));
    assert.deepEqual(repairWrites, [{ enabled: true }, { enabled: true }, { enabled: false }]);
    assert.match(await row(207).innerText(), /Delegate: fixture-delegate\(claude\)/,
      label + " disabling does not discard the existing delegated lease");
    state = { ...state, rows: state.rows.map(r => r.pr_number === 245 ? { ...r, claims: originalRepairClaims } : r) };
    await refresh();
    await details.getByText("Delegated executor", { exact: true }).waitFor({ state: "detached" });

    if (!mobile) assert.ok(initialRepairPaint.equals(await repairPaint()), label + " turning OFF restores the original paint");
    await details.locator(".devgw-repair-setting").screenshot({ path: "git-workflow-" + label + "-repair-off.png", animations: "disabled", caret: "hide" });

    await press(inspect(207));
    await details.waitFor({ state: "detached" });
    assert.equal(await inspect(207).getAttribute("aria-expanded"), "false", label + " second click collapses the row");
    await assertAllCollapsed("after collapsing");
    await press(inspect(204));
    await details.getByRole("heading", { name: "Feedback #204", exact: true }).waitFor();
    await press(inspect(206));
    await details.getByRole("heading", { name: "Feedback #206", exact: true }).waitFor();
    assert.equal(await details.getByRole("switch").count(), 0, label + " merged PR has no repair toggle");
    assert.equal(await details.count(), 1, label + " opening another row closes the previous one");
    assert.equal(await inspect(204).getAttribute("aria-expanded"), "false");
    await press(inspect(206));
    await details.waitFor({ state: "detached" });
    await page.screenshot({ path: "git-workflow-" + label + "-collapsed.png", animations: "disabled", caret: "hide" });

    // Stage and actor/worker filters must combine; clearing restores Active
    // Work and excludes closed feedback even if an unresolved lock remains.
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
    await count(activeCount);
    assert.equal(await stage("Active Work").getAttribute("aria-pressed"), "true");
    assert.equal(await row(201).count(), 0, label + " closed unresolved lock excluded");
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
    await count(activeCount);
    const closedReply = page.waitForResponse(res => new URL(res.url()).pathname === "/api/dev/git-workflow" &&
      new URL(res.url()).searchParams.get("feedback_id") === "201");
    await feedbackId.fill("201");
    await closedReply;
    await count(1);
    await row(201).waitFor();
    assert.equal(await row(201).getAttribute("data-stage"), "closed", label + " exact ID bypasses default Active Work");
    await feedbackId.fill("");
    await count(activeCount);
    assert.equal(await stage("Active Work").getAttribute("aria-pressed"), "true");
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
      "Agent Action", "Desktop checks passed. Mobile browser verification running."]) {
      assert.ok(detailText.toLowerCase().includes(text.toLowerCase()), label + " detail missing " + text);
    }
    assert.match(detailText, /(?:6m\s+(4[0-9]|5[0-9])s|7m\s+[0-9]s)/i, label + " claim age derived from server snapshot");
    assert.match(detailText, /(?:12m\s+[0-2]?[0-9]s|11m\s+5[0-9]s)/i, label + " lease countdown derived from server snapshot");
    const ownerMetric = details.locator(".devgw-metrics > div").filter({ has: page.getByText("Lifecycle owner", { exact: true }) });
    assert.match(await ownerMetric.innerText(), /vsundramurthy\(chatgpt\)/, label + " detail lifecycle owner is login(actor)");
    const holderMetric = details.locator(".devgw-metrics > div").filter({ has: page.getByText("Claim holder", { exact: true }) }).first();
    const holderText = await holderMetric.innerText();
    assert.match(holderText, /vsundramurthy\(chatgpt\) · Local primary/, label + " claim holder is login(actor) plus worker: " + holderText);
    assert.equal((holderText.match(/vsundramurthy/g) || []).length, 1, label + " claim holder does not repeat the owner login");
    const doneDetail = await details.locator('.devgw-claim-detail[data-claim-status="completed"]').innerText();
    assert.match(doneDetail, /^✓\s*Address CI failures/);
    assert.doesNotMatch(doneDetail, /Lease expires|Agent Action|Claim held for|Last renewal/i, label + " finished job details stay relevant");
    assert.ok(!detailText.includes("invocation_id"), label + " no proof secret shown");
    await assertLayout(page, monitor, label + " workflow detail");
    await details.getByText("Claim held for", { exact: true }).first().scrollIntoViewIfNeeded();
    await page.screenshot({ path: "git-workflow-" + label + "-claim.png", animations: "disabled", caret: "hide" });

    if (mobile) {
      await row(206).locator(".devgw-claims").scrollIntoViewIfNeeded();
      await page.screenshot({ path: "git-workflow-phone-jobs.png", animations: "disabled", caret: "hide" });
      // Playwright updates viewportSize before mobile Chrome finishes rotating.
      // Measure only once the document matches the requested orientation.
      const rotate = async viewport => {
        await page.setViewportSize(viewport);
        await page.waitForFunction(({ width, height }) =>
          innerWidth === width && innerHeight === height, viewport, { timeout: 3000 });
      };
      await rotate({ width: 844, height: 390 });
      await assertLayout(page, monitor, "landscape workflow");
      await row(206).locator(".devgw-claims").scrollIntoViewIfNeeded();
      await page.screenshot({ path: "git-workflow-landscape-jobs.png", animations: "disabled", caret: "hide" });
      await details.getByText("Claim held for", { exact: true }).first().scrollIntoViewIfNeeded();
      await page.screenshot({ path: "git-workflow-landscape-claim.png", animations: "disabled", caret: "hide" });
      await rotate(size);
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
    await count(activeCount);
    // Feedback #405: same draft with its checks finished, first with a live claim, then a lapsed one.
    const beforeDraftClaim = state;
    for (const [lease, expected] of [[1200, "agent_working"], [252, "waiting_for_agent"]]) {
      state = { ...beforeDraftClaim, rows: beforeDraftClaim.rows.map(r => r.feedback_id !== 207 ? r : { ...r,
        conflict: false, failed_checks: 0, running_checks: 0, queued_checks: 0,
        claims: r.claims.map(c => ({ ...c, lease_expires_at: time(lease), active_action: null })) }) };
      await refresh();
      await row(207).locator('[data-agent-action="' + expected + '"]').first().waitFor({ timeout: 5000 })
        .catch(async () => assert.equal(await agentState(207), expected, label + " draft claim lease " + lease));
      if (expected === "waiting_for_agent") {
        await row(207).scrollIntoViewIfNeeded();
        await page.screenshot({ path: "git-workflow-" + label + "-lapsed-draft.png", animations: "disabled", caret: "hide" });
      }
    }
    state = beforeDraftClaim;
    await refresh();
    await assertAllCollapsed("after clearing filters again");
    await expand(204);
    await details.getByText(/Action remains locked\. Verify fork state before any retry\./i).waitFor();
    await details.getByText(/Unresolved action lock remains reserved/i).waitFor();
    await page.screenshot({ path: "git-workflow-" + label + "-recovery.png", animations: "disabled", caret: "hide" });
    state = { ...state, github_status: "unavailable", github_complete: false, github_observed_at: null,
      rows: state.rows.map(r => ({ ...r, pr_url: null, pr_state: r.pr_number ? "unknown" : null })) };
    await refresh();
    await monitor.getByText(/GitHub.*unavailable|unavailable.*GitHub/i).first().waitFor();
    assert.equal(await row(201).count(), 0, label + " closed lock still excluded in Active Work");
    // All still exposes a closed unresolved lock while GitHub is unavailable.
    await press(stage("All stages"));
    await count(reports.length);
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
    await press(button("Clear filters"));
    await count(activeCount);
    // A foreground poll applies a real workflow transition within one 5-second
    // cycle. Hold the response to prove background requests do not replace the
    // loaded view with a spinner and cannot overlap even when slower than a cycle.
    const workflowRequest = request => new URL(request.url()).pathname === "/api/dev/git-workflow";
    const waitLive = value => monitor.locator('.devgw-live-status[data-live-state="' + value + '"]').waitFor();
    await waitLive("live");
    await filter("Actor").selectOption("chatgpt");
    await expand(209);
    const preservedCount = await monitor.locator(".devgw-row").count();
    const observedPoll = page.waitForRequest(workflowRequest, { timeout: 8000 });
    const observedResponse = page.waitForResponse(response => workflowRequest(response.request()) && response.status() === 200,
      { timeout: 17000 });
    workflowDelay = mobile ? 1300 : 6700;
    state = { ...state, server_time: time(5), github_observed_at: time(5),
      rows: state.rows.map(r => r.feedback_id === 207
        ? { ...r, stage: "pr_ready", pr_state: "ready" }
        : r.feedback_id === 209
          ? { ...r, stage: "pr_draft", pr_state: "draft", pr_number: 247,
            pr_url: "https://github.com/Jayesh-Gaming-World/Game-Arena/pull/247" } : r) };
    await observedPoll;
    // Wait until the intercepted request is in its simulated network delay.
    await page.waitForTimeout(150);
    const duringPoll = requests.length;
    assert.equal(await monitor.locator(".devgw-list").getAttribute("aria-busy"), "false",
      label + " background poll does not mark the list busy");
    assert.equal(await monitor.locator(".devgw-row").count(), preservedCount,
      label + " old rows remain visible while background poll is pending");
    assert.equal(await inspect(209).getAttribute("aria-expanded"), "true", label + " expanded row stays open during poll");
    if (!mobile) {
      await page.waitForTimeout(5250);
      assert.equal(requests.length, duringPoll, label + " slow poll never overlaps a second request");
    }
    await observedResponse;
    workflowDelay = 0;
    await row(207).locator("xpath=self::*[@data-stage='pr_ready'][@data-changed='true']").waitFor({ timeout: 3000 });
    await row(209).locator("xpath=self::*[@data-stage='pr_draft'][@data-changed='true']").waitFor({ timeout: 3000 });
    await row(209).getByRole("link", { name: "Open PR #247 on GitHub" }).first().waitFor();
    assert.equal(await row(206).getAttribute("data-changed"), "false", label + " unchanged row is not highlighted");
    assert.equal(await filter("Actor").inputValue(), "chatgpt", label + " selected filter survives refresh");
    assert.equal(await stage("Active Work").getAttribute("aria-pressed"), "true", label + " active filter survives refresh");
    assert.equal(await inspect(209).getAttribute("aria-expanded"), "true", label + " expanded row survives stage transition");
    await assertLayout(page, monitor, label + " live changed row");
    await page.screenshot({ path: "git-workflow-" + label + "-live.png", animations: "disabled", caret: "hide" });
    await row(207).locator("xpath=self::*[@data-changed='false']").waitFor({ timeout: 5000 });

    // Emulate the standard visibilitychange event deterministically in headless
    // Chromium (background page throttling varies by CI host).
    const visibility = hidden => page.evaluate(hidden => {
      Object.defineProperty(document, "hidden", { configurable: true, get: () => hidden });
      Object.defineProperty(document, "visibilityState", { configurable: true, get: () => hidden ? "hidden" : "visible" });
      document.dispatchEvent(new Event("visibilitychange"));
    }, hidden);
    await visibility(true);
    await waitLive("paused");
    if (!mobile) {
      const whileHidden = requests.length;
      await page.waitForTimeout(5500);
      assert.equal(requests.length, whileHidden, label + " hidden page does not poll");
    }
    const resumed = page.waitForResponse(response => workflowRequest(response.request()) && response.status() === 200, { timeout: 2000 });
    await visibility(false);
    await resumed;
    await waitLive("live");
    assert.equal(await inspect(209).getAttribute("aria-expanded"), "true", label + " resume preserves selection");
    assert.equal(await row(207).getAttribute("data-changed"), "false", label + " same snapshot does not highlight again");

    // A transient outage never erases last-good rows, keeps the user's
    // controls and selection, and recovers on the next foreground poll.
    workflowError = true;
    const failed = page.waitForResponse(response => workflowRequest(response.request()) && response.status() === 503,
      { timeout: 9000 });
    await failed;
    await waitLive("stale");
    assert.equal(await monitor.locator(".devgw-row").count(), preservedCount, label + " outage retains last successful data");
    assert.equal(await inspect(209).getAttribute("aria-expanded"), "true");
    assert.equal(await filter("Actor").inputValue(), "chatgpt");
    await monitor.getByText(/Showing the last successful snapshot/i).waitFor();
    workflowError = false;
    const recovered = page.waitForResponse(response => workflowRequest(response.request()) && response.status() === 200,
      { timeout: 12000 });
    await recovered;
    await waitLive("live");
    assert.equal(await row(207).getAttribute("data-changed"), "false", label + " identical recovery is not a transition");
    assert.equal(await inspect(209).getAttribute("aria-expanded"), "true");
    await press(button("Clear filters"));
    await count(activeCount);

    const sortSelect = monitor.getByRole("combobox", { name: "Sort pull requests" });
    await sortSelect.waitFor();
    assert.equal(await sortSelect.inputValue(), "priority_moving", label + " default sort is Priority & Moving");
    const visibleIds = async () => monitor.locator(".devgw-row").evaluateAll(nodes => nodes.map(node => Number(node.getAttribute("data-feedback-id"))));
    const priorityOrder = await visibleIds();
    assert.ok(priorityOrder.indexOf(207) < priorityOrder.indexOf(208), label + " critical PR sorts before high: " + priorityOrder);
    assert.ok(priorityOrder.indexOf(208) < priorityOrder.indexOf(206), label + " high PR sorts before standard: " + priorityOrder);
    assert.equal(await row(207).locator('.devgw-priority[data-tier="critical"]').innerText(), "Critical");
    assert.equal(await row(208).locator('.devgw-priority[data-tier="high"]').innerText(), "High");
    assert.equal(await row(208).locator(".devgw-moving").innerText(), "5 running");
    assert.equal(await row(206).locator(".devgw-priority").count(), 0, label + " standard rows have no priority badge");
    await sortSelect.selectOption("moving");
    const movingOrder = await visibleIds();
    assert.ok(movingOrder.indexOf(208) < movingOrder.indexOf(206), label + " moving sort puts more running checks first: " + movingOrder);
    assert.ok(movingOrder.indexOf(206) < movingOrder.indexOf(207), label + " moving sort ranks running checks ahead of idle critical: " + movingOrder);
    await sortSelect.selectOption("updated");
    const updatedOrder = await visibleIds();
    assert.ok(updatedOrder.indexOf(206) < updatedOrder.indexOf(208), label + " newest sort uses PR update time: " + updatedOrder);
    assert.ok(updatedOrder.indexOf(208) < updatedOrder.indexOf(207), label + " newest sort keeps older critical PR later: " + updatedOrder);
    await assertLayout(page, monitor, label + " priority sort");
    if (mobile) {
      await page.setViewportSize({ width: 844, height: 390 });
      await page.waitForFunction(() => innerWidth === 844 && innerHeight === 390);
      await assertLayout(page, monitor, "landscape priority sort");
      const sortBox = await sortSelect.boundingBox();
      assert.ok(sortBox && sortBox.x >= -1 && sortBox.x + sortBox.width <= 845, "landscape sort control clipped");
      await page.setViewportSize({ width: 390, height: 844 });
      await page.waitForFunction(() => innerWidth === 390 && innerHeight === 844);
    }
    await sortSelect.selectOption("priority_moving");
    await press(button("Clear filters"));
    assert.equal(await sortSelect.inputValue(), "priority_moving", label + " clear filters restores default sort");

    // Closing an item automatically removes it from Active Work without
    // manual refresh or another filter click.
    const closedByPoll = page.waitForResponse(response => workflowRequest(response.request()) && response.status() === 200,
      { timeout: 8000 });
    state = { ...state, rows: state.rows.map(r => r.feedback_id === 206
      ? {...r, feedback_status:"closed", stage:"closed"} : r) };
    await closedByPoll;
    await count(activeCount - 1);
    assert.equal(await row(206).count(), 0, label + " newly closed report disappears from Active Work");
    assert.equal(await stage("Active Work").getAttribute("aria-pressed"), "true");
    await press(button("Back to Developer"));
    await nav.waitFor();
    await monitor.waitFor({ state: "hidden" });
    await press(nav);
    await monitor.waitFor();
    await count(activeCount - 1);
    if (mobile) {
      const landscape = { width: 844, height: 390 };
      await page.setViewportSize(landscape);
      await page.waitForFunction(({ width, height }) =>
        innerWidth === width && innerHeight === height, landscape, { timeout: 3000 });
      const toFeedbacks = await assertHeaderShortcut(page, monitor, "Feedbacks", "Refresh workflow",
        "Close Git Workflow", "landscape Git Workflow");
      await page.screenshot({ path: "git-workflow-landscape-workflow-shortcut.png", animations: "disabled", caret: "hide" });
      await press(toFeedbacks);
      await feedbacks.waitFor();
      await monitor.waitFor({ state: "hidden" });
      const toWorkflow = await assertHeaderShortcut(page, feedbacks, "Git Workflow", "Refresh",
        "Close production feedbacks", "landscape Production Feedbacks");
      await page.screenshot({ path: "git-workflow-landscape-feedback-shortcut.png", animations: "disabled", caret: "hide" });
      await press(toWorkflow);
      await monitor.waitFor();
      await count(activeCount - 1);
      await feedbacks.waitFor({ state: "hidden" });
      await page.setViewportSize(size);
      await page.waitForFunction(({ width, height }) =>
        innerWidth === width && innerHeight === height, size, { timeout: 3000 });
    }
    // A round trip through the shortcuts never changes the parent-level Back
    // or Close semantics: Back goes to the Developer menu, Close exits it.
    await press(await workflowShortcut());
    await feedbacks.waitFor();
    await press(await feedbackShortcut());
    await monitor.waitFor();
    await press(button("Back to Developer"));
    await nav.waitFor();
    await feedbacks.waitFor({ state: "hidden" });
    await monitor.waitFor({ state: "hidden" });
    await press(nav);
    await monitor.waitFor();
    await count(activeCount - 1);
    // CI Queue uses independent live reads and requires a reason before any override.
    await press(button("Live CI Queue"));
    const queue = page.locator("#dev-ci-queue");
    await queue.waitFor();
    await queue.getByText("Unknown / 20", { exact: true }).waitFor();
    await queue.getByRole("heading", { name: "Bot heartbeats" }).waitFor();
    await queue.getByText("3 / 12 checks completed · 2 active").waitFor();
    assert.equal(await queue.getByText("Expected checks unknown", { exact: false }).count(), 1);
    assert.ok(await queue.getByRole("link", { name: "#244", exact: true }).isVisible());
    const initialReads = queueRequests;
    queueState.entries[1].completed_checks = 5;
    await queue.getByText("5 / 12 checks completed · 2 active").waitFor({ timeout: 10000 });
    assert.ok(queueRequests > initialReads, label + " CI Queue auto-refreshes");
    // A poll can toggle the Refresh button between two exact pixel captures.
    // Use the app's visibility guard and let any outstanding read finish.
    const captureQueue = async expanded => {
      const idle = queue.locator('button[aria-label="Refresh CI queue"]:enabled');
      await visibility(true);
      try {
        await idle.waitFor();
        const reads = queueRequests;
        await checkQueueView(page, queue, mobile, expanded);
        assert.equal(queueRequests, reads, label + " no polling during screenshots");
      } finally {
        await visibility(false);
      }
      await idle.waitFor();
    };
    await captureQueue(false);
    await press(queue.getByRole("button", { name: "Override PR #245" }));
    assert.equal(await queue.getByRole("button", { name: "Set tier" }).isEnabled(), false);
    assert.equal(await queue.getByRole("button", { name: "Move up" }).isEnabled(), false);
    assert.equal(await queue.getByRole("button", { name: "Move down" }).isEnabled(), false);
    assert.equal(await queue.getByRole("button", { name: "Reset", exact: true }).isEnabled(), false);
    await queue.getByLabel("Reason (required)").fill("Fixture dependency validated");
    await queue.getByLabel("Priority tier").selectOption("critical");
    await captureQueue(true);
    await press(queue.getByRole("button", { name: "Set tier" }));
    await queue.getByText("Override for PR #245 recorded.", { exact: false }).waitFor();
    await queue.getByText("pending", { exact: true }).waitFor();
    assert.equal(queueOverrides.length, 1);
    assert.deepEqual(queueOverrides[0], { tier: "critical", reason: "Fixture dependency validated" });
    assert.ok(await queue.evaluate(el => el.scrollWidth <= el.clientWidth + 1), label + " CI Queue does not overflow horizontally");
    await press(queue.getByRole("button", { name: "Back to Git Workflow" }));
    await monitor.waitFor();
    await queue.waitFor({ state: "hidden" });
    await count(activeCount - 1);
    const closedQueueReads = queueRequests;
    await page.waitForTimeout(5200);
    assert.equal(queueRequests, closedQueueReads, label + " CI Queue stopped polling after back");
    await press(button("Close Git Workflow"));
    await monitor.waitFor({ state: "hidden" });
    await nav.waitFor({ state: "hidden" });
    await press(page.locator("#arena-developer"));
    await feedbackNav.waitFor();
    await press(feedbackNav);
    await feedbacks.waitFor();
    await press(feedbacks.getByRole("button", { name: "Close production feedbacks", exact: true }));
    await feedbacks.waitFor({ state: "hidden" });
    await feedbackNav.waitFor({ state: "hidden" });
    // #302: separate read-only Code Review dashboard with exact reviewed SHA,
    // PR lifecycle state, safe source links and expected check denominator.
    await press(page.locator("#arena-developer"));
    const reviewNav = page.locator("#developer-tool-code-review");
    await reviewNav.waitFor();
    await reviewNav.scrollIntoViewIfNeeded();
    await press(reviewNav);
    const reviewPanel = page.getByRole("dialog", {name:"Code Review",exact:true});
    const reviewCard = id => reviewPanel.locator('.devcr-card[data-pr-number="' + id + '"]');
    await reviewCard(296).waitFor();
    assert.equal(await reviewPanel.locator(".devcr-card").count(),2);
    await reviewCard(296).getByText("Review is for a previous head",{exact:true}).waitFor();
    await reviewCard(296).getByText("Returned to draft: Yes",{exact:true}).waitFor();
    await reviewCard(296).getByText("7 / 12 completed",{exact:true}).waitFor();
    assert.equal(await reviewCard(296).locator("progress").getAttribute("max"),"12");
    await reviewCard(297).getByText("Expected count unavailable",{exact:true}).waitFor();
    assert.equal(await reviewCard(297).locator("progress").count(),0);
    assert.equal(await reviewCard(297).getByRole("link",{name:/Open review/}).count(),0,"untrusted reviewed URL not rendered");
    assert.equal(await reviewCard(296).getByRole("link",{name:"Open review 12 on GitHub",exact:true}).getAttribute("href"),reviewBase+"296#pullrequestreview-12");
    await reviewPanel.getByRole("combobox",{name:"Author",exact:true}).selectOption("jayeshVenkat");
    assert.equal(await reviewPanel.locator(".devcr-card").count(),1);
    await reviewPanel.getByRole("combobox",{name:"Author",exact:true}).selectOption("");
    await reviewPanel.getByRole("combobox",{name:"Actor",exact:true}).selectOption("chatgpt");
    await reviewCard(296).waitFor();
    assert.equal(await reviewPanel.locator(".devcr-card").count(),1);
    await reviewPanel.getByRole("combobox",{name:"Review state",exact:true}).selectOption("merged");
    await reviewPanel.getByText("No matching pull requests.",{exact:true}).waitFor();
    await reviewPanel.getByRole("combobox",{name:"Review state",exact:true}).selectOption("changes_requested");
    await press(reviewCard(296).getByRole("button",{name:"Review timeline for PR #296",exact:true}));
    await reviewCard(296).getByText("Never retry assertion failures.",{exact:true}).waitFor();
    await reviewCard(296).getByText("Converted to draft",{exact:true}).waitFor();
    await assertLayout(page,reviewPanel,label+" Code Review timeline");
    await page.screenshot({path:"code-review-"+label+".png",animations:"disabled",caret:"hide"});
    if(mobile){
      await page.setViewportSize({width:844,height:390});
      await assertLayout(page,reviewPanel,"landscape Code Review timeline");
      await page.screenshot({path:"code-review-landscape.png",animations:"disabled",caret:"hide"});
      await page.setViewportSize(size);
    }
    // Existing five-second interval across the Developer views is tested
    // deterministically with a visibilitychange event, not real background tabs.
    if(!mobile){
      await visibility(true);
      const before=reviewRequests;
      await page.waitForTimeout(5200);
      assert.equal(reviewRequests,before,"hidden Code Review does not poll");
      const visibleAgain=page.waitForResponse(r=>new URL(r.url()).pathname==="/api/dev/code-review");
      await visibility(false);
      await visibleAgain;
      assert.equal(await reviewPanel.getByRole("combobox",{name:"Actor",exact:true}).inputValue(),"chatgpt");
    }
    reviewError=true;
    const failedReview=page.waitForResponse(r=>new URL(r.url()).pathname==="/api/dev/code-review"&&r.status()===503);
    await press(reviewPanel.getByRole("button",{name:"Refresh code reviews",exact:true}));
    await failedReview;
    await reviewPanel.getByText(/Showing last successful results/).waitFor();
    await reviewCard(296).waitFor();
    reviewError=false;
    await press(reviewPanel.getByRole("button",{name:"Retry",exact:true}));
    await reviewPanel.getByText(/Live · Refreshes every 5s/).waitFor();
    await press(reviewPanel.getByRole("button",{name:"Back to Developer",exact:true}));
    await reviewPanel.waitFor({state:"hidden"});
    await reviewNav.waitFor();
    assert.ok(reviewRequests>=3,"review loaded and recovered");
    // Private Contributors shares the same authenticated workflow data, including closed items.
    await press(page.locator("#developer-tool-contributors"));
    const privatePage = page.locator("#dev-private-contributors");
    await privatePage.waitFor();
    const venkat = privatePage.getByRole("region", { name:"Contribution activity for vsundramurthy" });
    await venkat.waitFor();
    const expected = state.rows.filter(r => r.owner_login?.toLowerCase() === "vsundramurthy");
    assert.equal(await venkat.locator(".devpc-activity-metrics strong").first().innerText(), String(expected.length));
    const jayesh = privatePage.getByRole("region", { name:"Contribution activity for jayeshVenkat" });
    await jayesh.getByRole("button",{name:/grok-bot/}).waitFor();
    await jayesh.getByRole("button",{name:/claude/}).waitFor();
    await press(venkat.getByRole("button",{name:/chatgpt/}));
    await venkat.locator(".devpc-activity-rows li").first().waitFor();
    assert.equal(await venkat.locator(".devpc-activity-rows li").count(), expected.filter(r=>r.actor==="chatgpt").length);
    await privatePage.getByRole("region", { name: "Contribution activity for unused" })
      .getByText("No tracked contributions for this account.").waitFor();
    const horizontal = await privatePage.evaluate(el => el.scrollWidth <= el.clientWidth+1);
    assert.equal(horizontal,true,label + " contributor activity must not overflow horizontally");
    await page.screenshot({path:"private-contributors-"+label+".png",animations:"disabled",caret:"hide"});
    await press(privatePage.getByRole("button",{name:"Back to Developer tools",exact:true}));
    await privatePage.waitFor({state:"hidden"});
    assert.deepEqual(writes, [], label + " monitor performed no unrelated dev mutations");
    assert.deepEqual(errors, [], label + " no browser errors");
    console.log(label + " Git Workflow read-only navigation, live polling, lifecycle filters, claim timing, recovery and layout passed");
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
