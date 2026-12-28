// Continuous, deterministic simulation; independent of Three.js and frame rate.
// Coordinates: Y is height above the seabed, heading 0 points along -Z.
export type Position = Readonly<{ x: number; y: number; z: number }>;
export type Rock = Position & Readonly<{ radius: number; height: number }>;
export type DiveInput = Readonly<{ throttle: number; steer: number; vertical: number; boost?: boolean }>;
export type Dive = Readonly<{
  title: string; briefing: string; objective: string; success: string;
  location: string; depth: number; oxygen: number; length: number; palette: number;
  beacons: readonly Position[]; exit: Position; refill?: Position; requiresRefill?: boolean; capsule?: Position; rocks: readonly Rock[];
  current: number; landmark: "wreck" | "debris" | "trench" | "station" | "observatory";
}>;
const p = (x: number, y: number, z: number): Position => ({ x, y, z });
const rock = (x: number, z: number, radius: number, height: number): Rock => ({ x, y: 0, z, radius, height });
// Distinct sculpted reef edges are also real colliders, leaving the center route navigable.
const reef = (length: number, chapter: number, obstacles: Rock[]): readonly Rock[] => {
  const banks: Rock[] = [];
  for (let side = -1; side <= 1; side += 2) {
    for (let z = -7 - (side === 1 ? 5 : 0); z > -length + 8; z -= 16) {
      const x = side * (18.5 + Math.sin(z * .23 + chapter) * 1.2);
      const radius = 3.1 + .4 * Math.cos(z * .19);
      banks.push(rock(x, z, radius, 2.7 + chapter * .55 + Math.cos(z * .41) * .6));
    }
  }
  return [...obstacles,...banks];
};

export const dives: readonly Dive[] = [
  {
    title: "The first ping", location: "Coral Shelf", depth: 42, oxygen: 120, length: 82, palette: 0, current: 0, landmark: "wreck",
    briefing: "A distress call from the research vessel Meridian breaks the radio silence. Pilot Nia launches the Lantern sub to recover the source.",
    objective: "Pilot the Lantern through the reef, recover the glowing distress beacon and dock at extraction.",
    success: "The beacon carries a message from Meridian’s crew: they have taken shelter inside the undersea observatory.",
    beacons: [p(0, 3.6, -29)], exit: p(0, 3.6, -73),
    rocks: reef(82,0,[rock(-12,-12,5,6),rock(12,-22,5,5),rock(-11,-42,5,7),rock(11,-60,5,7)])
  },
  {
    title: "Into the wreckage", location: "Meridian Field", depth: 96, oxygen: 120, length: 102, palette: 1, current: .15, landmark: "debris",
    briefing: "The vessel’s scattered cargo hides two navigation transmitters. Without their coordinates, the observatory is impossible to locate.",
    objective: "Steer between cargo and wreckage to retrieve both transmitters, then find extraction.",
    success: "Together the transmitters reveal a route across the deep current. The crew are alive, but their power is fading.",
    beacons: [p(-8, 3.6, -32), p(8, 5.5, -70)], exit: p(0, 3.6, -94),
    rocks: reef(102,1,[rock(8,-20,5,7),rock(-10,-55,6,5),rock(1,-53,3,4),rock(15,-81,5,6)])
  },
  {
    title: "The drifting trench", location: "Blueglass Trench", depth: 178, oxygen: 110, length: 118, palette: 2, current: 1.2, landmark: "trench",
    briefing: "The Lantern descends into fast-moving tidal channels. Nia spots two relay buoys caught against the rock.",
    objective: "Counter the tidal current, descend to the first relay and ascend toward the second. Reach extraction.",
    success: "The relays power Nia’s transmitter. The observatory answers: its emergency door is sealed, and three override keys must be retrieved.",
    beacons: [p(-5, 2.5, -36), p(6, 7.5, -84)], exit: p(0, 4, -110),
    rocks: reef(118,2,[rock(10,-20,6,8),rock(-12,-56,6,8),rock(10,-65,5,6),rock(-9,-95,5,7)])
  },
  {
    title: "The emergency cache", location: "Blackwater Station", depth: 256, oxygen: 70, length: 134, palette: 3, current: .75, landmark: "station",
    briefing: "A forgotten supply station offers one emergency oxygen refill. The observatory’s three override keys are scattered nearby.",
    objective: "Retrieve three override keys at different heights. Refill using the green oxygen cache if needed.",
    success: "The emergency door opens. Meridian’s crew boards a rescue capsule—but the elevator needs three more signal relays to reach the surface.",
    beacons: [p(-7, 3.6, -25),p(6, 6.8, -61),p(-5, 3.6, -105)], refill: p(6, 6.8, -69), exit: p(0, 4, -126),
    rocks: reef(134,3,[rock(10,-12,6,7),rock(-11,-47,6,7),rock(12,-92,5,10),rock(-13,-120,6,9)])
  },
  {
    title: "The last light", location: "Observatory Abyss", depth: 332, oxygen: 55, length: 152, palette: 4, current: 1.35, landmark: "observatory",
    briefing: "With the last rescue capsule waiting at the extraction dock, Nia enters the deepest passage. Three relays will guide everyone home.",
    objective: "Collect all three relays, refill at the emergency station and guide the capsule into the illuminated observatory dock.",
    success: "Every relay shines. The capsule rises, the crew make contact with the surface, and the Lantern follows them home.",
    beacons: [p(-6, 2.5, -29),p(8, 7.6, -75),p(-6, 3.5, -120)], refill: p(7, 7.6, -82), requiresRefill: true, capsule: p(-6,4,-136), exit: p(0, 4, -144),
    rocks: reef(152,4,[rock(11,-16,6,10),rock(-12,-53,6,11),rock(13,-96,6,8),rock(-14,-132,6,11),rock(13,-140,5,10)])
  },
];
export type DiveState = Readonly<{
  position: Position; heading: number; speed: number; verticalSpeed: number;
  oxygen: number; hull: number; beacons: readonly number[]; airUsed: boolean; capsuleAttached: boolean;
  collisionCooldown: number; elapsed: number; outcome: "playing" | "won" | "lost"; message: string;
}>;
export const DIVE_BOUNDS = { x: 23, minY: 1.6, maxY: 10.8 } as const;
const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));
// Ensure a target bearing can cross the +/- PI seam without sudden steering.
export const wrapAngle = (radians: number) => Math.atan2(Math.sin(radians), Math.cos(radians));
export const range = (a: Position, b: Position) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
export const beaconCount = (dive: Dive) => dive.beacons.length;
export const currentAt = (dive: Dive, z: number) => dive.current * (.7 + .3 * Math.sin(-z * .12));
export function beginDive(dive: Dive): DiveState {
  return { position: p(0, 3.6, 4), heading: 0, speed: 0, verticalSpeed: 0, oxygen: dive.oxygen,
    hull: 100, beacons: [], airUsed: false, capsuleAttached: false, collisionCooldown: 0, elapsed: 0, outcome: "playing",
    message: "Follow the amber locator to the first beacon." };
}
export function readyForExtraction(dive: Dive, state: Pick<DiveState,"beacons"|"airUsed"|"capsuleAttached">) {
  return state.beacons.length === dive.beacons.length && (!dive.requiresRefill || state.airUsed) && (!dive.capsule || state.capsuleAttached);
}
export function nextTarget(dive: Dive, state: DiveState) {
  if (dive.requiresRefill && dive.refill && !state.airUsed && state.beacons.length>=2) return dive.refill;
  return dive.beacons.find((_, i) => !state.beacons.includes(i)) ??
    (dive.capsule&&!state.capsuleAttached ? dive.capsule : dive.exit);
}
export function targetBearing(dive: Dive, state: DiveState) {
  const t = nextTarget(dive, state), a = state.position;
  return wrapAngle(Math.atan2(t.x - a.x, a.z - t.z) - state.heading);
}
export function intersectsRock(rock: Rock, a: Position) {
  const dx = a.x - rock.x, dz = a.z - rock.z;
  return a.y < rock.y + rock.height + .65 && Math.hypot(dx, dz) < rock.radius + .9;
}
function update(dive: Dive, state: DiveState, input: DiveInput, dt: number): DiveState {
  const heading = wrapAngle(state.heading + clamp(input.steer,-1,1) * 1.75 * dt);
  const throttle = clamp(input.throttle, -1, 1);
  const desired = throttle * (throttle < 0 ? 4.2 : input.boost ? 13.5 : 8.7);
  const damping = 1 - Math.exp(-dt * 4.0);
  const speed = state.speed + (desired - state.speed) * damping;
  const verticalSpeed = state.verticalSpeed + (clamp(input.vertical,-1,1) * 3.9 - state.verticalSpeed) * damping;
  const lateral = currentAt(dive, state.position.z);
  let x = state.position.x + (Math.sin(heading) * speed + lateral) * dt;
  let y = state.position.y + verticalSpeed * dt;
  let z = state.position.z - Math.cos(heading) * speed * dt;
  const boundary = Math.abs(x) > DIVE_BOUNDS.x || z > 12 || z < -dive.length;
  x = clamp(x,-DIVE_BOUNDS.x,DIVE_BOUNDS.x);
  y = clamp(y,DIVE_BOUNDS.minY,DIVE_BOUNDS.maxY);
  z = clamp(z,-dive.length,12);
  const hit = boundary || dive.rocks.some(r => intersectsRock(r,p(x,y,z)));
  let cooldown = Math.max(0,state.collisionCooldown-dt);
  let hull = state.hull, oxygen = state.oxygen - dt * (input.boost && throttle > 0 ? 1.65 : 1);
  let message = state.message;
  if (hit) {
    // Keep the last safe location. Damage only on first contact in a short window.
    ({x,y,z}=state.position);
    if (cooldown === 0 && Math.abs(speed) > 1) {
      hull -= 14; oxygen -= 3; cooldown = 1.1;
      message = "Hull contact! Slow down, steer away or ascend above the reef.";
    }
  }
  let beacons = state.beacons, airUsed = state.airUsed, capsuleAttached = state.capsuleAttached;
  const position = p(x,y,z);
  for(let i=0;i<dive.beacons.length;i++) {
    if (!beacons.includes(i) && range(position,dive.beacons[i]) <= 3.0) {
      beacons=[...beacons,i];
      message = beacons.length === dive.beacons.length && !dive.capsule ? "All beacons recovered! Follow the green extraction gate." : "Beacon recovered. Next waypoint located.";
    }
  }
  if (dive.refill && !airUsed && range(position,dive.refill) <= 3.3) {
    airUsed = true;
    oxygen = dive.oxygen;
    message = "Emergency oxygen restored. Cache depleted.";
  }
  if(dive.capsule && !capsuleAttached && beacons.length === dive.beacons.length && (!dive.requiresRefill||airUsed) && range(position,dive.capsule)<=3.0){
    capsuleAttached = true; message="Capsule attached. Escort the crew to the green extraction gate.";
  }
  const atExit = range(position,dive.exit) < 3.7;
  const won = atExit && readyForExtraction(dive,{beacons,airUsed,capsuleAttached});
  if(atExit&&!won) message="Extraction locked. Recover the missing beacons and required rescue equipment first.";
  const outcome = won ? "won" : oxygen <= 0 || hull <= 0 ? "lost" : "playing";
  if (won) message="Extraction secured. Everyone accounted for.";
  else if(outcome==="lost")message=hull<=0?"Hull integrity lost. Restart the dive.":"Oxygen depleted. Return to the chapter checkpoint.";
  return { position, heading, speed: hit?0:speed, verticalSpeed: hit?0:verticalSpeed, oxygen: Math.max(0,oxygen),
    hull: Math.max(0,hull), beacons, airUsed, capsuleAttached, collisionCooldown: cooldown, elapsed:state.elapsed+dt, outcome, message };
}
/** Run real time in little steps to prevent terrain/waypoint tunneling on slower devices. */
export function stepDive(dive: Dive, state: DiveState, input: DiveInput, delta: number): DiveState {
  if (state.outcome !== "playing" || !Number.isFinite(delta) || delta <= 0) return state;
  const clean = (v:number)=>Number.isFinite(v)?clamp(v,-1,1):0;
  const control={throttle:clean(input.throttle),steer:clean(input.steer),vertical:clean(input.vertical),boost:input.boost};
  let remaining=Math.min(delta,.12);
  let next=state;
  while(remaining>1e-8&&next.outcome==="playing"){
    const dt=Math.min(remaining,1/60); next=update(dive,next,control,dt); remaining-=dt;
  }
  return next;
}
