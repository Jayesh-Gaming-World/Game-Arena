import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { challengeQueue } from "../client/src/challengeQueue.ts";

function memory() {
  const rows = new Map();
  return {
    getAllKeys: async () => Array.from(rows.keys()),
    getItem: async key => rows.get(key) ?? null,
    setItem: async (key, value) => { rows.set(key, value); },
    removeItem: async key => { rows.delete(key); },
  };
}
const item = { game: "galaxy", data: { event_id: "event-123", kills: 1, bosses: 0, game_finished: false, game_score: 25 } };
const noop = () => {};
const sideReports = [
  { game: "penalty", data: { event_id: "penalty-123", kicks: 1, goals: 1, crowns: 0, game_score: 100, game_finished: false } },
  { game: "cricket", data: { event_id: "cricket-123", runs: 10, sixes: 1, fours: 1, wickets: 2, won: true, tied: false, overs: 2, batted_first: true, score: 22 } },
  { game: "hyper_puck", data: { event_id: "hyper-puck-123", goals: 1, bank_shots: 1, power_smashes: 0, game_score: 100 } },
];

test("a lost acknowledgement survives reload and replays the same ID only to its owner and API", async () => {
  const storage = memory();
  const notices = [];
  const attempts = [];
  const first = challengeQueue(storage, "", "account", async event => {
    attempts.push(event.data.event_id);
    throw Error("ack missing");
  }, message => notices.push(message));
  await first.enqueue(item);
  assert.match(notices[0], /pending/);
  first.stop();
  const replay = (base, owner) => challengeQueue(storage, base, owner, async event => {
    attempts.push(event.data.event_id);
  }, noop).flush();
  await replay("", "guest:abc");
  await replay("another-api", "account");
  assert.equal(attempts.length, 1);
  await replay("", "account");
  await replay("", "account");
  assert.deepEqual(attempts, ["event-123", "event-123"]);
  assert.deepEqual(await storage.getAllKeys(), []);
  for (const report of sideReports) {
    const sideStorage = memory();
    const sent = [];
    // Persist before a response arrives, then recreate the queue on reload.
    const offline = challengeQueue(sideStorage, "arena", "guest:original", async event => {
      sent.push({ game: event.game, data: event.data });
      throw Error("ack missing");
    }, message => assert.match(message, /pending/));
    await offline.enqueue(report);
    offline.stop();
    const replay = (base, scope) => challengeQueue(sideStorage, base, scope, async event => {
      sent.push({game: event.game, data: event.data});
    }, noop).flush();
    await replay("arena", "guest:other");
    await replay("other-api", "guest:original");
    assert.deepEqual(sent, [report]);
    await replay("arena", "guest:original");
    await replay("arena", "guest:original");
    assert.deepEqual(sent, [report, report]);
    assert.deepEqual(await sideStorage.getAllKeys(), []);
  }
  const source = path => readFileSync(new URL("../" + path, import.meta.url), "utf8");
  const app = source("client/App.tsx");
  assert.match(source("client/src/gameFeatures/challengeProgressSession.ts"), /expected_scope: owner/);
  for (const [game, file, directReport] of [
    ["penalty", "penalty/PenaltyKings.tsx", "recordPenaltyKick"],
    ["cricket", "cricket/CricketSmash.tsx", "recordCricketProgress"],
    ["hyper_puck", "hyperpuck/HyperPuck.tsx", "recordProgress"],
  ]) {
    const screen = source("client/src/" + file);
    assert.ok(screen.includes("reportProgress("), game);
    assert.ok(!screen.includes(directReport + "("), game + " bypasses durable queue");
    assert.ok(app.includes('progressWallet={queuedSideWallet("' + game + '")}'), game);
  }
});

test("a second event queued in flight drains once even with simultaneous retries", async () => {
  const sent = [];
  const { resolve, promise } = Promise.withResolvers();
  const started = Promise.withResolvers();
  const queue = challengeQueue(memory(), "", "player", async event => {
    sent.push(event.data.event_id);
    started.resolve();
    await promise;
  }, noop);
  const first = queue.enqueue(item);
  await started.promise;
  await queue.enqueue({ ...item, data: { ...item.data, event_id: "event-456" } });
  await queue.flush();
  resolve();
  await first;
  assert.deepEqual(sent, ["event-123", "event-456"]);
});

test("a previous day's event cannot count toward today's challenges", async () => {
  const storage = memory();
  const notices = [];
  await challengeQueue(storage, "", "user", async () => { throw Error("offline"); }, noop).enqueue(item);
  const [key] = await storage.getAllKeys();
  await storage.setItem(key, JSON.stringify({ ...item, created: 0 }));
  await challengeQueue(storage, "", "user", assert.fail, msg => notices.push(msg)).flush();
  assert.match(notices[0], /expired/);
  assert.deepEqual(await storage.getAllKeys(), []);
  for (const report of sideReports) {
    const sideStorage = memory();
    await challengeQueue(sideStorage, "", "user", async () => { throw Error("offline"); }, noop).enqueue(report);
    const [sideKey] = await sideStorage.getAllKeys();
    await sideStorage.setItem(sideKey, JSON.stringify({ ...report, created: 0 }));
    await challengeQueue(sideStorage, "", "user", assert.fail, msg => assert.match(msg, /expired/)).flush();
    assert.deepEqual(await sideStorage.getAllKeys(), []);
  }
});


// Feedback #175: each Club result is durable and replays only for its original wallet.
for (const club of ["pool_masters", "spin_clash", "arrow_legends", "mini_golf_paradise"]) {
  test(club + " reward survives reload without changing wallet or event ID", async () => {
    const storage = memory();
    const owner = "guest:club-player";
    const report = { game: "club/" + club, data: { event_id: "club-" + club.replaceAll("_", "-"), score: 30 } };
    const attempts = [];
    const first = challengeQueue(storage, "arena", owner, async event => {
      attempts.push({ game: event.game, data: event.data });
      throw Error("wallet temporarily unavailable");
    }, noop);
    await first.enqueue(report);
    first.stop();
    const replay = (base, scope) => challengeQueue(storage, base, scope, async event => {
      attempts.push({ game: event.game, data: event.data });
    }, noop).flush();
    await replay("arena", "guest:another-player");
    await replay("other-api", owner);
    assert.deepEqual(attempts, [report]);
    await replay("arena", owner);
    await replay("arena", owner);
    assert.deepEqual(attempts, [report, report]);
    assert.deepEqual(await storage.getAllKeys(), []);
  });
}

test("restored Club progress rejects unknown routes and prior-day events", async () => {
  const storage = memory();
  const prefix = "arena-progress:" + JSON.stringify(["arena", "guest:club-player"]) + ":";
  await storage.setItem(prefix + "unknown-event", JSON.stringify({
    game: "club/not_a_game", data: { event_id: "unknown-event", score: 30 }, created: Date.now(),
  }));
  await storage.setItem(prefix + "expired-event", JSON.stringify({
    game: "club/mini_golf_paradise", data: { event_id: "expired-event", score: 30 }, created: 0,
  }));
  const notices = [];
  await challengeQueue(storage, "arena", "guest:club-player", assert.fail, message => notices.push(message)).flush();
  assert.match(notices[0], /expired/);
  assert.equal(await storage.getItem(prefix + "expired-event"), null);
});
