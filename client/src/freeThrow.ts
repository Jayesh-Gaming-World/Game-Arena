export const SHOTS_PER_SESSION = 10;
export const IDEAL_POWER = 0.62;
export const POWER_WINDOW = 0.1;
export const AIM_WINDOW = 0.12;
export const START_POWER = 0.5;
export const START_DIRECTION = 0;
export const POWER_NUDGE = 0.04;
export const DIRECTION_NUDGE = 0.06;
export const POWER_SPEED = 0.42;
export const DIRECTION_SPEED = 0.7;

export type ShotPhase = "ready" | "aiming" | "flying" | "result" | "done";

export interface MeterReading {
  power: number;
  direction: number;
}

export interface MeterInput {
  left: boolean;
  right: boolean;
  up: boolean;
  down: boolean;
}

export interface ShotResult {
  made: boolean;
  power: number;
  direction: number;
  arc: Array<{ x: number; y: number }>;
}

export interface PracticeState {
  phase: ShotPhase;
  shotIndex: number;
  makes: number;
  power: number;
  direction: number;
  flightTime: number;
  resultTimer: number;
  lastShot: ShotResult | null;
}

export function createPractice(): PracticeState {
  return {
    phase: "ready",
    shotIndex: 0,
    makes: 0,
    power: START_POWER,
    direction: START_DIRECTION,
    flightTime: 0,
    resultTimer: 0,
    lastShot: null,
  };
}

export function startPractice(state: PracticeState): void {
  Object.assign(state, createPractice());
  state.phase = "aiming";
}

export function readMeter(state: PracticeState): MeterReading {
  return {
    power: clamp(state.power, 0.05, 0.98),
    direction: clamp(state.direction, -1, 1),
  };
}

export function nudgeMeter(state: PracticeState, input: MeterInput): void {
  if (state.phase !== "aiming") {
    return;
  }
  if (input.left) {
    state.direction -= DIRECTION_NUDGE;
  }
  if (input.right) {
    state.direction += DIRECTION_NUDGE;
  }
  if (input.up) {
    state.power += POWER_NUDGE;
  }
  if (input.down) {
    state.power -= POWER_NUDGE;
  }
  const reading = readMeter(state);
  state.power = reading.power;
  state.direction = reading.direction;
}

export function isMake(reading: MeterReading): boolean {
  return Math.abs(reading.power - IDEAL_POWER) <= POWER_WINDOW && Math.abs(reading.direction) <= AIM_WINDOW;
}

export function buildArc(reading: MeterReading, made: boolean): Array<{ x: number; y: number }> {
  const start = { x: 250, y: 300 };
  const hoop = { x: 760, y: 188 };
  const endX = made ? hoop.x : hoop.x + reading.direction * 70 + (reading.power - IDEAL_POWER) * 40;
  const endY = made ? hoop.y + 8 : hoop.y + 36 + Math.abs(reading.direction) * 20;
  const peak = 70 + reading.power * 150;
  const points: Array<{ x: number; y: number }> = [];
  for (let step = 0; step <= 28; step += 1) {
    const t = step / 28;
    const x = start.x + (endX - start.x) * t;
    const y = start.y + (endY - start.y) * t - Math.sin(Math.PI * t) * peak;
    points.push({ x, y });
  }
  return points;
}

export function releaseShot(state: PracticeState): void {
  if (state.phase !== "aiming") {
    return;
  }
  const reading = readMeter(state);
  const made = isMake(reading);
  state.lastShot = {
    made,
    power: reading.power,
    direction: reading.direction,
    arc: buildArc(reading, made),
  };
  state.phase = "flying";
  state.flightTime = 0;
}

export function updatePractice(state: PracticeState, dt: number, input?: MeterInput): void {
  if (state.phase === "aiming") {
    if (input) {
      if (input.left) {
        state.direction -= DIRECTION_SPEED * dt;
      }
      if (input.right) {
        state.direction += DIRECTION_SPEED * dt;
      }
      if (input.up) {
        state.power += POWER_SPEED * dt;
      }
      if (input.down) {
        state.power -= POWER_SPEED * dt;
      }
      const reading = readMeter(state);
      state.power = reading.power;
      state.direction = reading.direction;
    }
    return;
  }
  if (state.phase === "flying") {
    state.flightTime += dt;
    if (state.flightTime >= 0.9) {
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
      if (state.shotIndex >= SHOTS_PER_SESSION) {
        state.phase = "done";
      } else {
        state.phase = "aiming";
        state.power = START_POWER;
        state.direction = START_DIRECTION;
      }
    }
  }
}

export function flightPoint(shot: ShotResult, flightTime: number): { x: number; y: number } {
  const progress = clamp(flightTime / 0.9, 0, 1);
  const index = Math.min(shot.arc.length - 1, Math.floor(progress * (shot.arc.length - 1)));
  return shot.arc[index];
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}
