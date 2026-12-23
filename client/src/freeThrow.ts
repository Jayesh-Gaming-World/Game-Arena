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
}

export interface PracticeState {
  phase: ShotPhase;
  shotIndex: number;
  makes: number;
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
  if (input.left) {
    state.direction -= DIRECTION_NUDGE;
  }
  if (input.right) {
    state.direction += DIRECTION_NUDGE;
  }
  state.direction = clamp(state.direction, -1, 1);
}

export function hoopAim(hoopX: number): number {
  return clamp(hoopX / AIM_REACH, -1, 1);
}

export function isMake(reading: MeterReading, hoopX: number): boolean {
  return (
    Math.abs(reading.power - IDEAL_POWER) <= POWER_WINDOW &&
    Math.abs(reading.direction - hoopAim(hoopX)) <= AIM_WINDOW &&
    Math.abs(reading.accuracy) <= ACCURACY_WINDOW
  );
}

export function buildArc(reading: MeterReading, made: boolean, hoopX: number, hoopZ: number): Vec3[] {
  const start = { x: 0, y: 1.85, z: 0.4 };
  const hoop = { x: hoopX, y: HOOP_Y, z: hoopZ };
  const missX = reading.direction * 1.8 + reading.accuracy * 0.7;
  const missZ = hoop.z + (reading.power - IDEAL_POWER) * 2.4;
  const end = made
    ? { x: hoop.x, y: hoop.y - 0.08, z: hoop.z }
    : { x: missX, y: hoop.y - 0.35, z: missZ };
  const peak = 0.45 + reading.power * 0.85;
  const points: Vec3[] = [];
  for (let step = 0; step <= 28; step += 1) {
    const t = step / 28;
    points.push({
      x: start.x + (end.x - start.x) * t,
      y: start.y + (end.y - start.y) * t + Math.sin(Math.PI * t) * peak,
      z: start.z + (end.z - start.z) * t,
    });
  }
  return points;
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
  const made = isMake(reading, state.hoopX);
  state.lastShot = {
    made,
    power: reading.power,
    direction: reading.direction,
    accuracy: reading.accuracy,
    arc: buildArc(reading, made, state.hoopX, state.hoopZ),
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
        state.direction -= DIRECTION_SPEED * dt;
      }
      if (input.right) {
        state.direction += DIRECTION_SPEED * dt;
      }
      state.direction = clamp(state.direction, -1, 1);
    }
    return;
  }
  if (state.phase === "flying") {
    state.flightTime += dt;
    if (state.flightTime >= 0.95) {
      if (state.lastShot?.made) {
        state.makes += 1;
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

export function flightPoint(shot: ShotResult, flightTime: number): Vec3 {
  const progress = clamp(flightTime / 0.95, 0, 1);
  const index = Math.min(shot.arc.length - 1, Math.floor(progress * (shot.arc.length - 1)));
  return shot.arc[index];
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
