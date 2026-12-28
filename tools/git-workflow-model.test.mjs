import assert from "node:assert/strict";
import test from "node:test";
import {
  effectiveClaimState, elapsedLabel, leaseLabel, filterWorkflowRows,
  safePrUrl, WORKFLOW_STAGES, EMPTY_WORKFLOW_FILTERS, workflowExpandedKey,
} from "../client/src/dev/gitWorkflowModel.ts";

const now = Date.parse("2026-12-28T03:00:00Z");
const stamp = (seconds) => new Date(now + seconds * 1000).toISOString();
const job = (overrides = {}) => ({
  job_type: "post_merge_verification", worker_id: "local-primary", actor: "chatgpt",
  generation: 1, claimed_at: stamp(-300), last_renewed_at: stamp(-60),
  lease_expires_at: stamp(840), active_action: null, action_started_at: null,
  completed_at: null, status: "active", ...overrides,
});
const row = (overrides = {}) => ({feedback_id: 198, stage: "post_merge", actor: "chatgpt", pr_number: 244,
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
  const closed = row({stage:"closed", claims:[job({status:"recovery_needed",active_action:"close_feedback"})]});
  assert.deepEqual(filterWorkflowRows([closed], {...EMPTY_WORKFLOW_FILTERS, claim:"recovery_needed"}, now), [closed]);
  const generic = row({claims:[],stage:"open"});
  assert.deepEqual(filterWorkflowRows([generic], {...EMPTY_WORKFLOW_FILTERS, worker:"unclaimed",claim:"unclaimed"}, now), [generic]);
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
