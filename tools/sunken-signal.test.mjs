import assert from "node:assert/strict";
import test from "node:test";
import { beginDive, beaconCount, dives, nextTarget, range, stepDive, targetBearing, DIVE_BOUNDS } from "../client/src/story/sunkenSignal.ts";
const idle = { throttle:0, steer:0, vertical:0 };
const forward = { throttle:1, steer:0, vertical:0 };
function simulate(dive,state,input,seconds,dt=1/60){
  for(let t=0;t<seconds;t+=dt)state=stepDive(dive,state,typeof input==="function"?input(state):input,Math.min(dt,seconds-t));
  return state;
}
test("Sunken Signal is a 5-chapter authored 3D real-time rescue with increasing scope",()=>{
  assert.equal(dives.length,5);
  for(const [i,d] of dives.entries()){
    assert.ok(d.beacons.length>0);assert.ok(d.exit.z<0);
    assert.ok(d.rocks.length>=4);
    assert.ok(d.beacons.every(t=>t.y>=DIVE_BOUNDS.minY&&t.y<=DIVE_BOUNDS.maxY&&Math.abs(t.x)<DIVE_BOUNDS.x&&t.z>-d.length));
    if(i)assert.ok(d.length>dives[i-1].length);
  }
  assert.equal(beaconCount(dives[0]),1);assert.equal(beaconCount(dives[4]),3);
  assert.ok(dives[4].refill);assert.ok(dives[4].current>dives[0].current);
});
test("first chapter finishes by physically traveling through beacon and extraction",()=>{
  const d=dives[0];
  const s=simulate(d,beginDive(d),forward,15);
  assert.equal(s.outcome,"won");
  assert.deepEqual(s.beacons,[0]);
  assert.ok(range(s.position,d.exit)<=3.7);
  assert.ok(s.elapsed>5&&s.elapsed<15);
});
test("movement is continuous, not a tile step; yaw and vertical controls change pose",()=>{
  const d=dives[0], a=beginDive(d);
  const s=simulate(d,a,{throttle:1,steer:.6,vertical:1},1);
  assert.ok(s.position.x>a.position.x);
  assert.ok(s.position.z<a.position.z);
  assert.ok(s.position.y>a.position.y);
  assert.ok(s.heading>.5);
  assert.ok(s.speed>5);
  assert.ok(a.position.z===4); // immutable model state
});
test("simulation is consistent across display frame rates",()=>{
  const d=dives[1], controls={throttle:1,steer:.3,vertical:.2};
  const a=simulate(d,beginDive(d),controls,2,1/60),b=simulate(d,beginDive(d),controls,2,1/30);
  assert.ok(range(a.position,b.position)<.08,JSON.stringify([a.position,b.position]));
  assert.ok(Math.abs(a.oxygen-b.oxygen)<.01);
});
test("all later missions have navigable beacon routes and real extraction",()=>{
  for(const dive of dives.slice(1)){
    let s=beginDive(dive);
    const route=[...dive.beacons];
    if(dive.refill)route.splice(2,0,dive.refill);
    if(dive.capsule)route.push(dive.capsule);
    route.push(dive.exit);
    for(const target of route){
      let t=0;
      while(range(s.position,target)>1.8&&s.outcome==="playing"&&t<40){
        const relative=Math.atan2(Math.sin(Math.atan2(target.x-s.position.x,s.position.z-target.z)-s.heading),Math.cos(Math.atan2(target.x-s.position.x,s.position.z-target.z)-s.heading));
        s=stepDive(dive,s,{throttle:Math.abs(relative)>.8?0:Math.min(1,Math.max(.28,range(s.position,target)*.16)),steer:Math.max(-1,Math.min(1,relative*2)),vertical:Math.max(-1,Math.min(1,(target.y-s.position.y)*.55))},1/60);
        t+=1/60;
      }
      assert.ok(s.outcome==="won"||range(s.position,target)<=1.8, JSON.stringify({dive:dive.title,target,s}));
    }
    assert.equal(s.outcome,"won",JSON.stringify({dive:dive.title,s}));
    assert.equal(s.beacons.length,dive.beacons.length);
    if(dive.refill)assert.ok(s.airUsed);
    if(dive.capsule)assert.ok(s.capsuleAttached);
  }
});
test("rocks and world bounds collide instead of tunneling; repeat impacts eventually fail",()=>{
  const d=dives[0], r=d.rocks[0];
  let s={...beginDive(d),position:{x:r.x,y:3.6,z:r.z+8},heading:0,speed:8};
  s=simulate(d,s,forward,2);
  assert.ok(s.hull<100);
  assert.ok(s.position.z>r.z+3);
  let boundary={...beginDive(d),position:{x:22.99,y:4,z:0},heading:Math.PI/2,speed:8};
  boundary=stepDive(d,boundary,forward,.1);
  assert.ok(boundary.position.x<=DIVE_BOUNDS.x);
  assert.ok(boundary.hull<100);
});
test("oxygen is a time-based resource, boost drains faster, cache refills once",()=>{
  const d=dives[4], a=beginDive(d);
  assert.ok(simulate(d,a,idle,3).oxygen<a.oxygen);
  const boosted=simulate(d,a,{...forward,boost:true},1);
  assert.ok(boosted.oxygen<simulate(d,a,forward,1).oxygen);
  const near={...a,position:d.refill,oxygen:2};
  const used=stepDive(d,near,idle,1/60);
  assert.equal(used.oxygen,d.oxygen);assert.ok(used.airUsed);
  const second=stepDive(d,{...used,oxygen:10},idle,1/60);
  assert.ok(second.oxygen<10);
});
test("extraction remains locked until rescued and terminal simulation is frozen",()=>{
  const d=dives[0],a=beginDive(d);
  const incomplete=stepDive(d,{...a,position:d.exit},idle,.02);
  assert.equal(incomplete.outcome,"playing");
  assert.match(incomplete.message,/locked/);
  const exhausted=stepDive(d,{...a,oxygen:.01},idle,.1);
  assert.equal(exhausted.outcome,"lost");
  assert.strictEqual(stepDive(d,exhausted,forward,.1),exhausted);
  assert.strictEqual(stepDive(d,a,forward,NaN),a);
});
test("waypoint compass points to actual mission object and stays finite",()=>{
  const d=dives[1],a=beginDive(d);
  assert.equal(nextTarget(d,a),d.beacons[0]);assert.ok(targetBearing(d,a)<0);
  assert.equal(nextTarget(d,{...a,beacons:[0,1]}),d.exit);
});

test("final extraction requires oxygen and an actual rescued capsule",()=>{
  const d=dives[4],a=beginDive(d),collected={...a,beacons:[0,1,2]};
  const tooEarly=stepDive(d,{...collected,position:d.exit},idle,.1);
  assert.equal(tooEarly.outcome,"playing");
  const refill=stepDive(d,{...collected,position:d.refill},idle,.1);
  assert.ok(refill.airUsed);
  assert.equal(nextTarget(d,refill),d.capsule);
  const attached=stepDive(d,{...refill,position:d.capsule},idle,.1);
  assert.ok(attached.capsuleAttached);
  const won=stepDive(d,{...attached,position:d.exit},idle,.1);
  assert.equal(won.outcome,"won");
});
