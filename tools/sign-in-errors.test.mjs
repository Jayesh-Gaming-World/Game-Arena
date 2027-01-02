import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { SignInError, signInErrorMessage } from "../client/src/signInError.ts";

// The same fields ApiError in client/src/api.ts sets. Its message is always the raw body.
const apiError = (status, body, detail = body, retryAfterSeconds = null) =>
  Object.assign(new Error(body), { name: "ApiError", status, detail, retryAfterSeconds });
const html = "<html><body><h1>503 Service Unavailable</h1></body></html>";
const offline = "Could not reach the server. Check your internet connection and try again.";
const unavailable = "Sign-in is not available right now. Please try again in a few minutes.";
const failed = "Sign-in failed. Please try again.";

test("rate limits say when to try again", () => {
  const limited = wait => signInErrorMessage(apiError(429, '{"detail":"Too many login attempts."}', "Too many login attempts.", wait));
  assert.equal(limited(60), "Too many sign-in attempts. Please try again in about 60 seconds.");
  assert.equal(limited(1), "Too many sign-in attempts. Please try again in about 1 second.");
  assert.equal(limited(null), "Too many sign-in attempts. Please try again in a minute or so.");
});

test("server errors never show the server's reply", () => {
  for (const error of [apiError(503, html), apiError(503, '{"detail":"Database is waking up"}', "Database is waking up"),
    apiError(500, "Internal Server Error"), apiError(502, "")]) {
    assert.equal(signInErrorMessage(error), unavailable);
  }
});

test("network failures ask the player to check the connection", () => {
  for (const message of ["Failed to fetch", "Load failed", "Network request failed"]) {
    assert.equal(signInErrorMessage(new TypeError(message)), offline);
  }
  assert.equal(signInErrorMessage(new DOMException("The operation was aborted.", "AbortError")), offline);
});

test("other API errors show only a readable detail", () => {
  assert.equal(signInErrorMessage(apiError(401, '{"detail":"Google sign-in could not be verified."}', "Google sign-in could not be verified.")),
    "Google sign-in could not be verified.");
  for (const error of [apiError(404, html), apiError(400, '{"error":"no detail"}'), apiError(403, "[]"), apiError(403, ""),
    apiError(400, "x".repeat(201))]) {
    assert.equal(signInErrorMessage(error), failed);
  }
});

test("messages written by the sign-in code are kept and anything unknown is not shown", () => {
  assert.equal(signInErrorMessage(new SignInError("Google sign-in was cancelled.")), "Google sign-in was cancelled.");
  for (const error of [new Error("ERR_WEB_BROWSER {code: 7}"), new SyntaxError("Unexpected token <"), "text", null, undefined]) {
    assert.equal(signInErrorMessage(error), failed);
  }
  const auth = readFileSync(new URL("../client/src/auth.ts", import.meta.url), "utf8");
  assert.doesNotMatch(auth, /throw new Error\(/, "Use SignInError so the message reaches the player");
  const app = readFileSync(new URL("../client/App.tsx", import.meta.url), "utf8");
  assert.equal(app.match(/setLoginError\(signInErrorMessage\(error\)\)/g)?.length, 2, "redirect return and finishLogin");
  assert.doesNotMatch(app, /setLoginError\([^)]*\.message/);
});
