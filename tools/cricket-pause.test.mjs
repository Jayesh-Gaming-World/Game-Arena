import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {advanceDelivery,contact,delivery,resolve,score,sweetSpot} from "../client/src/cricket/match.ts";

const read=(p)=>readFileSync(new URL(p,import.meta.url),"utf8");

// Mirrors the World frame loop: advance the clock, resolve at contact, finish after the result plays out.
function simulate(play,frames,paused,dt=1/60,{releasedSoloBowling=false,waitAt}={}){
  const d=play.delivery;
  let finished=null;
  for(let i=0;i<frames;i++){
    if(paused)continue;
    play.time=advanceDelivery(play.time,dt,paused,releasedSoloBowling&&waitAt===undefined);
    if(waitAt!==undefined)play.time=Math.min(play.time,waitAt);
    if(waitAt===undefined&&play.time>=contact(d)&&!play.result)play.result=resolve(d,play.swing);
    if(play.result&&play.time>=contact(d)+play.result.duration)finished=play.result;
  }
  return finished;
}

test("feedback #3: a blocked delivery clock does not advance",()=>{
  assert.equal(advanceDelivery(1.2,.016,true),1.2);
  assert.equal(advanceDelivery(1.2,5,true),1.2);
  assert.equal(advanceDelivery(1.2,5,true,true),1.2);
  assert.ok(Math.abs(advanceDelivery(1.2,.016,false)-1.216)<1e-9);
  assert.equal(advanceDelivery(1.2,5,false),1.25);
});

test("feedback #3: opening Feedback mid-delivery cannot bowl the batter or use a ball",()=>{
  const play={delivery:delivery(0),time:0};
  // Play a little of the run-up, then open Feedback and leave it open for a long time.
  simulate(play,30,false);
  const frozen=play.time;
  assert.ok(frozen>0&&frozen<contact(play.delivery));
  const finished=simulate(play,60*60,true);
  assert.equal(play.time,frozen);
  assert.equal(play.result,undefined);
  assert.equal(finished,null);
  assert.equal(score([],2,"Batting").remaining,12);

  // Closing Feedback resumes from the same moment; a timed shot still connects.
  play.swing={stroke:"Drive",at:sweetSpot(play.delivery)};
  let result=null;
  for(let i=0;i<60*10&&!result;i++)result=simulate(play,1,false);
  assert.ok(result,"delivery finishes after resume");
  assert.equal(result.out,false);
  assert.equal(result.runs,4);
});

test("feedback #3: without the pause an unplayed ball is bowled (the reported bug)",()=>{
  const play={delivery:delivery(0),time:0};
  const result=simulate(play,60*10,false);
  assert.ok(result&&result.out);
});

test("feedback #3: Cricket Smash holds the World simulation while blocked or an overlay is open",()=>{
  const world=read("../client/src/cricket/World.tsx");
  assert.match(world,/if\(running&&!paused&&finished\.current!==play\)/);
  assert.match(world,/play\.time=advanceDelivery\(play\.time,dt,paused,releasedSoloBowling&&waitAt===undefined\)/);
  assert.match(world,/if\(waitAt!==undefined\)play\.time=Math\.min\(play\.time,waitAt\);/);
  assert.match(world,/if\(waitAt===undefined&&play\.time>=contact\(d\)&&!play\.result\)play\.result=resolve\(d,play\.swing,fielders\);/);
  const smash=read("../client/src/cricket/CricketSmash.tsx");
  assert.match(smash,/const held=blocked\|\|help\|\|boardOpen\|\|challengesOpen\|\|showCard\|\|editing\|\|!!duel\?\.pauseState\|\|!!boosts\.pending;/);
  assert.match(smash,/paused=\{held\}/);
  assert.match(smash,/releasedSoloBowling=\{!duel&&bowling&&locked\}/);
  assert.match(smash,/if\(held\|\|!running\|\|action\.current\|\|play\.result\)return;/);
});


test("feedback #173: a paused released solo bowling delivery cannot advance or finish",()=>{
  const d=delivery(0), swing={stroke:"Drive",at:sweetSpot(d)};
  const play={delivery:d,time:contact(d)-.01,swing};
  const before=play.time, released={releasedSoloBowling:true};
  assert.equal(simulate(play,60,true,1,released),null);
  assert.equal(play.time,before);
  assert.equal(play.result,undefined);
  assert.equal(score([],2,"Bowling").remaining,12);
  simulate(play,1,false,1,released);
  assert.ok(play.result,"resume resolves the ball at contact");
  assert.equal(play.result.runs,4);
  const result=play.result, afterContact=play.time;
  assert.equal(simulate(play,60,true,1,released),null);
  assert.equal(play.time,afterContact);
  assert.equal(play.result,result);
  const finished=simulate(play,60,false,1,released);
  assert.equal(finished,result);
  assert.equal(score([finished],2,"Bowling").remaining,11);
});

test("feedback #173: authoritative online wait prevents catch-up and local resolution",()=>{
  const d=delivery(0), waitAt=contact(d);
  const play={delivery:d,time:waitAt-.2};
  // Even a stale released flag must not permit the larger step while waiting.
  const waiting={releasedSoloBowling:true,waitAt};
  simulate(play,1,false,1,waiting);
  assert.ok(Math.abs(play.time-(waitAt-.15))<1e-9);
  assert.equal(simulate(play,60,false,1,waiting),null);
  assert.equal(play.time,waitAt);
  assert.equal(play.result,undefined);
  assert.equal(score([],2,"Bowling").remaining,12);
});
