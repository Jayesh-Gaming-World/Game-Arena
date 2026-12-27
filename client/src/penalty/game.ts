// Penalty Kings rules and ball flight. World units are metres: the goal line is z = 0,
// the net is behind it (negative z) and the penalty spot is at z = 11.

export const GOAL_HALF = 3.66;
export const GOAL_HEIGHT = 2.44;
export const SPOT_Z = 11;
export const BALL_RADIUS = 0.15;
export const KICKS = 10;
export const NET_DEPTH = 2;
export const RUNUP_SECONDS = 0.8;
// Power timing matches Fast Hoops: the needle sweeps between these limits, one way in POWER_SWEEP_SECONDS.
export const POWER_MIN = 0.05;
export const POWER_MAX = 0.98;
export const POWER_SWEEP_SECONDS = 1.35;
export const SWEET_LOW = 0.58;
export const SWEET_HIGH = 0.86;

/** Fast Hoops's triangle sweep: 0.05 -> 0.98 in 1.35 s, then back. */
export function readPower(powerTime: number): number {
  const span = POWER_MAX - POWER_MIN;
  const cycle = POWER_SWEEP_SECONDS * 2;
  const wrapped = ((powerTime % cycle) + cycle) % cycle;
  const progress = wrapped <= POWER_SWEEP_SECONDS ? wrapped / POWER_SWEEP_SECONDS : (cycle - wrapped) / POWER_SWEEP_SECONDS;
  return POWER_MIN + progress * span;
}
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
  /** Draw-your-shot input: stage pixels of the stroke being drawn, and a path just released. */
  stroke: Point[] | null;
  drawnStroke: Point[] | null;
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
  /** Lateral curl in metres at mid-flight: positive bends to the right, negative to the left. */
  curve: number;
  /** Where the keeper throws his hands, and how fast he gets there. */
  dive: Point;
  diveSpeed: number;
};

/** A path the player drew with "Draw your shot". Stage pixels, y down. */
export type DrawnPath = {
  points: Point[];
  /** True once the scene has turned the stroke into a target and curl. */
  ready: boolean;
  target: Point;
  curve: number;
  label: "Left curl" | "Right curl" | "Straight";
};

export type DrawState = {
  /** "drawing": waiting for a stroke. "locked": path set, ready to charge. */
  mode: "off" | "drawing" | "locked";
  stroke: Point[];
  path: DrawnPath | null;
};

export function newDraw(): DrawState {
  // Every kick starts ready to draw: drawing is the only way to shoot.
  return { mode: "drawing", stroke: [], path: null };
}

/** True once a drawn path is locked in and ready for the power bar. */
export function pathLocked(game: Game): boolean {
  return game.draw.mode === "locked" && Boolean(game.draw.path?.ready);
}

type KickUndo = { kicks: number; score: number; goals: number; crowns: number; streak: number; bestStreak: number; crown: Point };

export type Game = {
  duelRoom?: string;
  draw: DrawState;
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
  /** How things stood before the latest kick, so the Retry boost can put them back. */
  undo: KickUndo | null;
  /** Kicks left with the Sweet Strike boost. */
  sweetKicks: number;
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
  return { target: null, pointer: null, stroke: null, drawnStroke: null, left: false, right: false, up: false, down: false };
}

function placeCrown(random: () => number): Point {
  const side = random() < 0.5 ? -1 : 1;
  return { x: side * (1.5 + random() * 1.55), y: 0.55 + random() * 1.35 };
}

export function newGame(random: () => number = Math.random): Game {
  return {
    duelRoom: undefined,
    draw: newDraw(),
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
    undo: null,
    sweetKicks: 0,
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
  game.power = POWER_MIN;
  game.shot = null;
  game.loose = false;
  game.draw = newDraw();
  game.ball = { x: 0, y: BALL_RADIUS, z: SPOT_Z };
  game.crown = placeCrown(game.duelRoom ? kickRandom(game.duelRoom, game.results.length) : Math.random);
}

/** Tap to lock: one press freezes the sweeping needle and strikes the ball. */
export function lockPower(game: Game, random: () => number = Math.random): boolean {
  if (game.phase !== "charging" || !pathLocked(game)) return false;
  const drawn = game.draw.path!;
  game.aim = { ...drawn.target };
  game.undo = { kicks: game.results.length, score: game.score, goals: game.goals, crowns: game.crowns, streak: game.streak, bestStreak: game.bestStreak, crown: { ...game.crown } };
  if (game.sweetKicks > 0) {
    game.sweetKicks -= 1;
    game.power = clamp(game.power, SWEET_LOW + 0.02, SWEET_HIGH - 0.02);
  }
  game.shot = planShot(game, drawn.target, Math.max(0.08, game.power), random, drawn.curve);
  game.phase = "runup";
  game.timer = 0;
  return true;
}


export function canRetryKick(game: Game): boolean {
  const { undo, results } = game;
  // The final kick ends the shootout and posts the score, so it cannot be taken again.
  return Boolean(undo) && !game.duelRoom && results.length === undo!.kicks + 1 && results.length < KICKS &&
    results[results.length - 1] !== "goal" && (game.phase === "result" || game.phase === "aim" || game.phase === "charging");
}

/** Puts the last missed kick back on the spot. */
export function retryKick(game: Game): boolean {
  if (!canRetryKick(game)) return false;
  const { kicks, crown, ...totals } = game.undo!;
  game.results.length = kicks;
  nextKick(game);
  Object.assign(game, totals, { crown, undo: null, last: null });
  return true;
}

// Room and kick determine all variation, independent of frame rate and player input timing.
function kickRandom(room: string, kick: number) {
  let seed = kick + 1;
  for (let i = 0; i < room.length; i++) seed = Math.imul(seed ^ room.charCodeAt(i), 16777619);
  return () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
}

type DuelEvent = { seat: number; data: number[] };

export function startDuel(game: Game, room: string, events: DuelEvent[] = []) {
  start(game, kickRandom(room, 0));
  game.duelRoom = room;
  // Reconnect at the current turn. Keep the latest complete pair for animation.
  while (game.results.length < KICKS - 1 && (game.results.length + 1) * 2 < events.length && replayDuelKick(game, events)) {
    settleResult(game, game.shot!, []);
    nextKick(game);
  }
}

export function duelGoals(results: string[], seat: number): number {
  return results.filter((result, kick) => kick % 2 === seat && result === "goal").length;
}

export function duelShot(game: Game) {
  if (game.phase !== "charging" || !pathLocked(game)) return null;
  const { target, curve } = game.draw.path!;
  return [target.x, target.y, game.power, curve].map(value => Math.round(value * 1000));
}

/** Only replay complete, revealed pairs. Ignore echoes while the kick is in flight. */
export function replayDuelKick(game: Game, events: DuelEvent[]): boolean {
  const kick = game.results.length;
  if (!game.duelRoom || kick >= KICKS || (game.phase !== "aim" && game.phase !== "charging")) return false;
  const keeper = events[kick * 2];
  const striker = events[kick * 2 + 1];
  if (keeper?.seat !== 1 - kick % 2 || keeper.data.length !== 1 || striker?.seat !== kick % 2 || striker.data.length !== 4) return false;
  const [x, y, power, curve] = striker.data;
  game.aim = { x: x / 1000, y: y / 1000 };
  game.power = power / 1000;
  game.draw = newDraw();
  game.shot = planShot(game, game.aim, Math.max(0.08, game.power), kickRandom(game.duelRoom, kick + KICKS), curve / 1000, keeper.data[0]);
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

/** Sideways offset of a curved shot at fraction s of the flight: a smooth bow that starts and ends on the line. */
export function curlAt(curve: number, s: number): number {
  return curve * Math.sin(Math.PI * Math.min(1, Math.max(0, s)));
}

export function flightPoint(shot: { tx: number; ty: number; arc: number; curve?: number }, s: number) {
  return {
    x: shot.tx * s + curlAt(shot.curve ?? 0, s),
    y: BALL_RADIUS + (shot.ty - BALL_RADIUS) * s + shot.arc * Math.sin(Math.PI * Math.min(1, s)),
    z: SPOT_Z * (1 - s),
  };
}

/**
 * Smooth a drawn stroke into a quadratic curve and measure how much it bows.
 * Points are stage pixels (y down). Returns null for strokes too short to be a shot.
 */
export function analyseStroke(stroke: Point[]): { points: Point[]; bow: number } | null {
  const start = stroke[0]!;
  const end = stroke[stroke.length - 1]!;
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const chord = Math.hypot(dx, dy);
  if (chord < 40 || end.y > start.y - 20) return null;
  // Resample by arc length so the fit does not depend on pointer speed.
  const lengths = [0];
  for (let i = 1; i < stroke.length; i += 1) lengths.push(lengths[i - 1]! + Math.hypot(stroke[i]!.x - stroke[i - 1]!.x, stroke[i]!.y - stroke[i - 1]!.y));
  const total = lengths[lengths.length - 1]! || 1;
  const samples: { p: Point; t: number }[] = [];
  let j = 0;
  const N = 32;
  for (let k = 0; k <= N; k += 1) {
    const want = (total * k) / N;
    while (j < lengths.length - 2 && lengths[j + 1]! < want) j += 1;
    const span = lengths[j + 1]! - lengths[j]! || 1;
    const f = clamp((want - lengths[j]!) / span, 0, 1);
    const a = stroke[j]!;
    const b = stroke[Math.min(stroke.length - 1, j + 1)]!;
    samples.push({ p: { x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f }, t: k / N });
  }
  // Fit a quadratic Bezier with fixed ends: least squares for the control point.
  let sAA = 0, sAB = 0, sBB = 0;
  const rX = { a: 0, b: 0 };
  const rY = { a: 0, b: 0 };
  for (const { p, t } of samples) {
    const A = (1 - t) * (1 - t);
    const B = 2 * (1 - t) * t;
    const C = t * t;
    const rx = p.x - A * start.x - C * end.x;
    const ry = p.y - A * start.y - C * end.y;
    sAA += A * A * 0 + B * B; sAB += 0; sBB += 0;
    rX.a += B * rx; rY.a += B * ry;
  }
  void sAB; void sBB;
  const control = sAA > 0 ? { x: rX.a / sAA, y: rY.a / sAA } : { x: (start.x + end.x) / 2, y: (start.y + end.y) / 2 };
  const points: Point[] = [];
  for (let k = 0; k <= 48; k += 1) {
    const t = k / 48;
    const A = (1 - t) * (1 - t), B = 2 * (1 - t) * t, C = t * t;
    points.push({ x: A * start.x + B * control.x + C * end.x, y: A * start.y + B * control.y + C * end.y });
  }
  // Signed bow: how far the fitted curve sits off the chord at its middle, as a share of the chord.
  const mid = points[24]!;
  const cross = (dx * (mid.y - start.y) - dy * (mid.x - start.x)) / chord;
  // cross > 0 means the curve bulges to the right of an upward stroke? In screen coords (y down),
  // for an upward stroke (dy < 0) a bulge to the right (positive x) gives cross = -dy * (mid.x - ...) > 0.
  return { points, bow: cross / chord };
}

/** Everything about a kick is decided when it is struck; the scene then plays it out. */
export function planShot(game: Game, aim: Point, power: number, random: () => number, curve = 0, zone?: number): Shot {
  const error = spread(power);
  const tx = aim.x + gaussian(random) * error;
  let ty = aim.y + gaussian(random) * error * 0.6 + Math.max(0, power - 0.86) * 7;
  // A soft kick cannot reach the top of the goal.
  if (power < 0.45) ty = Math.min(ty, 0.35 + power * 3.4);
  ty = Math.max(BALL_RADIUS, ty);
  const seconds = SPOT_Z / (13 + 17 * power);
  const arc = (1 - power) * 0.55;

  // The keeper commits to one of six areas before the striker shoots. Check where
  // the ball crosses the keeper's plane, including curl, not its final position.
  const atKeeper = 1 - KEEPER_Z / SPOT_Z;
  const ball = flightPoint({ tx, ty, arc, curve }, atKeeper);
  const column = ball.x < -GOAL_HALF / 3 ? 0 : ball.x > GOAL_HALF / 3 ? 2 : 1;
  const ballZone = column + (ball.y >= GOAL_HEIGHT / 2 ? 3 : 0);
  let dive: Point;
  if (zone !== undefined) {
    dive = zone === ballZone
      ? { x: ball.x, y: ball.y }
      : { x: (zone % 3 - 1) * 2.65, y: zone >= 3 ? 2.1 : 0.55 };
  } else if (random() < Math.min(0.85, 0.32 + game.goals * 0.04 + Math.max(0, 0.6 - power) * 1.5)) {
    // A curled ball leaves the boot heading along its launch tangent, so a keeper who reads the
    // kick follows where it seems to be going early and can be bent around.
    const readX = tx + curve * 1.6;
    dive = { x: readX + gaussian(random) * 0.4, y: ty + gaussian(random) * 0.3 };
  } else {
    const side = Math.floor(random() * 3) - 1;
    dive = { x: side * (1.8 + random() * 1.1), y: 0.4 + random() * 1.3 };
  }
  dive = { x: clamp(dive.x, -3.15, 3.15), y: clamp(dive.y, 0.3, 2.3) };

  const shot: Shot = {
    tx, ty, seconds, arc, dive,
    diveSpeed: zone === undefined ? 8.3 + game.goals * 0.18 : 11,
    curve,
    outcome: "goal", points: 0, crown: false, topCorner: false,
  };

  const insideWidth = GOAL_HALF - Math.abs(tx);
  const underBar = GOAL_HEIGHT - ty;
  const rig = keeperRig(dive, diveReach(shot, seconds * atKeeper));
  const saved = zone !== undefined ? zone === ballZone :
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
  const vx = (shot.tx - Math.PI * shot.curve) / shot.seconds;
  const vy = (shot.ty - BALL_RADIUS) / shot.seconds - (Math.PI * shot.arc) / shot.seconds;
  const vz = -SPOT_Z / shot.seconds;
  game.loose = true;
  if (shot.outcome === "saved") {
    game.velocity = { x: vx * 0.25 + (game.ball.x >= 0 ? 2.6 : -2.6), y: game.duelRoom ? 3.4 : 2.4 + Math.random() * 2, z: -vz * 0.22 };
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

  const draw = game.draw;
  if (draw.mode !== "off" && game.phase !== "aim" && game.phase !== "charging") {
    // The kick is under way: forget the drawn path once it has been struck, ready for the next kick.
    if (game.phase !== "runup") game.draw = newDraw();
    input.stroke = null;
    input.drawnStroke = null;
  } else if (draw.mode !== "off") {
    if (input.stroke) {
      draw.stroke = input.stroke;
      input.stroke = null;
    }
    if (input.drawnStroke) {
      const stroke = input.drawnStroke;
      input.drawnStroke = null;
      const fit = stroke.length >= 2 ? analyseStroke(stroke) : null;
      if (fit) {
        draw.stroke = stroke;
        draw.path = { points: fit.points, ready: false, target: { x: 0, y: 1 }, curve: 0, label: "Straight" };
        draw.mode = "locked";
      } else {
        // Too short to be a shot: keep waiting for a proper stroke.
        draw.stroke = [];
        draw.mode = "drawing";
      }
    }
  } else {
    input.stroke = null;
    input.drawnStroke = null;
  }

  if (game.phase === "aim" || game.phase === "charging") {
    // The drawn path is the only aim: pointer aiming and the arrow keys no longer move it.
    input.target = null;
    input.left = input.right = input.up = input.down = false;
    if (draw.mode === "locked" && draw.path?.ready) game.aim = { ...draw.path.target };
  } else {
    input.target = null;
  }

  if (game.phase === "aim" && pathLocked(game)) {
    // The drawn path is locked: the power needle starts sweeping on its own.
    game.phase = "charging";
    game.charge = 0;
    game.power = POWER_MIN;
  } else if (game.phase === "charging" && !pathLocked(game)) {
    // Redrawn or cleared: park the needle until a new path is locked.
    game.phase = "aim";
    game.power = POWER_MIN;
  }

  if (game.phase === "charging") {
    // Sweeps back and forth like Fast Hoops's power meter until the player taps to lock it.
    game.charge += dt;
    game.power = readPower(game.charge);
  } else if (game.phase === "aim") {
    game.power = POWER_MIN;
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
