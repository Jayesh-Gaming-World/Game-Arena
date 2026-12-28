import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import {
  formatAccountDate,
  formatAccountProvider,
  formatRemainingChanges,
  maskAccountEmail,
  matchesAccountGamerId,
  validAccountEmail,
  watchAccountInfo,
} from "../client/src/accountInfo.ts";

const info = {
  gamer_id: "Starter", provider: "google", email: "player@example.com",
  member_since: "2026-12-20T12:00:00Z", session_started_at: "2026-12-27T12:00:00Z",
  gamer_id_changes_remaining: 0, gamer_id_next_change_at: "2027-01-01T12:00:00Z",
};

test("masked email never displays the full address, even for short aliases", () => {
  assert.equal(maskAccountEmail(info.email), "pl••••@example.com");
  assert.equal(maskAccountEmail("ab@example.com"), "a••••@example.com");
  assert.equal(maskAccountEmail("a@example.com"), "••••@example.com");
  for (const value of [null, undefined, "", "not-an-email", "@example.com", "player@", "x@@other", "a b@example.com"]) {
    assert.equal(validAccountEmail(value), null);
    assert.equal(maskAccountEmail(value), "Not shared");
  }
});

test("provider, local dates and gamer ID quota display only known account values", () => {
  assert.equal(formatAccountProvider("google"), "Google");
  assert.equal(formatAccountProvider("facebook"), "Facebook");
  assert.equal(formatAccountProvider("apple"), "Apple");
  assert.equal(formatAccountProvider("other"), "Unavailable");
  assert.equal(formatAccountDate(info.member_since), new Date(info.member_since).toLocaleDateString("en-US", {
    month: "short", day: "numeric", year: "numeric",
  }));
  for (const value of [null, "", "invalid"]) assert.equal(formatAccountDate(value), "Unavailable");
  assert.equal(formatRemainingChanges(0), "0");
  assert.equal(formatRemainingChanges(2), "2");
  for (const value of [null, -1, NaN, 1.1, "2"]) assert.equal(formatRemainingChanges(value), "Unavailable");
});

test("cross-tab cookie replacement cannot reveal private info for another Gamer ID", () => {
  assert.equal(matchesAccountGamerId("Starter", "Starter"), true);
  assert.equal(matchesAccountGamerId("OtherPlayer", "Starter"), false);
  assert.equal(matchesAccountGamerId(null, "Starter"), false);
  assert.equal(matchesAccountGamerId(null, null), false);
  assert.equal(matchesAccountGamerId("", ""), false);
});

const tick = () => new Promise(resolve => setImmediate(resolve));

test("account-info request runs on mount and publishes a successful result", async () => {
  const results = [];
  let started = false;
  const cleanup = watchAccountInfo(async signal => {
    started = true;
    assert.equal(signal.aborted, false);
    return info;
  }, result => results.push(result));
  assert.equal(started, false);
  await tick();
  assert.equal(started, true);
  assert.deepEqual(results, [{ status: "ready", info }]);
  cleanup();
});

test("close or account switch aborts requests and rejects late results", async () => {
  const results = [];
  let resolveOld, oldSignal;
  const closeOld = watchAccountInfo(signal => {
    oldSignal = signal;
    return new Promise(resolve => { resolveOld = resolve; });
  }, result => results.push(result));
  await tick();
  closeOld();
  assert.equal(oldSignal.aborted, true);
  const next = { ...info, email: "new-owner@example.com" };
  const closeNew = watchAccountInfo(async () => next, result => results.push(result));
  resolveOld(info);
  await tick();
  assert.deepEqual(results, [{ status: "ready", info: next }]);
  closeNew();
});

test("cleanup before startup skips the network and errors do not leak response text", async () => {
  let calls = 0;
  const results = [];
  const cancel = watchAccountInfo(async () => { calls++; return info; }, result => results.push(result));
  cancel();
  await tick();
  assert.equal(calls, 0);
  const done = watchAccountInfo(async () => { throw Error("secret email from server"); }, result => results.push(result));
  await tick();
  assert.deepEqual(results, [{ status: "error" }]);
  done();
  const invalid = watchAccountInfo(async () => null, result => results.push(result));
  await tick();
  assert.deepEqual(results, [{ status: "error" }, { status: "error" }]);
  invalid();
});

test("Settings loads private account info only while visible, using the profile owner and no-store", () => {
  const panel = readFileSync(new URL("../client/src/SettingsPanel.tsx", import.meta.url), "utf8");
  const app = readFileSync(new URL("../client/App.tsx", import.meta.url), "utf8");
  assert.match(app, /accountOwnerKey=\{profile\?\.progress_scope\}/);
  assert.match(panel, /visible && signedIn && sessionToken && accountOwnerKey/);
  assert.match(panel, /key=\{accountOwnerKey\}/);
  const details = readFileSync(new URL("../client/src/AccountInfoDetails.tsx", import.meta.url), "utf8");
  assert.ok(panel.includes('lazy(() => import("./AccountInfoDetails")'));
  assert.match(details, /\[apiBase, sessionToken, accountOwnerKey, currentName, attempt\]/);
  assert.match(details, /result\?\.request === request/);
  assert.match(details, /revealedFor === request/);
  assert.match(details, /"\/api\/account\/info"/);
  assert.match(details, /cache: "no-store"/);
  assert.match(details, /matchesAccountGamerId\(info\.gamer_id, currentName\)/);
  assert.match(details, /account-info-mismatch/);
  assert.match(details, /maskAccountEmail\(email\)/);
  assert.match(panel, /settings-gamer-id/);
  assert.match(panel, /<AccountDataSection/);
});
