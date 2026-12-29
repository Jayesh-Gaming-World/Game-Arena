import test from "node:test";
import assert from "node:assert/strict";
import { advance, freshRack, newMatch, simulate, symbols, totals } from "../client/src/bowling/game.ts";

function play(rolls, players=1) {
  return rolls.reduce((match, n) => {
    assert.equal(match.done,false);
    assert.ok(n <= match.rack.length);
    return advance(match, match.rack.slice(n));
  },newMatch(players));
}

test("perfect game and tenth-frame strike bonus",()=>{
  const match=play(Array(12).fill(10));
  assert.equal(match.done,true);
  assert.equal(totals(match.cards[0])[9],300);
  assert.equal(symbols(match.cards[0][9]),"X X X");
});

test("spare bonus and open frames",()=>{
  assert.equal(totals(play(Array(21).fill(5)).cards[0])[9],150);
  assert.equal(totals(play(Array(20).fill(4)).cards[0])[9],80);
  assert.equal(totals(play(Array(20).fill(0)).cards[0])[9],0);
  assert.deepEqual(totals(play([10,10,4]).cards[0]),[24,null,null]);
});

test("bonus balls reset only on a cleared rack",()=>{
  const first=Array(9).fill(10);
  assert.equal(play([...first,10,7]).rack.length,3);
  assert.equal(play([...first,6,4]).rack.length,10);
  assert.equal(symbols([10,0,10]),"X – /");
  assert.equal(symbols([0,10,10]),"– / X");
  assert.equal(totals(play([...first,10,7,3]).cards[0])[9],287);
});

test("two players alternate by frame, including bonuses",()=>{
  const match=play(Array.from({length:10},(_,i)=>i===9?[10,10,10,2,3]:[10,2,3]).flat(),2);
  assert.equal(match.done,true);
  assert.deepEqual(match.cards.map(c=>totals(c)[9]),[300,50]);
});

test("pocket strike, gutter, spare and deterministic playback",()=>{
  const shot={start:0,aim:.4,hook:0,speed:30};
  const rack=freshRack();
  assert.deepEqual(simulate(shot,rack).left,[]);
  assert.deepEqual(simulate({...shot,aim:2.6},rack).left,rack);
  assert.deepEqual(simulate({...shot,aim:0},[0]).left,[]);
  const hook={...shot,hook:-1.4};
  assert.deepEqual(simulate(hook,rack),simulate(hook,rack));
});

test("mirrored power hooks and the head-pin spare demonstration",()=>{
  for (const side of [-1,1]) {
    const hook={start:side,aim:side*1.6,hook:-side*1.2,speed:34};
    assert.deepEqual(simulate(hook,freshRack()).left,[]);
  }
  const straight={start:0,aim:0,hook:0,speed:30};
  const leave=simulate({...straight,aim:-1.1},freshRack()).left;
  assert.deepEqual(leave,[0]);
  assert.deepEqual(simulate(straight,leave).left,[]);
});

import { angles, blend, menuColumns, viewFor } from "../client/src/bowling/camera.ts";

test("camera poses stay within the room, pointing forward, for rolls and replays",()=>{
  for(const angle of angles) for(const replay of [false,true]) {
    for(let z=72;z>=-48;z-=.5) {
      const pose=viewFor(angle,-1,2.58,z,replay);
      assert.ok(Object.values(pose).every(Number.isFinite));
      assert.ok(pose.y>0 && pose.y<8.8 && pose.z>pose.tz);
    }
  }
});

test("live shot tracks delivery then frames the deck from opposite sides on replay",()=>{
  const start=viewFor("Live",0,0,72,false);
  assert.deepEqual(start,viewFor("Fixed",0,0,72,false));
  const hit=viewFor("Live",0,0,0,false);
  assert.equal(hit.x,-viewFor("Live",0,0,0,true).x);
  assert.equal(hit.tx,0);
  assert.equal(blend(start,hit,.5).z,(start.z+hit.z)/2);
});

test("Classic keeps the original chase and swings right only on replay",()=>{
  const normal=viewFor("Classic",0,.4,0,false);
  const replay=viewFor("Classic",0,.4,0,true);
  assert.equal(normal.x,0);
  assert.equal(normal.y,3.15);
  assert.equal(replay.x,3.3);
  assert.equal(replay.y,2);
  assert.equal(replay.tx,0);
  assert.equal(normal.z,replay.z);
  assert.deepEqual(viewFor("Classic",0,1,36,true),viewFor("Classic",0,1,36,false));
});

test("the camera menu fits every lane size without clipping an angle",()=>{
  const bottom=(columns)=>58+Math.ceil(angles.length/columns)*42+10;
  assert.equal(menuColumns(700,440),1);
  assert.equal(menuColumns(340,274),2);
  assert.equal(menuColumns(270,199),4);
  assert.equal(menuColumns(480,160),4);
  // The tallest list needs exactly 370 px and the two-column one 244 px, with 8 px to spare below.
  for(const [height,columns] of [[370,1],[369,2],[244,2],[243,4]]) assert.equal(menuColumns(480,height),columns);
  for(let height=160;height<=620;height++) assert.ok(bottom(menuColumns(480,height))+8<=height,String(height));
});

import { actionHeight, actionRailGap, actionRailRight, actionRailTop, portraitStageMinHeight, stageActionLayout } from "../client/src/bowling/stageActions.ts";

test("Strike Zone secondary actions fit below camera and keep the playfield clear", () => {
  const sizes = [
    [699, 410, 1], // typical desktop
    [560, 300, 1], // narrow desktop
    [274, portraitStageMinHeight - 6, 1], // small portrait, including maximize
    [344, 300, 1], // portrait
    [492, 170, 2], // short landscape
    [699, 194, 2], // short maximized stage
  ];
  for (const [width, height, columns] of sizes) {
    const layout = stageActionLayout(width, height);
    assert.equal(layout.columns, columns);
    assert.ok(layout.buttonWidth >= 44 && actionHeight >= 44);
    const rows = Math.ceil(4 / columns);
    assert.ok(actionRailTop + rows * actionHeight + (rows - 1) * actionRailGap + actionRailRight <= height);
    assert.ok(layout.railWidth + 2 * actionRailRight === layout.reservedWidth);
    assert.ok(layout.reservedWidth < width / 2, "actions cross the stage center");
    if (columns === 1) assert.ok((width - layout.reservedWidth) / width >= .75, "column steals too much playfield");
  }
  assert.equal(stageActionLayout(699, 410).reservedWidth, 86);
  assert.equal(stageActionLayout(274, portraitStageMinHeight - 6).reservedWidth, 64);
});
