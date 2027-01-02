import assert from "node:assert/strict";
import test from "node:test";
import {
  AGENT_ACTION_LABELS, AGENT_LOG_LIMIT, deriveAgentAction, deriveAgentLog,
} from "../client/src/dev/gitWorkflowModel.ts";

const now = Date.parse("2026-12-28T03:00:00Z");
const stamp = (seconds) => new Date(now + seconds * 1000).toISOString();
const claim = (overrides = {}) => ({
  pr_number: 300, job_type: "pr_review", worker_id: null, actor: "grok-bot", owner_login: "jayeshVenkat",
  generation: 1, head_sha: "a".repeat(40), eligible_at: stamp(-900), claimed_at: null, last_renewed_at: null,
  lease_expires_at: null, active_action: null, action_started_at: null, completed_at: null,
  updated_at: stamp(-60), checkpoint: null, last_verified_action: null, status: "unclaimed", ...overrides,
});
const pr = (overrides = {}) => ({
  feedback_id: 336, message: "Git Workflow", feedback_status: "in_progress", stage: "pr_ready",
  pr_number: 300, pr_state: "ready", pr_url: "https://github.com/Jayesh-Gaming-World/Game-Arena/pull/300",
  owner_login: "jayeshVenkat", actor: "grok-bot", labels: ["actor:grok-bot", "ci:admitted"],
  pr_created_at: stamp(-7200), pr_merged_at: null, running_checks: 0, queued_checks: 0, failed_checks: 0,
  claims: [], pre_ready: { created_at: stamp(-9000), in_progress_at: stamp(-8000), steps: [] },
  ...overrides,
});
const state = (row) => deriveAgentAction(row, now).state;

test("agent action labels cover the six approved states", () => {
  assert.deepEqual(AGENT_ACTION_LABELS, {
    agent_working: "Agent Working", waiting_for_agent: "Waiting for Agent", waiting_for_ci: "Waiting for CI",
    waiting_for_maintainer: "Waiting for Maintainer", blocked: "Blocked", done: "No action needed",
  });
});

test("agent working: a live claim, or the author working on a draft", () => {
  const active = claim({ worker_id: "local-primary", claimed_at: stamp(-100), lease_expires_at: stamp(600), status: "active" });
  assert.equal(state(pr({ claims: [active] })), "agent_working");
  assert.equal(state(pr({ stage: "pr_draft", pr_state: "draft", labels: [] })), "agent_working");
  assert.equal(state(pr({ stage: "in_progress", pr_state: null, pr_number: null, labels: [],
    pre_ready: { author_phase: "implementing", steps: [] } })), "agent_working");
});

test("waiting for agent: review, merge, post-merge check, expired claim, open feedback", () => {
  assert.equal(state(pr()), "waiting_for_agent");
  assert.equal(state(pr({ feedback_status: "open", stage: "open", pr_state: null, pr_number: null, labels: [] })), "waiting_for_agent");
  const expired = claim({ job_type: "post_merge_verification", worker_id: "cloud-standby", claimed_at: stamp(-900),
    lease_expires_at: stamp(-10), status: "expired" });
  assert.equal(state(pr({ feedback_status: "fixed", stage: "post_merge", pr_state: "merged", labels: [], claims: [expired] })), "waiting_for_agent");
  assert.equal(state(pr({ feedback_status: "fixed", stage: "merged", pr_state: "merged", labels: [] })), "waiting_for_agent");
});

test("a draft whose claim lapsed waits for an agent unless another claim is live", () => {
  const draft = (claims, overrides = {}) => pr({ stage: "pr_draft", pr_state: "draft", labels: [], claims, ...overrides });
  const lapsed = claim({ job_type: "draft_build", worker_id: "local-primary", claimed_at: stamp(-900),
    lease_expires_at: stamp(-10), status: "expired" });
  const live = claim({ job_type: "address_ci_failures", worker_id: "local-primary", claimed_at: stamp(-100),
    lease_expires_at: stamp(200), status: "active" });
  const finished = claim({ job_type: "draft_build", completed_at: stamp(-30), status: "completed" });
  assert.equal(state(draft([lapsed])), "waiting_for_agent");
  assert.match(deriveAgentAction(draft([lapsed]), now).reason, /claim expired/);
  // The lease ran out after the server sent this snapshot.
  assert.equal(state(draft([{ ...lapsed, status: "active" }])), "waiting_for_agent");
  assert.equal(state(draft([{ ...lapsed, status: "recovery_needed", active_action: "mark_ready" }])), "waiting_for_agent");
  for (const claims of [[live], [lapsed, live], [live, lapsed], [finished], []]) {
    assert.equal(state(draft(claims)), "agent_working");
  }
  // Blocked and CI states still come first.
  assert.equal(state(draft([lapsed], { failed_checks: 1 })), "blocked");
  assert.equal(state(draft([lapsed], { running_checks: 1 })), "waiting_for_ci");
});

test("waiting for CI: checks queued or running, or a ready PR not yet admitted", () => {
  assert.equal(state(pr({ running_checks: 2 })), "waiting_for_ci");
  assert.equal(state(pr({ queued_checks: 1 })), "waiting_for_ci");
  // Feedback #402: admission is removed, so a ready PR with no running checks is not waiting for CI.
  assert.equal(state(pr({ labels: ["actor:grok-bot"] })), "waiting_for_agent");
  assert.equal(state(pr({ stage: "pr_draft", pr_state: "draft", labels: [], running_checks: 1 })), "waiting_for_ci");
});

test("waiting for maintainer: needs-maintainer-approval on an open PR", () => {
  assert.equal(state(pr({ labels: ["ci:admitted", "approval:contributor"] })), "waiting_for_maintainer");
  assert.equal(state(pr({ labels: ["APPROVAL:CONTRIBUTOR"], running_checks: 3 })), "waiting_for_maintainer");
});

test("blocked: failed checks or a known conflict, ahead of every waiting state", () => {
  assert.equal(state(pr({ failed_checks: 1 })), "blocked");
  assert.equal(state(pr({ stage: "pr_draft", pr_state: "draft", conflict: true })), "blocked");
  assert.equal(state(pr({ failed_checks: 2, labels: ["approval:contributor"], running_checks: 1 })), "blocked");
  assert.equal(state(pr({ conflict: false })), "waiting_for_agent");
});

test("no action needed: closed feedback, closed PR, merged and verified", () => {
  assert.equal(state(pr({ feedback_status: "closed", stage: "closed", failed_checks: 3 })), "done");
  assert.equal(state(pr({ pr_state: "closed" })), "done");
  const verified = claim({ job_type: "post_merge_verification", completed_at: stamp(-30), status: "completed" });
  assert.equal(state(pr({ feedback_status: "deployed", stage: "post_merge", pr_state: "merged", labels: [], claims: [verified] })), "done");
});

test("every row gets exactly one known state", () => {
  const rows = [pr(), pr({ failed_checks: 1 }), pr({ feedback_status: "closed" }), pr({ running_checks: 1 }),
    pr({ labels: ["approval:contributor"] }), pr({ pr_state: "draft", stage: "pr_draft" })];
  for (const row of rows) {
    const action = deriveAgentAction(row, now);
    assert.ok(Object.hasOwn(AGENT_ACTION_LABELS, action.state));
    assert.equal(typeof action.reason, "string");
  }
});

test("agent log lists recent steps newest first with time and agent", () => {
  const ready = claim({ job_type: "address_ci_failures", generation: 2, eligible_at: stamp(-6000), claimed_at: stamp(-5800),
    completed_at: stamp(-5000), status: "completed", worker_id: null });
  const review = claim({ job_type: "pr_review", eligible_at: stamp(-4900), claimed_at: stamp(-4000), worker_id: "local-primary",
    lease_expires_at: stamp(600), status: "active", last_renewed_at: stamp(-3000) });
  const log = deriveAgentLog(pr({ claims: [ready, review] }), now);
  assert.ok(log.length >= 6 && log.length <= AGENT_LOG_LIMIT);
  assert.notEqual(log[0].step, "CI admitted");
  const timed = log.filter((entry) => entry.at).map((entry) => Date.parse(entry.at));
  assert.deepEqual(timed, [...timed].sort((a, b) => b - a));
  for (const entry of log) {
    assert.ok(entry.agent && entry.step && entry.key);
  }
  const steps = log.map((entry) => entry.step);
  for (const step of ["Feedback reported", "Work started", "Draft PR #300 opened", "Marked ready for review", "PR review claimed"]) {
    assert.ok(steps.includes(step), "missing " + step);
  }
  assert.equal(log.find((entry) => entry.step === "PR review claimed").agent, "jayeshVenkat(grok-bot)");
  assert.equal(log.find((entry) => entry.step === "Marked ready for review").detail, "Round 2");
});

test("agent log records review outcome, merge and maintainer label", () => {
  const review = claim({ job_type: "pr_review", claimed_at: stamp(-4000), completed_at: stamp(-1000), status: "completed",
    review_outcome: "changes_requested" });
  const log = deriveAgentLog(pr({ claims: [review], labels: ["approval:contributor"], failed_checks: 1 }), now);
  const steps = log.map((entry) => entry.step);
  assert.ok(steps.includes("Review requested changes"));
  assert.ok(steps.includes("Waiting for maintainer approval"));
  assert.ok(steps.includes("Checks failed (1)"));
  assert.ok(!steps.includes("CI admitted"));
  const merged = deriveAgentLog(pr({ pr_state: "merged", stage: "merged", pr_merged_at: stamp(-100), labels: [] }), now);
  assert.equal(merged[0].step, "PR #300 merged");
  assert.equal(merged[0].at, stamp(-100));
});

test("agent log is capped and tolerates rows without a PR", () => {
  const many = Array.from({ length: 8 }, (_, i) => claim({ job_type: "post_merge_verification", generation: i + 1,
    pr_number: 300 + i, eligible_at: stamp(-5000 + i), claimed_at: stamp(-4000 + i) }));
  assert.equal(deriveAgentLog(pr({ claims: many }), now).length, AGENT_LOG_LIMIT);
  const none = deriveAgentLog(pr({ pr_number: null, pr_state: null, labels: [], pr_created_at: null }), now);
  assert.deepEqual(none.map((entry) => entry.step), ["Work started", "Feedback reported"]);
});
