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
  // A suspended entry remains durable, permanent refusal is removed, and
  // later independent reports reach the server. Retryable failures stop in order.
  const queueStore = memory();
  const seen = [];
  const messages = [];
  const apiError = (status, detail = "") => Object.assign(new Error(detail), {name:"ApiError", status, detail});
  const progress = (id, game = "galaxy") => ({...item, game, data:{...item.data,event_id:id}});
  const seed = challengeQueue(queueStore, "arena", "owner", async () => {throw Error("offline")}, noop);
  const rows = [progress("suspended","turbo"), progress("invalid"), progress("healthy"),
    progress("retry"), progress("later")];
  for(const row of rows) await seed.enqueue(row);
  seed.stop();
  const pending = () => queueStore.getAllKeys().then(keys=>keys.map(k=>k.split(":").at(-1)));
  for (const error of [apiError(401), apiError(408), apiError(429), apiError(503), apiError(409,"The active wallet has changed."), Error("offline")]) {
    const replay = challengeQueue(queueStore,"arena","owner",async event=>{
      const id=event.data.event_id;
      seen.push(id);
      if(id==="suspended") throw apiError(423);
      if(id==="invalid") throw apiError(422);
      if(id==="retry") throw error;
    }, notice=>messages.push(notice));
    await replay.flush();
    replay.stop();
    assert.deepEqual(await pending(), ["suspended","retry","later"]);
    assert.match(messages.at(-1), /retrying/);
    assert.match(messages.at(-1), /waiting for game availability/);
  }
  assert.equal(seen.filter(x=>x==="healthy").length,1);
  assert.equal(seen.filter(x=>x==="invalid").length,1);
  assert.equal(seen.includes("later"),false);
  assert.match(messages[0], /rejected/);
  // When service returns, the original IDs drain in order; leave suspension
  // pending even after all other work completes and show an accurate notice.
  const replay = challengeQueue(queueStore,"arena","owner",async event=>{
    seen.push(event.data.event_id);
    if(event.data.event_id==="suspended") throw apiError(423);
  }, notice=>messages.push(notice));
  await replay.flush();
  assert.deepEqual(await pending(),["suspended"]);
  assert.deepEqual(seen.slice(-3),["suspended","retry","later"]);
  assert.match(messages.at(-1), /waiting for game availability/);
  assert.doesNotMatch(messages.at(-1),/retrying/);
  replay.stop();
  // Suspension survives reload and can succeed when the game returns.
  await challengeQueue(queueStore,"arena","owner",async event=>seen.push(event.data.event_id),noop).flush();
  assert.deepEqual(await pending(),[]);
  assert.equal(seen.at(-1),"suspended");
  // A suspended report that has crossed the daily reset is never replayed.
  const expiry = challengeQueue(queueStore,"arena","owner",async()=>{throw apiError(423)},noop);
  await expiry.enqueue(progress("expired-suspension","turbo"));
  expiry.stop();
  const [suspendedKey]=await queueStore.getAllKeys();
  const expiredData=JSON.parse(await queueStore.getItem(suspendedKey));
  await queueStore.setItem(suspendedKey,JSON.stringify({...expiredData,created:0}));
  await challengeQueue(queueStore,"arena","owner",assert.fail,notice=>messages.push(notice)).flush();
  assert.deepEqual(await pending(),[]);
  assert.match(messages.at(-1), /expired/);
});

// Feedback #267: unsent Fast Hoops shots belong to the player who made them.
const shot = (id, made = true) => ({ game: "shot", data: { event_id: id, made, session_finished: false } });

test("unsent Fast Hoops shots wait for their own player and never block another", async () => {
  const storage = memory();
  const sent = [];
  const queue = (owner, refuse) => challengeQueue(storage, "", owner, async event => {
    sent.push([owner, event.data.event_id]);
    if (refuse?.(event)) throw Object.assign(new Error("refused"), { name: "ApiError", status: refuse(event) });
  }, noop);
  const playerA = queue("account-a", () => 503);
  await playerA.enqueue(shot("shot-a-1"));
  await playerA.enqueue(shot("shot-a-2"));
  playerA.stop();
  sent.length = 0;
  for (const other of ["account-b", "guest:visitor"]) {
    await queue(other).enqueue(shot("own-" + other.slice(0, 5)));
  }
  assert.deepEqual(sent, [["account-b", "own-accou"], ["guest:visitor", "own-guest"]]);
  sent.length = 0;
  // Player A returns on the same day. A refused shot is dropped and the next one still arrives.
  await queue("account-a", event => event.data.event_id === "shot-a-1" ? 422 : 0).flush();
  assert.deepEqual(sent, [["account-a", "shot-a-1"], ["account-a", "shot-a-2"]]);
  assert.deepEqual(await storage.getAllKeys(), []);
});

test("restored shots are sent in the order they were taken", async () => {
  const storage = memory();
  const prefix = "arena-progress:" + JSON.stringify(["", "player"]) + ":";
  const now = Date.now();
  for (const [id, age] of [["third-shot", 0], ["first-shot", 2], ["second-shot", 1]]) {
    await storage.setItem(prefix + id, JSON.stringify({ ...shot(id), created: now - age }));
  }
  const sent = [];
  await challengeQueue(storage, "", "player", async event => { sent.push(event.data.event_id); }, noop).flush();
  assert.deepEqual(sent, ["first-shot", "second-shot", "third-shot"]);
});

test("the old shared shot list keeps guest shots for that guest and credits nobody with account shots", async () => {
  const oldKey = "mini-basketball-pending-shots";
  const id = (name, when = Date.now()) => when.toString(36) + "-" + name;
  const row = (event_id, token, guestId) => ({ event_id, made: true, session_finished: false, token, guestId });
  const mine = id("mine"), other = id("other");
  const rows = [row(id("account"), "cookie", "me"), row(mine, "", "me"), row(other, "", "other"),
    row(id("yesterday", Date.now() - 86400000 * 2), "", "me"), row(id("nobody"), "", ""), null, { event_id: 7, guestId: "me" }];
  const storage = memory();
  await storage.setItem(oldKey, JSON.stringify(rows));
  const sent = [];
  const replay = owner => challengeQueue(storage, "", owner, async event => { sent.push([owner, event.data]); }, noop).flush();
  await replay("account-b");
  assert.deepEqual(sent, []);
  assert.equal(await storage.getItem(oldKey), null);
  await replay("guest:me");
  await replay("guest:other");
  assert.deepEqual(sent, [
    ["guest:me", { event_id: mine, made: true, session_finished: false }],
    ["guest:other", { event_id: other, made: true, session_finished: false }],
  ]);
  assert.deepEqual(await storage.getAllKeys(), []);
  // An unreadable list must not stay behind or stop new progress.
  await storage.setItem(oldKey, "{broken");
  await replay("guest:me");
  assert.deepEqual(await storage.getAllKeys(), []);
  // If storage refuses the move, the old list stays for the next visit.
  await storage.setItem(oldKey, JSON.stringify([row(mine, "", "me")]));
  const full = { ...storage, setItem: async () => { throw Error("full"); } };
  await challengeQueue(full, "", "guest:me", assert.fail, noop).flush();
  assert.notEqual(await storage.getItem(oldKey), null);
});

test("Fast Hoops records shots only through the owner-scoped queue", () => {
  const source = path => readFileSync(new URL("../" + path, import.meta.url), "utf8");
  const app = source("client/App.tsx");
  assert.match(app, /reportQueuedProgress\(\{ game: "shot"/);
  for (const file of ["client/App.tsx", "client/src/storage.ts", "client/src/wallet.ts"]) {
    assert.doesNotMatch(source(file), /PendingShots|recordShot|wallet\/shot/, file);
  }
});
