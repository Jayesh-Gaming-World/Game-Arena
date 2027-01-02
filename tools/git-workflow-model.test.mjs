import assert from "node:assert/strict";
import test from "node:test";
import { checkProgress, queueEntries, overrideValid, validMetric } from "../client/src/dev/ciQueueModel.ts";
import {
  CLAIM_LABELS, claimResultLabel, claimShowsTick, derivePostReadySteps, derivePreReady, orderedClaims, reviewCommentsUrl, showPreReadyRowPill, workflowJobLabel,
  effectiveClaimState, elapsedLabel, feedbackClaimSummary, OLD_CLAIM_MS, leaseLabel, filterWorkflowRows,
  ownerActorLabel, safePrUrl, WORKFLOW_STAGES, WORKFLOW_FILTER_TILES, ACTIVE_WORK_TOOLTIP, EMPTY_WORKFLOW_FILTERS, workflowExpandedKey,
  workflowRowKey, workflowRowChanged, updatedWorkflowRows, sortWorkflowRows, workflowPriorityTier, WORKFLOW_POLL_MS, WORKFLOW_HIGHLIGHT_MS, WORKFLOW_STALE_MS,
} from "../client/src/dev/gitWorkflowModel.ts";

const now = Date.parse("2026-12-28T03:00:00Z");
const stamp = (seconds) => new Date(now + seconds * 1000).toISOString();
const job = (overrides = {}) => ({
  job_type: "post_merge_verification", worker_id: "local-primary", actor: "chatgpt",
  generation: 1, claimed_at: stamp(-300), last_renewed_at: stamp(-60),
  lease_expires_at: stamp(840), active_action: null, action_started_at: null,
  completed_at: null, status: "active", ...overrides,
});
const row = (overrides = {}) => ({feedback_id: 198, feedback_status: "fixed", stage: "post_merge", actor: "chatgpt", pr_number: 244,
  pr_url: "https://github.com/Jayesh-Gaming-World/Game-Arena/pull/244", claims: [job()], ...overrides});

test("complete feedback lifecycle includes unknown separately", () => {
  assert.deepEqual(WORKFLOW_STAGES.map(([stage]) => stage), ["open", "in_progress", "pr_draft", "pr_ready", "merged", "post_merge", "closed", "unknown"]);
});
test("active countdown changes to expired/recovery at exact boundary", () => {
  const leased = job({ lease_expires_at: stamp(1) });
  assert.equal(effectiveClaimState(leased, now), "active");
  assert.equal(leaseLabel(leased, now), "1s");
  assert.equal(effectiveClaimState(leased, now + 1000), "expired");
  assert.equal(leaseLabel(leased, now + 1000), "Expired");
  assert.equal(effectiveClaimState({...leased, active_action: "sync_fork"}, now + 1000), "recovery_needed");
});
test("reconciliation can hold a live lease; recovery state is not expiry", () => {
  const inherited = job({status: "recovery_needed", active_action: "close_feedback", generation: 2});
  assert.equal(effectiveClaimState(inherited, now), "recovery_needed");
  assert.equal(leaseLabel(inherited, now), "14m 0s");
});
test("claimed feedback shows its fixer, progress and age", () => {
  const claim = { github_login: "builder", actor: "claude", fixer: "builder (GitHub)", claimed_at: stamp(-3900),
    author_phase: "implementing", author_branch: "feat/claimed" };
  assert.deepEqual(feedbackClaimSummary(claim, now), {
    active: false, heartbeat: "No heartbeat recorded",
    fixer: "@builder · claude", age: "Claimed 1h 5m ago", old: false, progress: "Coding · feat/claimed" });
  assert.equal(feedbackClaimSummary({ ...claim, author_phase: "local_verification", author_branch: null }, now).progress, "Local check");
  assert.equal(feedbackClaimSummary({ ...claim, author_phase: null }, now).progress, "feat/claimed");
  assert.equal(feedbackClaimSummary({ ...claim, author_phase: null, author_branch: null }, now).progress, null);
  assert.equal(feedbackClaimSummary({ ...claim, github_login: null, fixer: "Ada (Google)" }, now).fixer, "Ada (Google) · claude");
  assert.equal(feedbackClaimSummary({ ...claim, github_login: null, fixer: null, actor: null }, now).fixer, "Unassigned");
});
test("pre-PR work needs a current work heartbeat and a live server lease", () => {
  const work = { github_login: "builder", actor: "claude", claimed_at: stamp(-90000),
    pre_pr_status: "active", last_heartbeat_at: stamp(-60), lease_expires_at: stamp(240) };
  const summary = feedbackClaimSummary(work, now);
  assert.equal(summary.active, true);
  assert.equal(summary.heartbeat, "Last heartbeat 1m 0s ago");
  assert.equal(summary.old, false);
  assert.equal(feedbackClaimSummary(work, now + 240000).active, false);
  assert.equal(feedbackClaimSummary(work, null).active, false);
  for (const invalid of [{pre_pr_status:"stalled"}, {lease_expires_at:null}, {last_heartbeat_at:null},
    {last_heartbeat_at:"invalid"}, {last_heartbeat_at:stamp(1)}]) {
    assert.equal(feedbackClaimSummary({...work, ...invalid}, now).active, false);
  }
});
test("old claims are marked at one day, and unknown claim times never are", () => {
  const claimedAt = (age) => ({ github_login: null, actor: null, claimed_at: new Date(now - age).toISOString() });
  assert.equal(feedbackClaimSummary(claimedAt(OLD_CLAIM_MS - 1), now).old, false);
  assert.equal(feedbackClaimSummary(claimedAt(OLD_CLAIM_MS), now).old, true);
  assert.equal(feedbackClaimSummary(claimedAt(-5000), now).age, "Claimed 0s ago");
  for (const claimed_at of [null, undefined, "not-a-date"]) {
    const summary = feedbackClaimSummary({ github_login: null, actor: null, claimed_at }, now);
    assert.deepEqual([summary.age, summary.old], ["Claim time unknown", false]);
  }
});
test("legacy or invalid telemetry cannot manufacture claim duration", () => {
  assert.equal(elapsedLabel(null, now), "Unknown");
  assert.equal(elapsedLabel("not-a-date", now), "Unknown");
  assert.equal(elapsedLabel(stamp(10), now), "Unknown");
  assert.equal(elapsedLabel(stamp(-125), now), "2m 5s");
  assert.equal(effectiveClaimState(job({lease_expires_at:null}), now), "unknown");
  assert.equal(effectiveClaimState(job(), null), "unknown");
  assert.deepEqual(checkProgress({ expected_checks: 12, completed_checks: 3 }), { label: "3 / 12 checks completed", value: 3, max: 12 });
  assert.deepEqual(checkProgress({ expected_checks: 12, completed_checks: 5 }), { label: "5 / 12 checks completed", value: 5, max: 12 });
  assert.equal(checkProgress({ expected_checks: null, completed_checks: 3 }).max, null);
  assert.equal(checkProgress({ expected_checks: 12, completed_checks: null }).value, null);
  assert.equal(checkProgress({ expected_checks: 0, completed_checks: 0 }).value, null);
  assert.equal(checkProgress({ expected_checks: 12, completed_checks: 15 }).value, null);
  assert.equal(validMetric(null), false);
  assert.equal(validMetric(0), true);
  assert.deepEqual(queueEntries([{ tier: "high", position: 2, pr_number: 3 }, { tier: "high", position: 1, pr_number: 2 },
    { tier: "main", position: 0, pr_number: null }], "high").map(entry => entry.pr_number), [2, 3]);
  assert.equal(overrideValid({ reason: " ", tier: "high" }), false);
  assert.equal(overrideValid({ reason: "reason", tier: "high", move: "up" }), false);
  assert.equal(overrideValid({ reason: "reason", move: "up" }), true);
  assert.equal(overrideValid({ reason: "reason", reset: true }), true);
});
test("combined actor, worker and state filters must describe one claim", () => {
  const mixed = row({claims:[job(), job({worker_id:"cloud-standby", actor:"grok-bot", status:"recovery_needed"})]});
  assert.deepEqual(filterWorkflowRows([mixed], {...EMPTY_WORKFLOW_FILTERS, actor:"chatgpt", worker:"cloud-standby"}, now), []);
  assert.deepEqual(filterWorkflowRows([mixed], {...EMPTY_WORKFLOW_FILTERS, actor:"grok-bot", worker:"cloud-standby", claim:"recovery_needed"}, now), [mixed]);
  const closed = row({feedback_status:"closed", stage:"closed", claims:[job({status:"recovery_needed",active_action:"close_feedback"})]});
  assert.deepEqual(filterWorkflowRows([closed], {...EMPTY_WORKFLOW_FILTERS, stage:"", claim:"recovery_needed"}, now), [closed]);
  const generic = row({claims:[],feedback_status:"open",stage:"open"});
  assert.deepEqual(filterWorkflowRows([generic], {...EMPTY_WORKFLOW_FILTERS, stage:"", worker:"unclaimed",claim:"unclaimed"}, now), [generic]);
});
test("each job line names the task and its result, never a cleared worker", () => {
  const at = (value) => value === stamp(-60) ? "6:25 AM" : "Unknown";
  const done = job({ job_type: "ready_for_review", worker_id: null, lease_expires_at: null, claimed_at: null, completed_at: stamp(-60), status: "completed" });
  assert.equal(workflowJobLabel("ready_for_review"), "Address CI failures");
  assert.equal(workflowJobLabel("post_merge_verification"), "Post-merge check");
  assert.equal(workflowJobLabel("future_job"), "Future job");
  // Completed steps show only the time; the UI adds an accessible tick instead of "Completed".
  assert.equal(claimResultLabel(done, now, at), "6:25 AM");
  assert.equal(claimResultLabel({ ...done, completed_at: null }, now, at), "Completed");
  assert.equal(claimShowsTick(done, now), true);
  assert.equal(claimShowsTick(job(), now), false);
  assert.equal(claimResultLabel({ ...done, generation: 2 }, now, at), "6:25 AM · Round 2");
  assert.equal(claimResultLabel(job(), now, at), "In progress (Local primary)");
  assert.equal(claimResultLabel(job({ worker_id: null, lease_expires_at: null, status: "unclaimed" }), now, at), "Waiting for a worker");
  assert.equal(claimResultLabel(job({ worker_id: "cloud-standby", lease_expires_at: stamp(0) }), now, at), "Claim expired (Cloud standby)");
  assert.equal(claimResultLabel(job({ active_action: "sync_fork", status: "recovery_needed" }), now, at), "Recovery needed (Local primary)");
  assert.equal(claimResultLabel(job({ worker_id: null, active_action: "sync_fork", status: "unclaimed" }), now, at), "Recovery needed");
  for (const label of Object.values(CLAIM_LABELS)) assert.doesNotMatch(label, /unclaimed/i);
});
test("unfinished jobs come first, then the most recently completed", () => {
  const done = (seconds) => job({ worker_id: null, completed_at: stamp(seconds), status: "completed" });
  const [older, newer, live, expired] = [done(-900), done(-60), job(), job({ status: "expired" })];
  const claims = [older, live, newer, expired];
  assert.deepEqual(orderedClaims(claims, now), [live, expired, newer, older]);
  assert.deepEqual(claims, [older, live, newer, expired]);
});
test("a completed job is not filtered as having no worker", () => {
  const done = row({ claims: [job({ worker_id: null, completed_at: stamp(-60), status: "completed" })] });
  const waiting = row({ claims: [job({ worker_id: null, lease_expires_at: null, status: "unclaimed" })] });
  const filters = { ...EMPTY_WORKFLOW_FILTERS, stage: "" };
  assert.deepEqual(filterWorkflowRows([done, waiting], { ...filters, worker: "unclaimed" }, now), [waiting]);
  assert.deepEqual(filterWorkflowRows([done, waiting], { ...filters, claim: "completed" }, now), [done]);
});
test("PR link must be a canonical fixed upstream URL", () => {
  assert.equal(safePrUrl(row()), "https://github.com/Jayesh-Gaming-World/Game-Arena/pull/244");
  for(const pr_url of ["javascript:alert(1)", "https://github.com/attacker/Game-Arena/pull/244", "https://github.com/Jayesh-Gaming-World/Game-Arena/pull/245", null]) {
    assert.equal(safePrUrl(row({pr_url})), null);
  }
});

test("Feedback / PR details start collapsed and only expand the row a developer opened", () => {
  const keys = ["206:244", "207:245", "204:242"];
  // Initial load, and any reset that clears the selection, expands nothing.
  assert.equal(workflowExpandedKey(null, keys), "");
  assert.equal(workflowExpandedKey("", keys), "");
  // Clicking a row expands exactly that row.
  assert.equal(workflowExpandedKey("207:245", keys), "207:245");
  // A row hidden by a filter or no longer loaded never falls back to another row.
  assert.equal(workflowExpandedKey("207:245", ["206:244"]), "");
  assert.equal(workflowExpandedKey(null, []), "");
});

test("Active Work defaults to unfinished feedback statuses regardless of the inferred workflow stage", () => {
  const records = [
    row({feedback_id:1, feedback_status:"in_progress", stage:"in_progress", claims:[]}),
    row({feedback_id:2, feedback_status:"in_progress", stage:"pr_draft"}),
    row({feedback_id:3, feedback_status:"in_progress", stage:"pr_ready"}),
    row({feedback_id:4, feedback_status:"fixed", stage:"merged"}),
    row({feedback_id:5, feedback_status:"fixed", stage:"post_merge"}),
    row({feedback_id:6, feedback_status:"fixed", stage:"unknown"}),
    row({feedback_id:7, feedback_status:"in_progress", stage:"unknown"}),
    row({feedback_id:8, feedback_status:"closed", stage:"closed", claims:[job({status:"recovery_needed", active_action:"close_feedback"})]}),
    row({feedback_id:9, feedback_status:"open", stage:"open", claims:[]}),
    row({feedback_id:10, feedback_status:"deployed", stage:"post_merge"}),
    row({feedback_id:11, feedback_status:"unknown", stage:"unknown"}),
  ];
  assert.equal(EMPTY_WORKFLOW_FILTERS.stage, "active");
  const ids = stage => filterWorkflowRows(records, {...EMPTY_WORKFLOW_FILTERS, stage}, now).map(record => record.feedback_id);
  assert.deepEqual(filterWorkflowRows(records, EMPTY_WORKFLOW_FILTERS, now).map(record => record.feedback_id), [1,2,3,4,5,6,7]);
  assert.deepEqual(ids("in_progress"), [1,2,3,7]);
  assert.deepEqual(ids("fixed"), [4,5,6]);
  assert.deepEqual(ids("pr_draft"), [2]);
  assert.deepEqual(ids("post_merge"), [5,10]);
  assert.deepEqual(ids("closed"), [8]);
  assert.deepEqual(ids(""), records.map(record => record.feedback_id));
});

test("filter tile order is independent from the full lifecycle timeline", () => {
  assert.deepEqual(WORKFLOW_FILTER_TILES.map(([value]) => value), [
    "active", "pr_draft", "pr_ready", "merged", "post_merge", "in_progress", "fixed", "open", "closed", "",
  ]);
  assert.equal(WORKFLOW_FILTER_TILES[0][1], "Active Work");
  assert.equal(ACTIVE_WORK_TOOLTIP, "Includes in-progress and fixed feedback");
  assert.ok(WORKFLOW_STAGES.some(([stage]) => stage === "unknown"), "unknown remains a lifecycle stage");
});


test("live polling uses a five-second interval and distinct transient highlight/stale lifetimes", () => {
  assert.equal(WORKFLOW_POLL_MS, 5000);
  assert.equal(WORKFLOW_HIGHLIGHT_MS, 3000);
  assert.equal(WORKFLOW_STALE_MS, 15000);
});

test("expanded row identity survives draft association and PR replacement", () => {
  const open = row({ stage: "in_progress", feedback_status: "in_progress", pr_number: null, claims: [] });
  const draft = row({ stage: "pr_draft", feedback_status: "in_progress", pr_number: 250, claims: [] });
  const revised = { ...draft, pr_number: 251 };
  assert.equal(workflowRowKey(open), workflowRowKey(draft));
  assert.equal(workflowRowKey(draft), workflowRowKey(revised));
  assert.equal(workflowExpandedKey(workflowRowKey(open), [workflowRowKey(revised)]), "198");
});

test("workflow highlights detect feedback, PR and substantive claim changes", () => {
  const prior = row();
  for (const change of [
    { feedback_status: "closed" }, { stage: "merged" }, { pr_number: 251 },
    { pr_state: "ready" }, { owner_login: "another-owner" }, { actor: "claude" },
    { claims: [] }, { claims: [job({ worker_id: "cloud-standby" })] },
    { claims: [job({ generation: 2 })] }, { claims: [job({ active_action: "sync_fork" })] },
    { claims: [job({ status: "recovery_needed" })] },
    { claims: [job({ last_verified_action: "mark_fixed" })] },
  ]) {
    assert.equal(workflowRowChanged(prior, { ...prior, ...change }), true, JSON.stringify(change));
  }
});

test("routine claim renewals, checkpoints and reordering do not flash rows", () => {
  const prior = row({ claims: [job(), job({ job_type: "ready_for_review", generation: 2 })] });
  const refreshed = {
    ...prior,
    claims: prior.claims.toReversed().map(claim => ({
      ...claim, last_renewed_at: stamp(0), lease_expires_at: stamp(900),
      updated_at: stamp(0), checkpoint: "Still verifying",
    })),
  };
  assert.equal(workflowRowChanged(prior, refreshed), false);
});

test("live highlights start only after baseline, retain original expiry and drop removed rows", () => {
  const a = row({ feedback_id: 198 });
  const b = row({ feedback_id: 199 });
  const changed = { ...a, stage: "merged" };
  const newcomer = row({ feedback_id: 200 });
  const empty = new Map();
  assert.deepEqual(updatedWorkflowRows(null, [a, b], now, empty), empty);
  assert.deepEqual(updatedWorkflowRows([a, b], [a, b], now, empty), empty);
  const marks = updatedWorkflowRows([a, b], [changed, b, newcomer], now, empty);
  assert.deepEqual([...marks], [[198, now + WORKFLOW_HIGHLIGHT_MS], [200, now + WORKFLOW_HIGHLIGHT_MS]]);
  const second = updatedWorkflowRows([changed, b, newcomer], [changed, b], now + 1000, marks);
  assert.deepEqual([...second], [[198, now + WORKFLOW_HIGHLIGHT_MS]]);
  assert.deepEqual(updatedWorkflowRows([changed, b], [changed, b], now + WORKFLOW_HIGHLIGHT_MS, second), empty);
});

test("owner and actor render inline as login(actor) with clean single-value fallbacks", () => {
  assert.equal(ownerActorLabel("vsundramurthy", "claude"), "vsundramurthy(claude)");
  assert.equal(ownerActorLabel("jayeshVenkat", "grok-bot"), "jayeshVenkat(grok-bot)");
  assert.equal(ownerActorLabel("vsundramurthy", null), "vsundramurthy");
  assert.equal(ownerActorLabel(null, "claude"), "claude");
  assert.equal(ownerActorLabel("  ", "claude"), "claude");
  assert.equal(ownerActorLabel("vsundramurthy", ""), "vsundramurthy");
  assert.equal(ownerActorLabel(null, null), "Unassigned");
  assert.equal(ownerActorLabel(undefined, ""), "Unassigned");
  for (const value of [ownerActorLabel("vsundramurthy", null), ownerActorLabel(null, "claude"), ownerActorLabel(null, null)]) {
    assert.doesNotMatch(value, /\(|\)/);
  }
});

import { consistentWorkflowStage, githubObservationLagsLifecycle, reconcileWorkflowSnapshot } from "../client/src/dev/gitWorkflowModel.ts";

test("fixed feedback does not keep a contradictory PR draft stage", () => {
  const fixedDraft = row({ feedback_status: "fixed", stage: "pr_draft", pr_state: "draft", claims: [] });
  assert.equal(consistentWorkflowStage(fixedDraft), "merged");
  assert.equal(githubObservationLagsLifecycle(fixedDraft), true);
  const verifying = row({ feedback_status: "fixed", stage: "pr_draft", pr_state: "draft", claims: [job()] });
  assert.equal(consistentWorkflowStage(verifying), "post_merge");
  const claimed = row({ feedback_status: "in_progress", stage: "pr_ready", pr_state: "ready", claims: [job()] });
  assert.equal(consistentWorkflowStage(claimed), "post_merge");
  const openDraft = row({ feedback_status: "in_progress", stage: "pr_draft", pr_state: "draft", claims: [] });
  assert.equal(consistentWorkflowStage(openDraft), "pr_draft");
  const closed = row({ feedback_status: "closed", stage: "closed", pr_state: "draft", claims: [] });
  assert.equal(consistentWorkflowStage(closed), "closed");
  const staleUnknown = row({ feedback_status: "fixed", stage: "unknown", pr_state: "draft", claims: [] });
  assert.equal(consistentWorkflowStage(staleUnknown), "merged");
});

test("reconcile keeps observed GitHub draft while correcting the stage badge", () => {
  const snapshot = reconcileWorkflowSnapshot({
    server_time: stamp(0), github_status: "ok", github_observed_at: stamp(-20), total: 1,
    stage_counts: { pr_draft: 1, merged: 0 },
    rows: [row({ feedback_status: "fixed", stage: "pr_draft", pr_state: "draft", claims: [] })],
  });
  assert.equal(snapshot.rows[0].stage, "merged");
  assert.equal(snapshot.rows[0].pr_state, "draft");
  assert.equal(snapshot.stage_counts.pr_draft, 0);
  assert.equal(snapshot.stage_counts.merged, 1);
});

test("PR review step sits between Address CI failures and Post-merge check", () => {
  const ready = job({ job_type: "ready_for_review", worker_id: null, completed_at: stamp(-600), status: "completed" });
  const review = job({ job_type: "pr_review", worker_id: null, completed_at: stamp(-300), status: "completed", review_outcome: "changes_requested", review_send_backs: 1 });
  const post = job();
  assert.equal(workflowJobLabel("pr_review"), "PR review");
  assert.deepEqual(orderedClaims([post, review, ready], now).map(claim => claim.job_type),
    ["ready_for_review", "pr_review", "post_merge_verification"]);
  assert.deepEqual(orderedClaims([review, post, ready], now).map(claim => claim.job_type),
    ["ready_for_review", "pr_review", "post_merge_verification"]);
});

test("PR review labels show in progress, changes requested and approved outcomes with rounds", () => {
  const at = (value) => value === stamp(-60) ? "6:25 AM" : "Unknown";
  const live = job({ job_type: "pr_review", actor: "grok-bot" });
  assert.equal(claimResultLabel(live, now, at), "In progress (Local primary)");
  assert.equal(claimResultLabel({ ...live, generation: 2 }, now, at), "In progress (Local primary) · Round 2");
  const sentBack = job({ job_type: "pr_review", worker_id: null, status: "completed", completed_at: stamp(-60),
    review_outcome: "changes_requested", review_send_backs: 1 });
  assert.equal(claimResultLabel(sentBack, now, at), "Changes requested · 6:25 AM · 1 send-back");
  assert.equal(claimShowsTick(sentBack, now), false);
  const approved = job({ job_type: "pr_review", worker_id: null, status: "completed", completed_at: stamp(-60), generation: 2,
    review_outcome: "approved_merged", review_send_backs: 1 });
  assert.equal(claimResultLabel(approved, now, at), "Approved & merged · 6:25 AM · Round 2 · 1 send-back");
  assert.equal(claimShowsTick(approved, now), true);
  assert.equal(claimResultLabel({ ...approved, review_send_backs: 2, generation: 3 }, now, at),
    "Approved & merged · 6:25 AM · Round 3 · 2 send-backs");
});

test("PR comments link uses a safe stored review URL or falls back to the PR discussion", () => {
  const base = row();
  const review = job({ job_type: "pr_review", pr_number: 244 });
  const fallback = "https://github.com/Jayesh-Gaming-World/Game-Arena/pull/244#discussion";
  assert.equal(reviewCommentsUrl(review, base), fallback);
  const stored = "https://github.com/Jayesh-Gaming-World/Game-Arena/pull/244#pullrequestreview-6529305453";
  assert.equal(reviewCommentsUrl({ ...review, review_url: stored }, base), stored);
  for (const bad of [
    "javascript:alert(1)",
    "http://github.com/Jayesh-Gaming-World/Game-Arena/pull/244",
    "https://github.com/evil/Game-Arena/pull/244",
    "https://github.com/Jayesh-Gaming-World/Game-Arena/pull/245#discussion",
    "https://github.com/Jayesh-Gaming-World/Game-Arena/pull/2440",
    "https://github.com/Jayesh-Gaming-World/Game-Arena/pull/244%22onclick",
    "https://evil.example/?u=https://github.com/Jayesh-Gaming-World/Game-Arena/pull/244",
  ]) assert.equal(reviewCommentsUrl({ ...review, review_url: bad }, base), fallback, bad);
  assert.equal(reviewCommentsUrl({ ...review, pr_number: undefined }, { ...base, pr_number: null }), null);
});

test("pre-ready fallback derives compact summary, quiet optional step, and pass badge only when > 1", () => {
  const claimed = row({ feedback_status: "in_progress", stage: "in_progress", pr_number: null, pr_state: null, pr_url: null, claims: [] });
  const preClaimed = derivePreReady(claimed);
  assert.equal(preClaimed.summary_label, "Claimed");
  assert.equal(showPreReadyRowPill(claimed, preClaimed), true);
  assert.equal(preClaimed.steps.find(s => s.key === "build_verify").status, "optional");
  assert.equal(preClaimed.steps.find(s => s.key === "draft_ci").badge, null);

  const fixing = row({
    feedback_status: "in_progress", stage: "pr_draft", pr_state: "draft",
    claims: [job({ job_type: "pr_review", status: "completed", review_outcome: "changes_requested", review_send_backs: 2, completed_at: stamp(-60) })],
  });
  const preFixing = derivePreReady(fixing);
  assert.equal(preFixing.summary_label, "Fixing · pass 3");
  assert.equal(preFixing.steps.find(s => s.key === "draft_ci").badge, "×3");
  assert.equal(showPreReadyRowPill(fixing, preFixing), true);

  const merged = row({ feedback_status: "fixed", stage: "merged", pr_state: "merged", claims: [] });
  const preMerged = derivePreReady(merged);
  assert.equal(preMerged.summary_label, "Ready");
  assert.equal(showPreReadyRowPill(merged, preMerged), false);
});

test("post-ready stepper separates Review, Merge, Verify and Closed cleanly", () => {
  const ready = row({ feedback_status: "in_progress", stage: "pr_ready", pr_state: "ready", claims: [] });
  assert.deepEqual(derivePostReadySteps(ready, now).map(s => [s.key, s.status]), [
    ["review", "active"], ["merge", "pending"], ["verify", "pending"], ["closed", "pending"],
  ]);

  const closed = row({ feedback_status: "closed", stage: "closed", pr_state: "merged", claims: [] });
  assert.deepEqual(derivePostReadySteps(closed, now).map(s => [s.key, s.status]), [
    ["review", "completed"], ["merge", "completed"], ["verify", "completed"], ["closed", "completed"],
  ]);
});

test("workflowRowChanged detects pre-ready phase and draft CI progress transitions", () => {
  const base = row({
    feedback_status: "in_progress", stage: "pr_draft", pr_state: "draft", claims: [],
    pre_ready: {
      summary_key: "draft_ci", summary_label: "Draft · CI 4/7", summary_tone: "in_progress",
      fix_iterations: 0, pass_count: 1, send_backs: 0,
      ci: { total: 7, passed: 4, failed: 0, pending: 3 },
      steps: [],
    },
  });
  const next = {
    ...base,
    pre_ready: { ...base.pre_ready, summary_label: "Draft · CI 7/7", ci: { total: 7, passed: 7, failed: 0, pending: 0 } },
  };
  assert.equal(workflowRowChanged(base, base), false);
  assert.equal(workflowRowChanged(base, next), true);
});


test("priority and moving sorts rank critical, high, then active CI", () => {
  const rows = [
    row({ feedback_id: 1, pr_number: 11, priority_tier: "standard", running_checks: 4, queued_checks: 0, pr_updated_at: stamp(-10) }),
    row({ feedback_id: 2, pr_number: 12, labels: ["priority:high"], running_checks: 1, queued_checks: 3, pr_updated_at: stamp(-20) }),
    row({ feedback_id: 3, pr_number: 13, labels: ["priority:critical"], running_checks: 0, queued_checks: 1, pr_updated_at: stamp(-30) }),
    row({ feedback_id: 4, pr_number: 14, priority_tier: "high", running_checks: 2, queued_checks: 0, pr_updated_at: stamp(-5) }),
    row({ feedback_id: 5, pr_number: 15, priority_tier: "standard", running_checks: 0, queued_checks: 8, pr_updated_at: stamp(-1) }),
  ];
  assert.equal(workflowPriorityTier(rows[1]), "high");
  assert.equal(workflowPriorityTier(rows[2]), "critical");
  assert.deepEqual(sortWorkflowRows(rows, "priority_moving").map(item => item.feedback_id), [3, 4, 2, 1, 5]);
  assert.deepEqual(sortWorkflowRows(rows, "moving").map(item => item.feedback_id), [1, 4, 2, 5, 3]);
  assert.deepEqual(sortWorkflowRows(rows, "updated").map(item => item.feedback_id), [5, 4, 1, 2, 3]);
});

test("priority ties break by running checks, then queued checks, then recency", () => {
  const rows = [
    row({ feedback_id: 21, priority_tier: "critical", running_checks: 1, queued_checks: 4, pr_updated_at: stamp(-2) }),
    row({ feedback_id: 22, priority_tier: "critical", running_checks: 1, queued_checks: 1, pr_updated_at: stamp(-1) }),
    row({ feedback_id: 23, priority_tier: "critical", running_checks: 3, queued_checks: 0, pr_updated_at: stamp(-9) }),
    row({ feedback_id: 24, priority_tier: "critical", running_checks: 1, queued_checks: 1, pr_updated_at: stamp(-4) }),
  ];
  assert.deepEqual(sortWorkflowRows(rows, "priority_moving").map(item => item.feedback_id), [23, 21, 22, 24]);
});

test("pre-ready fallback recognizes current and legacy stage 4 claims", () => {
  for (const job_type of ["address_ci_failures", "ready_for_review"]) {
    for (const [status, expected] of [["active", "active"], ["completed", "completed"]]) {
      const draft = row({
        feedback_status: "in_progress", stage: "pr_draft", pr_state: "draft",
        claims: [job({ job_type, generation: 3, status })],
      });
      const pre = derivePreReady(draft);
      assert.equal(pre.fix_iterations, 2);
      assert.equal(pre.pass_count, 3);
      assert.equal(pre.steps.find(s => s.key === "ready").status, expected);
    }
  }
});
