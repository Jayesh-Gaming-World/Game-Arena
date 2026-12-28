import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { LOBBY_MATRIX, browserCommands } from "./ci-browser-suites.mjs";
import {
  GOAL_HALF, LENGTH, LEVELS, MALLET_R, MAX_PUCK_SPEED, PUCK_R, WIDTH, WIN_GOALS,
  clampMallet, collideMallet, collideWalls, newGame, newInput, predictV, saveGoal, start, step, victoryBonus,
} from "../client/src/hyperpuck2/engine.ts";
import { fitView, toRink, toScreen } from "../client/src/hyperpuck2/render.ts";
import { sideRail } from "../client/src/hyperpuck2/sideRail.ts";
import { gameCatalog, unreleasedSlugs } from "./game-catalog-fixture.mjs";
import { readLobbyCatalog } from "./lobby-catalog.mjs";

const read = path => readFileSync(new URL("../" + path, import.meta.url), "utf8");
const seeded = (seed = 1) => () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const body = (u, v, vu = 0, vv = 0) => ({ u, v, vu, vv });

function playing(difficulty = "casual") {
  const game = newGame(difficulty);
  start(game, difficulty);
  game.phase = "play";
  game.timer = 0;
  return game;
}

function inside(game) {
  const { puck } = game;
  assert.ok(Number.isFinite(puck.u + puck.v + puck.vu + puck.vv), "puck stays finite");
  assert.ok(puck.v >= PUCK_R - 0.01 && puck.v <= WIDTH - PUCK_R + 0.01, "puck inside the side rails: " + puck.v);
  const mouth = Math.abs(puck.v - WIDTH / 2) < GOAL_HALF;
  if (!mouth) assert.ok(puck.u >= PUCK_R - 0.01 && puck.u <= LENGTH - PUCK_R + 0.01, "puck inside the end rails: " + puck.u);
}

test("casual is the default and Play drops the puck in your half", () => {
  assert.equal(newGame().difficulty, "casual");
  const game = newGame();
  start(game);
  assert.equal(game.phase, "drop");
  assert.ok(game.puck.u < LENGTH / 2);
});

test("mallets are clamped to their own half and the rails", () => {
  assert.deepEqual(clampMallet("player", -500, -500), { u: MALLET_R, v: MALLET_R });
  assert.ok(clampMallet("player", 5000, 300).u < LENGTH / 2);
  assert.ok(clampMallet("ai", -5000, 300).u > LENGTH / 2);
  assert.equal(clampMallet("ai", 5000, 5000).v, WIDTH - MALLET_R);
});

test("rails bounce the puck and the goal mouth lets it through", () => {
  const side = body(300, 2, 0, -500);
  assert.ok(collideWalls(side) > 0);
  assert.equal(side.v, PUCK_R);
  assert.ok(side.vv > 0);
  const end = body(2, 80, -500, 0);
  collideWalls(end);
  assert.ok(end.u === PUCK_R && end.vu > 0);
  const shot = body(2, WIDTH / 2, -500, 0);
  collideWalls(shot);
  assert.equal(shot.u, 2);
});

test("a moving mallet passes its speed to the puck, capped", () => {
  const puck = body(300, 300);
  assert.ok(collideMallet(puck, body(240, 300, 900, 0)) > 0);
  assert.ok(puck.vu > 900);
  const rocket = body(300, 300);
  collideMallet(rocket, body(240, 300, 9000, 0));
  assert.ok(Math.hypot(rocket.vu, rocket.vv) <= MAX_PUCK_SPEED + 0.01);
});

test("a puck pinned to a rail pushes the mallet back instead of passing through", () => {
  const puck = body(300, PUCK_R);
  const mallet = body(300, PUCK_R + 20, 0, -2000);
  collideMallet(puck, mallet);
  assert.ok(puck.v >= PUCK_R);
  assert.ok(Math.hypot(puck.u - mallet.u, puck.v - mallet.v) >= PUCK_R + MALLET_R - 0.01);
});

test("a full-speed swipe never tunnels, even on a slow frame", () => {
  for (const dt of [1 / 120, 1 / 60, 1 / 20]) {
    const game = playing();
    Object.assign(game.player, body(80, 300));
    Object.assign(game.puck, body(230, 300));
    step(game, { ...newInput(), target: { u: 480, v: 300 } }, dt, seeded());
    assert.ok(game.puck.u > game.player.u, "puck stays ahead of the mallet at dt " + dt);
    inside(game);
  }
});

test("random frantic play keeps the puck on the table and matches finish", () => {
  for (const difficulty of Object.keys(LEVELS)) {
    const random = seeded(9);
    const game = playing(difficulty);
    const input = newInput();
    for (let i = 0; i < 60 * 240 && game.phase !== "over"; i += 1) {
      if (i % 12 === 0) input.target = random() < 0.5 ? { u: game.puck.u + 40, v: game.puck.v } : { u: random() * 500, v: random() * 600 };
      step(game, input, 1 / 60, random);
      if (game.phase === "play") inside(game);
    }
    assert.equal(game.phase, "over", difficulty);
    assert.equal(Math.max(game.goals, game.aiGoals), WIN_GOALS);
  }
});

test("goals score by difficulty, the conceding side restarts and first to 7 wins", () => {
  const game = playing("pro");
  Object.assign(game.puck, body(LENGTH - 5, 300, 900, 0));
  game.ai.v = MALLET_R;
  game.brain.v = MALLET_R;
  game.brain.wait = 1;
  const events = step(game, newInput(), 0.05, seeded());
  assert.equal(events.find(e => e.type === "goal").by, "player");
  assert.equal(game.score, 150);
  assert.equal(game.serve, "ai");
  for (let i = 0; i < 120; i += 1) step(game, newInput(), 1 / 60, seeded());
  assert.ok(game.puck.u > LENGTH / 2);

  game.goals = WIN_GOALS - 1;
  game.phase = "play";
  Object.assign(game.puck, body(LENGTH - 5, 300, 900, 0));
  Object.assign(game.ai, body(LENGTH - 200, MALLET_R));
  game.brain.v = MALLET_R;
  game.brain.u = LENGTH - 200;
  game.brain.wait = 1;
  const over = step(game, newInput(), 0.05, seeded()).find(e => e.type === "over");
  assert.ok(over.won);
  assert.equal(over.bonus, victoryBonus(WIN_GOALS, "pro"));
});

test("the best possible score fits the server limit", () => {
  const top = WIN_GOALS * 100 * LEVELS.master.multiplier + victoryBonus(WIN_GOALS, "master");
  assert.ok(top <= 2700, String(top));
  assert.match(read("backend/app/schemas.py"), /"hyper_puck_v2": 2700/);
});

test("the CPU attacks a loose puck and guards its goal from a shot", () => {
  const attack = playing("pro");
  Object.assign(attack.puck, body(700, 200));
  for (let i = 0; i < 90; i += 1) step(attack, newInput(), 1 / 60, seeded());
  assert.ok(attack.puck.vu < 0 || attack.puck.u < 700, "the CPU sends it back");

  const guard = playing("master");
  Object.assign(guard.puck, body(300, 420, 900, 0));
  for (let i = 0; i < 20; i += 1) step(guard, newInput(), 1 / 60, seeded());
  assert.ok(Math.abs(guard.ai.v - predictV(guard.puck, guard.ai.u)) < 90);
});

test("a puck resting in a corner drifts back into play", () => {
  const game = playing();
  Object.assign(game.puck, body(PUCK_R, PUCK_R));
  Object.assign(game.player, body(300, 300));
  for (let i = 0; i < 90; i += 1) step(game, newInput(), 1 / 60, seeded());
  assert.ok(game.puck.u > PUCK_R + 20 && game.puck.v > PUCK_R + 20);
});

test("keyboard steering moves the mallet and Goal Save wipes one CPU goal", () => {
  const game = playing();
  const before = game.player.v;
  step(game, { ...newInput(), dv: 1 }, 0.1, seeded());
  assert.ok(game.player.v > before + 50);
  assert.equal(saveGoal(game), false);
  game.aiGoals = 2;
  assert.ok(saveGoal(game));
  assert.equal(game.aiGoals, 1);
});

test("the table is always vertical and pointer mapping round-trips", () => {
  // Desktop, phone, small phone and landscape boxes all get an upright table.
  for (const [w, h] of [[1200, 560], [700, 640], [374, 620], [300, 340], [560, 270], [620, 300]]) {
    const view = fitView(w, h, true);
    assert.equal(view.vertical, true);
    assert.ok(view.height > view.width, "vertical table is taller than wide");
    assert.ok(view.width <= w && view.height <= h);
    const at = toScreen(view, 200, 150);
    const back = toRink(view, at.x, at.y);
    assert.ok(Math.abs(back.u - 200) < 0.01 && Math.abs(back.v - 150) < 0.01);
    const mine = toScreen(view, 0, WIDTH / 2);
    const theirs = toScreen(view, LENGTH, WIDTH / 2);
    assert.ok(mine.y > theirs.y, "your goal is at the bottom");
  }
  const source = read("client/src/hyperpuck2/HyperPuckV2.web.tsx");
  assert.match(source, /const vertical = true;/);
  assert.doesNotMatch(source, /innerWidth < window\.innerHeight/);
});

test("the side HUD column stays on screen on narrow wide windows and clear of the cards", () => {
  // [window width, window height, table width] as laid out in the browser.
  const cases = [
    [667, 375, 193], [740, 360, 183], [800, 360, 183], [820, 800, 397], [568, 320, 158],
    [600, 320, 158], [640, 360, 183], [700, 680, 294], [844, 390, 202], [932, 430, 227],
    [1024, 768, 403], [1280, 800, 423],
  ];
  for (const [w, h, table] of cases) {
    const rail = sideRail(w, h, table);
    assert.ok(rail.beside, w + "x" + h + " uses the side column");
    const center = w / 2;
    const left = center - (rail.sideGap - rail.railShift) - rail.railWidth;
    const right = left + rail.railWidth;
    const cardHalf = Math.min(340, w - 20) / 2;
    const label = w + "x" + h + " " + JSON.stringify(rail);
    assert.ok(left >= 8 - 0.01, "column left edge on screen " + label + " left " + left);
    assert.ok(right <= center - cardHalf + rail.railShift - 12, "column clears the cards " + label);
    assert.ok(right <= center - table / 2 + rail.railShift - 8, "column clears the table " + label);
    assert.ok(center + cardHalf + rail.railShift <= w - 8 + 0.01, "card stays on screen " + label);
    assert.ok(center + table / 2 + rail.railShift <= w - 8 + 0.01, "table stays on screen " + label);
    assert.ok(rail.railWidth >= 150, "column stays readable " + label);
  }
  // Wide windows that already fit keep the column and the centered table exactly where they were.
  for (const [w, h, table] of [[844, 390, 202], [1280, 800, 423], [1024, 768, 403]]) {
    assert.equal(sideRail(w, h, table).railShift, 0, w + "x" + h + " unchanged");
  }
  assert.equal(sideRail(667, 375, 193).railWidth, 196);
  assert.equal(sideRail(820, 800, 397).railWidth, 228);
  const source = read("client/src/hyperpuck2/HyperPuckV2.web.tsx");
  assert.match(source, /sideRail\(window_\.width, window_\.height, size\.width \|\| 0\)/);
  assert.match(source, /marginRight: sideGap - railShift, width: railWidth/);
});

test("V2 ships archived, registered beside V1, and needs no 3D code", async () => {
  assert.match(read("backend/app/game_control.py"), /ARCHIVED_AT_LAUNCH = \("hyper_puck_v2", \*STORY_GAME_SLUGS\)/);
  const app = read("client/App.tsx");
  assert.match(app, /import \{ ARENA_CARDS, .* from "\.\/src\/gameCatalog"/);
  const catalogSource = read("client/src/gameCatalog.ts");
  assert.ok(catalogSource.includes('slug: "hyper-puck", tag') && catalogSource.includes('slug: "hyper-puck-v2", tag'));
  assert.match(read("client/src/gameScreens.web.tsx"), /hyperpuck2\/HyperPuckV2/);
  for (const file of ["engine.ts", "render.ts", "sound.ts", "api.ts", "HyperPuckV2.web.tsx"]) {
    assert.doesNotMatch(read("client/src/hyperpuck2/" + file), /from "(three|@react-three)/, file);
  }
  const catalog = gameCatalog();
  assert.deepEqual(catalog.games.filter(g => g.status === "archived").map(g => g.slug).sort(),
    ["echoes-archive", "ember-circuit", "hyper-puck-v2", "skybound-courier", "sunken-signal"]);
  const stock = await readLobbyCatalog(Response.json(catalog));
  assert.ok(stock.activeSlugs.includes("hyper-puck") && !stock.activeSlugs.includes("hyper-puck-v2"));
  const swapped = await readLobbyCatalog(Response.json(gameCatalog({ "hyper-puck": "archived", "hyper-puck-v2": "active" })));
  assert.ok(swapped.activeSlugs.includes("hyper-puck-v2") && !swapped.activeSlugs.includes("hyper-puck"));
  // Releases from before V2 list twelve games and must still pass the startup check.
  const older = { games: catalog.games.filter(g => !unreleasedSlugs.includes(g.slug)) };
  assert.equal((await readLobbyCatalog(Response.json(older))).activeSlugs.length, 12);
});

test("CI runs the Hyper Puck V2 browser check (#212)", () => {
  const workflow = read(".github/workflows/lobby-smoke.yml");
  // Feedback #282: the workflow declares one static job per LOBBY_MATRIX check.
  // LOBBY_MATRIX is imported at the top of this file.
  const entry = LOBBY_MATRIX.find(entry => entry.check === "Hyper Puck V2 UI");
  assert.equal(entry.suite, "Hyper Puck V2 UI");
  assert.equal(entry.minutes, 15);
  assert.deepEqual(browserCommands(entry.check), [["tools/hyper-puck-v2.browser.mjs"]]);
  assert.ok(workflow.includes('\n  lobby-hyper-puck-v2-ui:\n    name: "Hyper Puck V2 UI"\n'));
  assert.match(workflow, /lobby-hyper-puck-v2-ui:[\s\S]*?timeout-minutes: 15\n/);
  assert.match(read(".github/actions/lobby-browser-shard/action.yml"), /NODE_PATH=\S+ node tools\/ci-browser-suites\.mjs --check "\$BROWSER_CHECK"/);
});
