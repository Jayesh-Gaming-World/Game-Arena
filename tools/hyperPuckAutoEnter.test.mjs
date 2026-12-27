import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { announceFromOverlay, announcedByOverlay, shouldAutoEnter, shouldResetTable } from "../client/src/hyperpuck/autoEnter.ts";

// Simulates the overlay: remembers the last match id it entered.
function tracker() {
  let last = "";
  const entered = [];
  return {
    entered,
    update(session) {
      if (shouldAutoEnter(session, last)) {
        last = session.matchId;
        entered.push(session.matchId);
      }
    },
  };
}

test("queued -> matched auto-enters the waiting player once", () => {
  const a = tracker();
  a.update({ phase: "idle", matchId: "" });
  a.update({ phase: "searching", matchId: "" });
  a.update({ phase: "searching", matchId: "" });
  a.update({ phase: "found", matchId: "m1" });
  a.update({ phase: "found", matchId: "m1" });
  a.update({ phase: "playing", matchId: "m1" });
  assert.deepEqual(a.entered, ["m1"]);
});

test("idle -> matched auto-enters the second player whose join reply is already matched", () => {
  const b = tracker();
  b.update({ phase: "idle", matchId: "" });
  b.update({ phase: "searching", matchId: "" });
  b.update({ phase: "found", matchId: "m1" });
  assert.deepEqual(b.entered, ["m1"]);
  // The first observed state is already the live match (restored after a reload).
  const c = tracker();
  c.update({ phase: "playing", matchId: "m2" });
  assert.deepEqual(c.entered, ["m2"]);
});

test("both players are entered for the same match, and neither is yanked back after leaving", () => {
  const a = tracker();
  const b = tracker();
  for (const p of [a, b]) {
    p.update({ phase: "searching", matchId: "" });
    p.update({ phase: "found", matchId: "m7" });
  }
  assert.deepEqual(a.entered, ["m7"]);
  assert.deepEqual(b.entered, ["m7"]);
  // Player browses away mid-match: more snapshots for the same match must not pull them back.
  a.update({ phase: "playing", matchId: "m7" });
  a.update({ phase: "playing", matchId: "m7" });
  // Leave Match resets the session; nothing to enter.
  b.update({ phase: "idle", matchId: "" });
  b.update({ phase: "over", matchId: "m7" });
  assert.deepEqual(a.entered, ["m7"]);
  assert.deepEqual(b.entered, ["m7"]);
  // A new match later enters again.
  b.update({ phase: "searching", matchId: "" });
  b.update({ phase: "found", matchId: "m8" });
  assert.deepEqual(b.entered, ["m7", "m8"]);
});

test("finished matches never auto-enter", () => {
  assert.equal(shouldAutoEnter({ phase: "over", matchId: "m1" }, ""), false);
  assert.equal(shouldAutoEnter({ phase: "found", matchId: "" }, ""), false);
});

test("app closes covering panels and Hyper Puck closes its own panels on match entry", () => {
  const app = readFileSync(new URL("../client/App.tsx", import.meta.url), "utf8");
  const start = app.indexOf("<HyperPuckQueueOverlay");
  const overlay = app.slice(start, start + 900);
  for (const setter of ['showGame(game)', "setSettingsOpen(false)", "setFeedbackOpen(false)", "setHowToOpen(false)", "setBadgesOpen(false)", "setLoginOpen(false)"]) {
    assert.ok(overlay.includes(setter), setter);
  }
  const hp = readFileSync(new URL("../client/src/hyperpuck/HyperPuck.tsx", import.meta.url), "utf8");
  const f = hp.indexOf("foundSeen.current = session.foundSeq;");
  const found = hp.slice(f, f + 400);
  for (const setter of ['setMode("online")', "setBoardOpen(false)", "setHelp(false)", "setChallengesOpen(false)"]) {
    assert.ok(found.includes(setter), setter);
  }
  const qo = readFileSync(new URL("../client/src/hyperpuck/QueueOverlay.tsx", import.meta.url), "utf8");
  assert.ok(qo.includes("subscribeOnline(check)"));
  assert.ok(qo.includes("resumeOnlineIfActive()"));
});

test("going back to the queue after an online match resets the table so the queue card shows", () => {
  for (const table of ["over", "play", "goal", "faceoff"]) {
    assert.equal(shouldResetTable("online", "idle", table), true);
    assert.equal(shouldResetTable("online", "searching", table), true);
  }
  // Live and result screens keep the table, and a vs AI game is never touched.
  for (const phase of ["found", "playing", "over"]) assert.equal(shouldResetTable("online", phase, "over"), false);
  assert.equal(shouldResetTable("ai", "idle", "play"), false);
  assert.equal(shouldResetTable("online", "idle", "ready"), false);
  const screen = readFileSync(new URL("../client/src/hyperpuck/HyperPuck.tsx", import.meta.url), "utf8");
  assert.match(screen, /shouldResetTable\(modeRef\.current, onlinePhase, gameRef\.current\.phase\)/);
});

test("only one Match Found banner: the app one away from Hyper Puck, the game one on it", () => {
  assert.equal(announceFromOverlay("m-on-table", true), false);
  assert.equal(announcedByOverlay("m-on-table"), false);
  assert.equal(announceFromOverlay("m-from-lobby", false), true);
  assert.equal(announcedByOverlay("m-from-lobby"), true);
  assert.equal(announcedByOverlay(""), false);
  const screen = readFileSync(new URL("../client/src/hyperpuck/HyperPuck.tsx", import.meta.url), "utf8");
  assert.match(screen, /if \(!announcedByOverlay\(session\.matchId\)\) flash\("MATCH FOUND!"/);
});

test("the queue pill takes its own row over a game and never covers the header or phone corners", () => {
  const app = readFileSync(new URL("../client/App.tsx", import.meta.url), "utf8");
  assert.match(app, /useQueuePillActive\(\) && availableGames\?\.\["hyper-puck"\] === "active" && screen !== "arena" && screen !== "hyperpuck" \? QUEUE_PILL_ROW : 0/);
  assert.match(app, /"--match-bars": bars\.height \+ pillRow \+ \(screen !== "arena" && resumeGames\.length \? gameResumeHeight/);
  assert.match(app, /windowWidth <= 640\s*\? \{ top: 58, left: 52, right: 52 \}/);
});
