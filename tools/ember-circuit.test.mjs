import test from "node:test";
import assert from "node:assert/strict";
import { analyzeCircuit, CIRCUITS, N, E, S, W, isRotatable, portNames, rotate, rotateTile, startCircuit } from "../client/src/story/emberCircuit.ts";

test("conductor masks rotate exactly one quarter-turn and return after four", () => {
  assert.equal(rotate(N), E); assert.equal(rotate(E), S); assert.equal(rotate(S), W); assert.equal(rotate(W), N);
  assert.equal(rotate(N|S), E|W);
  for (let mask = 0; mask < 16; mask++) assert.equal(rotate(rotate(rotate(rotate(mask)))), mask);
  assert.equal(portNames(N|W), "north, west");
});

for (const [i, level] of CIRCUITS.entries()) {
  test(`Ember Circuit level ${i+1} is scrambled, solvable by real legal turns, and within fuse budget`, () => {
    let state = startCircuit(level);
    assert.equal(state.status,"playing");
    assert.equal(state.masks.length,level.size**2);
    assert.equal(analyzeCircuit(level,state.masks).complete,false);
    assert.equal(analyzeCircuit(level,level.solution).complete,true);
    for (let tile=0; tile<state.masks.length && state.status === "playing"; tile++) {
      if (!isRotatable(level,tile)) continue;
      let turns = 0;
      while (state.masks[tile] !== level.solution[tile] && turns++ < 4 && state.status === "playing") {
        state = rotateTile(level,state,tile);
      }
    }
    assert.equal(state.status,"won");
    assert.ok(state.moves < level.budget);
    assert.equal(analyzeCircuit(level,state.masks).poweredDistricts,level.districts.length);
    assert.equal(analyzeCircuit(level,state.masks).openPorts,0);
    assert.equal(rotateTile(level,state,level.initial.findIndex((_,tile)=>isRotatable(level,tile))),state);
    const fresh=startCircuit(level);
    assert.deepEqual(fresh.masks,level.initial);
    assert.equal(fresh.moves,0);
  });
}

test("invalid indexes, empty cells, source, sinks and fixed crosses cannot consume turns", () => {
  const map = CIRCUITS[2], state = startCircuit(map);
  for (const tile of [-1, 0.5, map.size**2, NaN, map.source, ...map.districts, map.initial.indexOf(0),map.initial.indexOf(15)]) {
    assert.equal(rotateTile(map,state,tile),state);
  }
});

test("opening a border or a one-sided connection never conducts or wins", () => {
  const fake={size:2,source:1,districts:[2],initial:[0,E,W,0],solution:[],budget:5};
  const open=analyzeCircuit(fake,fake.initial);
  assert.equal(open.poweredDistricts,0); assert.equal(open.openPorts,2);
  assert.equal(open.complete,false);
  const other={...fake,source:0,districts:[1],initial:[E,S,0,0]};
  assert.equal(analyzeCircuit(other,other.initial).poweredDistricts,0);
});

test("spending all turns without a complete circuit fails and locks remaining actions", () => {
  const map={...CIRCUITS[0],budget:1};
  const state=rotateTile(map,startCircuit(map),5);
  assert.equal(state.status,"lost"); assert.equal(state.moves,1);
  assert.equal(rotateTile(map,state,6),state);
});

test("the last fuse turn may still win", () => {
  const level=CIRCUITS[0], map={...level,budget:6};
  let state=startCircuit(map);
  for (const tile of [5,6,6,6,10,10]) state=rotateTile(map,state,tile);
  assert.equal(state.moves,6);assert.equal(state.status,"won");
});
