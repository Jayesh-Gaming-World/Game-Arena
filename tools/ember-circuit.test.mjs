import test from "node:test";
import assert from "node:assert/strict";
import {
  EMBER_LEVELS, EMBER_IDLE, EMBER_CELL, REPAIR_RANGE, WALK_SPEED, SPRINT_SPEED,
  canWalk, cellPoint, emberDistance, emberRoute, nextEmberRepair, startEmber, stepEmber,
} from "../client/src/story/emberCircuit.ts";

const forward={...EMBER_IDLE,z:-1};
const repair={...EMBER_IDLE,interact:true};
const hold=(level,state,input,time)=>{
  while(time>1e-8&&state.status==="playing"){
    const dt=Math.min(.1,time);
    state=stepEmber(level,state,input,dt);
    time-=dt;
  }
  return state;
};
function dry(level,p){
  return !level.hazards.some(h=>Math.abs(h.x-p.x)<1.65&&Math.abs(h.z-p.z)<1.65);
}
function pathTo(level,start,target,radius){
  // One-metre BFS uses the same collision API as the runtime. We drive every step
  // along the returned path through real delta-time movement, never teleporting.
  const key=p=>p.x+","+p.z;
  const from={x:Math.round(start.x),z:Math.round(start.z)};
  const queue=[from],prev=new Map([[key(from),null]]);
  let end;
  for(let i=0;i<queue.length;i++){
    const here=queue[i];if(emberDistance(here,target)<=radius){end=here;break}
    for(const [dx,dz] of [[0,-1],[-1,0],[1,0],[0,1]]){
      const n={x:here.x+dx,z:here.z+dz};
      if(prev.has(key(n))||!canWalk(level,n.x,n.z)||!dry(level,n))continue;
      prev.set(key(n),here);queue.push(n);
    }
  }
  assert.ok(end,"a safe collision-checked path must exist to "+JSON.stringify(target));
  const path=[];
  while(end){path.push(end);end=prev.get(key(end))}
  return path.reverse();
}
function walkTo(level,state,target,radius){
  for(const p of pathTo(level,state,target,radius)){
    for(let i=0;i<100;i++){
      const dx=p.x-state.x,dz=p.z-state.z,d=Math.hypot(dx,dz);
      if(d<.002)break;
      state=stepEmber(level,state,{...EMBER_IDLE,x:dx,z:dz},Math.min(.1,d/WALK_SPEED));
      assert.equal(state.status,"playing");
      if(i===99)assert.fail("movement stalled at "+JSON.stringify(p));
    }
  }
  assert.ok(emberDistance(state,target)<=radius+.003);
  return state;
}

for(const [i,level] of EMBER_LEVELS.entries()){
  test(`Ember Circuit chapter ${i+1}: continuously navigate collision-checked 3D routes, recharge and complete each repair`,()=>{
    let state=startEmber(level);
    assert.equal(level.repairs.length,i+1);
    assert.ok(level.rows.every(row=>row.length===level.rows[0].length));
    assert.ok(canWalk(level,state.x,state.z));
    assert.equal(state.health,100);
    let recharged=false;
    for(let index=0;index<level.repairs.length;index++){
      let task=nextEmberRepair(level,state);
      assert.ok(task);
      // Force the last chapter's intended tool-power / recharge leg naturally.
      if(state.power<task.energy){
        state=walkTo(level,state,level.chargers[0],2.1);
        state=hold(level,state,EMBER_IDLE,4);
        assert.equal(state.power,100); recharged=true;
        task=nextEmberRepair(level,state);
      }
      state=walkTo(level,state,task,REPAIR_RANGE-.45);
      const nearest=nextEmberRepair(level,state);
      assert.ok(emberDistance(state,nearest)<=REPAIR_RANGE);
      const beforePower=state.power,beforeCount=state.repaired.length;
      state=hold(level,state,repair,nearest.duration+.1);
      assert.equal(state.repaired.length,beforeCount+1);
      assert.ok(state.power<=beforePower-nearest.energy+1e-6);
    }
    assert.equal(state.status,"won"); assert.equal(state.repaired.length,level.repairs.length);
    assert.ok(state.health>0); assert.ok(state.power>=0);
    assert.equal(stepEmber(level,state,forward,.1),state);
    assert.equal(startEmber(level).repaired.length,0,"restart must clear attempt repairs");
    if(i===4)assert.equal(recharged,true,"the city core requires an actual recharge route");
  });
}

test("real-time motion is distance-based, clamps elapsed, and diagonal sprint is normalized",()=>{
  const level=EMBER_LEVELS[0],initial=startEmber(level);
  const a=hold(level,initial,forward,.5);
  assert.ok(Math.abs(a.z-initial.z+WALK_SPEED*.5)<1e-8);
  const sprint=hold(level,initial,{...forward,sprint:true},.5);
  assert.ok(Math.abs(sprint.z-initial.z+SPRINT_SPEED*.5)<1e-8);
  assert.ok(sprint.stamina<100);
  const diag=stepEmber(level,initial,{...EMBER_IDLE,x:1,z:-1,sprint:true},.1);
  assert.ok(Math.abs(emberDistance(diag,initial)-SPRINT_SPEED*.1)<1e-8);
  const large=stepEmber(level,initial,forward,100);
  const short=stepEmber(level,initial,forward,.1);
  assert.deepEqual(large,short);
  assert.equal(stepEmber(level,initial,forward,-1),initial);
  assert.equal(stepEmber(level,initial,forward,NaN),initial);
  const invalid=stepEmber(level,initial,{...EMBER_IDLE,x:NaN,z:Infinity},.1);
  assert.equal(invalid.x,initial.x);assert.equal(invalid.z,initial.z);
  assert.equal(hold(level,sprint,EMBER_IDLE,5).stamina,100);
});

test("obstacles and outer boundary stop sustained movement; repair machines cannot be walked through",()=>{
  const level=EMBER_LEVELS[0],state=startEmber(level);
  const boundary=hold(level,state,{...EMBER_IDLE,z:1,sprint:true},5);
  assert.ok(boundary.z<20-EMBER_CELL/2);
  assert.ok(canWalk(level,boundary.x,boundary.z));
  const terminal=hold(level,state,forward,5);
  assert.ok(terminal.z>level.repairs[0].z+.72);
  assert.ok(canWalk(level,terminal.x,terminal.z));
  assert.equal(terminal.repaired.length,0,"approach alone does not repair");
  assert.equal(canWalk(level,999,999),false);
});

test("repair requires proximity, uninterrupted hold, and available tool charge",()=>{
  const level=EMBER_LEVELS[0],start=startEmber(level),task=level.repairs[0];
  const distant=hold(level,start,repair,2);
  assert.equal(distant.repaired.length,0);assert.equal(distant.power,start.power);
  const near=walkTo(level,start,task,REPAIR_RANGE-.4);
  const half=hold(level,near,repair,task.duration/2);
  assert.ok(half.repairProgress>.4&&half.repairProgress<.6);assert.equal(half.power,near.power);
  const released=stepEmber(level,half,EMBER_IDLE,.1);
  assert.equal(released.repairProgress,0);assert.equal(released.repairing,null);
  const empty=hold(level,{...near,power:1},repair,1.5);
  assert.equal(empty.repaired.length,0);assert.match(empty.notice,/recharge/i);
  const done=hold(level,released,repair,task.duration+.1);
  assert.equal(done.status,"won");
});

test("live-water exposure drains suit and tool, failure locks simulation, and route guides avoid hazards",()=>{
  const level=EMBER_LEVELS[1],hazard=level.hazards[0];
  const initial={...startEmber(level),...hazard};
  const hurt=hold(level,initial,EMBER_IDLE,1);
  assert.ok(hurt.health<initial.health);assert.ok(hurt.power<initial.power);
  const failed=hold(level,initial,EMBER_IDLE,8);
  assert.equal(failed.status,"lost");assert.equal(failed.health,0);
  assert.equal(stepEmber(level,failed,forward,.1),failed);
  for(const task of level.repairs){
    const route=emberRoute(level,startEmber(level),task);
    assert.ok(route.length);
    assert.deepEqual(route.at(-1),{x:task.x,z:task.z});
    assert.ok(route.every(p=>dry(level,p)));
  }
});
