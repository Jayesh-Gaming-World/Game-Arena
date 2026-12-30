// Regression for feedback #389: Developer > Agent Communication and Bot Actions sent the web
// "cookie-session" marker as an Authorization bearer. The backend prefers a bearer token over the
// HttpOnly mb_session cookie, so the marker hid the real cookie session and a signed-in developer
// saw "Sign in to use Developer mode." Same bug and fix as Test Suites (feedback #265, PR #291).
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (path) => readFileSync(new URL("../" + path, import.meta.url), "utf8");

async function loadApi(path) {
  const { stripTypeScriptTypes } = await import("node:module");
  const auth = read("client/src/auth.ts").match(/export function authHeaders\(token: string\): Record<string, string> \{[\s\S]*?\n\}/)?.[0];
  assert.ok(auth, "shared session header helper missing");
  const source = read(path);
  assert.match(source, /import \{ authHeaders \} from "\.\.\/auth"/, path + " must use the shared cookie-aware authHeaders");
  assert.doesNotMatch(source, /Authorization/, path + " must not build its own bearer header");
  const mock = "const calls = []; export { calls }; async function apiRequest(base, path, init) { calls.push({ base, path, init }); return { ok: true }; } function isApiError() { return false; }";
  const code = stripTypeScriptTypes(auth + "\n" + source.replace(/^import[\s\S]*?from "[^"]+";\n/gm, ""), { mode: "transform" });
  return import("data:text/javascript;base64," + Buffer.from(mock + "\n" + code).toString("base64"));
}

test("Agent Communication request never sends the web cookie-session marker as a bearer (#389)", async () => {
  const mod = await loadApi("client/src/dev/agentCommunicationApi.ts");
  await mod.getAgentCommunication("https://fixture.invalid", "cookie-session", { window: "24h" });
  await mod.getAgentCommunication("https://fixture.invalid", "native-token", {});
  await mod.getAgentCommunication("https://fixture.invalid", "", {});
  assert.deepEqual(mod.calls.map((c) => c.init.headers), [{}, { Authorization: "Bearer native-token" }, {}]);
  assert.equal(mod.calls[0].path, "/api/dev/agent-communication?window=24h");
  assert.match(read("client/src/api.ts"), /credentials: "include"/);
});

test("Bot Actions request never sends the web cookie-session marker as a bearer (#389)", async () => {
  const mod = await loadApi("client/src/dev/botActionsApi.ts");
  await mod.getBotActionCatalog("https://fixture.invalid", "cookie-session");
  await mod.getBotActionCatalog("https://fixture.invalid", "native-token", undefined, "pending");
  await mod.getBotActionCatalog("https://fixture.invalid", "", undefined);
  assert.deepEqual(mod.calls.map((c) => c.init.headers), [{}, { Authorization: "Bearer native-token" }, {}]);
  assert.equal(mod.calls[1].path, "/api/dev/agent-communication/actions?status=pending");
});

test("Agent Collaboration request uses shared cookie-aware read-only API", async () => {
  const mod = await loadApi("client/src/dev/agentCollaborationApi.ts");
  await mod.getAgentCollaboration("https://fixture.invalid", "cookie-session");
  await mod.getAgentCollaboration("https://fixture.invalid", "native-token");
  await mod.getAgentCollaboration("https://fixture.invalid", "");
  assert.deepEqual(mod.calls.map(c => c.init.headers), [{}, { Authorization: "Bearer native-token" }, {}]);
  assert.equal(mod.calls[0].path, "/api/dev/agent-collaboration");
  assert.ok(mod.calls.every(c => c.init.cache === "no-store" && !c.init.method));
});

test("Agent Communication, Agent Collaboration and Bot Actions keep the server's plain-English error detail (#389)", async () => {
  const { stripTypeScriptTypes } = await import("node:module");
  for (const [path, call] of [
    ["client/src/dev/agentCommunicationApi.ts", "getAgentCommunication"],
    ["client/src/dev/agentCollaborationApi.ts", "getAgentCollaboration"],
    ["client/src/dev/botActionsApi.ts", "getBotActionCatalog"],
  ]) {
    const auth = read("client/src/auth.ts").match(/export function authHeaders\(token: string\): Record<string, string> \{[\s\S]*?\n\}/)[0];
    const source = read(path);
    const mock = "class ApiError extends Error { constructor(status, detail) { super(detail); this.status = status; this.detail = detail; } }\n" +
      "async function apiRequest() { throw new ApiError(401, 'Sign in to use Developer mode.'); }\n" +
      "function isApiError(e) { return e instanceof ApiError; }";
    const code = stripTypeScriptTypes(auth + "\n" + source.replace(/^import[\s\S]*?from "[^"]+";\n/gm, ""), { mode: "transform" });
    const mod = await import("data:text/javascript;base64," + Buffer.from(mock + "\n" + code).toString("base64"));
    await assert.rejects(mod[call]("https://fixture.invalid", "cookie-session"), (err) => err.message === "Sign in to use Developer mode.");
  }
});
