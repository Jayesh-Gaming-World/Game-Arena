import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const app = readFileSync(new URL("../client/App.tsx", import.meta.url), "utf8");
const terms = readFileSync(new URL("../docs/currency-terms.md", import.meta.url), "utf8");

function acDialog() {
  const start = app.indexOf('nativeID="arena-ac-backdrop"');
  assert.ok(start > 0, "AC dialog exists");
  return app.slice(start, app.indexOf("</Modal>", start));
}

test("written Arena Currency terms state the in-game, no-money, wallet and transfer rules", () => {
  assert.match(terms, /^# Arena Currency \(AC\) terms/m);
  assert.match(terms, /Draft, subject to final legal review before wider commercial launch/);
  assert.match(terms, /virtual, in-game reward currency/);
  assert.match(terms, /earn AC solely through gameplay and challenges/);
  assert.match(terms, /AC cannot be bought/);
  assert.match(terms, /cannot be cashed out, withdrawn, exchanged, or redeemed/);
  assert.match(terms, /no monetary value/);
  assert.match(terms, /Guest wallet/);
  assert.match(terms, /Account wallet/);
  assert.match(terms, /brand-new account for the first time/);
  assert.match(terms, /moved, not copied/);
  assert.match(terms, /already have an account and sign back in, your guest AC does not transfer/);
  assert.match(terms, /cannot send, gift, trade, sell, or share AC with another player/);
  assert.match(terms, /adjusted or reset to correct errors/);
  assert.match(terms, /Deleting your account immediately removes your Account wallet/);
});

test("the AC dialog offers a collapsed Currency terms summary that expands on demand", () => {
  const dialog = acDialog();
  assert.match(app, /const \[acTermsOpen, setAcTermsOpen\] = useState\(false\);/, "terms start collapsed");
  assert.match(app, /if \(!acInfoOpen\) setAcTermsOpen\(false\);/, "closing the dialog collapses the terms again");
  const toggle = dialog.indexOf('nativeID="arena-ac-terms-toggle"');
  assert.ok(toggle > 0, "terms toggle exists");
  const button = dialog.slice(dialog.lastIndexOf("<Pressable", toggle), dialog.indexOf("</Pressable>", toggle));
  assert.match(button, /accessibilityRole="button"/);
  assert.match(button, /accessibilityState=\{\{ expanded: acTermsOpen \}\}/);
  assert.match(button, /aria-expanded=\{acTermsOpen\}/);
  assert.match(button, /setAcTermsOpen\(\(open\) => !open\)/);
  assert.match(button, /Currency terms/);
  assert.match(dialog, /\{acTermsOpen \? \(/);
  assert.ok(dialog.indexOf('nativeID="arena-ac-terms"') > dialog.indexOf("No wipe will occur."), "terms sit below the existing AC notes");
  assert.ok(dialog.indexOf('nativeID="arena-ac-terms"') < dialog.indexOf('nativeID="arena-modal-close"'), "terms sit above the Close button");
});

test("the in-app Currency terms summary matches the written terms", () => {
  const dialog = acDialog();
  const body = dialog.slice(dialog.indexOf('nativeID="arena-ac-terms-body"'));
  assert.match(body, /virtual in-game reward earned solely through gameplay and challenges/);
  assert.match(body, /cannot be bought, topped up, cashed out, or redeemed, and it has no monetary value/);
  assert.match(body, /Guest AC moves into an account only once, when you create a new account for the first time/);
  assert.match(body, /Signing back into an existing account does not transfer it/);
  assert.match(body, /cannot be sent or traded between players/);
  assert.match(body, /adjusted or reset to fix errors or during maintenance/);
  assert.match(body, /Account AC is removed if you delete your account/);
  assert.match(body, /Draft, subject to final legal review before wider commercial launch\./);
});
