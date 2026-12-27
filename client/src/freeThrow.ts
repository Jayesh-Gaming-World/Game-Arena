export const SHOTS_PER_SESSION = 10;
export const IDEAL_POWER = 0.72;
export const POWER_WINDOW = 0.08;
export const AIM_WINDOW = 0.16;
export const ACCURACY_WINDOW = 0.14;
export const START_DIRECTION = 0;
export const DIRECTION_NUDGE = 0.05;
export const DIRECTION_SPEED = 0.62;
export const ACCURACY_SPEED = 2.4;
export const POWER_MIN = 0.05;
export const POWER_MAX = 0.98;
export const POWER_SWEEP_SECONDS = 1.35;
export const AIM_REACH = 2.6;
export const HOOP_Y = 3.05;
export const START_HOOP_X = 0;
export const START_HOOP_Z = 12.2;
export const BALL_RADIUS = 0.12;
export const RIM_RADIUS = 0.4;
export const FLIGHT_SECONDS = 1.3;
// Below this power the ball lands short of the hoop. Above STRONG_POWER it goes long into the backboard.
export const SHORT_POWER = 0.58;
export const STRONG_POWER = 0.86;
// Backboard face and half width, matching the scaled backboard in the scene.
const BOARD_FACE = 0.46;
const BOARD_HALF_WIDTH = 1.26;
export const FLOOR_Y = BALL_RADIUS;
const MAKE_RADIUS = RIM_RADIUS - 0.03;
const SHOT_ARC_LAST = 48;
const MAKE_FOLLOW_DT = 1 / 36;
const MAKE_GRAVITY = 14;
const MAKE_BOUNCE = 0.7;
const MAKE_FOLLOW_LIMIT = 2.4;
const MISS_FOLLOW_LIMIT = 1.5;
const LANE_HOOP_X = 1.35;
const LANE_HOOP_Z_MIN = 8.8;
const LANE_HOOP_Z_MAX = 12.6;
const HOOP_AIM_SHIFT = 0.55;

export type ShotPhase = "ready" | "power" | "accuracy" | "flying" | "result" | "done";

export interface MeterReading {
  power: number;
  direction: number;
  accuracy: number;
}

export interface MeterInput {
  left: boolean;
  right: boolean;
  up: boolean;
  down: boolean;
}

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export type ShotKind = "make" | "short" | "strong" | "rim" | "miss";

export interface ShotResult {
  made: boolean;
  kind: ShotKind;
  power: number;
  direction: number;
  accuracy: number;
  arc: Vec3[];
  flightSeconds: number;
}

export interface PracticeState {
  hoopRandom?: () => number;
  phase: ShotPhase;
  shotIndex: number;
  makes: number;
  streak: number;
  maxStreak: number;
  powerTime: number;
  direction: number;
  accuracyTime: number;
  lockedPower: number | null;
  lockedAccuracy: number | null;
  hoopX: number;
  hoopZ: number;
  flightTime: number;
  resultTimer: number;
  lastShot: ShotResult | null;
  /** The shot just missed, until the next one is started. Arena Boosts can take it again. */
  missed: { shotIndex: number; hoopX: number; hoopZ: number; streak: number } | null;
  /** Shots left with the Hot Hand boost. */
  hotShots: number;
}

export function createPractice(): PracticeState {
  return {
    phase: "ready",
    shotIndex: 0,
    makes: 0,
    streak: 0,
    maxStreak: 0,
    powerTime: 0,
    direction: START_DIRECTION,
    accuracyTime: 0,
    lockedPower: null,
    lockedAccuracy: null,
    hoopX: START_HOOP_X,
    hoopZ: START_HOOP_Z,
    flightTime: 0,
    resultTimer: 0,
    lastShot: null,
    missed: null,
    hotShots: 0,
  };
}

export function startPractice(state: PracticeState, random?: () => number): void {
  state.hoopRandom = random;
  Object.assign(state, createPractice());
  state.phase = "power";
}

export function readPower(powerTime: number): number {
  const span = POWER_MAX - POWER_MIN;
  const cycle = POWER_SWEEP_SECONDS * 2;
  const wrapped = ((powerTime % cycle) + cycle) % cycle;
  const progress = wrapped <= POWER_SWEEP_SECONDS
    ? wrapped / POWER_SWEEP_SECONDS
    : (cycle - wrapped) / POWER_SWEEP_SECONDS;
  return POWER_MIN + progress * span;
}

export function readAccuracy(accuracyTime: number): number {
  return clamp(Math.sin(accuracyTime * ACCURACY_SPEED), -1, 1);
}

export function readMeter(state: PracticeState): MeterReading {
  return {
    power: state.lockedPower ?? readPower(state.powerTime),
    direction: clamp(state.direction, -1, 1),
    accuracy: state.lockedAccuracy ?? (state.phase === "accuracy" ? readAccuracy(state.accuracyTime) : 0),
  };
}

export function nudgeMeter(state: PracticeState, input: MeterInput): void {
  if (state.phase !== "power" && state.phase !== "accuracy") {
    return;
  }
  // The court camera looks toward +Z, so +X is the player's left.
  if (input.left) {
    state.direction += DIRECTION_NUDGE;
  }
  if (input.right) {
    state.direction -= DIRECTION_NUDGE;
  }
  state.direction = clamp(state.direction, -1, 1);
}

export function hoopAim(hoopX: number): number {
  return clamp(hoopX / AIM_REACH, -1, 1);
}

export function shotTarget(reading: MeterReading, hoopX: number, hoopZ: number): Vec3 {
  const lateral = (reading.direction - hoopAim(hoopX)) * AIM_REACH + reading.accuracy * 0.55;
  const depth = (reading.power - IDEAL_POWER) * 2.8;
  return {
    x: hoopX + lateral,
    y: HOOP_Y,
    z: hoopZ + depth,
  };
}

// Extra height of the flight above the straight line from the hands to the target.
// The top of the highest shot stays under the spotlight trusses.
export function arcPeak(power: number): number {
  return 1.3 + power * 1.15;
}

export function buildArc(reading: MeterReading, hoopX: number, hoopZ: number): Vec3[] {
  const start = { x: 0.28, y: 1.85, z: 0.4 };
  const end = shotTarget(reading, hoopX, hoopZ);
  const peak = arcPeak(reading.power);
  const points: Vec3[] = [];
  for (let step = 0; step <= 48; step += 1) {
    const t = step / 48;
    points.push({
      x: start.x + (end.x - start.x) * t,
      // The last point sits exactly on the target: a rounding error above the rim would turn a make into a miss.
      y: step === 48 ? end.y : start.y + (end.y - start.y) * t + Math.sin(Math.PI * t) * peak,
      z: start.z + (end.z - start.z) * t,
    });
  }
  return points;
}

export function ballHitsHoop(arc: Vec3[], hoopX: number, hoopZ: number): boolean {
  for (let index = 1; index < arc.length; index += 1) {
    const previous = arc[index - 1];
    const current = arc[index];
    if (previous.y <= HOOP_Y || current.y > HOOP_Y) {
      continue;
    }
    const drop = previous.y - current.y;
    const t = drop === 0 ? 1 : (previous.y - HOOP_Y) / drop;
    const x = previous.x + (current.x - previous.x) * t;
    const z = previous.z + (current.z - previous.z) * t;
    return Math.hypot(x - hoopX, z - hoopZ) <= MAKE_RADIUS;
  }
  return false;
}

export function isMake(reading: MeterReading, hoopX: number, hoopZ = START_HOOP_Z): boolean {
  return ballHitsHoop(buildArc(reading, hoopX, hoopZ), hoopX, hoopZ);
}

export function releaseShot(state: PracticeState): void {
  if (state.phase === "power") {
    const power = readPower(state.powerTime);
    // Hot Hand closes most of the gap between the tap and the ideal power.
    state.lockedPower = state.hotShots > 0 ? power + (IDEAL_POWER - power) * HOT_HAND_PULL : power;
    if (state.hotShots > 0) state.hotShots -= 1;
    state.missed = null;
    state.phase = "accuracy";
    state.accuracyTime = 0;
    return;
  }
  if (state.phase !== "accuracy" || state.lockedPower === null) {
    return;
  }
  state.lockedAccuracy = readAccuracy(state.accuracyTime);
  const reading = readMeter(state);
  const outcome = resolveShot(reading, state.hoopX, state.hoopZ);
  state.lastShot = {
    ...outcome,
    power: reading.power,
    direction: reading.direction,
    accuracy: reading.accuracy,
  };
  state.phase = "flying";
  state.flightTime = 0;
}

export function resolveShot(
  reading: MeterReading,
  hoopX: number,
  hoopZ: number,
): { made: boolean; kind: ShotKind; arc: Vec3[]; flightSeconds: number } {
  const aimed = buildArc(reading, hoopX, hoopZ);
  if (ballHitsHoop(aimed, hoopX, hoopZ)) {
    const flightSeconds = FLIGHT_SECONDS + appendMakeFollowThrough(aimed, hoopX, hoopZ);
    return { made: true, kind: "make", arc: aimed, flightSeconds };
  }

  const start = aimed[0];
  const target = shotTarget(reading, hoopX, hoopZ);
  const faceZ = hoopZ + BOARD_FACE - BALL_RADIUS;
  // Sideways position of the aimed line when it has travelled to depth z.
  const lineX = (z: number) => start.x + ((target.x - start.x) * (z - start.z)) / (hoopZ - start.z);
  const finish = (kind: ShotKind, arc: Vec3[], velocity: Vec3, maxZ = Infinity) => ({
    made: false,
    kind,
    arc,
    flightSeconds: FLIGHT_SECONDS + appendBounces(arc, velocity, hoopX, maxZ),
  });

  if (reading.power < SHORT_POWER) {
    const reach = clamp((reading.power - POWER_MIN) / (SHORT_POWER - POWER_MIN), 0, 1);
    const z = start.z + (hoopZ - 1.4 - start.z) * (0.35 + 0.65 * reach);
    const end = { x: lineX(z), y: FLOOR_Y, z };
    const peak = arcPeak(reading.power);
    const incoming = (end.y - start.y - Math.PI * peak) / FLIGHT_SECONDS;
    const velocity = { x: 0, y: -incoming * 0.6, z: Math.min(2.2, ((end.z - start.z) / FLIGHT_SECONDS) * 0.35) };
    return finish("short", flightLeg(start, end, peak), velocity, hoopZ - 0.8);
  }

  const onBoard = Math.abs(target.x - hoopX) <= BOARD_HALF_WIDTH + BALL_RADIUS;
  if (reading.power > STRONG_POWER) {
    const force = clamp((reading.power - STRONG_POWER) / (POWER_MAX - STRONG_POWER), 0, 1);
    if (onBoard) {
      const end = { x: target.x, y: 3.5 + force * 0.55, z: faceZ };
      const velocity = { x: (target.x - hoopX) * 1.1, y: 1.5 + force, z: -(3.2 + force * 3) };
      return finish("strong", flightLeg(start, end, arcPeak(reading.power)), velocity);
    }
    const end = { x: target.x, y: 2.6, z: hoopZ + 1.3 };
    return finish("strong", flightLeg(start, end, arcPeak(reading.power)), { x: 0, y: -2.5, z: 4 });
  }

  const dx = target.x - hoopX;
  const dz = target.z - hoopZ;
  const distance = Math.hypot(dx, dz);
  const peak = arcPeak(reading.power);
  if (distance <= RIM_RADIUS + BALL_RADIUS + 0.05) {
    const end = { x: target.x, y: HOOP_Y + BALL_RADIUS, z: target.z };
    const velocity = { x: (dx / distance) * 1.8, y: 2.6, z: (dz / distance) * 1.8 };
    return finish("rim", flightLeg(start, end, peak), velocity, faceZ);
  }
  if (onBoard && target.z > faceZ) {
    const end = { x: target.x, y: HOOP_Y + 0.25, z: faceZ };
    return finish("miss", flightLeg(start, end, peak), { x: dx * 0.6, y: 0.5, z: -1.4 });
  }
  const velocity = { x: dx * 0.5, y: -2.4, z: (target.z - start.z) / FLIGHT_SECONDS / 4 };
  return finish("miss", flightLeg(start, target, peak), velocity, onBoard ? faceZ : Infinity);
}

function flightLeg(start: Vec3, end: Vec3, peak: number): Vec3[] {
  return Array.from({ length: SHOT_ARC_LAST + 1 }, (_, step) => {
    const t = step / SHOT_ARC_LAST;
    return {
      x: start.x + (end.x - start.x) * t,
      // The last point sits exactly on the target: a rounding error above the rim would turn a make into a miss.
      y: step === SHOT_ARC_LAST ? end.y : start.y + (end.y - start.y) * t + Math.sin(Math.PI * t) * peak,
      z: start.z + (end.z - start.z) * t,
    };
  });
}

// Ballistic fall with floor bounces after the ball has hit or passed something.
function appendBounces(arc: Vec3[], start: Vec3, hoopX: number, maxZ: number): number {
  let { x, y, z } = arc[arc.length - 1];
  let { x: vx, y: vy, z: vz } = start;
  let elapsed = 0;
  let floorHits = 0;

  while (elapsed < MISS_FOLLOW_LIMIT && floorHits < 3) {
    vy -= MAKE_GRAVITY * MAKE_FOLLOW_DT;
    x += vx * MAKE_FOLLOW_DT;
    y += vy * MAKE_FOLLOW_DT;
    z += vz * MAKE_FOLLOW_DT;
    elapsed += MAKE_FOLLOW_DT;
    const boardAhead = Math.abs(x - hoopX) <= BOARD_HALF_WIDTH || maxZ !== Infinity;
    if (z > maxZ && boardAhead) {
      z = maxZ;
      vz = -Math.abs(vz) * 0.5;
    }
    if (y <= FLOOR_Y && vy < 0) {
      y = FLOOR_Y;
      floorHits += 1;
      vy = -vy * 0.62;
      vx *= 0.7;
      vz *= 0.75;
    }
    arc.push({ x, y, z });
  }
  return elapsed;
}


// Cinematic slow motion for made shots only. Shot-time anchors are measured from the moment the
// ball reaches the rim (flightTime === FLIGHT_SECONDS): the ease-in starts while the made ball is
// descending about 0.7 above the rim, full slow motion holds from just before the rim through the
// net, and normal speed is back shortly after the ball clears the bottom of the net (about 0.13 s
// of shot time after the rim).
export const SLOWMO_MIN_SCALE = 0.32;
export const SLOWMO_ENTER_START = FLIGHT_SECONDS - 0.2;
export const SLOWMO_ENTER_END = FLIGHT_SECONDS - 0.03;
export const SLOWMO_EXIT_START = FLIGHT_SECONDS + 0.14;
export const SLOWMO_EXIT_END = FLIGHT_SECONDS + 0.32;

function smoothstep01(edge0: number, edge1: number, value: number): number {
  const t = clamp((value - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

// Time scale for the current shot. Always 1 unless a made shot is flying near or through the net.
export function shotTimeScale(state: PracticeState): number {
  const shot = state.lastShot;
  if (state.phase !== "flying" || !shot?.made) {
    return 1;
  }
  const time = state.flightTime;
  if (time <= SLOWMO_ENTER_START || time >= SLOWMO_EXIT_END) {
    return 1;
  }
  const amount = smoothstep01(SLOWMO_ENTER_START, SLOWMO_ENTER_END, time) * (1 - smoothstep01(SLOWMO_EXIT_START, SLOWMO_EXIT_END, time));
  return 1 - (1 - SLOWMO_MIN_SCALE) * amount;
}

export function updatePractice(state: PracticeState, dt: number, input?: MeterInput): void {
  if (state.phase === "power" || state.phase === "accuracy") {
    if (state.phase === "power") {
      state.powerTime += dt;
    } else {
      state.accuracyTime += dt;
    }
    if (input) {
      if (input.left) {
        state.direction += DIRECTION_SPEED * dt;
      }
      if (input.right) {
        state.direction -= DIRECTION_SPEED * dt;
      }
      state.direction = clamp(state.direction, -1, 1);
    }
    return;
  }
  if (state.phase === "flying") {
    // Slow motion only stretches the shot clock, so the ball, its flight path, and the result
    // timing all stay locked to flightTime.
    state.flightTime += dt * shotTimeScale(state);
    if (state.flightTime >= (state.lastShot?.flightSeconds ?? FLIGHT_SECONDS)) {
      // The last shot ends the session and posts the score, so it cannot be taken again.
      state.missed = state.lastShot && !state.lastShot.made && state.shotIndex < SHOTS_PER_SESSION - 1
        ? { shotIndex: state.shotIndex, hoopX: state.hoopX, hoopZ: state.hoopZ, streak: state.streak }
        : null;
      if (state.lastShot?.made) {
        state.makes += 1;
        state.streak += 1;
        if (state.streak > state.maxStreak) {
          state.maxStreak = state.streak;
        }
      } else {
        state.streak = 0;
      }
      state.phase = "result";
      state.resultTimer = 1.15;
    }
    return;
  }
  if (state.phase === "result") {
    state.resultTimer -= dt;
    if (state.resultTimer <= 0) {
      state.shotIndex += 1;
      state.lastShot = null;
      state.lockedPower = null;
      state.lockedAccuracy = null;
      if (state.shotIndex >= SHOTS_PER_SESSION) {
        state.phase = "done";
      } else {
        state.phase = "power";
        state.powerTime = 0;
        state.direction = START_DIRECTION;
        state.accuracyTime = 0;
        moveHoop(state);
      }
    }
  }
}

export const HOT_HAND_SHOTS = 3;
export const HOT_HAND_PULL = 0.65;

export function canRetryMiss(state: PracticeState): boolean {
  return Boolean(state.missed) && (state.phase === "result" || state.phase === "power");
}

/** Puts the last missed shot back: same shot number, hoop position and streak. */
export function retryMiss(state: PracticeState): boolean {
  const missed = state.missed;
  if (!missed || !canRetryMiss(state)) return false;
  Object.assign(state, {
    phase: "power", shotIndex: missed.shotIndex, hoopX: missed.hoopX, hoopZ: missed.hoopZ, streak: missed.streak,
    powerTime: 0, accuracyTime: 0, direction: START_DIRECTION, lockedPower: null, lockedAccuracy: null,
    lastShot: null, flightTime: 0, resultTimer: 0, missed: null,
  });
  return true;
}

export function isMakeCelebration(state: PracticeState): boolean {
  const shot = state.lastShot;
  if (!shot?.made) {
    return false;
  }
  if (state.phase === "result") {
    return true;
  }
  return state.phase === "flying" && state.flightTime >= FLIGHT_SECONDS;
}

export function flightPoint(shot: ShotResult, flightTime: number): Vec3 {
  const lastShotIndex = Math.min(SHOT_ARC_LAST, shot.arc.length - 1);
  if (flightTime <= FLIGHT_SECONDS || lastShotIndex >= shot.arc.length - 1) {
    return sampleArc(shot.arc, 0, lastShotIndex, clamp(flightTime / FLIGHT_SECONDS, 0, 1));
  }
  const followSeconds = Math.max(0.001, shot.flightSeconds - FLIGHT_SECONDS);
  return sampleArc(
    shot.arc,
    lastShotIndex,
    shot.arc.length - 1,
    clamp((flightTime - FLIGHT_SECONDS) / followSeconds, 0, 1),
  );
}

function appendMakeFollowThrough(arc: Vec3[], hoopX: number, hoopZ: number): number {
  const incoming = arc[arc.length - 1];
  let x = hoopX;
  let y = HOOP_Y - 0.28;
  let z = hoopZ;
  let vx = (incoming.x - hoopX) * 0.15;
  let vy = -1.8;
  let vz = -4.6;
  let elapsed = 0;
  let floorHits = 0;

  arc.push({ x, y, z });
  elapsed += MAKE_FOLLOW_DT;

  while (elapsed < MAKE_FOLLOW_LIMIT && floorHits < 2) {
    vy -= MAKE_GRAVITY * MAKE_FOLLOW_DT;
    x += vx * MAKE_FOLLOW_DT;
    y += vy * MAKE_FOLLOW_DT;
    z += vz * MAKE_FOLLOW_DT;
    elapsed += MAKE_FOLLOW_DT;
    if (y <= FLOOR_Y && vy < 0) {
      y = FLOOR_Y;
      floorHits += 1;
      vy = Math.max(4.6, -vy * MAKE_BOUNCE);
      vx *= 0.7;
      vz *= 0.85;
      arc.push({ x, y: FLOOR_Y, z });
      if (floorHits >= 2) {
        break;
      }
      continue;
    }
    arc.push({ x, y, z });
  }

  if (arc[arc.length - 1].y > FLOOR_Y + 0.001) {
    arc.push({ x, y: FLOOR_Y, z });
    elapsed += MAKE_FOLLOW_DT;
  }
  return elapsed;
}

function sampleArc(arc: Vec3[], start: number, end: number, progress: number): Vec3 {
  const span = Math.max(0, end - start);
  const scaled = progress * span;
  const index = start + Math.min(span, Math.floor(scaled));
  const next = Math.min(end, index + 1);
  const t = scaled - Math.floor(scaled);
  const from = arc[index];
  const to = arc[next];
  return {
    x: from.x + (to.x - from.x) * t,
    y: from.y + (to.y - from.y) * t,
    z: from.z + (to.z - from.z) * t,
  };
}

function moveHoop(state: PracticeState): void {
  const random = state.hoopRandom ?? Math.random;
  for (let attempt = 0; attempt < 12; attempt += 1) {
    const side = random() < 0.5 ? -1 : 1;
    const hoopX = side * (HOOP_AIM_SHIFT + random() * (LANE_HOOP_X - HOOP_AIM_SHIFT));
    const hoopZ = LANE_HOOP_Z_MIN + random() * (LANE_HOOP_Z_MAX - LANE_HOOP_Z_MIN);
    if (Math.abs(hoopX - state.hoopX) >= 0.35 || Math.abs(hoopZ - state.hoopZ) >= 0.45) {
      state.hoopX = hoopX;
      state.hoopZ = hoopZ;
      return;
    }
  }
  state.hoopX = state.hoopX >= 0 ? -LANE_HOOP_X : LANE_HOOP_X;
  state.hoopZ = state.hoopZ > 10.6 ? LANE_HOOP_Z_MIN : LANE_HOOP_Z_MAX;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}
