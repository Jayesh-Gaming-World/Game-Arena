import test from "node:test";
import assert from "node:assert/strict";
import {archiveLevels,archiveFree,archiveTarget,startArchive,stepArchive} from "../client/src/story/echoesArchive.ts";
const empty={x:0,z:0,sprint:false,interact:false};
// Find a collision-free path in the authored level, then traverse it using only real simulation inputs.
function visit(level,state,target){
  const nodes=[[Math.round(state.x),Math.round(state.z),[]]],seen=new Set();let path;
  while(nodes.length){const [x,z,p]=nodes.shift(),key=x+":"+z;if(seen.has(key))continue;seen.add(key);
    if(Math.hypot(x-target.x,z-target.z)<1.6){path=p;break;}
    for(const [dx,dz] of [[1,0],[-1,0],[0,1],[0,-1]])if(archiveFree(level,x+dx,z+dz))nodes.push([x+dx,z+dz,[...p,[x+dx,z+dz]]]);
  }
  assert.ok(path,"target is reachable "+target.name);
  for(const [x,z] of path){for(let n=0;n<30&&Math.hypot(x-state.x,z-state.z)>.15;n++){const dx=x-state.x,dz=z-state.z;state=stepArchive(level,state,{...empty,x:dx,z:dz},Math.min(.05,Math.hypot(dx,dz)/3.9));}}
  assert.ok(Math.hypot(state.x-target.x,state.z-target.z)<=2.5);
  state=stepArchive(level,state,{...empty,interact:true},.016);return stepArchive(level,state,empty,.016);
}
test("all five real-time exploration levels are finishable via movement and interaction",()=>{
 assert.equal(archiveLevels.length,5);
 for(const level of archiveLevels){let state=startArchive();assert.equal(level.evidence.length,3+archiveLevels.indexOf(level));
  for(let n=0;n<level.evidence.length;n++){const previous=state.found.length;state=visit(level,state,archiveTarget(level,state));assert.equal(state.found.length,previous+1);}
  state=visit(level,state,archiveTarget(level,state));assert.equal(state.status,"won",level.title);
 }
});
test("no collection from a distance or repeated held inspection",()=>{const level=archiveLevels[0];let state=stepArchive(level,startArchive(),{...empty,interact:true},.03);assert.equal(state.found.length,0);state={...state,x:0,z:10};state=stepArchive(level,state,{...empty,interact:true},.03);assert.equal(state.found.length,0);state=stepArchive(level,state,empty,.03);state=stepArchive(level,state,{...empty,interact:true},.03);assert.deepEqual(state.found,["Bell"]);});
test("terminal stays locked until evidence collected and movement respects world bounds",()=>{const level=archiveLevels[0];let s={...startArchive(),...level.console};s=stepArchive(level,s,{...empty,interact:true},.03);assert.equal(s.status,"playing");assert.match(s.notice,/every/);s={...startArchive(),x:7.69};for(let i=0;i<20;i++)s=stepArchive(level,s,{...empty,x:1},.05);assert.ok(s.x<=7.7);});
test("simulation ignores unsafe dt and caps background-frame advancement",()=>{const level=archiveLevels[0],s=startArchive();assert.equal(stepArchive(level,s,empty,NaN),s);const moved=stepArchive(level,s,{...empty,z:-1},100);assert.ok(s.z-moved.z<.4);});
