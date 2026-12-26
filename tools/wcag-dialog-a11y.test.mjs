import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// WCAG 2.2 AA follow-ups from docs/release-readiness.md (#14 row 14, feedback #109).
const app = readFileSync(new URL("../client/App.tsx", import.meta.url), "utf8");
const settings = readFileSync(new URL("../client/src/SettingsPanel.tsx", import.meta.url), "utf8");

function signInDialog() {
  const start = app.indexOf('accessibilityLabel="Sign in to Game Arena"');
  assert.ok(start >= 0, "sign-in dialog exists");
  const end = app.indexOf("</Modal>", start);
  return app.slice(start, end);
}

test("sign-in dialog lists Google, Facebook, then Continue as guest in DOM order (WCAG 2.4.3)", () => {
  const dialog = signInDialog();
  const google = dialog.indexOf('nativeID="arena-provider-google"');
  const facebook = dialog.indexOf('nativeID="arena-provider-facebook"');
  const guest = dialog.indexOf("Continue as guest");
  assert.ok(google >= 0 && facebook >= 0 && guest >= 0, "all three sign-in actions are present");
  assert.ok(google < facebook && facebook < guest, "DOM order matches the visual top-to-bottom order");
  // No positive tabindex may reorder the buttons away from DOM order.
  assert.doesNotMatch(dialog, /tabIndex=\{[1-9]/);
  const close = dialog.indexOf('label="Close sign in"');
  if (close >= 0) assert.ok(close < google, "the guest-visit Close button stays above the provider buttons");
});

test("Settings backdrop and card are not unlabeled tab stops (WCAG 4.1.2)", () => {
  const start = settings.indexOf('nativeID="settings-backdrop"');
  assert.ok(start >= 0);
  const backdrop = settings.slice(settings.lastIndexOf("<Pressable", start), start);
  assert.match(backdrop, /tabIndex=\{null as unknown as undefined\}/, "backdrop has no tabindex, so neither Tab nor initial focus lands on it");
  assert.match(backdrop, /accessible=\{false\}/, "backdrop is hidden from assistive tech");
  assert.match(backdrop, /onPress=\{onClose\}/, "click-outside still closes Settings");
  assert.doesNotMatch(backdrop, /accessibilityLabel/, "backdrop carries no control label");

  const panelAt = settings.indexOf('nativeID="settings-panel"');
  const panel = settings.slice(settings.lastIndexOf("<Pressable", panelAt), panelAt);
  assert.match(panel, /tabIndex=\{null as unknown as undefined\}/, "the Settings card is not a role-less tab stop");
  assert.match(panel, /event\.stopPropagation\(\)/, "clicks inside the card do not close Settings");

  assert.match(settings, /nativeID="settings-close"[\s\S]{0,40}onPress=\{onClose\}|onPress=\{onClose\}[\s\S]{0,80}nativeID="settings-close"/);
  assert.match(settings, /<Modal[^>]*accessibilityLabel="Settings"[^>]*onRequestClose=\{onClose\}/, "Escape still closes Settings");
});

function styleBlock(name) {
  const at = app.indexOf("  " + name + ": {");
  assert.ok(at >= 0, name + " style exists");
  return app.slice(at, app.indexOf("},", at));
}

test("Continue as guest and cookie Accept/Decline have comfortable hit targets (WCAG 2.5.8)", () => {
  const guest = styleBlock("guestContinue");
  const guestMin = Number(guest.match(/minHeight: (\d+)/)?.[1]);
  assert.ok(guestMin >= 32, "Continue as guest hit target is at least 32px tall, got " + guestMin);
  assert.match(signInDialog(), /nativeID="arena-guest-continue"[\s\S]*style=\{styles\.guestContinue\}/);

  for (const name of ["cookieMiniAccept", "cookieMiniDecline"]) {
    const min = Number(styleBlock(name).match(/minHeight: (\d+)/)?.[1]);
    assert.ok(min >= 32, name + " is at least 32px tall, got " + min);
  }
  const css = readFileSync(new URL("../client/src/arenaTiles.css", import.meta.url), "utf8");
  assert.match(css, /#arena-modal #arena-guest-continue[\s\S]*?background-image: none !important;/, "guest link keeps its plain text look instead of the modal button fill");
});

test("Continue as guest and cookie button text keep at least 5:1 contrast (WCAG 1.4.3)", () => {
  const lum = (hex) => {
    const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
      .map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
    return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  };
  const ratio = (a, b) => {
    const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
    return (hi + 0.05) / (lo + 0.05);
  };
  const color = (name) => {
    const m = styleBlock(name).match(/color: "(#[0-9a-fA-F]{6})"/);
    assert.ok(m, name + " has a hex color");
    return m[1];
  };
  // Sign-in card background sampled from the rendered dialog is about #170e08.
  assert.ok(ratio(color("link"), "#170e08") >= 5, "Continue as guest contrast");
  const acceptBg = styleBlock("cookieMiniAccept").match(/backgroundColor: "(#[0-9a-fA-F]{6})"/)[1];
  assert.ok(ratio(color("cookieMiniAcceptText"), acceptBg) >= 5, "cookie Accept contrast");
  // Cookie banner background rgba(42, 27, 19, 0.9) over the dark lobby is about #2a1b13.
  assert.ok(ratio(color("cookieMiniDeclineText"), "#2a1b13") >= 5, "cookie Decline contrast");
});
