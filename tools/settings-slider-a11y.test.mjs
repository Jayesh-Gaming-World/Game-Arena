import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

// Feedback #23: Music and Game volume sliders need VoiceOver / TalkBack increment and decrement actions.
const panel = readFileSync(new URL("../client/src/SettingsPanel.tsx", import.meta.url), "utf8");
const slider = panel.slice(panel.indexOf("function VolumeSlider("), panel.indexOf("function VolumeRow("));

test("both volume sliders share the adjustable VolumeSlider", () => {
  assert.match(panel, /<VolumeSlider id=\{id\} label=\{title\}/);
  assert.match(panel, /id="settings-music"[\s\S]*?title="Music volume"/);
  assert.match(panel, /id="settings-game"[\s\S]*?title="Game volume"/);
  assert.match(slider, /accessibilityRole="adjustable"/);
});

test("volume sliders expose increment and decrement accessibility actions", () => {
  assert.match(slider, /accessibilityActions=\{\[\{ name: "increment" \}, \{ name: "decrement" \}\]\}/);
  assert.match(slider, /onAccessibilityAction=/);
});

test("accessibility actions step by 5% and clamp to 0-100%", () => {
  assert.match(slider, /action === "increment" \? 0\.05 : -0\.05/);
  assert.match(slider, /Math\.min\(1, Math\.max\(0, stepped\)\)/);
});

test("volume sliders announce their value as a percentage", () => {
  assert.match(slider, /accessibilityValue=\{\{ min: 0, max: 100, now: percent, text: `\$\{percent\}%` \}\}/);
  assert.match(slider, /aria-valuetext=/);
});
