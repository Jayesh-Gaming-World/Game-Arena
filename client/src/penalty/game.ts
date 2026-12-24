// Penalty Kings rules and ball flight. World units are metres: the goal line is z = 0,
// the net is behind it (negative z) and the penalty spot is at z = 11.

export const GOAL_HALF = 3.66;
export const GOAL_HEIGHT = 2.44;
export const SPOT_Z = 11;
export const BALL_RADIUS = 0.15;
export const KICKS = 10;
export const NET_DEPTH = 2;
export const RUNUP_SECONDS = 0.8;
export const SWEET_LOW = 0.58;
export const SWEET_HIGH = 0.82;
const KEEPER_Z = 0.45;
const GRAVITY = 9.8;

export type Phase = "ready" | "aim" | "charging" | "runup" | "flight" | "result" | "over";
export type Outcome = "goal" | "saved" | "post" | "wide" | "over";
export type Point = { x: number; y: number };

export type Input = {
  /** Pointer position on the goal plane, set by the scene. Cleared once used. */
  target: Point | null;
  /** Pointer in normalised device coordinates, waiting for the scene to project it. */
  pointer: Point | null;
  left: boolean;
  right: boolean;
  up: boolean;
  down: boolean;
};

export type Shot = {
  tx: number;
  ty: number;
  seconds: number;
  arc: number;
  outcome: Outcome;
  points: number;
  crown: boolean;
  topCorner: boolean;
  /** Where the keeper throws his hands, and how fast he gets there. */
  dive: Point;
  diveSpeed: number;
};

export type Game = {
  phase: Phase;
  timer: number;
  clock: number;
  aim: Point;
  power: number;
  charge: number;
  score: number;
  goals: number;
  crowns: number;
  streak: number;
  bestStreak: number;
  results: Outcome[];
  shot: Shot | null;
  crown: Point;
  ball: { x: number; y: number; z: number };
  velocity: { x: number; y: number; z: number };
  spin: number;
  /** Ball is loose after reaching the goal: rebounding or caught in the net. */
  loose: boolean;
  netHit: { x: number; y: number; time: number };
  last: Shot | null;
};

export type GameEvent =
  | { type: "kick"; power: number }
  | { type: "result"; shot: Shot; final: boolean }
  | { type: "over" };

const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));

export function newInput(): Input {
  return { target: null, pointer: null, left: false, right: false, up: false, down: false };
}

function placeCrown(random: () => number): Point {
  const side = random() < 0.5 ? -1 : 1;
  return { x: side * (1.5 + random() * 1.55), y: 0.55 + random() * 1.35 };
}

export function newGame(random: () => number = Math.random): Game {
  return {
    phase: "ready",
    timer: 0,
    clock: 0,
    aim: { x: 0, y: 1.1 },
    power: 0,
    charge: 0,
    score: 0,
    goals: 0,
    crowns: 0,
    streak: 0,
    bestStreak: 0,
    results: [],
    shot: null,
    crown: placeCrown(random),
    ball: { x: 0, y: BALL_RADIUS, z: SPOT_Z },
    velocity: { x: 0, y: 0, z: 0 },
    spin: 0,
    loose: false,
    netHit: { x: 0, y: 1, time: -10 },
    last: null,
  };
}

export function start(game: Game, random: () => number = Math.random) {
  Object.assign(game, newGame(random), { phase: "aim", clock: game.clock });
}

function nextKick(game: Game) {
  game.phase = "aim";
  game.timer = 0;
  game.power = 0;
  game.shot = null;
  game.loose = false;
  game.ball = { x: 0, y: BALL_RADIUS, z: SPOT_Z };
  game.crown = placeCrown(Math.random);
}

export function startCharge(game: Game) {
  if (game.phase !== "aim") return;
  game.phase = "charging";
  game.charge = 0;
  game.power = 0;
}

export function releaseCharge(game: Game, random: () => number = Math.random): boolean {
  if (game.phase !== "charging") return false;
  game.shot = planShot(game, game.aim, Math.max(0.08, game.power), random);
  game.phase = "runup";
  game.timer = 0;
  return true;
}

/** How far the ball can stray from the aim point at this power, in metres. */
export function spread(power: number): number {
  return 0.13 + Math.max(0, power - SWEET_HIGH) * 2.4 + Math.max(0, 0.35 - power) * 0.5;
}

function gaussian(random: () => number) {
  return Math.sqrt(-2 * Math.log(Math.max(1e-6, random()))) * Math.cos(2 * Math.PI * random());
}

/** The keeper's hips, lean and hands for a dive, so the picture and the save check agree. */
export function keeperRig(dive: Point, reach: number) {
  const k = clamp(reach, 0, 1);
  const footX = dive.x * 0.28;
  const dx = dive.x - footX;
  const dy = dive.y - 0.35;
  const length = Math.hypot(dx, dy) || 1;
  const lean = Math.atan2(dx, Math.max(0.05, dy));
  const fullHip = { x: dive.x - (dx / length) * 1.3, y: Math.max(0.32, dive.y - (dy / length) * 1.3) };
  const hip = { x: fullHip.x * k, y: 0.92 + (fullHip.y - 0.92) * k };
  const angle = lean * k;
  // Hands go from the ready position out to the end of the stretched arms.
  const hands = {
    x: hip.x + Math.sin(angle) * (0.35 + 0.95 * k),
    y: hip.y + Math.cos(angle) * (0.35 + 0.95 * k),
  };
  return { hip, angle, hands };
}

export function diveReach(shot: Shot, secondsSinceKick: number): number {
  const distance = Math.max(0.6, Math.hypot(shot.dive.x, shot.dive.y - 1.1));
  const linear = clamp(((secondsSinceKick - 0.04) * shot.diveSpeed) / distance, 0, 1);
  return 1 - (1 - linear) * (1 - linear);
}

function segmentDistance(p: Point, a: Point, b: Point) {
  const abx = b.x - a.x;
  const aby = b.y - a.y;
  const t = clamp(((p.x - a.x) * abx + (p.y - a.y) * aby) / (abx * abx + aby * aby || 1), 0, 1);
  return Math.hypot(p.x - a.x - abx * t, p.y - a.y - aby * t);
}

function flightPoint(shot: { tx: number; ty: number; arc: number }, s: number) {
  return {
    x: shot.tx * s,
    y: BALL_RADIUS + (shot.ty - BALL_RADIUS) * s + shot.arc * Math.sin(Math.PI * Math.min(1, s)),
    z: SPOT_Z * (1 - s),
  };
}

/** Everything about a kick is decided when it is struck; the scene then plays it out. */
export function planShot(game: Game, aim: Point, power: number, random: () => number): Shot {
  const error = spread(power);
  const tx = aim.x + gaussian(random) * error;
  let ty = aim.y + gaussian(random) * error * 0.6 + Math.max(0, power - 0.86) * 7;
  // A soft kick cannot reach the top of the goal.
  if (power < 0.45) ty = Math.min(ty, 0.35 + power * 3.4);
  ty = Math.max(BALL_RADIUS, ty);
  const seconds = SPOT_Z / (13 + 17 * power);
  const arc = (1 - power) * 0.55;

  // Keeper: sometimes reads the kick, otherwise commits to a side. He reads soft kicks more often.
  const reads = random() < Math.min(0.85, 0.32 + game.goals * 0.04 + Math.max(0, 0.6 - power) * 1.5);
  let dive: Point;
  if (reads) {
    dive = { x: tx + gaussian(random) * 0.4, y: ty + gaussian(random) * 0.3 };
  } else {
    const side = Math.floor(random() * 3) - 1;
    dive = { x: side * (1.8 + random() * 1.1), y: 0.4 + random() * 1.3 };
  }
  dive = { x: clamp(dive.x, -3.15, 3.15), y: clamp(dive.y, 0.3, 2.3) };

  const shot: Shot = {
    tx, ty, seconds, arc, dive,
    diveSpeed: 8.3 + game.goals * 0.18,
    outcome: "goal", points: 0, crown: false, topCorner: false,
  };

  const insideWidth = GOAL_HALF - Math.abs(tx);
  const underBar = GOAL_HEIGHT - ty;
  const atKeeper = 1 - KEEPER_Z / SPOT_Z;
  const ball = flightPoint(shot, atKeeper);
  const rig = keeperRig(dive, diveReach(shot, seconds * atKeeper));
  const saved =
    segmentDistance(ball, rig.hip, rig.hands) < BALL_RADIUS + 0.21 ||
    segmentDistance(ball, { x: rig.hip.x, y: rig.hip.y - 0.55 }, rig.hip) < BALL_RADIUS + 0.17;

  if (insideWidth < -BALL_RADIUS) shot.outcome = "wide";
  else if (underBar < -BALL_RADIUS) shot.outcome = "over";
  else if (saved) shot.outcome = "saved";
  // Clipping the woodwork from outside bounces away; clipping it from inside still goes in.
  else if (insideWidth < 0.02 || underBar < 0.02) shot.outcome = "post";

  if (shot.outcome === "goal") {
    const wide = clamp((Math.abs(tx) - 1.4) / 2, 0, 1);
    const high = clamp((ty - 0.9) / 1.3, 0, 1);
    const streak = Math.min(game.streak, 4) * 25;
    shot.topCorner = Math.abs(tx) > 2.4 && ty > 1.6;
    shot.crown = Math.hypot(tx - game.crown.x, ty - game.crown.y) < 0.48;
    shot.points = 100 + Math.round(wide * 60 + high * 40) + streak + (shot.crown ? 150 : 0);
  }
  return shot;
}

function settleResult(game: Game, shot: Shot, events: GameEvent[]) {
  game.results.push(shot.outcome);
  game.score += shot.points;
  if (shot.outcome === "goal") {
    game.goals += 1;
    game.streak += 1;
    game.bestStreak = Math.max(game.bestStreak, game.streak);
  } else {
    game.streak = 0;
  }
  if (shot.crown) game.crowns += 1;
  game.last = shot;
  events.push({ type: "result", shot, final: game.results.length >= KICKS });
}

/** The ball has reached the goal (or the keeper): set it loose with the right bounce. */
function arrive(game: Game, shot: Shot) {
  const vx = shot.tx / shot.seconds;
  const vy = (shot.ty - BALL_RADIUS) / shot.seconds - (Math.PI * shot.arc) / shot.seconds;
  const vz = -SPOT_Z / shot.seconds;
  game.loose = true;
  if (shot.outcome === "saved") {
    game.velocity = { x: vx * 0.25 + (game.ball.x >= 0 ? 2.6 : -2.6), y: 2.4 + Math.random() * 2, z: -vz * 0.22 };
  } else if (shot.outcome === "post") {
    const bar = GOAL_HEIGHT - shot.ty < 0.02;
    game.velocity = { x: bar ? vx * 0.3 : -vx * 0.6, y: bar ? 4.5 : vy * 0.3 + 1, z: -vz * 0.35 };
  } else {
    game.velocity = { x: vx * 0.7, y: vy * 0.5, z: vz * 0.7 };
  }
}

function moveLoose(game: Game, dt: number) {
  const { ball, velocity } = game;
  const inGoal = game.shot?.outcome === "goal";
  velocity.y -= GRAVITY * dt;
  ball.x += velocity.x * dt;
  ball.y += velocity.y * dt;
  ball.z += velocity.z * dt;
  if (inGoal) {
    if (ball.z < -NET_DEPTH + 0.3) {
      ball.z = -NET_DEPTH + 0.3;
      if (velocity.z < -3) game.netHit = { x: ball.x, y: ball.y, time: game.clock };
      velocity.z *= -0.08;
      velocity.x *= 0.25;
      velocity.y *= 0.25;
    }
    if (Math.abs(ball.x) > GOAL_HALF - BALL_RADIUS) {
      ball.x = Math.sign(ball.x) * (GOAL_HALF - BALL_RADIUS);
      velocity.x *= -0.2;
    }
    if (ball.y > GOAL_HEIGHT - BALL_RADIUS) {
      ball.y = GOAL_HEIGHT - BALL_RADIUS;
      velocity.y = -Math.abs(velocity.y) * 0.2;
    }
  }
  if (ball.y < BALL_RADIUS) {
    ball.y = BALL_RADIUS;
    velocity.y = Math.abs(velocity.y) > 1 ? -velocity.y * 0.5 : 0;
    velocity.x *= 0.86;
    velocity.z *= 0.86;
  }
}

export function step(game: Game, input: Input, dt: number): GameEvent[] {
  const events: GameEvent[] = [];
  game.clock += dt;
  game.timer += dt;

  if (game.phase === "aim" || game.phase === "charging") {
    if (input.target) {
      game.aim = { x: input.target.x, y: input.target.y };
      input.target = null;
    }
    game.aim.x += ((input.right ? 1 : 0) - (input.left ? 1 : 0)) * 3.4 * dt;
    game.aim.y += ((input.up ? 1 : 0) - (input.down ? 1 : 0)) * 2 * dt;
    game.aim.x = clamp(game.aim.x, -4.1, 4.1);
    game.aim.y = clamp(game.aim.y, 0.2, 2.75);
  } else {
    input.target = null;
  }

  if (game.phase === "charging") {
    // The meter climbs and falls, so letting go at the right moment is part of the kick.
    game.charge += dt / 1.05;
    const cycle = game.charge % 2;
    game.power = cycle <= 1 ? cycle : 2 - cycle;
  }

  const shot = game.shot;
  if (game.phase === "runup" && shot && game.timer >= RUNUP_SECONDS) {
    game.phase = "flight";
    game.timer = 0;
    events.push({ type: "kick", power: game.power });
  }

  if (game.phase === "flight" && shot) {
    const stopAt = shot.outcome === "saved" ? 1 - KEEPER_Z / SPOT_Z : 1;
    const s = game.timer / shot.seconds;
    game.spin += dt * 22;
    if (s >= stopAt) {
      const at = flightPoint(shot, stopAt);
      game.ball = at;
      arrive(game, shot);
      game.phase = "result";
      game.timer = 0;
      settleResult(game, shot, events);
    } else {
      game.ball = flightPoint(shot, s);
    }
  } else if ((game.phase === "result" || game.phase === "over") && game.loose) {
    moveLoose(game, dt);
    game.spin += dt * Math.hypot(game.velocity.x, game.velocity.z) * 2;
  }

  if (game.phase === "result" && game.timer > 2.1) {
    if (game.results.length >= KICKS) {
      game.phase = "over";
      events.push({ type: "over" });
    } else {
      nextKick(game);
    }
  }
  return events;
}
