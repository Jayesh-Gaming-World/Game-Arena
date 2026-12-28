import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createRequire } from "node:module";

const require = createRequire(new URL("../client/package.json", import.meta.url));
const ts = require("typescript");

const panel = readFileSync(new URL("../client/src/SettingsPanel.tsx", import.meta.url), "utf8");
const section = readFileSync(new URL("../client/src/AccountDataSection.tsx", import.meta.url), "utf8");
const helpers = readFileSync(new URL("../client/src/accountData.ts", import.meta.url), "utf8");
const app = readFileSync(new URL("../client/App.tsx", import.meta.url), "utf8");

function loadHelpers() {
  const compiled = ts.transpileModule(helpers, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const rewritten = compiled
    .replace('from "react-native"', 'from "data:text/javascript,export const Platform={OS:\\"web\\"}"')
    .replace('from "./api"', 'from "data:text/javascript,export async function apiRequest(base,path,options){return {base,path,options}}"')
    .replace('from "./auth"', 'from "data:text/javascript,export function authHeaders(){return {}}"');
  return rewritten;
}

test("signed-in Settings Player includes Account and data export and deletion", () => {
  assert.match(panel, /<AccountDataSection/);
  assert.match(panel, /signedIn=\{signedIn\}/);
  assert.match(section, /Account &amp; data/);
  assert.match(section, /Download my data/);
  assert.match(section, /Delete my account/);
  assert.match(section, /settings-account-scope/);
  assert.match(section, /settings-account-retention/);
  assert.match(section, /settings-account-confirm-help/);
  assert.match(section, /90-day window/);
  assert.match(section, /retention hold/);
});

test("guest Settings Player explains that guest play has no server account", () => {
  assert.match(section, /if \(!signedIn\)/);
  assert.match(section, /Guest play has no server account/);
  assert.match(section, /stay on this device/);
  assert.doesNotMatch(section.slice(section.indexOf("if (!signedIn)"), section.indexOf("const deleteReady")), /Download my data/);
});

test("delete confirmation stays gated until DELETE is typed and Cancel resets it", () => {
  assert.match(section, /accountDeleteConfirmed\(confirmText\)/);
  assert.match(section, /disabled=\{!deleteReady\}/);
  assert.match(section, /accessibilityState=\{\{ disabled: !deleteReady \}\}/);
  assert.match(section, /Cancel account deletion/);
  assert.match(section, /setConfirming\(false\)/);
  assert.match(section, /setConfirmText\(""\)/);
  assert.match(helpers, /ACCOUNT_DELETE_CONFIRMATION = "DELETE"/);
  assert.match(helpers, /value\.trim\(\) === ACCOUNT_DELETE_CONFIRMATION/);
});

test("accountDeleteConfirmed accepts only the exact DELETE confirmation", async () => {
  const moduleUrl = "data:text/javascript," + encodeURIComponent(loadHelpers());
  const loaded = await import(moduleUrl);
  assert.equal(loaded.accountDeleteConfirmed("DELETE"), true);
  assert.equal(loaded.accountDeleteConfirmed(" DELETE "), true);
  assert.equal(loaded.accountDeleteConfirmed("delete"), false);
  assert.equal(loaded.accountDeleteConfirmed(""), false);
  assert.equal(loaded.accountDeleteConfirmed("DELETE NOW"), false);
});

test("successful deletion clears client auth state and shows confirmation", () => {
  assert.match(app, /async function handleAccountDeleted/);
  assert.match(app, /setSessionToken\(""\)/);
  assert.match(app, /setProfile\(null\)/);
  assert.match(app, /setSettingsOpen\(false\)/);
  assert.match(app, /setAccountDeletedNotice\(true\)/);
  assert.match(app, /Your Game Arena account was deleted/);
  assert.match(app, /onAccountDeleted=\{\(identity\) => void handleAccountDeleted\(identity\)\}/);
});

test("export uses the authenticated account data endpoint and downloads JSON on web", () => {
  assert.match(helpers, /\/api\/account\/data/);
  assert.match(helpers, /\/api\/account\/delete/);
  assert.match(helpers, /game-arena-account-data\.json/);
  assert.match(section, /downloadAccountExport/);
  assert.match(section, /settings-export-status/);
  assert.match(section, /accessibilityLiveRegion="polite"/);
});

test("account requests carry the displayed profile precondition", async () => {
  const loaded = await import("data:text/javascript," + encodeURIComponent(loadHelpers()));
  const exported = await loaded.exportAccountData("http://test", "cookie-session", "owner-first");
  const deleted = await loaded.deleteAccount("http://test", "cookie-session", "DELETE", "owner-first");
  for (const request of [exported, deleted]) {
    assert.equal(request.options.headers["X-Expected-Account"], "owner-first");
  }
  assert.deepEqual(JSON.parse(deleted.options.body), { confirm: "DELETE" });
});

test("stale account requests and deletion callbacks cannot affect the new view", async () => {
  const loaded = await import("data:text/javascript," + encodeURIComponent(loadHelpers()));
  const first = { apiBase: "http://test", ownerKey: "first", sessionToken: "cookie-session" };
  const second = { ...first, ownerKey: "second" };
  assert.equal(loaded.sameAccountDataIdentity(first, first), true);
  assert.equal(loaded.sameAccountDataIdentity(first, second), false);
  assert.equal(loaded.sameAccountDataIdentity(first, { ...first, sessionToken: "new-session" }), false);
  assert.equal(loaded.sameAccountDataIdentity(first, { ...first, apiBase: "http://other" }), false);
  const guard = loaded.createAccountDataGuard();
  const pending = guard.capture();
  assert.equal(guard.isCurrent(pending), true);
  guard.invalidate();
  assert.equal(guard.isCurrent(pending), false);
  assert.equal(guard.isCurrent(guard.capture()), true);
  // Verify the actual Settings and App wiring, not just the helper.
  assert.match(panel, /accountOwnerKey=\{accountOwnerKey\}/);
  assert.match(section, /return \(\) => guard.invalidate\(\)/);
  assert.match(section, /if \(!guard.isCurrent\(request\)\) return;\s+const result = downloadAccountExport/);
  assert.match(app, /if \(!sameAccountDataIdentity\(identity, accountIdentityRef.current\)/);
});
