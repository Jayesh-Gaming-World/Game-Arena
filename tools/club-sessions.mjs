// Run with an isolated, local Arena server: node tools/club-sessions.mjs http://127.0.0.1:8042
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { setTimeout as sleep } from "node:timers/promises";
import { runInNewContext } from "node:vm";

const base = process.argv[2] ?? "";
if (!/^http:\/\/(127\.0\.0\.1|\[::1\])(:\d{1,5})?\/?$/.test(base))
  throw new Error("Pass a local HTTP server on 127.0.0.1 or [::1].");
const origin = new URL(base).origin;
const ts = createRequire(new URL("../client/package.json", import.meta.url))("typescript");
function compile(file) {
  const src = readFileSync(new URL("../client/src/" + file, import.meta.url), "utf8");
  return ts.transpileModule(src, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
}

const api = {};
runInNewContext(compile("api.ts"), {
  exports: api,
  require: () => ({ Platform: { OS: "web" } }),
  fetch(url, init) {
    assert.equal(new URL(url).origin, origin);
    return fetch(url, { ...init, redirect: "error" });
  },
});

const queue = compile("club/duel.ts");
function guest() {
  // Each tab has its own module state, timers and guest identity.
  const headers = { "X-Guest-Id": randomUUID() };
  const client = {};
  let puckRoom;
  const mocks = {
    react: { useSyncExternalStore: (_, snapshot) => snapshot() },
    "../api": api,
    "../hyperpuck/onlineStore": {
      getOnlineSession: () => ({ phase: "idle" }),
      startQueue: (_, __, room) => { puckRoom = room; },
    },
  };
  runInNewContext(queue, {
    exports: client, require: name => mocks[name], AbortController, setTimeout, clearTimeout,
  });
  return {
    join(game) {
      client.join(origin, game, headers);
      return client.useQueues().find(q => q.game === game);
    },
    get puckRoom() { return puckRoom; },
    clear: client.clearQueues,
  };
}

const guests = [guest(), guest()];
async function play(game, moves = []) {
  const pair = guests.map(tab => tab.join(game));
  const [a, b] = pair;
  async function until(stage, check) {
    const deadline = Date.now() + 10000;
    while (!check()) {
      if (pair.some(q => q.error)) throw new Error(game + " queue error during " + stage);
      if (Date.now() > deadline) throw new Error(game + " timed out during " + stage);
      await sleep(20);
    }
  }

  await until("invitation", () => pair.every(q => q.phase === "ready"));
  a.accept();
  await until("first acceptance", () => a.phase === "accepted");
  b.accept();
  if (game === "hyper_puck") {
    await until("handoff", () => guests.every(tab => tab.puckRoom));
    assert.equal(guests[0].puckRoom, guests[1].puckRoom);
    await playPuck(guests[0].puckRoom);
    return;
  }
  await until("room", () => pair.every(q => q.online && q.waitingForLoad));
  assert.ok(a.online.room && a.online.room === b.online.room);
  assert.deepEqual(pair.map(q => q.online.seat), [0, 1]);
  a.online.ready();
  // Once per run, hold the second load beyond the entire normal countdown.
  await sleep(game === "basketball" ? 3200 : 300);
  assert.ok(pair.every(q => q.waitingForLoad && !q.online.live));
  const ready = Date.now();
  b.online.ready();
  await until("shared countdown", () => pair.every(q => !q.waitingForLoad && q.seconds > 0 && q.phase === "countdown"));
  await until("first start", () => pair.some(q => q.online.live));
  const start = Date.now();
  assert.ok(start - ready >= 2950);
  await until("both live", () => pair.every(q => q.online.live && q.phase === "live"));
  assert.ok(Date.now() - start < 1000, game + " clients started too far apart");

  for (const [index, [seat, data]] of moves.entries()) {
    pair[seat].online.play(data);
    await until("shared play", () => pair.every(q => q.online.events.length === index + 1));
    const peer = pair[1 - seat].online.events[index];
    assert.equal(peer.seat, seat);
    assert.deepEqual(peer.data, game === "penalty" && index === 0 ? [] : data);
  }
  assert.deepEqual([...a.online.events], [...b.online.events]);
  a.online.progress(1, false);
  b.online.progress(2, false);
  await until("rival scores", () => a.rival === 2 && b.rival === 1);
  if (moves.length) {
    a.cancel();
    await until("forfeit", () => b.phase === "end" && b.gone && !b.online.live);
  } else {
    a.online.progress(3, true);
    await until("first finish", () => b.rivalFinished && b.rival === 3);
    b.online.progress(4, true);
    await until("results", () => pair.every(q => q.phase === "end" && !q.online.live));
    assert.equal(a.rival, 4);
    assert.equal(b.rival, 3);
  }
  console.log(game + " passed");
}

// Follow the mutually accepted room into the original live engine. Check
// both views after moving both mallets, independently of the WebGL renderer.
async function playPuck(room) {
  const post = (path, data) => api.apiRequest(origin, "/api/hyper-puck/" + path, {
    method: "POST",
    headers: {"Content-Type":"application/json"},
    body: JSON.stringify(data),
  });
  const players = [];
  for (const name of ["Blue", "Red"]) {
    const player_id = "arena-" + room + "_" + randomUUID();
    const {token} = await post("queue", {player_id, name});
    players.push({player_id, token});
  }
  const [a,b] = await Promise.all(players.map(p => post("queue/status", p)));
  assert.ok(a.match_id && a.match_id === b.match_id);
  assert.deepEqual([a.seat,b.seat], [1,2]);
  const match = (path, body) => post("match/" + a.match_id + "/" + path, body);
  try {
    const deadline = Date.now() + 10000;
    while (true) {
      const views = await Promise.all(players.map(p => match("state",p)));
      if (views.every(v => v.phase === "play")) break;
      assert.ok(Date.now() < deadline, "Hyper Puck countdown stalled");
      await sleep(150);
    }
    await Promise.all(players.map((p,i) =>
      match("input", {...p, target:{x:i ? 1 : -1, z:i ? -2 : 2}})));
    await sleep(550);
    for (const player of players) {
      const {mallets} = await match("state", player);
      assert.ok(Math.abs(mallets[0].x + 1) < .05 && Math.abs(mallets[1].x - 1) < .05);
    }
    console.log("hyper_puck passed");
  } finally {
    await match("leave", players[0]);
  }
}

for (const [game, moves] of Object.entries({
  hyper_puck: [],
  basketball: [],
  bullseye: [[0, [160, 200]], [1, [180, 215]]],
  strike_zone: [[0, [0, 1, 0, 30, 10]], [1, [0, 1, 0, 30, 8]]],
  penalty: [[1, [5]], [0, [1000, 900, 780, 0]]],
  cricket: [[1, [1, -1, 425]], [0, [2, 700, 4000]]],
  galaxy_blitz: [],
  turbo_rush: [],
})) {
  try {
    await play(game, moves);
  } finally {
    for (const tab of guests) tab.clear();
  }
}
