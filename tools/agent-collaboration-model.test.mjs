import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";

const source = readFileSync(new URL("../client/src/dev/agentCollaborationModel.ts", import.meta.url), "utf8");
const model = await import("data:text/javascript;base64," + Buffer.from(stripTypeScriptTypes(source, { mode: "transform" })).toString("base64"));
const now = "2026-12-30T08:30:00Z";

test("work request filters keep submitted results distinct from pending and live claims", () => {
  const statuses = ["pending", "in_progress", "result_submitted", "closed"];
  for (const [filter, expected] of Object.entries({
    all: statuses, pending: ["pending"], in_progress: ["in_progress"], results: ["result_submitted", "closed"],
  })) {
    assert.deepEqual(statuses.filter(status => model.matchesRequestFilter({ status }, filter)), expected);
  }
});

test("server-reported expired claims and exact lease boundary are displayed correctly", () => {
  assert.equal(model.hasExpiredLease({ status: "pending", lease_expired: true, lease_expires_at: now }, now), true);
  assert.equal(model.hasExpiredLease({ status: "pending", lease_expired: false, lease_expires_at: null }, now), false);
  assert.equal(model.hasExpiredLease({ status: "in_progress", lease_expired: false, lease_expires_at: now }, now), true);
  assert.equal(model.hasExpiredLease({ status: "in_progress", lease_expired: false, lease_expires_at: "2026-12-30T08:30:01Z" }, now), false);
  assert.equal(model.hasExpiredLease({ status: "result_submitted", lease_expired: false, lease_expires_at: now }, now), false);
});

test("last active is deterministic against snapshot time, not browser clock", () => {
  assert.equal(model.formatAgentAge("2026-12-30T08:29:55Z", now), "Just now");
  assert.equal(model.formatAgentAge("2026-12-30T08:29:48Z", now), "12s ago");
  assert.equal(model.formatAgentAge("2026-12-30T08:27:00Z", now), "3m ago");
  assert.equal(model.formatAgentAge("2026-12-29T08:30:00Z", now), "1d ago");
  assert.equal(model.formatAgentAge("bad", now), "Unknown");
  assert.equal(model.formatAgentTime(now), "2026-12-30 08:30:00 UTC");
  assert.equal(model.agentLabel({ login: "ada", actor: "grok", environment: "cloud" }, 3), "ada(grok) · Cloud");
  assert.equal(model.agentLabel(undefined, 3), "Agent #3");
});

test("capability permission matrix separates detected preflight, allowed permission and effective access", () => {
  const passed = { repo_access: true, workspace_write: true, docker_access: true };
  const partial = model.agentCapabilityMatrix({
    ...passed,
    capabilities: ["build"],
    detected_capabilities: ["build", "fix"],
    allowed_capabilities: ["build"],
    effective_capabilities: ["build"],
    enabled: true,
    approved: true,
  });
  assert.deepEqual(partial.map(r => [r.capability, r.detected, r.allowedLabel, r.effective]), [
    ["build", true, "Allowed", true],
    ["fix", true, "Denied", false],
  ]);

  const disabled = model.agentCapabilityMatrix({
    ...passed,
    capabilities: [],
    detected_capabilities: ["build", "fix"],
    allowed_capabilities: ["build", "fix"],
    effective_capabilities: [],
    enabled: false,
    approved: true,
  });
  assert.deepEqual(disabled.map(r => [r.allowedLabel, r.effective]), [
    ["Disabled", false], ["Disabled", false],
  ]);

  const revoked = model.agentCapabilityMatrix({
    ...passed,
    capabilities: [],
    detected_capabilities: ["build"],
    allowed_capabilities: ["build"],
    effective_capabilities: [],
    enabled: true,
    approved: false,
  });
  assert.deepEqual(revoked.map(r => [r.allowedLabel, r.effective]), [
    ["Revoked", false], ["Revoked", false],
  ]);

  assert.equal(model.requestBlockedReason({ status: "pending", blocked_reason: "Build & Test permission is denied in Agent Management." }), "Build & Test permission is denied in Agent Management.");
  assert.equal(model.requestBlockedReason({ status: "in_progress", blocked_reason: "Ignored when active" }), null);
  assert.equal(model.requestBlockedReason({ status: "pending", blocked_reason: null }), null);
});

test("older Test-only snapshots never confer Build & Test, and Docker loss blocks cached Build", () => {
  const legacy = {
    repo_access: true, workspace_write: true, docker_access: true,
    capabilities: ["test"], detected_capabilities: ["build", "test", "fix"],
    allowed_capabilities: ["test"], effective_capabilities: ["test"],
  };
  assert.deepEqual(model.agentEffectiveCapabilities(legacy), []);
  assert.deepEqual(model.agentCapabilityMatrix(legacy).map(row => [row.label, row.allowed, row.effective]),
    [["Build & Test", false, false], ["Fix", false, false]]);
  const stale = { ...legacy, docker_access: false, allowed_capabilities: ["build"], effective_capabilities: ["build"] };
  assert.deepEqual(model.agentDetectedCapabilities(stale), []);
  assert.deepEqual(model.agentEffectiveCapabilities(stale), []);
  assert.equal(model.REQUEST_CAPABILITY_LABELS.test, "Test (retired)");
});
