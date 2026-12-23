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
export const RIM_RADIUS = 0.23;
export const FLIGHT_SECONDS = 0.95;
export const FLOOR_Y = BALL_RADIUS;
const MAKE_RADIUS = RIM_RADIUS - 0.03;
const SHOT_ARC_LAST = 48;
const MAKE_FOLLOW_DT = 1 / 36;
const MAKE_GRAVITY = 14;
const MAKE_BOUNCE = 0.7;
const MAKE_FOLLOW_LIMIT = 2.4;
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

export interface ShotResult {
  made: boolean;
  power: number;
  direction: number;
  accuracy: number;
  arc: Vec3[];
  flightSeconds: number;
}

export interface PracticeState {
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
  };
}

export function startPractice(state: PracticeState): void {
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

export function buildArc(reading: MeterReading, hoopX: number, hoopZ: number): Vec3[] {
  const start = { x: 0.28, y: 1.85, z: 0.4 };
  const end = shotTarget(reading, hoopX, hoopZ);
  const peak = 0.45 + reading.power * 0.85;
  const points: Vec3[] = [];
  for (let step = 0; step <= 48; step += 1) {
    const t = step / 48;
    points.push({
      x: start.x + (end.x - start.x) * t,
      y: start.y + (end.y - start.y) * t + Math.sin(Math.PI * t) * peak,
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
    state.lockedPower = readPower(state.powerTime);
    state.phase = "accuracy";
    state.accuracyTime = 0;
    return;
  }
  if (state.phase !== "accuracy" || state.lockedPower === null) {
    return;
  }
  state.lockedAccuracy = readAccuracy(state.accuracyTime);
  const reading = readMeter(state);
  const arc = buildArc(reading, state.hoopX, state.hoopZ);
  const made = ballHitsHoop(arc, state.hoopX, state.hoopZ);
  const flightSeconds = made
    ? FLIGHT_SECONDS + appendMakeFollowThrough(arc, state.hoopX, state.hoopZ)
    : FLIGHT_SECONDS;
  state.lastShot = {
    made,
    power: reading.power,
    direction: reading.direction,
    accuracy: reading.accuracy,
    arc,
    flightSeconds,
  };
  state.phase = "flying";
  state.flightTime = 0;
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
    state.flightTime += dt;
    if (state.flightTime >= (state.lastShot?.flightSeconds ?? FLIGHT_SECONDS)) {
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
  for (let attempt = 0; attempt < 12; attempt += 1) {
    const side = Math.random() < 0.5 ? -1 : 1;
    const hoopX = side * (HOOP_AIM_SHIFT + Math.random() * (LANE_HOOP_X - HOOP_AIM_SHIFT));
    const hoopZ = LANE_HOOP_Z_MIN + Math.random() * (LANE_HOOP_Z_MAX - LANE_HOOP_Z_MIN);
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
