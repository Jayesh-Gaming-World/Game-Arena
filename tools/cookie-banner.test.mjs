import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// The cookie prompt ("Cookies to stay signed in?") is pinned to the bottom-right corner.
// Game pages place in-game controls there, so the prompt must only render on lobby-safe screens.
const app = readFileSync(new URL("../client/App.tsx", import.meta.url), "utf8");

test("cookie prompt only renders on the lobby or name screen", () => {
  assert.ok(app.includes('const cookieSafeScreen = screen === "arena" || screen === "name";'));
  const start = app.indexOf("const cookiePromptOpen =");
  assert.ok(start >= 0, "cookiePromptOpen is declared");
  const decl = app.slice(start, app.indexOf(";", start));
  assert.match(decl, /\(cookieChoice === null \|\| cookieSettingsOpen\) &&\s*cookieSafeScreen$/,
    "even a reopened prompt requires a lobby-safe screen");
  assert.ok(decl.includes('Platform.OS === "web"'));
  const render = app.indexOf('<View nativeID="arena-cookie"');
  assert.ok(render >= 0);
  const before = app.slice(Math.max(0, render - 80), render);
  assert.ok(before.includes("{cookiePromptOpen ? ("), "prompt renders only when cookiePromptOpen");
});

test("lobby footer keeps version and Cookies together after feedback and keeps the name-screen anchor", () => {
  const footer = app.slice(app.indexOf('nativeID="arena-footer"'), app.indexOf('<Modal', app.indexOf('nativeID="arena-footer"')));
  assert.match(footer, /screen !== "arena" && styles.cookieAnchor/);
  assert.match(footer, /nativeID="arena-feedback-send"[\s\S]*nativeID="arena-version-cookies"[\s\S]*<BuildBadge[\s\S]*nativeID="arena-cookie-link"/);
  assert.match(app, /cookieAnchor: \{ position: "absolute", right: 0, bottom: 0/);
});
