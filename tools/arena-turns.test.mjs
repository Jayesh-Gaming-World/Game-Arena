import * as turboTracks from "../client/src/turboTracks.ts";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import { runInNewContext } from "node:vm";
import * as turbo from "../client/src/turbo.ts";
import * as galaxy from "../client/src/galaxy.ts";
import * as hardcore from "../client/src/hardcore.ts";
import * as bowling from "../client/src/bowling/game.ts";
import * as stageActions from "../client/src/bowling/stageActions.ts";

const ts = createRequire(new URL("../client/package.json", import.meta.url))("typescript");
const noop = () => {};
const jsx = (type, props) => ({ type, props });

function compile(file) {
  return ts.transpileModule(readFileSync(new URL("../client/src/" + file, import.meta.url), "utf8"), {
    fileName: file, compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
}
const arena = {};
runInNewContext(compile("club/arenaDuel.ts"), { exports: arena, require: () => ({}) });

// Run each seat's actual handlers and effects. The 3D renderer is replaced by explicit animation ticks.
function player(game, seat, events=[]) {
  const outputText = compile(game === "StrikeZone" ? "bowling/StrikeZone.tsx" : game+".tsx");
  const sent = [], scores = [], slots = [], darts = [];
  let index, effects, frame, mode, ready = 0, now = 0, impacts = 0;
  const duel = seat === null ? null : { seat, room: "test", live: false, events, ready: () => ready++,
    play: data => sent.push({ seat, data: [...data] }), progress: (...s) => scores.push(s) };
  const starter = { id: "coaster", name: "Coaster", cost: 0, multiplier: 1, paint: null, swatch: "#d8231c" };
  const garage = { useGarage: () => ({ car: starter, busy: null, load() {} }) };
  const boosts = { useBoosts: () => ({ used: {}, pending: null, message: "", balance: null, newRun() {}, buy() {} }), BoostWalletContext: { Provider: "boost-wallet" } };
  const modules = {
    "./garage/useGarage": garage, "./boosts/useBoosts": boosts, "../boosts/useBoosts": boosts, "./src/boosts/useBoosts": boosts,
    react: {
      useState: init => {
        const i = index++;
        if (!(i in slots)) slots[i] = typeof init === "function" ? init() : init;
        return [slots[i], v => { slots[i] = typeof v === "function" ? v(slots[i]) : v; }];
      },
      useRef: current => slots[index++] ??= { current },
      useEffect: (fn, deps) => {
        const prior = slots[index];
        slots[index++] = deps;
        if (!prior || !deps || deps.some((v,i) => v !== prior[i])) effects.push(fn);
      },
      useLayoutEffect: (fn, deps) => {
        const prior = slots[index];
        slots[index++] = deps;
        if (!prior || !deps || deps.some((v,i) => v !== prior[i])) effects.push(fn);
      },
    },
    "react/jsx-runtime": { jsx, jsxs: jsx },
    "react-native": { Platform: { OS: "ios" }, StyleSheet: { create: x => x }, useWindowDimensions: () => ({width:390,height:844}) },
    "./turboTracks": turboTracks,
    "./turbo": turbo, "./galaxy": galaxy, "./hardcore": hardcore,
    "./TurboStage": { TurboStage: "stage" }, "./GalaxyStage": { GalaxyStage: "stage" },
    "./turboSound": { createTurboSounds: () => ({ unlock: noop }) },
    "./club/arenaDuel": { useDuel: () => duel, roomRandom: arena.roomRandom }, "../club/arenaDuel": { useDuel: () => duel },
    "./useSpacebarStartReplay": { useSpacebarStartReplay: noop }, "../useSpacebarStartReplay": { useSpacebarStartReplay: noop },
    "./bullseyeSound": { playDartThrow: noop, preloadDartThrow: noop },
    "./BullseyeWorld": { BULL_THROW_MS: 8000 },
    "./bullseyeHitSound": { DART_LAND_S: .72, unlockDartHitSound: noop, playDartHit: () => impacts++, dartSticksInBoard: () => true },
    "./gameSessionContext": { useGameSession: value => { mode = value; }, useGameSessionVisible: () => true },
    "../gameSessionContext": { useGameSession: value => { mode = value; } },
    "./StageNote": { StageNote: "note" },
    "./stageActions": stageActions,
    "./game": bowling, "./camera": { angles: [] }, "./Lane": { Lane: "lane" },
    "./sound": { effects: () => ({ roll:noop, pause:noop }) }, "../graphicsQuality": { useCanvasQuality: noop },
    "@react-native-async-storage/async-storage": { __esModule:true, default: { getItem: async () => null } },
  };
  const exports = {};
  runInNewContext(outputText, { exports, require: id => modules[id] ?? {}, setTimeout: noop, setInterval: noop, performance: {now: () => now}, requestAnimationFrame: f => {frame=f;} });
  function render(blocked=false) {
    index=0;
    effects=[];
    const tree = exports[game]({ blocked, onProgress: assert.fail, onDart: duel ? assert.fail : (...dart) => darts.push(dart), onRoll: assert.fail, onGameOver: assert.fail });
    effects.forEach(f => f());
    if (game === "Bullseye") {
      const stage = tree.props.children[0].props;
      return {
        start: tree.props.children.find(node => node?.props.nativeID === "bullseye-start")?.props.onPress,
        fire: () => { stage.onAim(seat ? 0 : 300,seat ? 0 : 280); stage.onThrow(); },
        flight: stage.flight,
        elapsed: stage.flightTime,
        tick: ms => { now += ms; frame(now); },
        finish: () => { now += 10000; frame(now); },
        mode, impacts,
      };
    }
    const nodes=[];
    function visit(node) {
      if(Array.isArray(node)) return node.forEach(visit);
      if(!node?.props) return;
      nodes.push(node);
      visit(node.props.children);
    }
    visit(tree);
    if (game==="TurboRush" || game==="GalaxyBlitz") return nodes.find(n=>n.type==="stage").props;
    const lane=nodes.find(n=>n.type==="lane").props;
    const roll=nodes.find(n=>n.props.nativeID==="bowling-roll").props.children[0].props;
    const aim=nodes.find(n=>n.props.label==="Aim increase").props;
    const note=nodes.find(n=>n.type==="note").props.text;
    return { fire:roll.action, flight:lane.roll, finish:lane.onFinish, aim:aim.action, note };
  }
  if (!duel) return { render, darts };
  render(true);
  assert.equal(ready,0);
  const waiting=render();
  if (waiting.fire) waiting.fire();
  else {
    assert.equal(waiting.game.phase, "ready");
    assert.equal(waiting.paused,true);
  }
  assert.equal(ready,1);
  assert.equal(sent.length,0);
  duel.live=true;
  return { render, sent, scores };
}

test("Bullseye freezes a solo dart mid-flight and scores it once after resume", () => {
  const solo = player("Bullseye", null);
  const ready = solo.render();
  assert.equal(ready.mode, "idle");
  ready.fire();
  assert.equal(solo.render().flight, null);
  ready.start();
  const started = solo.render();
  assert.equal(started.mode, "solo");
  assert.equal(started.start, undefined);
  started.fire();
  const flying = solo.render();
  assert.equal(flying.mode, "solo");
  assert.equal(flying.flight.label, "Bullseye");
  flying.tick(500);
  const paused = solo.render(true);
  paused.tick(10000);
  assert.equal(paused.elapsed.current, .5);
  assert.equal(solo.darts.length, 0);
  assert.equal(solo.render(true).impacts, 0);

  const resumed = solo.render();
  assert.equal(resumed.flight, flying.flight);
  resumed.tick(250);
  assert.equal(solo.render().impacts, 1);
  resumed.finish();
  assert.equal(solo.darts.length, 1);
  assert.equal(solo.darts[0][2], 50);
  assert.equal(solo.render().flight, null);
});

for (const game of ["Bullseye","StrikeZone"]) {
  test(game+" gates input, replays each accepted shot for both seats, and reports only personal scores",()=>{
    const events=[];
    const players=[0,1].map(seat=>player(game,seat,events));
    let match=bowling.newMatch(2);
    while (game==="Bullseye" ? events.length<10 : !match.done) {
      const seat=game==="Bullseye" ? events.length%2 : match.player;
      // Seat 0 aims for strikes, seat 1 rolls straight. This also exercises bonus balls.
      if (game==="StrikeZone" && seat===0) for (let i=0;i<4;i++) players[0].render().aim();
      for(const p of players){
        const view=p.render();
        view.fire();
        view.fire();
        assert.equal(p.render().flight,null);
      }
      assert.equal(players[1-seat].sent.length,0);
      assert.equal(players[seat].sent.length,1);
      const event=players[seat].sent.pop();
      events.push(event);
      if(game==="StrikeZone"){
        const aim=seat===0 ? .4 : 0;
        assert.deepEqual(event.data.slice(0,4),[0,aim,0,30]);
        const left=bowling.simulate({start:0,aim,hook:0,speed:30},match.rack).left;
        assert.equal(event.data[4],match.rack.length-left.length);
        match=bowling.advance(match,left);
      }
      for(const p of players){
        p.render();
        const view=p.render();
        assert.ok(view.flight);
        view.fire();
        assert.equal(p.sent.length,0);
        view.finish();
        assert.equal(p.scores.length,events.length);
      }
    }
    for(const [seat,p] of players.entries()){
      const score=game==="Bullseye" ? (seat?0:250) : bowling.totals(match.cards[seat])[9];
      assert.deepEqual(p.scores.at(-1),[score,true]);
      p.render().fire();
      assert.equal(p.sent.length,0);
      const restored=player(game,seat,events);
      restored.render();
      restored.render().finish();
      assert.deepEqual(restored.scores,[[score,true]]);
    }
  });
}

test("Strike Zone calls a full rack cleared after a gutter a spare on both seats", () => {
  const events = [{seat:0, data:[0,2.6,0,30,0]}, {seat:0, data:[0,.4,0,30,10]}];
  for (const seat of [0,1]) {
    const p = player("StrikeZone",seat,events);
    p.render();
    const view = p.render();
    view.finish();
    assert.equal(p.render().note,"Spare!");
    assert.equal(view.flight.mark,"/"); // The lane marquee sees the same mark.
  }
});

test("Strike Zone distinguishes new racks from spare attempts on tenth-frame bonuses", () => {
  const rolls = { strike: {start:0,aim:.4,hook:0,speed:30}, gutter: {start:0,aim:2.6,hook:0,speed:30} };
  for (const [shots, expected] of [
    [["strike","gutter","strike"], ["X","–","/"]],
    [["gutter","strike","strike"], ["–","/","X"]],
    [["strike","strike","strike"], ["X","X","X"]],
  ]) {
    let match = bowling.newMatch(1);
    for (let i=0;i<9;i++) match = bowling.advance(match,[]);
    const marks = shots.map(shot => {
      const roll = bowling.markRoll(match,bowling.simulate(rolls[shot],match.rack));
      match = bowling.advance(match,roll.left);
      return roll.mark;
    });
    assert.deepEqual(marks,expected);
    assert.equal(marks.join(" "),bowling.symbols(match.cards[0][9]));
  }
});

for (const name of ["TurboRush", "GalaxyBlitz"]) {
  test(name+" starts on the server signal, shares the schedule, and submits once on game over", () => {
    const players = [player(name,0), player(name,1)];
    const stages = players.map(p=>p.render());
    const [a,b] = stages.map(s=>s.game);
    assert.ok(stages.every(s=>!s.paused));
    if(name==="TurboRush") {
      assert.equal(a.timer,0);
      assert.deepEqual(a.traffic,b.traffic);
      const idle={steer:0,targetX:null,boost:false,brake:false};
      for(let i=0;i<1800;i++) {
        a.safe=b.safe=2;
        turbo.step(a,idle,1/60);
        turbo.step(b,idle,1/60);
      }
      assert.ok(a.distance>1000);
      assert.deepEqual(a.traffic,b.traffic);
      assert.deepEqual(a.pickups,b.pickups);
    } else {
      assert.equal(a.phase,"playing");
      assert.deepEqual(a.queue,b.queue);
      const idle={target:null,moveX:0,moveZ:0,firing:false};
      for(let i=0;i<600;i++){
        // Extra random draws on one seat must not shift the spawn order or timing.
        a.random.drops();
        a.random.fragments();
        a.random.fire();
        galaxy.stepGame(a,1/60,idle);
        galaxy.stepGame(b,1/60,idle);
      }
      assert.ok(a.rocks.length+a.drones.length>0);
      assert.deepEqual(a.rocks,b.rocks);
      assert.deepEqual(a.drones.map(d=>d.baseX),b.drones.map(d=>d.baseX));
      assert.equal(a.spawnIn,b.spawnIn);
    }
    for(const [seat,p] of players.entries()){
      const stage=stages[seat];
      stage.game.score=240+seat;
      stage.onEvents([{type:"damage"}]);
      // Turbo updates its HUD from the crash callback or an interval.
      if(name==="TurboRush") stage.onEvents([{type:"crash",hull:2}]);
      p.render();
      assert.deepEqual(p.scores.at(-1),[240+seat,false]);
      stage.game.phase="over";
      stage.onEvents([{type:"over"}]);
      p.render();
      p.render();
      assert.deepEqual(p.scores.filter(([,done])=>done),[[240+seat,true]]);
    }
  });
}
