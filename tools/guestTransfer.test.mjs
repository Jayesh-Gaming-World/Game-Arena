import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { guestSignInHeaders, transferredGuestAc, guestTransferNotice } from "../client/src/guestTransfer.ts";

const read = (path) => readFileSync(new URL("../" + path, import.meta.url), "utf8");

test("sign-in names this device's guest wallet so the server can apply the first-time rule", () => {
  assert.deepEqual(guestSignInHeaders("guest-1234-abcd"), { "X-Guest-Id": "guest-1234-abcd" });
  assert.deepEqual(guestSignInHeaders("  guest-1234-abcd "), { "X-Guest-Id": "guest-1234-abcd" });
  assert.deepEqual(guestSignInHeaders(""), {});
  assert.deepEqual(guestSignInHeaders(undefined), {});
});

test("every client sign-in request sends the guest ID header", () => {
  const auth = read("client/src/auth.ts");
  const loginCalls = auth.split('"/api/auth/login"').length - 1;
  assert.equal(loginCalls, 3, "native, web Facebook redirect and web Google redirect logins");
  const withGuest = auth.split("...guestSignInHeaders(").length - 1;
  assert.equal(withGuest, 3);
  const app = read("client/App.tsx");
  assert.match(app, /signInWithProvider\(apiBase, provider, config, guestIdRef\.current\)/);
  assert.match(app, /completeWebRedirectSignIn\(nextApiBase, nextGuestId\)/);
});

test("new account: the server-reported transfer is shown", () => {
  const result = { new_account: true, guest_ac_transferred: 45 };
  assert.equal(transferredGuestAc(result), 45);
  assert.equal(guestTransferNotice(result), "Your 45 guest AC moved into your new account.");
  assert.equal(guestTransferNotice({ new_account: true, guest_ac_transferred: 1 }), "Your 1 guest AC moved into your new account.");
  assert.equal(guestTransferNotice({ new_account: true, guest_ac_transferred: 0 }), "");
});

test("existing account: no guest AC transfer is shown or assumed", () => {
  assert.equal(transferredGuestAc({ new_account: false, guest_ac_transferred: 0 }), 0);
  // Even a malformed response claiming a transfer for an existing account is ignored.
  assert.equal(transferredGuestAc({ new_account: false, guest_ac_transferred: 99 }), 0);
  assert.equal(guestTransferNotice({ new_account: false, guest_ac_transferred: 99 }), "");
  assert.equal(transferredGuestAc({ guest_ac_transferred: 99 }), 0);
  assert.equal(transferredGuestAc(null), 0);
});

test("after sign-in, wallet requests use only the account session, never the guest wallet", () => {
  const wallet = read("client/src/wallet.ts");
  const body = wallet.slice(wallet.indexOf("export function walletHeaders"));
  const fn = body.slice(0, body.indexOf("\n}"));
  // A signed-in token wins, so the guest ID is never sent alongside an account session.
  assert.ok(fn.indexOf("if (token)") < fn.indexOf("X-Guest-Id"), fn);
  assert.match(fn, /if \(token\) \{\s*return authHeaders\(token\);/);
});

test("sign-in drops the guest wallet on screen and reloads the account wallet from the server", () => {
  const app = read("client/App.tsx");
  assert.equal(app.split("setWallet(null);").length - 1, 2, "redirect and native/popup sign-in paths");
  assert.doesNotMatch(app, /wallet\/(migrate|transfer|merge)/);
  assert.doesNotMatch(read("client/src/wallet.ts"), /migrate|transfer|merge/i);
});

test("sign-in copy says guest AC transfers only when creating a new account for the first time", () => {
  const app = read("client/App.tsx");
  assert.match(app, /Guest AC transfers only when you create a new account for the first time\./);
  assert.match(app, /sign back in, your guest AC does not transfer and your account keeps its own saved AC/);
  assert.doesNotMatch(app, /Guest rewards do not transfer to your account when you sign in/);
  assert.match(read("client/src/AccountDataSection.tsx"), /only when you create a new account for the first time, not when you sign back into an existing account/);
});

test("Apple Sign-In stays hidden; only Google, Facebook and guest are offered", () => {
  const app = read("client/App.tsx");
  assert.match(app, /arena-provider-google/);
  assert.match(app, /arena-provider-facebook/);
  assert.doesNotMatch(app, /arena-provider-apple/);
});
