import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";

const read = path => readFileSync(new URL("../" + path, import.meta.url), "utf8");
const moduleUrl = code => "data:text/javascript;base64," + Buffer.from(stripTypeScriptTypes(code, { mode: "transform" })).toString("base64");
const importCode = code => import(moduleUrl(code));
const collaboration = moduleUrl(read("client/src/dev/agentCollaborationModel.ts"));
const model = await importCode(read("client/src/dev/agentManagementModel.ts").replace("./agentCollaborationModel", collaboration));
const agent = { agent_id: 3, approved: true, maintainer: true, capabilities: ["build"], repo_access: true, workspace_write: true, docker_access: true, roles: ["build"], enabled: true, concurrency_limit: 1, config_revision: 5 };

test("agent settings retain exact revision and update only the policy fields", () => {
  const initial = model.agentDraft(agent);
  assert.equal(model.agentChanged(initial, agent), false);
  const draft = model.toggleRole({ ...initial, enabled: false, concurrency: "3" }, agent, "review", true);
  assert.equal(model.agentChanged(draft, agent), true);
  assert.deepEqual(model.buildAgentSettings(draft, agent), { roles: ["build", "review"], enabled: false, concurrency_limit: 3, revision: 5 });
  assert.equal(model.buildAgentSettings(draft, { ...agent, config_revision: 6 }), null);
  assert.equal(model.buildAgentSettings(draft, { ...agent, approved: false }), null);
});

test("new roles require current qualification; lost qualifications can be removed", () => {
  const initial = model.agentDraft(agent);
  assert.equal(model.toggleRole(initial, agent, "test", true), initial);
  assert.equal(model.roleAssignable({ ...agent, maintainer: false }, "review"), false);
  assert.equal(model.roleAssignable({ ...agent, repo_access: false }, "ci"), false);
  assert.equal(model.roleAssignable({ ...agent, approved: false }, "build"), false);
  assert.equal(model.buildAgentSettings({ ...initial, roles: ["fix"] }, agent), null);
  const demoted = { ...agent, maintainer: false, roles: ["build", "review"] };
  const retained = model.agentDraft(demoted);
  assert.ok(model.buildAgentSettings(retained, demoted));
  const removed = model.toggleRole(retained, demoted, "review", false);
  assert.deepEqual(model.buildAgentSettings(removed, demoted).roles, ["build"]);
});

test("Build & Test requires all three checks and remains distinct from Fix", () => {
  assert.deepEqual(model.ROLE_NAMES, ["build", "fix", "ci", "review", "merge"]);
  assert.equal(model.ROLE_LABELS.build, "Build & Test");
  const ready = { ...agent, roles: [], capabilities: ["build", "fix"] };
  const initial = model.agentDraft(ready);
  const build = model.toggleRole(initial, ready, "build", true);
  assert.deepEqual(model.buildAgentSettings(build, ready).roles, ["build"]);
  for (const missing of ["repo_access", "workspace_write", "docker_access"]) {
    const blocked = { ...ready, [missing]: false };
    assert.equal(model.roleAssignable(blocked, "build"), false);
    assert.equal(model.roleAssignable(blocked, "fix"), false);
    assert.equal(model.buildAgentSettings(build, blocked), null);
  }
  assert.equal(model.roleAssignable({ ...ready, docker_access: false }, "review"), true);
});

test("retired test grants are never upgraded or sent on a settings save", () => {
  const legacy = { ...agent, capabilities: ["build", "test", "fix"], roles: ["test"] };
  const draft = model.agentDraft(legacy);
  assert.deepEqual(draft.roles, []);
  assert.equal(model.agentChanged(draft, legacy), false);
  assert.equal(model.toggleRole(draft, legacy, "test", true), draft);
  assert.deepEqual(model.buildAgentSettings({ ...draft, concurrency: "2" }, legacy).roles, []);
  assert.deepEqual(model.agentDraft({ ...legacy, roles: ["build", "test", "fix"] }).roles, ["build", "fix"]);
});

test("CI pause and concurrency reject invalid input and stale writes", () => {
  const ci = { paused: false, max_running: 3, revision: 1, review_policy: "shadow_only" };
  const initial = model.ciDraft(ci);
  assert.equal(model.ciChanged(initial, ci), false);
  assert.equal(initial.reviewPolicy, "shadow_only");
  const draft = { ...initial, paused: true, maxRunning: "5", reviewPolicy: "distributed_enforced" };
  assert.equal(model.ciChanged(draft, ci), true);
  assert.deepEqual(model.buildCiSettings(draft, ci), { paused: true, max_running: 5, revision: 1, review_policy: "distributed_enforced" });
  assert.equal(model.buildCiSettings({ ...draft, reviewPolicy: "invalid" }, ci), null);
  assert.equal(model.buildCiSettings(draft, { ...ci, revision: 2 }), null);
  for (const invalid of ["", "1.3", "0", "1e1", "16", "-1", "NaN", " 3"]) assert.equal(model.parseLimit(invalid, model.CI_MAX), null);
  assert.equal(model.parseLimit("10", model.CONCURRENCY_MAX), 10);
  assert.equal(model.parseLimit("11", model.CONCURRENCY_MAX), null);
  assert.equal(model.parseLimit("15", model.CI_MAX), 15);
});

test("Agent Management uses shared cookie session and exact JSON policy updates", async () => {
  const source = read("client/src/dev/agentManagementApi.ts");
  assert.match(source, /import \{ authHeaders \} from "\.\.\/auth"/);
  assert.doesNotMatch(source, /Authorization/);
  const auth = read("client/src/auth.ts").match(/export function authHeaders\(token: string\): Record<string, string> \{[\s\S]*?\n\}/)[0];
  const mock = "export const calls = []; async function apiRequest(base, path, init) { calls.push({ base, path, init }); return {}; }";
  const api = await importCode(mock + "\n" + auth + "\n" + source.replace(/^import[\s\S]*?from "[^"]+";\n/gm, ""));
  await api.getAgentManagement("https://fixture.invalid", "cookie-session");
  const settings = { roles: ["review"], enabled: true, concurrency_limit: 2, revision: 1 };
  await api.saveAgentSettings("https://fixture.invalid", "cookie-session", 3, settings);
  const ci = { paused: true, max_running: 2, revision: 4 };
  await api.saveCiSettings("https://fixture.invalid", "native-token", ci);
  assert.deepEqual(api.calls.map(c => [c.path, c.init.headers, c.init.method ?? "GET", c.init.cache]), [
    ["/api/dev/agent-management", {}, "GET", "no-store"],
    ["/api/dev/agent-management/agents/3", { "Content-Type": "application/json" }, "PUT", "no-store"],
    ["/api/dev/agent-management/ci-settings", { "Content-Type": "application/json", Authorization: "Bearer native-token" }, "PUT", "no-store"],
  ]);
  assert.deepEqual(JSON.parse(api.calls[1].init.body), settings);
  assert.deepEqual(JSON.parse(api.calls[2].init.body), ci);
});
