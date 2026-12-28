// Lumen Bay: deterministic, real-time third-person navigation and repair rules.
// One authored map cell is four world metres; the same map drives collision and art.
export const EMBER_CELL = 4;
const RADIUS = 0.38;
export const REPAIR_RANGE = 2.8;
const CHARGE_RANGE = 2.6;
export const WALK_SPEED = 4.6;
export const SPRINT_SPEED = 7.2;
export type EmberPoint = Readonly<{x:number;z:number}>;
export type EmberRepair = EmberPoint & Readonly<{id:number; name:string; energy:number; duration:number}>;
export type EmberLevel = Readonly<{
  name:string; theme:"harbor"|"tram"|"hospital"|"pumps"|"grid";
  rows:readonly string[]; start:EmberPoint; repairs:readonly EmberRepair[];
  chargers:readonly EmberPoint[]; hazards:readonly EmberPoint[]; initialPower:number;
}>;
export type EmberInput = Readonly<{x:number;z:number;sprint:boolean;interact:boolean}>;
export type EmberState = Readonly<{
  x:number;z:number;heading:number; health:number;power:number;stamina:number;
  repaired:readonly number[];repairing:number|null;repairProgress:number;
  moving:boolean; sprinting:boolean; elapsed:number;status:"playing"|"won"|"lost";notice:string
}>;
export const EMBER_IDLE:EmberInput = {x:0,z:0,sprint:false,interact:false};
export function cellPoint(rows:readonly string[],col:number,row:number): EmberPoint {
  return {x:(col-(rows[0].length-1)/2)*EMBER_CELL,z:(row-(rows.length-1)/2)*EMBER_CELL};
}
function authored(name:string,theme:EmberLevel["theme"],rows:readonly string[],names:readonly string[],initialPower:number):EmberLevel {
  const repairs:EmberRepair[]=[], chargers:EmberPoint[]=[],hazards:EmberPoint[]=[];
  let start:EmberPoint|null=null;
  for (let row=0;row<rows.length;row++) {
    if(rows[row].length!==rows[0].length) throw new Error("Ember map rows must have equal length");
    for(let col=0;col<rows[row].length;col++){
      const p=cellPoint(rows,col,row), symbol=rows[row][col];
      if(symbol==="R"){
        const id=repairs.length;
        repairs.push({...p,id,name:names[id],energy:12+Math.min(5,id),duration:.8+Math.min(.5,id*.12)});
      }else if(symbol==="S"){
        if(start) throw new Error("Duplicate Ember start");
        start=p;
      }else if(symbol==="C") chargers.push(p);
      else if(symbol==="!") hazards.push(p);
      else if(symbol!=="."&&symbol!=="#") throw new Error("Unknown Ember map tile");
    }
  }
  if(!start||repairs.length!==names.length||!repairs.length||!chargers.length) throw new Error("Incomplete Ember mission");
  return {name,theme,rows,start,repairs,chargers,hazards,initialPower};
}
export const EMBER_LEVELS = [
  authored("The silent harbor","harbor",[
    "#############",
    "#...#...#...#",
    "#...#...#...#",
    "#...........#",
    "#.#.......#.#",
    "#.#.......#.#",
    "#...#...#...#",
    "#....R......#",
    "#..C........#",
    "#....S......#",
    "#############",
  ],["Harbor beacon"],85),
  authored("Last tram home","tram",[
    "#############",
    "#..R..#.....#",
    "#.....#..R..#",
    "#.#...#.....#",
    "#.#...#.....#",
    "#.....!.....#",
    "#.##.....##.#",
    "#.....C.....#",
    "#..#.....#..#",
    "#.....S.....#",
    "#############",
  ],["West tram platform","East tram platform"],75),
  authored("Lights of Mercy","hospital",[
    "#############",
    "#R....#....R#",
    "#.##..#..##.#",
    "#.....#.....#",
    "#...!....C..#",
    "###..#.#..###",
    "#...........#",
    "#..R..#.....#",
    "#.##.....##.#",
    "#.....S.....#",
    "#############",
  ],["Pharmacy","Rooftop relay","Emergency ward"],65),
  authored("River of brass","pumps",[
    "#############",
    "#..R.....R..#",
    "#..#..!..#..#",
    "#..#.....#..#",
    "#...##.##...#",
    "#.!....C..!.#",
    "#...##.##...#",
    "#..#.....#..#",
    "#..R.....R..#",
    "#.....S.....#",
    "#############",
  ],["North pump","East pump","Lower pump","Canal relay"],55),
  authored("The heart of Lumen Bay","grid",[
    "#############",
    "#R.........R#",
    "#..#..!..#..#",
    "#..#.....#..#",
    "#....###....#",
    "#R....C....R#",
    "#....###....#",
    "#..#.....#..#",
    "#..!.....!..#",
    "#.....R....S#",
    "#############",
  ],["Northwest switchgear","Northeast transformer","Western feeder","Eastern feeder","City core"],60),
] as const;

export function tileAt(level:EmberLevel,x:number,z:number):string {
  const col=Math.floor(x/EMBER_CELL+(level.rows[0].length-1)/2+.5);
  const row=Math.floor(z/EMBER_CELL+(level.rows.length-1)/2+.5);
  return level.rows[row]?.[col]??"#";
}
export const emberDistance=(a:EmberPoint,b:EmberPoint)=>Math.hypot(a.x-b.x,a.z-b.z);
export function canWalk(level:EmberLevel,x:number,z:number,radius=RADIUS):boolean {
  if(!Number.isFinite(x)||!Number.isFinite(z)) return false;
  // Circle bounded by a four-corner square; axis-wise motion slides along barriers.
  if(tileAt(level,x-radius,z-radius)==="#"||tileAt(level,x+radius,z-radius)==="#"||
    tileAt(level,x-radius,z+radius)==="#"||tileAt(level,x+radius,z+radius)==="#") return false;
  const repairRadius=(radius+.72)**2,chargeRadius=(radius+.62)**2;
  for(const p of level.repairs)if((p.x-x)**2+(p.z-z)**2<repairRadius)return false;
  for(const p of level.chargers)if((p.x-x)**2+(p.z-z)**2<chargeRadius)return false;
  return true;
}
export function nextEmberRepair(level:EmberLevel,state:EmberState,x=state.x,z=state.z):EmberRepair|undefined {
  let nearest:EmberRepair|undefined, distance=Infinity;
  for(const task of level.repairs){
    if(state.repaired.includes(task.id)) continue;
    const d=Math.hypot(task.x-x,task.z-z);
    if(d<distance){distance=d;nearest=task}
  }
  return nearest;
}
export function startEmber(level:EmberLevel):EmberState {
  return {...level.start,heading:0,health:100,power:level.initialPower,stamina:100,repaired:[],repairing:null,
    repairProgress:0,moving:false,sprinting:false,elapsed:0,status:"playing",notice:"Follow the amber marker. Hold Repair near a fallen power station."};
}
const cap=(value:number,max:number)=>Math.max(0,Math.min(max,value));
export function stepEmber(level:EmberLevel,state:EmberState,input:EmberInput,seconds:number):EmberState {
  if(state.status!=="playing"||!Number.isFinite(seconds)||seconds<=0) return state;
  // Never resume a hidden/paused tab with a giant catch-up step.
  const dt=Math.min(.1,seconds);
  const dx=Number.isFinite(input.x)?Math.max(-1,Math.min(1,input.x)):0, dz=Number.isFinite(input.z)?Math.max(-1,Math.min(1,input.z)):0;
  const length=Math.hypot(dx,dz),moving=length>0&&!input.interact;
  const sprinting=moving&&input.sprint&&state.stamina>1;
  const speed=sprinting?SPRINT_SPEED:WALK_SPEED;
  let {x,z,heading,health,power,stamina,repaired,repairing,repairProgress}=state;
  let notice=state.notice;
  if(moving){
    const vx=dx/length*speed*dt,vz=dz/length*speed*dt;
    // Clamp both axes independently; small steps cannot tunnel through buildings or machines.
    if(canWalk(level,x+vx,z)) x+=vx;
    if(canWalk(level,x,z+vz)) z+=vz;
    heading=Math.atan2(-dx,-dz);
  }
  stamina=cap(stamina+(sprinting?-29:input.sprint&&moving?0:17)*dt,100);
  if(level.hazards.some(h=>Math.abs(h.x-x)<1.6&&Math.abs(h.z-z)<1.6)){
    health=cap(health-24*dt,100); power=cap(power-9*dt,100);
    notice="Live ground! Move clear of the sparking water.";
  }
  const charger=level.chargers.some(c=>Math.hypot(c.x-x,c.z-z)<=CHARGE_RANGE);
  if(charger&&!moving&&!input.interact&&power<100){
    power=cap(power+28*dt,100);notice="Charging tool at supply station.";
  }
  const target=nextEmberRepair(level,state,x,z);
  if(input.interact&&target&&emberDistance(target,{x,z})<=REPAIR_RANGE){
    if(power<target.energy){
      repairing=null;repairProgress=0;notice="Tool depleted. Use the green supply station to recharge.";
    }else{
      if(repairing!==target.id){repairing=target.id;repairProgress=0}
      repairProgress=Math.min(1,repairProgress+dt/target.duration);notice="Repairing "+target.name+"…";
      if(repairProgress>=1-1e-8){
        power=cap(power-target.energy,100);health=cap(health+10,100);
        repaired=[...repaired,target.id];repairing=null;repairProgress=0;notice=target.name+" restored. Follow the next marker.";
      }
    }
  }else if(repairing!==null||repairProgress>0){
    repairing=null;repairProgress=0;notice="Repair interrupted. Hold Repair until complete.";
  }else if(input.interact&&target){
    notice="Move closer to "+target.name+".";
  }
  const status=health<=0?"lost":repaired.length===level.repairs.length?"won":"playing";
  if(status==="lost") notice="The live ground overwhelmed Nia. Restart the chapter and follow a safer route.";
  if(status==="won") notice="All repair stations are powered. District restored!";
  return {x,z,heading,health,power,stamina,repaired,repairing,repairProgress,moving,sprinting,elapsed:state.elapsed+dt,status,notice};
}

// Coarse route for the in-world breadcrumb markers and minimap; avoid live ground
// where possible. Movement itself remains fully continuous, never snapped to this route.
export function emberRoute(level:EmberLevel,from:EmberPoint,to:EmberPoint):EmberPoint[] {
  const width=level.rows[0].length,height=level.rows.length;
  const col=(x:number)=>Math.round(x/EMBER_CELL+(width-1)/2);
  const row=(z:number)=>Math.round(z/EMBER_CELL+(height-1)/2);
  const start=col(from.x)+row(from.z)*width,end=col(to.x)+row(to.z)*width;
  function find(avoidHazards:boolean):EmberPoint[] {
    const previous=new Map<number,number>([[start,-1]]), queue=[start];
    for(let i=0;i<queue.length;i++){
      const here=queue[i];if(here===end) break;
      const x=here%width,z=Math.floor(here/width);
      for(const [dx,dz] of [[0,-1],[-1,0],[1,0],[0,1]]){
        const nx=x+dx,nz=z+dz,tile=level.rows[nz]?.[nx],next=nx+nz*width;
        if(nx<0||nx>=width||!tile||tile==="#"||(avoidHazards&&tile==="!")||previous.has(next))continue;
        previous.set(next,here);queue.push(next);
      }
    }
    if(!previous.has(end))return [];
    const result:EmberPoint[]=[];
    for(let here=end;here!==start;here=previous.get(here)!) result.push(cellPoint(level.rows,here%width,Math.floor(here/width)));
    return result.reverse();
  }
  const safe=find(true);
  return safe.length?safe:find(false);
}
