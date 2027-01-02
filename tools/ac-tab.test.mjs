import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const app = readFileSync(new URL("../client/App.tsx", import.meta.url), "utf8");
const css = readFileSync(new URL("../client/src/arenaTiles.css", import.meta.url), "utf8");

test("the AC wallet pill is an interactive button like the Sign in tab", () => {
  const start = app.indexOf('nativeID="arena-wallet"');
  assert.ok(start > 0, "wallet pill exists");
  const pill = app.slice(app.lastIndexOf("<", start), app.indexOf("</Pressable>", start));
  assert.ok(app.slice(app.lastIndexOf("<", start), start).includes("Pressable"), "wallet pill is a Pressable button");
  assert.match(pill, /accessibilityRole="button"/);
  assert.match(pill, /aria-haspopup="dialog"/);
  assert.match(pill, /aria-expanded=\{acInfoOpen\}/);
  assert.match(pill, /aria-controls="arena-ac-dialog"/);
  assert.match(pill, /setAcInfoOpen\(/);
  assert.match(pill, /ArenaCurrencyAmount amount=\{acBalance\}/);
  assert.match(pill, /nativeID="arena-wallet-info"/, "small info cue shows the pill can be clicked");
});

test("the AC dialog explains Arena Boosts and that balances were not wiped", () => {
  const start = app.indexOf('nativeID="arena-ac-backdrop"');
  assert.ok(start > 0, "AC dialog exists");
  const dialog = app.slice(start, app.indexOf("</Modal>", start));
  assert.match(dialog, /role="dialog"/);
  assert.match(dialog, /aria-modal/);
  assert.match(dialog, /Arena Currency \(AC\)/);
  assert.match(dialog, /Your balance/);
  assert.match(dialog, /amount=\{acBalance\}/);
  assert.match(dialog, /Spend AC in the Arena Shop on items you keep, or on Arena Boosts in Solo play/);
  assert.match(dialog, /Online 1v1 and shared-screen games never offer Arena Boosts/);
  assert.match(dialog, /carried over unchanged\. No wipe will occur\./);
  assert.match(dialog, /onRequestClose=\{\(\) => setAcInfoOpen\(false\)\}|setAcInfoOpen\(false\)/);
  assert.match(dialog, /nativeID="arena-ac-backdrop"[\s\S]*onPress=\{\(\) => setAcInfoOpen\(false\)\}/, "outside click closes");
  assert.match(dialog, /nativeID="arena-modal-close"[\s\S]*setAcInfoOpen\(false\)[\s\S]*Close/);
  assert.match(app, /onRequestClose=\{\(\) => setAcInfoOpen\(false\)\}/, "Escape closes through the modal");
});

test("the AC dialog closes when Sign in, Settings or another dialog opens, and pauses games", () => {
  assert.match(app, /const otherDialogOpen = shopBlocked \|\| shopOpen;/);
  const coveringDialogs = app.match(/const shopBlocked = ([^;]+);/)?.[1] ?? "";
  for (const name of ["loginOpen", "settingsOpen", "feedbackOpen", "howToOpen", "badgesOpen",
    "accountDeletedNotice", "leaderboardOpen", "developerOpen", "leaveRequest", "parkedResult", "gamerIdMode"]) {
    assert.match(coveringDialogs, new RegExp(`\\b${name}\\b`), name);
  }
  assert.match(app, /if \(otherDialogOpen\) setAcInfoOpen\(false\);/);
  assert.match(app, /visible=\{acInfoOpen && !otherDialogOpen\}/);
  assert.match(app, /const paused = [^;]*acInfoOpen[^;]*;/);
});

test("AC tab styling matches Sign in hover, press and focus, and respects Low quality", () => {
  assert.match(css, /#arena-signin:hover,\s*#arena-wallet:hover,/);
  assert.match(css, /#arena-signin:active,\s*#arena-wallet:active,/);
  const focus = css.slice(css.indexOf("#arena-signin:focus-visible"));
  const focusBlock = focus.slice(0, focus.indexOf("}"));
  assert.match(focusBlock, /#arena-wallet:focus-visible/);
  assert.match(focusBlock, /outline: 3px solid #ffe2a8/);
  assert.match(css, /#arena-wallet \{\s*cursor: pointer;/);
  assert.match(css, /html\[data-graphics-quality="low"\] #arena-ac-dialog \{/);
  const low = css.slice(css.indexOf('html[data-graphics-quality="low"] #arena-ac-dialog {'));
  assert.doesNotMatch(low.slice(0, low.indexOf("}")), /backdrop-filter/);
});

test("a wallet that has not loaded is unknown, not zero, and can be retried (#291)", () => {
  assert.doesNotMatch(app, /wallet\?\.balance \?\? 0/);
  assert.match(app, /const acBalance = wallet\?\.balance \?\? "—";/);
  assert.match(app, /wallet \? acBalance \+ " AC" : "balance not loaded"/, "screen readers hear that it is unknown");
  const coins = app.slice(app.indexOf('nativeID="arena-ac-backdrop"'));
  assert.match(coins.slice(0, coins.indexOf("</Modal>")), /walletReady && !wallet[\s\S]*?<LoadNotice what="your balance"[^>]*onRetry=\{refreshWallet\}/);
  const signedOut = app.indexOf("challenges load when you are signed in or playing as a guest");
  assert.match(app.slice(signedOut - 120, signedOut), /!walletReady \?/, "only a visitor without a wallet is asked to sign in");
  assert.match(app.slice(signedOut, signedOut + 700), /<LoadNotice what="today's challenges"[\s\S]*?onRetry=\{refreshChallenges\}/);
});
