// Skybound Courier's deterministic real-time flight simulation. World coordinates:
// x = right, y = altitude above sea level, distance = along the route (scene -z).
// The renderer never decides collisions, checkpoint/landing outcomes or charge.
export type FlightControls = Readonly<{ steer: number; pitch: number; boost: boolean; brake: boolean }>;
export const neutralFlight: FlightControls = { steer: 0, pitch: 0, boost: false, brake: false };
export type FlightGate = Readonly<{ name:string; distance:number; x:number; y:number; width:number; height:number }>;
export type FlightHazard = Readonly<{ x:number; distance:number; width:number; depth:number; height:number; kind:"crane"|"spire"|"mast"|"tower" }>;
export type FlightLevel = Readonly<{
  name: string; destination: string; theme: "harbor" | "ridge" | "snow" | "storm" | "dawn";
  altitude: number; charge: number; wind: number; lift:number;
  gates: readonly FlightGate[]; runway: Readonly<{ distance:number; x:number; elevation:number; length:number; width:number }>;
}>;
const gate=(name:string,distance:number,x:number,y:number,width:number,height:number):FlightGate=>({name,distance,x,y,width,height});
export const SKYBOUND_LEVELS: readonly FlightLevel[] = [
  { name:"Coastal mail route", destination:"Beacon Dock", theme:"harbor", altitude:15, charge:100, wind:0, lift:0,
    gates:[gate("Harbor mouth",65,0,15,24,14),gate("Copper cranes",125,0,15,22,14),gate("Lower viaduct",185,0,14,21,12),gate("Beacon Dock approach",245,0,12,20,12)],
    runway:{distance:275,x:0,elevation:2,length:100,width:20}},
  { name:"Windward ridge", destination:"Weather station",theme:"ridge", altitude:19,charge:82,wind:0.9,lift:0.16,
    gates:[gate("Ridge approach",70,-8,19,21,13),gate("Thermal lift",135,-13,25,18,12),gate("Stone arch",200,-4,22,18,12),gate("Crosswind pass",270,10,19,17,12),gate("Valley floor",335,7,13,18,10),gate("Station approach",395,0,10,16,10)],
    runway:{distance:425,x:0,elevation:2,length:102,width:18}},
  { name:"The northern refuge", destination:"Frozen refuge",theme:"snow",altitude:22,charge:74,wind:-1.05,lift:-0.18,
    gates:[gate("Ice shelf",70,0,22,20,13),gate("Radio mast",135,13,26,18,12),gate("Snow squall",205,16,22,16,11),gate("Wind gap",270,0,26,16,11),gate("Ice cavern",345,-14,22,16,11),gate("Blue spire",415,-9,24,16,11),gate("Frozen lake",485,0,12,18,11)],
    runway:{distance:520,x:0,elevation:3,length:104,width:18}},
  { name:"Storm relay run",destination:"Relay station",theme:"storm",altitude:22,charge:66,wind:1.5,lift:-0.25,
    gates:[gate("Silent thunder",70,6,22,19,12),gate("Storm shelf",135,-8,16,16,11),gate("Pressure front",205,-15,21,16,11),gate("Turbine throat",275,-4,27,16,11),gate("Eye of the storm",345,10,27,16,11),gate("Storm spillway",415,16,17,15,11),gate("High cable",485,0,20,16,11),gate("Relay tower",555,0,12,17,11)],
    runway:{distance:595,x:0,elevation:3,length:100,width:18}},
  { name:"The sunrise ascent",destination:"Hospital Haven runway",theme:"dawn",altitude:18,charge:80,wind:1.25,lift:-0.14,
    gates:[gate("Dawn cliff",70,7,21,19,12),gate("Cloud vault",135,16,26,18,11),gate("Narrow spur",205,6,19,16,11),gate("Broken bridge",275,-12,17,16,11),gate("Radio crown",345,-20,25,16,11),gate("Lightning channel",415,-10,25,15,11),gate("Floodplain",485,7,18,16,10),gate("Sunrise ascent",555,19,28,16,11),gate("Haven gate",625,12,20,16,11),gate("Hospital approach",695,0,13,17,10)],
    runway:{distance:735,x:0,elevation:4,length:112,width:20}},
];
// Visible obstacles and collision volumes share these deterministic coordinates.
const hazardCache = new WeakMap<FlightLevel, readonly FlightHazard[]>();
export function routeHazards(level:FlightLevel):readonly FlightHazard[] {
  const cached=hazardCache.get(level);if(cached)return cached;
  const kind = level.theme==="harbor"?"crane":level.theme==="snow"||level.theme==="dawn"?"spire":level.theme==="storm"?"tower":"mast";
  const hazards: readonly FlightHazard[] = level.gates.flatMap((g,i)=> i%2===1 ? [{
    x:g.x+(i%4===1?1:-1)*(g.width/2+6),distance:g.distance-9,width:5,depth:7,height:g.y+2,kind,
  }] : []);
  hazardCache.set(level,hazards);return hazards;
}
export const MAX_CHARGE = 100;
export const CRUISE_SPEED = 24;
export const BRAKE_SPEED = 12;
export const BOOST_SPEED = 36;
export const FLIGHT_CEILING = 45;
export const FLIGHT_EDGE = 47;
export const LANDING_SPEED = 17;
export type FlightState = Readonly<{
  x:number; y:number; distance:number; speed:number; vx:number; vy:number; bank:number; tilt:number;
  charge:number; elapsed:number; checkpoint:number; status:"flying"|"landed"|"crashed"; reason:string;
}>;
export const startFlight=(level:FlightLevel):FlightState=>({
  x:0,y:level.altitude,distance:0,speed:CRUISE_SPEED,vx:0,vy:0,bank:0,tilt:0,
  charge:level.charge,elapsed:0,checkpoint:0,status:"flying",reason:"",
});
export const clamp=(value:number,lo:number,hi:number)=>Math.max(lo,Math.min(hi,value));
const approach=(from:number,to:number,rate:number,dt:number)=>from+(to-from)*(1-Math.exp(-rate*dt));
export const arrivalDistance=(level:FlightLevel)=>level.runway.distance+level.runway.length;
export const activeGate=(level:FlightLevel,state:FlightState)=>level.gates[state.checkpoint];
export function currentWind(level:FlightLevel, elapsed:number) {
  // Predictable gusts, not random per render frame; all missions replay identically.
  return level.wind*(0.78+0.22*Math.sin(elapsed*1.65)) + level.wind*0.27*Math.sin(elapsed*0.51);
}
export function advanceFlight(level:FlightLevel, current:FlightState, controls:FlightControls, delta:number):FlightState {
  if(current.status!=="flying"||!Number.isFinite(delta)||delta<=0)return current;
  const dt=Math.min(delta,0.075);
  const steer=clamp(Number.isFinite(controls.steer)?controls.steer:0,-1,1);
  const pitch=clamp(Number.isFinite(controls.pitch)?controls.pitch:0,-1,1);
  const boosting=controls.boost&&!controls.brake&&current.charge>1;
  const braking=controls.brake;
  const targetSpeed=braking?BRAKE_SPEED:boosting?BOOST_SPEED:CRUISE_SPEED;
  const elapsed=current.elapsed+dt;
  const speed=approach(current.speed,targetSpeed,2.4,dt);
  const vx=approach(current.vx,steer*(boosting?14:11)+currentWind(level,elapsed),4.0,dt);
  // Approach flaps coupled to brake reduce vertical response for a gentle touchdown.
  const vy=approach(current.vy,pitch*(braking?3.4:boosting?10:7)+level.lift*Math.sin(elapsed*1.4),4.4,dt);
  const x=current.x+vx*dt, y=current.y+vy*dt, distance=current.distance+speed*dt;
  const bank=approach(current.bank,-steer*0.56,5,dt),tilt=approach(current.tilt,pitch*0.19,5,dt);
  // Cruise/steering free; boosting and climbing cost charge. Descending regenerates.
  const charge=clamp(current.charge+dt*((pitch<-.05?(-pitch*1.8):0)-(pitch>0?pitch*.8:0)-(boosting?5.5:0)),0,MAX_CHARGE);
  let checkpoint=current.checkpoint;
  const next=():FlightState=>({x,y,distance,speed,vx,vy,bank,tilt,charge,elapsed,checkpoint,status:"flying",reason:""});
  const crash=(reason:string):FlightState=>({...next(),status:"crashed",reason});
  if(Math.abs(x)>FLIGHT_EDGE)return crash("The aircraft left the valley's safe flight corridor.");
  if(y>FLIGHT_CEILING)return crash("The aircraft entered unsafe airspace above the flight corridor.");
  for(const hazard of routeHazards(level)){
    if(Math.abs(x-hazard.x)<=hazard.width/2+0.65 && Math.abs(distance-hazard.distance)<=hazard.depth/2+1 && y<=hazard.height+0.8)
      return crash("Collision with a "+hazard.kind+". Stay within the marked flight corridor.");
  }
  // Evaluate aircraft position at the checkpoint plane rather than the end of the
  // frame. Prevents fast frames from tunnelling past gates or validating late inputs.
  const target=level.gates[checkpoint];
  if(target && distance>=target.distance){
    const fraction=clamp((target.distance-current.distance)/(distance-current.distance),0,1);
    const crossX=current.x+(x-current.x)*fraction, crossY=current.y+(y-current.y)*fraction;
    if(Math.abs(crossX-target.x)>target.width/2||Math.abs(crossY-target.y)>target.height/2)
      return crash("Missed "+target.name+". Fly through the marked checkpoint to keep your delivery route.");
    checkpoint++;
  }
  const runway=level.runway;
  const overRunway=distance>=runway.distance && distance<=arrivalDistance(level) && Math.abs(x-runway.x)<=runway.width/2;
  if(overRunway && y<=runway.elevation+2.2){
    if(checkpoint!==level.gates.length)return crash("All route checkpoints must be visited before landing.");
    if(speed>LANDING_SPEED||Math.abs(vy)>4.2)return crash("Landing too fast. Hold brake and descend gently over the runway.");
    return {...next(),y:runway.elevation+0.9,status:"landed",reason:"Cargo delivered safely."};
  }
  // Outside the runway low altitude hits water/rough terrain. Runway approach is
  // forgiving above the landing band, but overflying it is a failed delivery.
  if(y<1.5)return crash("Too low. Keep clear of the water and terrain.");
  if(distance>arrivalDistance(level))return crash("Missed the landing runway. Pass every checkpoint, brake and descend onto the strip.");
  return next();
}
export function flightObjective(level:FlightLevel,state:FlightState):string {
  const target=activeGate(level,state);
  return target?target.name:state.distance<level.runway.distance?"Approach "+level.destination:"Brake and land at "+level.destination;
}
