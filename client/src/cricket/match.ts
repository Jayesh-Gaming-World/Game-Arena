import { maxLives } from "../hardcore.ts";

export const rope = 58;
export const windup = 0.85;
export const swingTime = 0.12;
export type Stroke = "Drive" | "Loft";
export type Swing = { stroke: Stroke; at: number; aim?: number; power?: boolean };
export type Delivery = { speed: number; line: number; bounce: number; turn: number };
export type Result = {
  fielder?: number;
  caught?: {x:number;z:number;at:number};
  chase?: {x:number; z:number; pickup:number; release:number; arrival:number;
    end:1|-19; attempts:number; margin:number; reserve:boolean};
  runs: number; out: boolean; timing: string; direction: number;
  pace: number; lift: number; duration: number;
};
export type Play = { delivery: Delivery; time: number; swing?: Swing; result?: Result };

export function delivery(index: number, random = Math.random): Delivery {
  if (index === 0) return { speed: 96, line: 0, bounce: 0.72, turn: 0 };
  const spin = random() < 0.35;
  return {
    speed: Math.round((spin ? 76 : 99) + random() * (index < 6 ? 14 : 27)),
    line: (random() - 0.5) * 0.52,
    bounce: 0.62 + random() * 0.23,
    turn: spin ? (random() - 0.5) * 0.36 : 0,
  };
}

// Slow the incoming ball for touch controls. The meter marks swing start.
export const contact = (d: Delivery) => windup + 18 * 3.6 / d.speed * 1.65;
export const sweetSpot = (d: Delivery) => contact(d) - swingTime;

export function incoming(d: Delivery, time: number) {
  const t = Math.max(0, (time - windup) / (contact(d) - windup));
  const after = Math.max(0, (t - d.bounce) / (1 - d.bounce));
  const before = Math.min(1, t / d.bounce);
  const height = 0.29 + (0.85 - d.bounce) * 1.25;
  return {
    x: (d.line - d.turn) * t + d.turn * after + 0.63 * (1 - t),
    y: 0.06 + (1 - before) * (2.16 + before * 1.1) + after * (height + 0.1 - after * 0.1),
    z: 18 * (t - 1),
  };
}

// Zero points down the pitch. The bowler camera reverses both screen axes.
export function shotAngle(x:number, y:number, behind:boolean) {
  if (Math.hypot(x,y)<9) return undefined;
  return behind ? Math.atan2(x,-y) : Math.atan2(-x,y);
}

export type Field = [number,number][];

// Cover a boundary or a cluster of scoring shots in the same 40-degree sector.
export function coverGap(field:Field, balls:Result[]):Field {
  const last=balls[balls.length-1];
  if(!last?.runs || last.out || !field.length)return field;
  const nearby=balls.slice(-6).filter(b=>!b.out && b.runs>0 &&
    Math.cos(b.direction-last.direction)>=Math.cos(Math.PI/9));
  if(nearby.reduce((sum,b)=>sum+b.runs,0)<3)return field;
  const depth=last.runs>=4?46:31;
  const x=depth*Math.sin(last.direction),z=-depth*Math.cos(last.direction);
  const distances=field.map(([fx,fz])=>Math.hypot(x-fx,z-fz));
  const gap=Math.min(...distances);
  if(gap<6)return field;
  const mover=distances.indexOf(gap);
  return field.map((point,i)=>i===mover?[x,z]:point);
}

export function fieldPoint(x:number,z:number):[number,number] {
  const scale=(rope-1)/Math.max(rope-1,Math.hypot(x,z));
  return [x*scale,z*scale];
}

// The striker has to finish the stroke. The non-striker can back up earlier.
export function runningTimes(reserve:boolean, loft:boolean, error:number){
  const start=reserve ? .17 : .33+(loft ? .18 : 0)+Math.min(.15,Math.abs(error));
  const first=start+2.82;
  return {start,first,second:first+2.8};
}

export function chooseReturn(x:number,z:number,release:number,loft:boolean,error:number){
  const striker=runningTimes(false,loft,error);
  const partner=runningTimes(true,loft,error);
  function race(end:1|-19,attempts:number){
    const reserve=attempts===1?end===1:end===-19;
    const runner=reserve?partner:striker;
    const arrival=release+Math.hypot(x,z-end)/29;
    const margin=(attempts===1?runner.first:runner.second)-arrival;
    return {arrival,end,margin,reserve,attempts};
  }
  for(const attempts of [2,1]){
    const keeper=race(1,attempts),bowler=race(-19,attempts);
    const best=keeper.margin>bowler.margin?keeper:bowler;
    if(best.margin<=.32)return best;
  }
  // Both batters turn back when the field closes too quickly.
  return {...race(z< -9?-19:1,1),attempts:0};
}

export function runnerMotion(play:Play,reserve:boolean){
  const r=play.result;
  if(!r?.pace||r.runs===6)return;
  const c=r.chase;
  const {start,first,second}=runningTimes(reserve,play.swing?.stroke==="Loft",
    (play.swing?.at??0)-sweetSpot(play.delivery));
  const t=Math.min(fieldTime(play),c?.arrival??r.caught?.at??Infinity);
  if(t<=start)return;
  const attempts=c?.attempts??1;
  const turn=attempts===0?Math.min(.83,(c!.arrival+start)/2):first;
  const returning=attempts!==1&&t>turn;
  const progress=attempts===0?(returning?Math.max(0,2*turn-t-start):t-start)/(first-start)
    :returning?Math.max(0,1-(t-first)/(second-first)):Math.min(1,(t-start)/(first-start));
  return {progress,returning,t};
}
export function fieldTime(play:Play){
  return (play.time-contact(play.delivery))*1.65;
}

/** Largest simulation step per frame, so a slow frame cannot skip past the shot. */
export const maxDeliveryStep=.05;
// Once a solo bowler has released the ball, no timing input remains. Allow
// bounded catch-up at low frame rates while leaving the timing window intact.
export const maxReleasedDeliveryStep=.25;
/**
 * Advance a live delivery clock by one frame. While a modal blocks the game
 * (Feedback, Settings, the loading screen, ...) the clock is frozen, so the
 * bowler's run-up, the ball, the shot-timing meter and the result all wait.
 */
export function advanceDelivery(time:number,dt:number,paused:boolean,releasedSoloBowling=false){
  return paused?time:time+Math.min(releasedSoloBowling?maxReleasedDeliveryStep:maxDeliveryStep,dt);
}

export const decisionDelay=1.65;
export function catchAngle(elapsed:number){
  return Math.PI/2+Math.min(1,Math.max(0,(elapsed-.18)/.62))*1.02;
}

export function resolve(d: Delivery, swing?: Swing, field?:Field): Result {
  const error = swing ? swing.at - sweetSpot(d) : 1;
  const loft = swing?.stroke === "Loft";
  const accuracy = 1 - Math.abs(error) / (loft ? 0.14 : 0.21);
  const timing = !swing ? "No shot" : Math.abs(error) <= 0.045 ? "Perfect" : error < 0 ? "Early" : "Late";
  if (accuracy <= 0) {
    const atStumps = incoming(d, contact(d) + (contact(d) - windup) / 18);
    return { runs: 0, out: Math.abs(atStumps.x) < 0.16 && atStumps.y < 0.79,
      timing, direction: 0, pace: 0, lift: 0, duration: 0.92 };
  }
  const direction = swing?.aim ?? Math.max(-1.2, Math.min(1.2, error * 5 + d.line * 2.3));
  // The Power Bat boost sends a timed shot off the bat harder.
  const pace = (9 + 17 * accuracy) * (swing?.power ? 1.2 : 1);
  const lift = loft ? 6 + 13 * accuracy : 1.4 + accuracy;
  const height = incoming(d, contact(d)).y;
  const airborne = (lift + Math.sqrt(lift * lift + 19.62 * height)) / 9.81;
  const carry = pace * airborne;
  const distance = carry + pace * pace / 10;
  const runs = carry >= rope ? 6 : distance >= rope ? 4 : distance >= 30 ? 2 : distance >= 14 ? 1 : 0;
  const rollTime = (pace - Math.sqrt(Math.max(0, pace * pace - 10 * (rope - carry)))) / 5;
  const duration = (carry >= rope ? rope / pace : airborne + rollTime) / 1.65 + 0.55;
  const result:Result={ runs, out: false, timing, direction, pace, lift, duration };
  // Intersect the descending arc with the hands before the first bounce.
  if(loft && field?.length){
    const at=(lift+Math.sqrt(lift*lift+19.62*(height-1.43)))/9.81;
    const range=pace*at;
    const x=incoming(d,contact(d)).x+Math.sin(direction)*(range+.73);
    const z=-Math.cos(direction)*(range+.73);
    if(at<airborne && range<rope && Math.hypot(x,z)<rope){
      const gaps=field.map(([fx,fz])=>Math.hypot(x-fx,z-fz));
      const gap=Math.min(...gaps);
      if(gap<=6.8*(at-.32)){
        return {...result,caught:{x,z,at},fielder:gaps.indexOf(gap)+1,
          runs:0,out:true,duration:(at+decisionDelay)/1.65+1.1};
      }
    }
  }
  // Times below are simulated seconds from contact, before playback acceleration.
  if(field?.length && carry<rope){
    const start=incoming(d,contact(d)).x;
    const dx=Math.sin(direction),dz=-Math.cos(direction);
    for(let step=0;step<=500;step++){
      const pickup=airborne+step*.025;
      const roll=Math.min(pickup-airborne,pace/5);
      const range=carry+pace*roll-2.5*roll*roll;
      if(range>=rope)break;
      const x=start+dx*range,z=dz*range;
      let nearest=Infinity;
      let index=0;
      field.forEach(([fx,fz],i)=>{
        const gap=Math.hypot(x-fx,z-fz);
        if(gap<nearest){nearest=gap;index=i;}
      });
      if(nearest>Math.max(0,pickup-.22)*6.8+.4)continue;
      const release=pickup+.52;
      const race=chooseReturn(x,z,release,loft,error);
      result.out=race.attempts>0 && race.margin>0;
      result.runs=race.attempts-Number(result.out);
      result.chase={x,z,pickup,release,...race};
      result.fielder=index+1;
      result.duration=race.arrival/1.65+.75;
      break;
    }
  }
  return result;
}

export function position(play: Play) {
  const { delivery: d, result: r, time } = play;
  const hit = contact(d);
  if (!r?.pace) return incoming(d, Math.min(time, hit + 0.2));
  const t = Math.max(0,fieldTime(play));
  if(r.caught && t>=r.caught.at){
    const angle=catchAngle(t-r.caught.at);
    const reach=.73*Math.sin(angle);
    return {x:r.caught.x-reach*Math.sin(r.direction),y:1.43-.73*Math.cos(angle),
      z:r.caught.z+reach*Math.cos(r.direction)};
  }
  const c=r.chase;
  if(c && t>=c.pickup){
    const lift=Math.min(1,(t-c.pickup)/(c.release-c.pickup));
    const flight=c.arrival-c.release;
    const u=flight>0?Math.max(0,Math.min(1,(t-c.release)/flight)):1;
    return {x:c.x*(1-u),z:c.z+(c.end-c.z)*u,
      y:.12+1.73*lift-.98*u+4.905*flight*flight*u*(1-u)};
  }
  const start = incoming(d, hit);
  const air = (r.lift + Math.sqrt(r.lift ** 2 + 19.62 * start.y)) / 9.81;
  const ground = Math.max(0, t - air);
  const rolling = Math.min(ground, r.pace / 5);
  const range = Math.min(65, r.pace * (Math.min(t, air) + rolling) - 2.5 * rolling ** 2);
  return {
    x: start.x + Math.sin(r.direction) * range,
    y: ground ? 0.06 + 0.32 * Math.abs(Math.sin(ground * 10)) * Math.exp(-ground * 2) :
      Math.max(0.06, start.y + r.lift * t - 4.905 * t * t),
    z: -Math.cos(r.direction) * range,
  };
}

export type Role = "Batting" | "Bowling";
export type Overs = 2 | 4 | 6;
export type Variation = "Pace" | "Yorker" | "Spin";

export type Innings = {runs:number; lost:number; deliveries:number};

export function currentRole(first:Role, opening:Innings|null):Role {
  if (!opening) return first;
  return first==="Batting" ? "Bowling" : "Batting";
}

export function score(results: Result[], overs: Overs | 1, role: Role, opening:Innings|null=null, hardcore=false) {
  const runs = results.reduce((n, r) => n + r.runs, 0);
  const lost = results.filter(r => r.out).length;
  const target = opening ? opening.runs + 1 : null;
  const remaining = overs * 6 - results.length;
  // Hardcore gives your side a single wicket; the computer keeps all ten.
  const wickets = maxLives(10, hardcore && role === "Batting");
  const chased = target !== null && runs >= target;
  const done = lost >= wickets || remaining <= 0;
  const complete = done && opening !== null;
  const tie = complete && runs === opening.runs;
  const won = complete && !tie && (role === "Batting" ? chased : !chased);
  return { runs, lost, target, remaining, wickets, won, tie, done, complete };
}

export const release = 0.68;
export function bowl(variation: Variation, line: number, at: number): Delivery {
  const error = at - release;
  const spin = variation === "Spin";
  const accuracy = Math.max(0, 1 - Math.abs(error) * 3);
  return {
    speed: Math.round((spin ? 73 : 101) + (spin ? 13 : 36) * accuracy),
    bounce: variation === "Yorker" ? 0.88 : spin ? 0.65 : 0.74,
    turn: spin ? (line > 0 ? -0.19 : 0.19) : 0,
    line: line * 0.105 + error * 0.52,
  };
}

// Online cricket relays controls in alternating delivery / shot pairs.
// Round once on input. Both seats replay the same recorded choices.
export const variations: Variation[] = ["Pace", "Yorker", "Spin"];
const autoAim = 4000;
export function releaseEvent(variation: Variation, line: number, at: number) {
  return [variations.indexOf(variation), line, Math.round(Math.min(windup, at) * 1000)];
}

export function strokeEvent(stroke?: Stroke, at = 0, aim?: number) {
  return [
    stroke === "Loft" ? 2 : stroke === "Drive" ? 1 : 0,
    Math.round(at * 1000),
    aim === undefined ? autoAim : Math.round(aim * 1000),
  ];
}

export function onlineBall([variation, line, ms]: number[], reply?: number[]): Play {
  const play: Play = { delivery: bowl(variations[variation], line, ms / 1000), time: 0 };
  if (reply?.[0]) {
    play.swing = {
      stroke: reply[0] === 2 ? "Loft" : "Drive",
      at: reply[1] / 1000,
      aim: reply[2] === autoAim ? undefined : reply[2] / 1000,
    };
  }
  return play;
}

// A batter learns repeated deliveries. Well-timed changes of pace widen its error.
export function computer(d: Delivery, at: number, streak: number, random = Math.random): Swing {
  const control = Math.max(0, 1 - Math.abs(at - release) * 4);
  const difficulty = control * (0.16 + Math.abs(d.turn) * 0.32 + Math.abs(d.line) * 0.47)
    / (1 + streak * 0.35);
  const offset = (random() * 2 - 1) * (0.093 + difficulty);
  return { stroke: random() < 0.45 ? "Loft" : "Drive", at: sweetSpot(d) + offset };
}

export function ballsLeft(balls: number) {
  return balls + (balls === 1 ? " ball left" : " balls left");
}

export function currentOver(results:Result[],done:boolean){
  const index=Math.floor(Math.max(0,results.length-(done?1:0))/6);
  const balls=Array.from({length:6},(_,i)=>results[index*6+i]??null);
  return {number:index+1,balls};
}

export function formatOvers(balls:number){
  return Math.floor(balls/6)+"."+balls%6;
}

export function playerFigures(results:Result[],bowlerForOver:(over:number)=>number,showLast:boolean){
  const batting=Array.from({length:11},()=>({runs:0,balls:0}));
  const status:string[]=batting.map((_,i)=>i<2?"Not out":"Did not bat");
  const bowling=Array.from({length:11},()=>({wickets:0,balls:0}));
  let striker=0,other=1,unused=2;
  const current=showLast&&results.length?results.length-1:results.length;
  results.forEach((r,i)=>{
    const bat=batting[striker];
    const figures=bowling[bowlerForOver(Math.floor(i/6))];
    bat.balls++;
    bat.runs+=r.runs;
    figures.balls++;
    if(r.out&&!r.chase)figures.wickets++;
    if(r.out){
      const dismissed=r.chase?.reserve?other:striker;
      status[dismissed]=r.chase?"Run out":r.caught?"Caught":"Bowled";
      if(unused<11 && i+1<results.length)status[unused]="Not out";
    }
    // Show the players who just contested the ball until the next delivery starts.
    if(i===current)return;
    if((r.chase?.attempts??r.runs)%2)[striker,other]=[other,striker];
    if(r.out){
      if(r.chase?.end===-19)other=unused++;
      else striker=unused++;
    }
    if((i+1)%6===0)[striker,other]=[other,striker];
  });
  const over=Math.floor(current/6);
  const bowler=bowlerForOver(over);
  const card=batting.map((figures,i)=>({...figures,status:status[i]}));
  return {card,striker,other,bowler,over,bat:batting[striker],figures:bowling[bowler]};
}
