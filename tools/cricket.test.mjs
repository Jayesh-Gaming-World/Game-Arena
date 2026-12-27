import {test} from "node:test";
import assert from "node:assert/strict";
import {teams,lineup,opponent} from "../client/src/cricket/teams.ts";
import {advanceDelivery,decisionDelay,fieldTime,maxDeliveryStep,playerFigures,formatOvers,coverGap,chooseReturn,runnerMotion,fieldPoint,shotAngle,currentRole,bowl,contact,computer,delivery,position,release,resolve,score,sweetSpot,rope} from "../client/src/cricket/match.ts";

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

import {currentOver} from "../client/src/cricket/match.ts";

test("six fours still leave a second six-ball over before Rematch",()=>{
  for(const role of ["Batting","Bowling"]){
    const deliveries=Array.from({length:12},(_,i)=>({runs:i<6?4:1,out:false}));
    for(let i=6;i<=12;i++){
      const played=deliveries.slice(0,i);
      const game=score(played,2,role);
      assert.equal(game.remaining,12-i);
      assert.equal(game.done,i===12);
      const over=currentOver(played,game.done);
      assert.equal(over.number,2);
      assert.equal(over.balls.length,6);
      assert.deepEqual(over.balls.filter(Boolean),played.slice(6));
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

test("manual aim covers the full circle in both views for drives and lofts",()=>{
  const d=delivery(0);
  for(const behind of [true,false]){
    assert.equal(shotAngle(0,0,behind),undefined);
    for(const stroke of ["Drive","Loft"]){
      for(let i=0;i<24;i++){
        const x=Math.sin(i*Math.PI/12),y=-Math.cos(i*Math.PI/12);
        const aim=shotAngle(x*32,y*32,behind);
        const result=resolve(d,{stroke,at:sweetSpot(d),aim});
        const p=position({delivery:d,time:contact(d)+.2,result});
        const sign=behind?1:-1;
        const dx=p.x-position({delivery:d,time:contact(d)}).x;
        assert.ok((dx*x+p.z*y)*sign>0);
        assert.ok(Math.abs(dx*y-p.z*x)<1e-6);
      }
    }
  }
});

test("field placements stay inside the rope and nearest ground stop saves runs",()=>{
  assert.deepEqual(fieldPoint(10,-20),[10,-20]);
  assert.ok(Math.hypot(...fieldPoint(100,80))<rope);
  const d=delivery(0), at=sweetSpot(d);
  const swing={stroke:"Drive",at,aim:0};
  const field=[[0,-45],[0,-24]];
  const result=resolve(d,swing,field);
  assert.equal(result.fielder,2);
  assert.equal(result.runs,0);
  assert.ok(result.chase.z>-24 && result.chase.z<0);
  assert.equal(result.chase.end,-19);
  assert.equal(resolve(d,swing,[[0,-56]]).runs,1);
  assert.equal(resolve(d,swing,[[35,-24],[0,-5]]).runs,4);
  assert.equal(resolve(d,{...swing,stroke:"Loft"},field).runs,6);
});

test("returns beat the first run at either wicket and finish at the bails",()=>{
  const d=delivery(0);
  for(const [aim,z,end] of [[0,-50,-19],[Math.PI,41,1]]){
    const result=resolve(d,{stroke:"Drive",at:sweetSpot(d),aim},[[0,z]]);
    const c=result.chase;
    assert.equal(c.end,end);
    assert.equal(result.out,true);
    assert.equal(result.runs,0);
    const at=t=>position({delivery:d,result,time:contact(d)+t/1.65});
    assert.ok(at(c.pickup).y<.5);
    assert.ok(at(c.release).y>1.7);
    assert.ok(Math.abs(at(c.arrival).z-end)<1e-6);
    assert.ok(at((c.release+c.arrival)/2).y>1);
    assert.ok(result.duration>c.arrival/1.65);
  }
});

test("a second-run dismissal banks one run and a late throw allows two",()=>{
  const d=delivery(0);
  const swing={stroke:"Drive",at:sweetSpot(d)+.16,aim:Math.PI};
  const out=resolve(d,swing,[[0,54]]);
  assert.equal(out.out,true);
  assert.equal(out.runs,1);
  assert.equal(score([out],2,"Bowling").lost,1);
  const safe=resolve(d,swing,[[0,57]]);
  assert.equal(safe.out,false);
  assert.equal(safe.runs,2);
});

test("the slower runner can make the farther wicket the better throw",()=>{
  // At z=-8 the keeper is nearer but the striker is late at the far end.
  const single=chooseReturn(0,-8,2.7,false,0);
  assert.equal(single.attempts,1);
  assert.equal(single.end,-19);
  assert.equal(single.reserve,false);
  assert.ok(single.margin>0);
  assert.ok(2.7+9/29>2.99);
  // On the return run the striker now heads for the keeper.
  const second=chooseReturn(0,-10,5.5,false,0);
  assert.equal(second.attempts,2);
  assert.equal(second.end,1);
  assert.equal(second.reserve,false);
  assert.ok(second.margin>0);
});

test("the animated runner is short only when the return wins the race",()=>{
  const d=delivery(0);
  const swing={stroke:"Drive",at:sweetSpot(d),aim:Math.PI};
  for(const z of [41,42]){
    const result=resolve(d,swing,[[0,z]]);
    const play={delivery:d,result,swing,time:contact(d)+.25/1.65};
    assert.ok(runnerMotion(play,true).progress>0);
    assert.equal(runnerMotion(play,false),undefined);
    play.time=contact(d)+result.duration;
    assert.equal(result.chase.end,1);
    assert.equal(result.out,z===41);
    assert.equal(runnerMotion(play,true).progress<1,result.out);
  }
});

test("a reachable loft is caught in midair, held up for appeal and scores one wicket",()=>{
  const d=delivery(0);
  const swing={stroke:"Loft",at:sweetSpot(d)+.08,aim:0};
  const result=resolve(d,swing,[[12,-40],[0,-40]]);
  assert.equal(result.fielder,2);
  assert.equal(result.out,true);
  assert.equal(result.runs,0);
  assert.equal(result.chase,undefined);
  assert.equal(score([result],2,"Bowling").lost,1);
  const at=t=>position({delivery:d,result,swing,time:contact(d)+t/1.65});
  const caught=at(result.caught.at);
  assert.ok(at(result.caught.at-.01).y>caught.y);
  assert.ok(Math.abs(caught.y-1.43)<1e-6);
  assert.ok(at(result.duration*1.65).y>2);
});

test("a bounced loft is fielded normally and an overhead six clears the field",()=>{
  const d=delivery(0);
  const field=[[0,-40]];
  const bounced=resolve(d,{stroke:"Loft",at:sweetSpot(d)+.1,aim:0},field);
  assert.equal(bounced.caught,undefined);
  assert.ok(bounced.chase);
  assert.equal(bounced.out,false);
  const six=resolve(d,{stroke:"Loft",at:sweetSpot(d),aim:0},field);
  assert.equal(six.caught,undefined);
  assert.equal(six.runs,6);
});

test("covering a boundary moves one player and stops a repeat drive",()=>{
  const field=[[-27,20],[12,22],[32,-15]];
  const d=delivery(0), swing={stroke:"Drive",aim:0,at:sweetSpot(d)};
  const four=resolve(d,swing,field);
  assert.equal(four.runs,4);
  const moved=coverGap(field,[four]);
  assert.equal(moved.filter((p,i)=>p!==field[i]).length,1);
  assert.deepEqual(moved[2],[0,-46]);
  assert.equal(resolve(d,swing,moved).runs,0);
  assert.equal(coverGap(moved,[four]),moved);
  assert.deepEqual(field[2],[32,-15]);
});

test("only recent scoring in the same gap triggers a shift, including across ±π",()=>{
  const field=[[30,0],[-30,0]];
  const one={runs:1,out:false,direction:Math.PI-.05};
  const two={runs:2,out:false,direction:-Math.PI+.05};
  const dot={...one,runs:0};
  assert.equal(coverGap(field,[two]),field);
  assert.equal(coverGap(field,[one,{...two,direction:0}]),field);
  assert.equal(coverGap(field,[one,...Array(5).fill(dot),two]),field);
  assert.equal(coverGap(field,[one,two,dot]),field);
  assert.equal(coverGap(field,[one,{...two,out:true}]),field);
  assert.notEqual(coverGap(field,[one,two]),field);
});

test("player figures follow strike while the result shows the last ball's players",()=>{
  const balls=[{runs:4},{runs:1}];
  const rotation=over=>over%2;
  assert.deepEqual(playerFigures(balls,rotation,true).bat,{runs:5,balls:2});
  assert.deepEqual(playerFigures(balls,rotation,false).bat,{runs:0,balls:0});
  balls.push({runs:1},{runs:0},{runs:2},{runs:0});
  const end=playerFigures(balls,rotation,true);
  assert.deepEqual(end.bat,{runs:7,balls:5});
  assert.equal(formatOvers(end.figures.balls),"1.0");
  const next=playerFigures(balls,rotation,false);
  assert.deepEqual(next.bat,{runs:1,balls:1});
  assert.equal(next.bowler,1);
  assert.equal(next.figures.balls,0);
});

test("returning bowler has 2.2 overs after 14 balls, excluding run-outs from wickets",()=>{
  const balls=Array.from({length:26},()=>({runs:0,out:false}));
  balls[1]={runs:0,out:true};
  balls[12]={runs:0,out:true,caught:{}};
  balls[25]={runs:0,out:true,chase:{attempts:1,end:1}};
  const {figures}=playerFigures(balls,over=>over%2,true);
  assert.equal(formatOvers(figures.balls),"2.2");
  assert.equal(figures.wickets,2);
});

test("four-over scoreboard advances one six-ball row and retains the final over",()=>{
  for(let n=0;n<=24;n++){
    const played=Array.from({length:n},(_,i)=>({runs:i%5,out:false}));
    const row=currentOver(played,n===24);
    assert.equal(row.number,Math.min(4,1+Math.floor(n/6)));
    assert.equal(row.balls.length,6);
    assert.deepEqual(row.balls.filter(Boolean),played.slice((row.number-1)*6));
  }
});

test("batting card lists eleven, including a non-striker run-out and unused players",()=>{
  const balls=[{runs:4},{runs:0,out:true,chase:{reserve:true,end:1,attempts:1}},
    {runs:2},{runs:0,out:true,caught:{}},{runs:0,out:true}];
  const {card}=playerFigures(balls,()=>0,true);
  assert.equal(card.length,11);
  assert.deepEqual(card[0],{runs:4,balls:2,status:"Not out"});
  assert.deepEqual(card[1],{runs:0,balls:0,status:"Run out"});
  assert.deepEqual(card[2],{runs:2,balls:2,status:"Caught"});
  assert.deepEqual(card[3],{runs:0,balls:1,status:"Bowled"});
  assert.equal(card[4].status,"Did not bat");
});

// Feedback #173: maintain the shot/release clock, but avoid one-minute locked
// solo bowling deliveries on a 1.2Hz renderer.
test("a released solo bowling delivery resolves within 45 seconds at 1.2Hz",()=>{
  const at=.05, dt=1/1.2, d=bowl("Pace",0,at);
  const swing=computer(d,at,0,()=>.5);
  let time=at, elapsed=0, result;
  while(elapsed<120){
    time=advanceDelivery(time,dt,false,true);
    elapsed+=dt;
    if(time>=contact(d)&&!result)result=resolve(d,swing);
    if(result&&time>=contact(d)+result.duration)break;
  }
  assert(elapsed<=45,"Locked delivery exceeded 45 seconds: "+elapsed);
  assert.deepEqual(result,resolve(d,swing),"Catch-up must not change the ball outcome");
});

test("released solo bowling catch-up is bounded and leaves input, normal cadence and pause unchanged",()=>{
  const time=.05, slow=1/1.2;
  assert.equal(advanceDelivery(time,slow,false),time+maxDeliveryStep);
  assert.equal(advanceDelivery(time,slow,false,false),time+maxDeliveryStep);
  assert.equal(advanceDelivery(time,.016,false,true),time+.016);
  assert.equal(advanceDelivery(time,slow,true,true),time);
  const releasedStep=advanceDelivery(time,slow,false,true)-time;
  assert(releasedStep>maxDeliveryStep&&releasedStep<=.25+1e-9,"Released solo catch-up must stay capped at 250ms");
  assert(releasedStep*1.65<decisionDelay,"Catch-up must not skip the whole appeal window");
  const d=delivery(0), swing={stroke:"Loft",at:sweetSpot(d)+.08,aim:0};
  const result=resolve(d,swing,[[12,-40],[0,-40]]);
  assert(result.caught);
  let appeal=false,decision=false;
  const play={delivery:d,result,swing,time:contact(d)};
  while(play.time<contact(d)+result.duration){
    play.time=advanceDelivery(play.time,slow,false,true);
    const t=fieldTime(play);
    if(t>=result.caught.at&&t<result.caught.at+decisionDelay)appeal=true;
    if(t>=result.caught.at+decisionDelay&&play.time<contact(d)+result.duration)decision=true;
  }
  assert(appeal&&decision,"Low-FPS catch-up must sample both appeal and decision");
  assert.equal(score([result],2,"Bowling").lost,1);
});
