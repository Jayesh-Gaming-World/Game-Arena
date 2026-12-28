import assert from "node:assert/strict";
import test from "node:test";
import {
  effectiveClaimState, elapsedLabel, leaseLabel, filterWorkflowRows,
  safePrUrl, WORKFLOW_STAGES, WORKFLOW_FILTER_TILES, ACTIVE_WORK_TOOLTIP, EMPTY_WORKFLOW_FILTERS, workflowExpandedKey,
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
test("legacy or invalid telemetry cannot manufacture claim duration", () => {
  assert.equal(elapsedLabel(null, now), "Unknown");
  assert.equal(elapsedLabel("not-a-date", now), "Unknown");
  assert.equal(elapsedLabel(stamp(10), now), "Unknown");
  assert.equal(elapsedLabel(stamp(-125), now), "2m 5s");
  assert.equal(effectiveClaimState(job({lease_expires_at:null}), now), "unknown");
  assert.equal(effectiveClaimState(job(), null), "unknown");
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
