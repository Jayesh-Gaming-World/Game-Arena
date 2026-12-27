import { test } from "node:test";
import assert from "node:assert/strict";
import { canUseSpacebarShortcut, createSpacebarStartReplay, isDialogOpen, isSpacebar, isTypingTarget } from "../client/src/spacebarStartReplay.ts";

function key(extra = {}) {
  const calls = { prevented: 0, stopped: 0 };
  return {
    code: "Space",
    key: " ",
    repeat: false,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    target: { tagName: "BODY" },
    preventDefault() { calls.prevented += 1; },
    stopPropagation() {},
    stopImmediatePropagation() { calls.stopped += 1; },
    calls,
    ...extra,
  };
}

const noDialogs = { activeElement: { tagName: "BODY" }, querySelectorAll: () => [] };
const withDialog = { activeElement: { tagName: "BODY" }, querySelectorAll: () => [{ getClientRects: () => ({ length: 1 }) }] };

function setup({ active = true, blocked = false, doc = noDialogs } = {}) {
  const state = { active, blocked, actions: 0 };
  const controller = createSpacebarStartReplay({
    isActive: () => state.active,
    isBlocked: () => state.blocked,
    onAction: () => { state.actions += 1; },
    doc: () => doc,
  });
  return { state, controller };
}

test("recognises Space by code or key", () => {
  assert.ok(isSpacebar({ code: "Space" }));
  assert.ok(isSpacebar({ key: " " }));
  assert.ok(!isSpacebar({ code: "Enter", key: "Enter" }));
});

test("Space on the start/ready or finished screen runs the action once and is swallowed", () => {
  const { state, controller } = setup();
  const down = key();
  assert.equal(controller.keyDown(down), true);
  assert.equal(state.actions, 1);
  assert.equal(down.calls.prevented, 1);
  assert.equal(down.calls.stopped, 1, "other game listeners must not see the press");
});

test("holding Space after starting never leaks repeats into gameplay", () => {
  const { state, controller } = setup();
  controller.keyDown(key());
  state.active = false; // the game is now playing
  const repeat = key({ repeat: true });
  assert.equal(controller.keyDown(repeat), true);
  assert.equal(repeat.calls.stopped, 1);
  assert.equal(state.actions, 1);
  const up = key();
  assert.equal(controller.keyUp(up), true);
  assert.equal(up.calls.prevented, 1, "key-up must not click a focused button");
  // A new press during play belongs to the game.
  const play = key();
  assert.equal(controller.keyDown(play), false);
  assert.equal(play.calls.stopped, 0);
  assert.equal(controller.keyUp(key()), false);
});

test("Space during play is left alone", () => {
  const { state, controller } = setup({ active: false });
  const down = key();
  assert.equal(controller.keyDown(down), false);
  assert.equal(down.calls.prevented, 0);
  assert.equal(state.actions, 0);
});

test("ignores auto-repeat presses", () => {
  const { state, controller } = setup();
  assert.equal(controller.keyDown(key({ repeat: true })), false);
  assert.equal(state.actions, 0);
});

test("ignores Space with Ctrl, Meta or Alt", () => {
  for (const mod of ["ctrlKey", "metaKey", "altKey"]) {
    const { state, controller } = setup();
    assert.equal(controller.keyDown(key({ [mod]: true })), false, mod);
    assert.equal(state.actions, 0);
  }
});

test("ignores Space typed into inputs, textareas, selects and editable areas", () => {
  for (const tagName of ["INPUT", "TEXTAREA", "SELECT"]) {
    assert.ok(isTypingTarget({ tagName }), tagName);
    const { state, controller } = setup();
    assert.equal(controller.keyDown(key({ target: { tagName } })), false, tagName);
    assert.equal(state.actions, 0);
  }
  assert.ok(isTypingTarget({ tagName: "SPAN", parentElement: { tagName: "DIV", isContentEditable: true } }));
  assert.ok(isTypingTarget({ tagName: "DIV", getAttribute: (n) => (n === "contenteditable" ? "true" : null) }));
  assert.ok(!isTypingTarget({ tagName: "DIV", getAttribute: (n) => (n === "contenteditable" ? "false" : null) }));
  assert.ok(!isTypingTarget({ tagName: "BUTTON" }));
  // Focus parked in a field while the event target is the body.
  assert.equal(canUseSpacebarShortcut(key(), { doc: { activeElement: { tagName: "INPUT" }, querySelectorAll: () => [] } }), false);
});

test("focused native and ARIA controls keep their own Space activation", () => {
  const role = (value) => ({ tagName: "DIV", getAttribute: name => name === "role" ? value : null });
  const targets = [
    { tagName: "BUTTON" }, { tagName: "A" }, { tagName: "SUMMARY" },
    ...["button", "tab", "checkbox", "radio", "switch", "slider", "menuitem", "option", "treeitem"].map(role),
    { tagName: "SPAN", parentElement: role("button") },
    { tagName: "SPAN", parentElement: role("switch") },
  ];
  for (const target of targets) {
    const { state, controller } = setup();
    const down = key({ target });
    assert.equal(controller.keyDown(down), false, "focused control must get its own keydown");
    assert.equal(down.calls.prevented, 0);
    assert.equal(down.calls.stopped, 0);
    assert.equal(controller.keyDown(key({ target, repeat: true })), false);
    assert.equal(controller.keyUp(key({ target })), false, "focused control must get its own keyup");
    assert.equal(state.actions, 0, "a control key must not start the game");
  }
  // Some key events target a child or body while focus belongs to a control.
  assert.equal(canUseSpacebarShortcut(key(), { doc: { ...noDialogs, activeElement: role("button") } }), false);
  assert.equal(canUseSpacebarShortcut(key({ target: { tagName: "CANVAS" } }), { doc: noDialogs }), true);
});

test("ignores Space while a dialog or modal is open", () => {
  assert.ok(isDialogOpen(withDialog));
  assert.ok(!isDialogOpen(noDialogs));
  // A hidden dialog left in the DOM does not block.
  assert.ok(!isDialogOpen({ querySelectorAll: () => [{ getClientRects: () => ({ length: 0 }) }] }));
  const { state, controller } = setup({ doc: withDialog });
  assert.equal(controller.keyDown(key()), false);
  assert.equal(state.actions, 0);
});

test("ignores Space while the game reports blocked input (loading, leaderboard, panels)", () => {
  const { state, controller } = setup({ blocked: true });
  assert.equal(controller.keyDown(key()), false);
  assert.equal(state.actions, 0);
});

test("other keys are never consumed", () => {
  const { controller } = setup();
  assert.equal(controller.keyDown(key({ code: "Enter", key: "Enter" })), false);
  controller.keyDown(key());
  assert.equal(controller.keyUp(key({ code: "KeyA", key: "a" })), false);
});

test("blur clears a held press so the next Space works", () => {
  const { state, controller } = setup();
  controller.keyDown(key());
  controller.reset();
  assert.equal(controller.holding, false);
  controller.keyDown(key());
  assert.equal(state.actions, 2);
});

test("every game wires the shared Spacebar start/replay hook", async () => {
  const { readFileSync } = await import("node:fs");
  const files = [
    "client/App.tsx",
    "client/src/Bullseye.tsx",
    "client/src/bowling/StrikeZone.tsx",
    "client/src/cricket/CricketSmash.tsx",
    "client/src/penalty/PenaltyKings.tsx",
    "client/src/hyperpuck/HyperPuck.tsx",
    "client/src/TurboRush.tsx",
    "client/src/GalaxyBlitz.tsx",
  ];
  for (const file of files) {
    const source = readFileSync(new URL("../" + file, import.meta.url), "utf8");
    assert.match(source, /useSpacebarStartReplay\(/, file);
  }
});
