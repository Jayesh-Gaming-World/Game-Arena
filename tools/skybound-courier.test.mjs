import test from "node:test";
import assert from "node:assert/strict";
import { SKYBOUND_LEVELS, startFlight, advanceFlight, neutralFlight, MAX_CHARGE, arrivalDistance, currentWind, activeGate, LANDING_SPEED, routeHazards } from "../client/src/story/skyboundCourier.ts";

// Deterministic pilot used only in tests; the real game takes held keyboard/touch
// axes. Feedback steering follows successive gate centres, then a real runway.
function fly(level,dt=1/60){
  let state=startFlight(level);
  for(let frame=0;frame<60*120 && state.status==="flying";frame++){
    const gate=activeGate(level,state);
    const targetX=gate?.x??level.runway.x;
    const targetY=gate?.y??(state.distance<level.runway.distance?level.runway.elevation+6:level.runway.elevation+1.5);
    const steer=Math.max(-1,Math.min(1,(targetX-state.x)*.23-currentWind(level,state.elapsed)/11-state.vx*.035));
    const pitch=Math.max(-1,Math.min(1,(targetY-state.y)*.24-state.vy*.05));
    state=advanceFlight(level,state,{steer,pitch,boost:false,brake:!gate},dt);
  }
  return state;
}
test("five authored realtime routes are finishable by steering, pitching, braking and landing",()=>{
  assert.equal(SKYBOUND_LEVELS.length,5);
  for(const plan of SKYBOUND_LEVELS){
    const result=fly(plan);
    assert.equal(result.status,"landed",plan.name+": "+result.reason);
    assert.equal(result.checkpoint,plan.gates.length);
    assert.ok(result.distance>=plan.runway.distance && result.distance<=arrivalDistance(plan));
    assert.ok(result.speed<=LANDING_SPEED);
    assert.ok(result.charge>=0&&result.charge<=MAX_CHARGE);
  }
});
test("real-time throttle, input axes, wind and charge affect the flight model",()=>{
  const level=SKYBOUND_LEVELS[1];
  let state=startFlight(level);
  for(let i=0;i<60;i++)state=advanceFlight(level,state,{steer:1,pitch:1,boost:true,brake:false},1/60);
  assert.ok(state.x>3 && state.y>level.altitude+3 && state.speed>30 && state.charge<level.charge);
  assert.ok(state.distance>25);
  const before=state.charge;
  state=advanceFlight(level,state,{steer:0,pitch:-1,boost:false,brake:true},.05);
  assert.ok(state.charge>before);
});
test("checkpoints cannot be bypassed and boundary / landing collision outcomes are terminal",()=>{
  const level=SKYBOUND_LEVELS[0];
  const launch=startFlight(level);
  const wrong={...launch,x:35,distance:level.gates[0].distance-.4};
  let state=advanceFlight(level,wrong,neutralFlight,1/60);
  assert.equal(state.status,"crashed");assert.match(state.reason,/Missed Harbor/);
  assert.equal(advanceFlight(level,state,neutralFlight,1),state);
  state=advanceFlight(level,{...launch,checkpoint:level.gates.length,distance:level.runway.distance+5,y:level.runway.elevation+1.9},neutralFlight,1/60);
  assert.match(state.reason,/Landing too fast/);
  state=advanceFlight(level,{...launch,checkpoint:level.gates.length,distance:arrivalDistance(level)-.1,y:12},neutralFlight,1/60);
  assert.match(state.reason,/Missed the landing runway/);
  state=advanceFlight(level,{...launch,y:1},neutralFlight,1/60);
  assert.match(state.reason,/Too low/);
});
test("delta is bounded and invalid deltas are a no-op",()=>{
  const plan=SKYBOUND_LEVELS[0], s=startFlight(plan);
  assert.equal(advanceFlight(plan,s,neutralFlight,0),s);
  assert.equal(advanceFlight(plan,s,neutralFlight,NaN),s);
  assert.ok(advanceFlight(plan,s,neutralFlight,60).distance<2);
  assert.equal(fly(plan,1/30).status,"landed");
});

test("first mission accepts straightforward desktop or touch landing; brake + dive engages gentle approach flaps",()=>{
  const plan=SKYBOUND_LEVELS[0];let state=startFlight(plan);
  while(state.distance<plan.runway.distance && state.status==="flying")state=advanceFlight(plan,state,neutralFlight,1/60);
  assert.equal(state.status,"flying");assert.equal(state.checkpoint,4);
  for(let i=0;i<60*10&&state.status==="flying";i++){
    state=advanceFlight(plan,state,{steer:0,pitch:-1,brake:true,boost:false},1/60);
  }
  assert.equal(state.status,"landed",state.reason);
  assert.ok(state.distance<arrivalDistance(plan));
});
test("visible route obstacles have shared physics collision volumes",()=>{
  const plan=SKYBOUND_LEVELS[0],hazard=routeHazards(plan)[0];
  assert.ok(hazard.kind==="crane"&&hazard.height>0);
  const state=advanceFlight(plan,{...startFlight(plan),x:hazard.x,distance:hazard.distance-1,y:hazard.height*.8,checkpoint:1},neutralFlight,1/60);
  assert.equal(state.status,"crashed");assert.match(state.reason,/Collision with a crane/);
});
