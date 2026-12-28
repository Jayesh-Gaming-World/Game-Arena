import test from "node:test";
import assert from "node:assert/strict";
import { cases, isSolution, submitOrder } from "../client/src/story/echoesArchive.ts";
function* permutations(items) {
  if(!items.length){yield [];return;}
  for(let i=0;i<items.length;i++) for(const rest of permutations(items.filter((_,j)=>i!==j))) yield [items[i],...rest];
}
test("all five authored chronologies have exactly one solution",()=>{
  for(const level of cases) {
    const solutions=[...permutations(level.items)].filter(order=>isSolution(level,order));
    assert.equal(solutions.length,1);
    assert.equal(submitOrder(level,solutions[0],3).result,"win");
  }
});
test("bad, duplicate and incomplete evidence cannot win; attempts exhaust",()=>{
  const level=cases[0], wrong=level.items;
  assert.equal(submitOrder(level,[],3).result,"incomplete");
  assert.equal(submitOrder(level,["Bell","Bell","Letter"],3).result,"incomplete");
  assert.equal(submitOrder(level,["Bell","Ink","Unknown"],3).result,"incomplete");
  assert.deepEqual(submitOrder(level,["Letter","Ink","Bell"],3),{result:"incorrect",remaining:2});
  assert.deepEqual(submitOrder(level,["Letter","Ink","Bell"],1),{result:"lost",remaining:0});
  assert.equal(submitOrder(level,wrong,0).result,"incomplete");
});
