import {test} from "node:test";
import assert from "node:assert/strict";
import {teams,lineup,opponent} from "../client/src/cricket/teams.ts";
import {currentRole,bowl,contact,computer,delivery,position,release,resolve,score,sweetSpot,rope} from "../client/src/cricket/match.ts";

test("all teams have distinct XIs, a guest slot and no self-matches",()=>{
  assert.equal(teams.length,21);
  for(const team of teams){
    assert.equal(new Set(team.players.map(p=>p[0])).size,11);
    for(const bowling of [true,false]){
      for(const name of ["Venkat","",team.players[2][0]]){
        const xi=lineup(team,name,bowling);
        assert.equal(xi[0][0],name||"Guest");
        assert.equal(xi.length,11);
        assert.equal(new Set(xi.map(p=>p[0])).size,11);
      }
    }
    for(let i=0;i<20;i++) assert.notEqual(opponent(team,()=>i/20),team);
  }
});

test("a timed drive bounces for four and a timed loft carries for six",()=>{
  const d=delivery(0);
  for(const stroke of ["Drive","Loft"]){
    const result=resolve(d,{stroke,at:sweetSpot(d)});
    assert.equal(result.runs,stroke==="Drive"?4:6);
    const ball=position({delivery:d,time:contact(d)+result.duration,result});
    assert.ok(Math.hypot(ball.x,ball.z)>=rope);
  }
});

test("stumps distinguish a wicket from a dot",()=>{
  const d=delivery(0);
  assert.equal(resolve(d).out,true);
  assert.equal(resolve({...d,line:.22}).out,false);
  assert.equal(resolve(d,{stroke:"Drive",at:0}).runs,0);
});

test("chases, defences, ties and all-out work for each match length",()=>{
  for(const overs of [2,4,6]){
    const list=Array.from({length:overs*6},()=>({runs:2,out:false}));
    const first=score(list,overs,"Batting");
    assert.ok(first.done && !first.complete && !first.won);
    assert.equal(first.target,null);
    const opening={runs:first.runs,lost:first.lost,deliveries:list.length};
    assert.equal(score(list,overs,"Bowling",opening).tie,true);
    list[0].runs=4;
    assert.equal(score(list,overs,"Batting",opening).won,true);
    assert.equal(score(list,overs,"Bowling",opening).won,false);
    list[0].runs=0;
    assert.equal(score(list,overs,"Bowling",opening).won,true);
    assert.equal(score(list.slice(1),overs,"Batting",opening).done,false);
    assert.equal(score(Array(10).fill({runs:0,out:true}),overs,"Bowling",opening).won,true);
  }
});

test("spin, pace and yorkers have distinct trajectories, repeated bowling helps the CPU",()=>{
  const d=bowl("Pace",0,release);
  assert.ok(d.speed>bowl("Spin",0,release).speed);
  assert.ok(bowl("Yorker",0,release).bounce>d.bounce);
  assert.ok(bowl("Spin",-1,release).turn>0);
  assert.ok(computer(d,release,0,()=>.9).at>computer(d,release,3,()=>.9).at);
});

import {overRows} from "../client/src/cricket/match.ts";

test("six fours still leave a second six-ball over before Rematch",()=>{
  for(const role of ["Batting","Bowling"]){
    const deliveries=Array.from({length:12},(_,i)=>({runs:i<6?4:1,out:false}));
    for(let i=6;i<=12;i++){
      const played=deliveries.slice(0,i);
      const game=score(played,2,role);
      assert.equal(game.remaining,12-i);
      assert.equal(game.done,i===12);
      const rows=overRows(played,2);
      assert.deepEqual(rows.map(row=>row.length),[6,6]);
      assert.deepEqual(rows.map(row=>row.filter(Boolean).length),[6,i-6]);
    }
  }
});

test("bat first sets the actual chase, swaps roles and reserves Rematch for the second innings",()=>{
  const first=score(Array(12).fill({runs:4,out:false}),2,"Batting");
  const opening={runs:first.runs,lost:first.lost,deliveries:12};
  assert.equal(currentRole("Batting",opening),"Bowling");
  assert.equal(currentRole("Bowling",opening),"Batting");
  assert.equal(currentRole("Batting",null),"Batting");
  const chase=score([],2,"Bowling",opening);
  assert.equal(chase.target,49);
  assert.equal(chase.remaining,12);
  assert.equal(chase.lost,0);
  assert.equal(chase.complete,false);
  const sixes=Array(12).fill({runs:6,out:false});
  assert.equal(score(sixes.slice(0,9),2,"Bowling",opening).complete,false);
  assert.equal(score(sixes,2,"Bowling",opening).complete,true);
  assert.equal(score(sixes,2,"Bowling",opening).won,false);
});
