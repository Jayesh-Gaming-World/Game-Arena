import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const require = createRequire(new URL("../client/package.json", import.meta.url));
const ts = require("typescript");

// api.ts imports react-native's Platform, which node cannot load; stub it and transpile.
const dir = mkdtempSync(join(tmpdir(), "feedback-api-"));
writeFileSync(join(dir, "react-native.mjs"), 'export const Platform = { OS: "web" };\n');
const source = readFileSync(new URL("../client/src/api.ts", import.meta.url), "utf8")
  .replace('from "react-native"', 'from "./react-native.mjs"');
const compiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
}).outputText;
writeFileSync(join(dir, "api.mjs"), compiled);
const api = await import(pathToFileURL(join(dir, "api.mjs")).href);

function respond(status, body, headers = {}) {
  globalThis.fetch = async () => new Response(body, { status, headers });
}

test("apiRequest keeps the HTTP status and server detail on error responses", async () => {
  respond(429, JSON.stringify({ detail: "Too many feedback submissions. Try again shortly." }), { "Retry-After": "30" });
  await assert.rejects(api.apiRequest("", "/api/feedback/private", { method: "POST" }), (error) => {
    assert.ok(error instanceof Error);
    assert.equal(error.name, "ApiError");
    assert.equal(error.status, 429);
    assert.equal(error.detail, "Too many feedback submissions. Try again shortly.");
    assert.equal(error.retryAfterSeconds, 30);
    // message stays the raw body, as older callers expect.
    assert.equal(error.message, JSON.stringify({ detail: "Too many feedback submissions. Try again shortly." }));
    return true;
  });
});

test("apiRequest reads validation-error details and non-JSON bodies", async () => {
  respond(422, JSON.stringify({ detail: [{ msg: "String should have at most 1000 characters" }] }));
  await assert.rejects(api.apiRequest("", "/api/feedback/private"), (error) => {
    assert.equal(error.status, 422);
    assert.equal(error.detail, "String should have at most 1000 characters");
    assert.equal(error.retryAfterSeconds, null);
    return true;
  });
  respond(502, "<html>Bad gateway</html>");
  await assert.rejects(api.apiRequest("", "/api/feedback/private"), (error) => {
    assert.equal(error.status, 502);
    assert.equal(error.detail, "<html>Bad gateway</html>");
    return true;
  });
});

test("apiRequest still returns JSON on success", async () => {
  respond(200, JSON.stringify({ id: 7 }));
  assert.deepEqual(await api.apiRequest("", "/api/feedback/mine"), { id: 7 });
});

test("feedback submission errors distinguish rate limits, server errors and offline failures", async () => {
  respond(429, JSON.stringify({ detail: "Too many feedback submissions. Try again shortly." }));
  const limited = await api.apiRequest("", "/api/feedback/private").catch((error) => error);
  const limitedMessage = api.feedbackSubmitErrorMessage(limited);
  assert.match(limitedMessage, /too quickly/);
  assert.match(limitedMessage, /try again in a minute or so/);
  assert.match(limitedMessage, /still here/);

  respond(429, "{}", { "Retry-After": "1" });
  const limitedOnce = await api.apiRequest("", "/api/feedback/private").catch((error) => error);
  assert.match(api.feedbackSubmitErrorMessage(limitedOnce), /in about 1 second\./);

  respond(503, JSON.stringify({ detail: "Database unavailable" }));
  const down = await api.apiRequest("", "/api/feedback/private").catch((error) => error);
  assert.match(api.feedbackSubmitErrorMessage(down), /server could not save/);

  globalThis.fetch = async () => { throw new TypeError("Failed to fetch"); };
  const offline = await api.apiRequest("", "/api/feedback/private").catch((error) => error);
  assert.equal(api.isApiError(offline), false);
  const offlineMessage = api.feedbackSubmitErrorMessage(offline);
  assert.match(offlineMessage, /internet connection/);
  assert.match(offlineMessage, /still here/);
  assert.notEqual(offlineMessage, limitedMessage);
});

test("feedback character counter shows the count and warns at the 1,000-character limit", () => {
  assert.equal(api.FEEDBACK_MESSAGE_LIMIT, 1000);
  assert.deepEqual(api.feedbackCharacterCount(""), { count: 0, atLimit: false, label: "0 / 1,000", warning: "" });
  const near = api.feedbackCharacterCount("a".repeat(999));
  assert.equal(near.label, "999 / 1,000");
  assert.equal(near.atLimit, false);
  assert.equal(near.warning, "");
  const full = api.feedbackCharacterCount("a".repeat(1000));
  assert.equal(full.label, "1,000 / 1,000");
  assert.equal(full.atLimit, true);
  assert.match(full.warning, /reached the 1,000-character limit/);
});

test("feedback form wires the counter, loading state and status-aware errors", () => {
  const app = readFileSync(new URL("../client/App.tsx", import.meta.url), "utf8");
  const refresh = app.slice(app.indexOf("async function refreshFeedback()"), app.indexOf("function openFeedback("));
  assert.doesNotMatch(refresh, /setFeedbackItems\(\[\]\)/, "refresh must keep existing rows");
  assert.match(refresh, /setFeedbackLoading\(true\)/);
  assert.match(app, /nativeID="feedback-character-count"/);
  assert.match(app, /!feedbackLoading && feedbackLoaded && feedbackItems\.length === 0 && !feedbackListError/);
  assert.match(app, /setFeedbackStatus\(feedbackSubmitErrorMessage\(error\)\)/);
  const send = app.slice(app.indexOf("async function sendFeedback()"), app.indexOf("} finally {", app.indexOf("async function sendFeedback()")));
  const failure = send.slice(send.indexOf("} catch (error) {"));
  assert.doesNotMatch(failure, /setFeedbackMessage\(/, "a failed send must keep the draft");
});
