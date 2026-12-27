// Turbo Rush rules. Pure game logic on a straight road: x is left and right, s is metres
// travelled along the road. The 3D view only draws this state (and bends the road for looks).

import { gainLife, maxLives, points as scorePoints } from "./hardcore.ts";

export const LANES = [-5.4, -1.8, 1.8, 5.4];
export const ROAD_EDGE = 6.3;
export const MAX_HULL = 3;
export const CHECKPOINT = 1000;
export const TRAFFIC_SPEED = 20;
const STEER_SPEED = 13;
const SPAWN_AHEAD = 280;
const CAR_HALF_WIDTH = 1.0;
const CAR_HALF_LENGTH = 2.25;
const NEAR_GAP = 1.5;

/** Slow road roll on the pre-race screen, in metres per second. */
export const INTRO_ROAD_SPEED = 9;
/** Rolling radius used to turn road speed into wheel spin (front tyres 0.425 m, rear 0.44 m). */
export const WHEEL_RADIUS = 0.43;

/**
 * Ground speed the player's wheels roll at. On the start screen the car is parked
 * (speed 0) while the road scrolls past at INTRO_ROAD_SPEED, so the wheels roll with
 * that scroll instead of staying frozen, which made the car look like it was floating.
 */
export function wheelGroundSpeed(phase: Phase, speed: number): number {
  return phase === "ready" ? INTRO_ROAD_SPEED : speed;
}

/** Largest physics step, in seconds. Keeps movement and collisions stable on slow frames. */
export const PHYSICS_STEP_CAP = 1 / 30;
/** Largest wall-clock step for the countdown and wreck timers, in seconds. Guards against tab-switch jumps. */
export const CLOCK_STEP_CAP = 0.25;

/** Longest stall, in seconds, that an online race makes up for. A hidden tab stays behind. */
const RACE_CATCH_UP = 1;

/**
 * Splits a rendered frame into the physics step and the real-time clock step.
 * Physics stays clamped to PHYSICS_STEP_CAP, but the countdown / wreck timers follow
 * real elapsed time, so on low-FPS devices (e.g. 10 FPS frames of 0.1 s) the countdown
 * no longer runs in slow motion. Paused frames advance neither.
 */
export function frameSteps(delta: number, paused: boolean): { dt: number; clockDt: number } {
  if (paused || !Number.isFinite(delta) || delta <= 0) return { dt: 0, clockDt: 0 };
  return { dt: Math.min(delta, PHYSICS_STEP_CAP), clockDt: Math.min(delta, CLOCK_STEP_CAP) };
}

export type Phase = "ready" | "countdown" | "playing" | "wrecking" | "over";

/** A full clock delta is safe only across two uninterrupted active web timer frames.
 * A newly launched countdown must not consume time from the old ready/over frame.
 */
export function isContinuousVisibleSoloTimer(game: Game, previous: Phase | null, active: boolean): boolean {
  return active && !game.course && previous === game.phase &&
    (game.phase === "wrecking" || (game.phase === "countdown" && game.time > 0));
}
export type VehicleKind = "sedan" | "suv" | "truck" | "coupe";
export const VEHICLE_SIZES: Record<VehicleKind, { w: number; l: number }> = {
  sedan: { w: 0.93, l: 2.2 },
  suv: { w: 0.99, l: 2.17 },
  truck: { w: 1.04, l: 2.65 },
  coupe: { w: 0.95, l: 2.07 },
};

export type Vehicle = {
  id: number;
  kind: VehicleKind;
  paint: number;
  x: number;
  s: number;
  lane: number;
  /** The lane this vehicle's row leaves open. It never changes into it. */
  open: number;
  target: number;
  signal: number;
  changer: boolean;
  passed: boolean;
  /** Online traffic only: where and in which lane the car starts, and the race time it changes lane. */
  base?: number;
  from?: number;
  changeAt?: number;
};
export type Pickup = { id: number; x: number; s: number };

export type GameEvent =
  | { type: "go" }
  | { type: "near"; points: number; combo: number; x: number; streak: number; multiplier: number; raised: boolean }
  | { type: "checkpoint"; km: number; points: number }
  | { type: "nitro" }
  | { type: "crash"; x: number; hull: number }
  | { type: "scrape"; side: number }
  | { type: "over" };

export type Input = {
  steer: number;
  /** Where a finger or held mouse wants the car, or null when steering with keys or buttons. */
  targetX: number | null;
  boost: boolean;
  brake: boolean;
};

/** An online race. Both players' roads are built from the same streams and the same race clock. */
export type Course = {
  traffic: () => number;
  pickups: () => number;
  /** Seconds since the start on the match clock, or null when there is no reading yet. */
  clock?: () => number | null;
};

export type Game = {
  course?: Course;
  /** Seconds since GO in an online race. */
  raceTime: number;
  /** Seconds of the current frame still to be simulated. */
  owed: number;
  /** Where a typical car is, used to time lane changes the same way for both players. */
  pace: { time: number; distance: number };
  phase: Phase;
  /** Solo Hardcore Mode: the first crash ends the run and every point counts twice. */
  hardcore: boolean;
  /** What the player's car multiplies every point by. Always 1 in an online race. */
  carBonus: number;
  time: number;
  timer: number;
  distance: number;
  speed: number;
  x: number;
  vx: number;
  score: number;
  bonus: number;
  hull: number;
  nitro: number;
  /** Seconds left on the Nitro boost. */
  overdrive: number;
  boosting: boolean;
  safe: number;
  combo: number;
  comboTime: number;
  /** Near misses in a row. Ends on a crash, or after STREAK_SECONDS without another one. */
  streak: number;
  streakTime: number;
  nearMisses: number;
  checkpoints: number;
  topSpeed: number;
  traffic: Vehicle[];
  pickups: Pickup[];
  nextRow: number;
  openLane: number;
  nextPickup: number;
  nextId: number;
  events: GameEvent[];
};

export function newGame(): Game {
  return {
    phase: "ready",
    course: undefined,
    raceTime: 0,
    owed: 0,
    pace: { time: 0, distance: 0 },
    hardcore: false,
    carBonus: 1,
    time: 0,
    timer: 0,
    distance: 0,
    speed: 0,
    x: LANES[2],
    vx: 0,
    score: 0,
    bonus: 0,
    hull: MAX_HULL,
    nitro: 0.6,
    overdrive: 0,
    boosting: false,
    safe: 0,
    combo: 0,
    comboTime: 0,
    streak: 0,
    streakTime: 0,
    nearMisses: 0,
    checkpoints: 0,
    topSpeed: 0,
    traffic: [],
    pickups: [],
    nextRow: 90,
    openLane: 2,
    nextPickup: 180,
    nextId: 1,
    events: [],
  };
}

export const OVERDRIVE_SECONDS = 8;

/**
 * The Extra Life boost: repairs one crash, or puts a wrecked car back on the road.
 * A Hardcore run never takes it.
 */
export function extraLife(game: Game): boolean {
  if (game.hardcore) return false;
  if (game.phase === "wrecking") {
    game.phase = "playing";
    game.timer = 0;
    game.hull = 1;
  } else if (game.phase === "playing" && game.hull < MAX_HULL) {
    game.hull = gainLife(game.hull, MAX_HULL, game.hardcore);
  } else {
    return false;
  }
  game.safe = 2.5;
  return true;
}

export function launch(game: Game, course?: Course, hardcore = false, carBonus = 1): void {
  // Online races use the room countdown. Both seats start on the same course.
  Object.assign(game, newGame(), { phase: "countdown" as Phase, timer: course ? 0 : 2.4, nextId: game.nextId, course, hardcore, carBonus: course ? 1 : carBonus, hull: maxLives(MAX_HULL, hardcore) });
  fill(game);
}

const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(high, value));

/** Longer than the combo, so that a long streak is hard but possible. */
export const STREAK_SECONDS = 10;

/** Near misses in a row, and what every point earned from then on is worth. */
export const STREAK_BONUSES = [
  { streak: 100, multiplier: 1.5 },
  { streak: 25, multiplier: 1.2 },
  { streak: 10, multiplier: 1.1 },
];

export function streakMultiplier(streak: number): number {
  return STREAK_BONUSES.find((bonus) => streak >= bonus.streak)?.multiplier ?? 1;
}

/** Points as the player sees them, after the car and Hardcore bonuses. */
function awarded(game: Game, points: number): number {
  return scorePoints(Math.round(points * game.carBonus), game.hardcore);
}

export function cruiseSpeed(distance: number): number {
  return 40 + Math.min(30, distance / 130);
}

function pick<T>(list: T[], roll: number): T {
  return list[Math.floor(roll * list.length)];
}

// Online traffic keeps moving from the start of the race instead of waiting for a player to get
// near. A player closes on it more slowly than on parked rows, so the rows sit closer together
// and get harder sooner. Together these keep the road about as busy as in a solo run.
const SHARED_GAP = 0.62;

/** Race time at which a typical car reaches the row that starts at `base`. */
function meetTime(game: Game, base: number): number {
  const pace = game.pace;
  while (pace.distance - TRAFFIC_SPEED * pace.time < base) {
    pace.distance += cruiseSpeed(pace.distance) * 0.1;
    pace.time += 0.1;
  }
  return pace.time;
}

/** Puts an online car where it is at the current race time, whenever it was added. */
function placeShared(game: Game, car: Vehicle) {
  car.s = car.base! + TRAFFIC_SPEED * game.raceTime;
  if (car.changeAt === undefined) return;
  const since = game.raceTime - car.changeAt;
  if (since < 0) return;
  const from = LANES[car.from!];
  const goal = LANES[car.target];
  const slide = 3.2 * Math.max(0, since - 1);
  car.signal = Math.max(0, 1 - since);
  car.x = from + clamp(goal - from, -slide, slide);
  car.lane = car.x === goal ? car.target : car.from!;
}

/** Follows the match clock: small errors are eased out, a long gap is caught up at once. */
function advanceRace(game: Game, clockDt: number) {
  const first = game.raceTime === 0;
  game.raceTime += clockDt;
  const error = (game.course?.clock?.() ?? game.raceTime + game.owed) - game.owed - game.raceTime;
  if (first || Math.abs(error) > 1) {
    game.raceTime = Math.max(0, game.raceTime + error);
    // The traffic just jumped, so do not let it land on the player.
    if (!first) game.safe = Math.max(game.safe, 1.5);
  } else game.raceTime += clamp(error, -0.15 * clockDt, 0.15 * clockDt);
}

/** Adds rows of traffic ahead. Every row leaves a lane open, next to the open lane before it. */
function fill(game: Game) {
  const course = game.course;
  const random = course?.traffic ?? Math.random;
  const drift = course ? TRAFFIC_SPEED * game.raceTime : 0;
  const spacing = course ? SHARED_GAP : 1;
  while (game.nextRow + drift < game.distance + SPAWN_AHEAD) {
    const s = game.nextRow;
    // How far a solo player would have driven to meet this row.
    const reached = s / spacing;
    const hard = Math.min(1, reached / 5000);
    const moves = [-1, 0, 1].map((step) => game.openLane + step).filter((lane) => lane >= 0 && lane <= 3);
    const open = pick(moves, random());
    const others = [0, 1, 2, 3].filter((lane) => lane !== open);
    // A random sort comparator consumes a different number of draws across JS engines.
    for (let i = others.length - 1; i > 0; i--) {
      const j = Math.floor(random() * (i + 1));
      [others[i], others[j]] = [others[j], others[i]];
    }
    const roll = random();
    const count = reached < 200 ? 1 : roll < 0.12 + hard * 0.3 ? 3 : roll < 0.6 + hard * 0.25 ? 2 : 1;
    const row: Vehicle[] = [];
    for (const lane of others.slice(0, count)) {
      const kind = pick<VehicleKind>(["sedan", "sedan", "suv", "coupe", "coupe", "truck"], random());
      const car: Vehicle = {
        id: game.nextId++,
        kind,
        paint: Math.floor(random() * 6),
        x: LANES[lane],
        s: s + (random() - 0.5) * 5,
        lane,
        open,
        target: lane,
        signal: 0,
        changer: reached > 1500 && random() < 0.1 + hard * 0.12,
        passed: false,
      };
      if (course) {
        // Decide the whole maneuver now, from the row alone, so both players see the same one.
        const roll = random();
        car.base = car.s;
        car.from = lane;
        const taken = [...others.slice(0, count), ...row.map((other) => other.target)];
        const choices = [lane - 1, lane + 1].filter((next) => next >= 0 && next <= 3 && next !== open && !taken.includes(next));
        const meet = meetTime(game, car.base);
        if (car.changer && choices.length) {
          car.target = pick(choices, roll);
          car.changeAt = meet - 2.6;
        }
        car.changer = false;
        placeShared(game, car);
      }
      row.push(car);
      game.traffic.push(car);
    }
    if (!course && s >= game.nextPickup) {
      game.pickups.push({ id: game.nextId++, x: LANES[open], s: s + 14 });
      game.nextPickup = s + 260 + random() * 180;
    }
    game.openLane = open;
    const gap = 46 - hard * 14;
    game.nextRow = s + (gap + random() * 24) * spacing;
  }
  // Bottles stand still while online traffic drives on, so they get their own stream.
  while (course && game.nextPickup < game.distance + SPAWN_AHEAD) {
    game.pickups.push({ id: game.nextId++, x: pick(LANES, course.pickups()), s: game.nextPickup });
    game.nextPickup += 260 + course.pickups() * 180;
  }
}

function changeLanes(game: Game, dt: number) {
  for (const car of game.traffic) {
    const ahead = car.s - game.distance;
    if (car.changer && car.target === car.lane && ahead > 45 && ahead < 110) {
      car.changer = false;
      const choices = [car.lane - 1, car.lane + 1].filter(
        (lane) =>
          lane >= 0 &&
          lane <= 3 &&
          lane !== car.open &&
          !game.traffic.some((other) => other !== car && (other.lane === lane || other.target === lane) && Math.abs(other.s - car.s) < 24),
      );
      if (choices.length) {
        car.target = pick(choices, Math.random());
        car.signal = 1;
      }
    }
    if (car.target !== car.lane) {
      if (car.signal > 0) car.signal -= dt;
      else {
        const goal = LANES[car.target];
        car.x += clamp(goal - car.x, -3.2 * dt, 3.2 * dt);
        if (Math.abs(goal - car.x) < 0.01) car.lane = car.target;
      }
    }
  }
}

/**
 * Plays one rendered frame. A solo run slows down when frames are slow. An online race is timed by
 * the match clock, so it catches up in small steps instead, and a slow device is not a slower car.
 */
export function playFrame(game: Game, input: Input, delta: number, continuousVisibleTimer = false): void {
  if (!game.course) {
    const { dt, clockDt } = frameSteps(delta, false);
    // Only a continuously visible web timer can safely consume an entire slow frame.
    // Unknown, hidden, resumed and native frames retain the original tab-switch cap.
    const timerDt = continuousVisibleTimer && dt > 0 && (game.phase === "countdown" || game.phase === "wrecking")
      ? Math.min(delta, Math.max(0, game.timer))
      : clockDt;
    return step(game, input, dt, timerDt);
  }
  if (!Number.isFinite(delta) || delta <= 0) return;
  const time = Math.min(delta, RACE_CATCH_UP);
  const steps = Math.ceil(time / PHYSICS_STEP_CAP - 1e-6);
  for (let i = 1; i <= steps; i++) {
    game.owed = (time * (steps - i)) / steps;
    step(game, input, time / steps);
  }
  game.owed = 0;
}

export function step(game: Game, input: Input, dt: number, clockDt: number = dt): void {
  if (game.phase === "ready" || game.phase === "over") return;
  game.time += clockDt;

  if (game.phase === "countdown") {
    // The countdown follows real time, not the clamped physics step.
    game.timer -= clockDt;
    if (game.timer <= 0) {
      game.phase = "playing";
      game.speed = 22;
      game.events.push({ type: "go" });
    }
    return;
  }

  if (game.course) advanceRace(game, clockDt);

  if (game.phase === "wrecking") {
    // The wreck-to-results delay is a timer too, so it follows real time.
    game.timer -= clockDt;
    game.speed *= Math.exp(-2.4 * dt);
    game.distance += game.speed * dt;
    for (const car of game.traffic) {
      if (game.course) placeShared(game, car);
      else car.s += TRAFFIC_SPEED * dt;
    }
    if (game.timer <= 0) {
      game.phase = "over";
      game.events.push({ type: "over" });
    }
    return;
  }

  // Speed. The car accelerates by itself; boost and brake push it either way.
  if (game.overdrive > 0) {
    game.overdrive = Math.max(0, game.overdrive - dt);
    game.nitro = 1;
  }
  game.boosting = input.boost && game.nitro > 0 && !input.brake;
  if (game.boosting) game.nitro = Math.max(0, game.nitro - 0.26 * dt);
  const cruise = cruiseSpeed(game.distance);
  const goal = input.brake ? cruise * 0.5 : game.boosting ? cruise * 1.42 : cruise;
  const rate = input.brake ? 2.6 : game.boosting ? 2.0 : game.speed > goal ? 0.9 : 0.75;
  game.speed += (goal - game.speed) * Math.min(1, rate * dt);
  game.topSpeed = Math.max(game.topSpeed, game.speed);

  // Steering.
  const steer = input.targetX !== null ? clamp((input.targetX - game.x) * 0.55, -1, 1) : input.steer;
  game.vx += (steer * STEER_SPEED - game.vx) * Math.min(1, 11 * dt);
  game.x += game.vx * dt;
  if (Math.abs(game.x) > ROAD_EDGE) {
    const side = Math.sign(game.x);
    game.x = side * ROAD_EDGE;
    game.vx = 0;
    game.speed *= Math.exp(-0.35 * dt);
    game.events.push({ type: "scrape", side });
  }

  const moved = game.speed * dt;
  game.distance += moved;
  game.safe = Math.max(0, game.safe - dt);
  game.comboTime = Math.max(0, game.comboTime - dt);
  if (game.comboTime === 0) game.combo = 0;
  game.streakTime = Math.max(0, game.streakTime - dt);
  if (game.streakTime === 0) game.streak = 0;

  if (!game.course) changeLanes(game, dt);
  for (const car of game.traffic) {
    const before = car.s - (game.distance - moved);
    if (game.course) placeShared(game, car);
    else car.s += TRAFFIC_SPEED * dt;
    const ahead = car.s - game.distance;
    const size = VEHICLE_SIZES[car.kind];
    const gap = Math.abs(car.x - game.x) - size.w - CAR_HALF_WIDTH;
    if (game.safe === 0 && gap < -0.12 && Math.abs(ahead) < size.l + CAR_HALF_LENGTH - 0.15) {
      game.hull -= 1;
      game.safe = 2.2;
      game.speed = Math.max(16, game.speed * 0.45);
      game.combo = 0;
      game.streak = 0;
      game.boosting = false;
      car.s = -1e6;
      if (game.course) car.base = -1e6;
      game.events.push({ type: "crash", x: game.x, hull: game.hull });
      if (game.hull <= 0) {
        game.phase = "wrecking";
        game.timer = 1.8;
      }
      continue;
    }
    if (!car.passed && before >= 0 && ahead < 0) {
      car.passed = true;
      if (gap >= -0.12 && gap < NEAR_GAP && game.safe === 0) {
        game.combo += 1;
        game.comboTime = 3.5;
        game.nearMisses += 1;
        const earlier = streakMultiplier(game.streak);
        game.streak += 1;
        game.streakTime = STREAK_SECONDS;
        const multiplier = streakMultiplier(game.streak);
        const points = Math.round(100 * Math.min(5, game.combo) * multiplier);
        game.bonus += points;
        game.nitro = Math.min(1, game.nitro + 0.13);
        game.events.push({ type: "near", points: awarded(game, points), combo: game.combo, x: car.x, streak: game.streak, multiplier, raised: multiplier > earlier });
      }
    }
  }
  game.traffic = game.traffic.filter((car) => car.s - game.distance > -30);

  game.pickups = game.pickups.filter((item) => {
    const ahead = item.s - game.distance;
    if (Math.abs(ahead) < 2.6 + moved && Math.abs(item.x - game.x) < 1.6) {
      game.nitro = Math.min(1, game.nitro + 0.4);
      game.events.push({ type: "nitro" });
      return false;
    }
    return ahead > -12;
  });

  // Boosting doubles the points for distance, and a near-miss streak multiplies all points.
  const multiplier = streakMultiplier(game.streak);
  game.bonus += moved * ((game.boosting ? 2 : 1) * multiplier - 1);
  const km = Math.floor(game.distance / CHECKPOINT);
  if (km > game.checkpoints && game.phase === "playing") {
    game.checkpoints = km;
    const points = Math.round(500 * multiplier);
    game.bonus += points;
    game.events.push({ type: "checkpoint", km, points: awarded(game, points) });
  }
  // Distance and bonus stay raw; the car and Hardcore multipliers apply to the whole total.
  game.score = scorePoints(Math.floor((game.distance + game.bonus) * game.carBonus), game.hardcore);
  fill(game);
}
