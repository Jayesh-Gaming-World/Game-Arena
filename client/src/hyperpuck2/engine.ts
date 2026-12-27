// Hyper Puck V2 rules and physics. Pure TypeScript (no DOM) so it can be unit tested.
// The rink is described in its own units: u runs along the table from your goal (0) to the
// CPU goal (LENGTH); v runs across it (0..WIDTH). The renderer turns this to fit the screen.

export const LENGTH = 1000;
export const WIDTH = 600;
export const PUCK_R = 27;
export const MALLET_R = 46;
export const GOAL_HALF = 108;
export const WIN_GOALS = 7;
export const MAX_PUCK_SPEED = 1700;
export const MAX_MALLET_SPEED = 2600;
/** Speed of a keyboard-steered mallet. */
export const KEY_SPEED = 900;
/** How far your mallet may reach past the center line, as a share of its radius. */
export const LINE_REACH = 0.3;
const WALL_BOUNCE = 0.9;
const MALLET_BOUNCE = 0.82;
const DRAG = 0.22;
const GOAL_PAUSE = 1.25;
const DROP_PAUSE = 0.85;

export type Difficulty = "casual" | "pro" | "master";

export type Level = {
  label: string;
  /** Top speed of the CPU mallet. */
  speed: number;
  /** Seconds between the CPU's looks at the puck. */
  react: number;
  /** How far off its aim can be, in rink units. */
  error: number;
  /** Speed of the CPU's swing through the puck. */
  strike: number;
  multiplier: number;
};

export const LEVELS: Record<Difficulty, Level> = {
  casual: { label: "Casual", speed: 430, react: 0.24, error: 70, strike: 520, multiplier: 1 },
  pro: { label: "Pro", speed: 760, react: 0.13, error: 34, strike: 950, multiplier: 1.5 },
  master: { label: "Master", speed: 1250, react: 0.06, error: 10, strike: 1450, multiplier: 2 },
};

export type Body = { u: number; v: number; vu: number; vv: number };
export type Phase = "ready" | "drop" | "play" | "goal" | "over";
export type Side = "player" | "ai";

export type GameEvent =
  | { type: "hit"; by: Side; speed: number }
  | { type: "wall"; speed: number }
  | { type: "drop" }
  | { type: "goal"; by: Side; u: number; v: number; points: number }
  | { type: "over"; won: boolean; score: number; bonus: number };

export type Input = {
  /** Where the pointer wants your mallet, or null to leave it where it is. */
  target: { u: number; v: number } | null;
  /** Keyboard direction in rink units, each -1, 0 or 1. */
  du: number;
  dv: number;
};

export type Game = {
  phase: Phase;
  difficulty: Difficulty;
  timer: number;
  puck: Body;
  player: Body;
  ai: Body;
  goals: number;
  aiGoals: number;
  /** Your goals in a row. */
  streak: number;
  score: number;
  /** Which side gets the next drop. */
  serve: Side;
  brain: { wait: number; u: number; v: number; aim: number; striking: boolean };
  stuck: number;
};

export const newInput = (): Input => ({ target: null, du: 0, dv: 0 });

const body = (u: number, v: number): Body => ({ u, v, vu: 0, vv: 0 });
const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));

export function newGame(difficulty: Difficulty = "casual"): Game {
  return {
    phase: "ready", difficulty, timer: 0,
    puck: body(LENGTH / 2, WIDTH / 2),
    player: body(150, WIDTH / 2),
    ai: body(LENGTH - 150, WIDTH / 2),
    goals: 0, aiGoals: 0, streak: 0, score: 0, serve: "player",
    brain: { wait: 0, u: LENGTH - 110, v: WIDTH / 2, aim: 0, striking: false },
    stuck: 0,
  };
}

export function start(game: Game, difficulty: Difficulty = game.difficulty): void {
  Object.assign(game, newGame(difficulty));
  drop(game, "player");
}

/** Places a still puck in one half, ready for that side's first touch. */
function drop(game: Game, side: Side) {
  game.phase = "drop";
  game.timer = DROP_PAUSE;
  game.serve = side;
  game.stuck = 0;
  Object.assign(game.puck, body(side === "player" ? LENGTH * 0.34 : LENGTH * 0.66, WIDTH / 2));
  game.brain.wait = 0;
  game.brain.striking = false;
}

/** Keeps a mallet inside its own half. */
export function clampMallet(side: Side, u: number, v: number): { u: number; v: number } {
  const reach = MALLET_R * LINE_REACH;
  return {
    u: side === "player" ? clamp(u, MALLET_R, LENGTH / 2 - MALLET_R + reach) : clamp(u, LENGTH / 2 + MALLET_R - reach, LENGTH - MALLET_R),
    v: clamp(v, MALLET_R, WIDTH - MALLET_R),
  };
}

const inMouth = (v: number) => Math.abs(v - WIDTH / 2) < GOAL_HALF - PUCK_R * 0.45;

/** Bounces the puck off the rails and goal posts. Returns the impact speed. */
export function collideWalls(puck: Body): number {
  let impact = 0;
  if (puck.v < PUCK_R) { puck.v = PUCK_R; if (puck.vv < 0) { impact = -puck.vv; puck.vv *= -WALL_BOUNCE; } }
  if (puck.v > WIDTH - PUCK_R) { puck.v = WIDTH - PUCK_R; if (puck.vv > 0) { impact = Math.max(impact, puck.vv); puck.vv *= -WALL_BOUNCE; } }
  if (!inMouth(puck.v)) {
    // Past the end line the puck is in the goal pocket, so keep it between the posts.
    const inPocket = puck.u < 0 || puck.u > LENGTH;
    if (inPocket) {
      puck.v = clamp(puck.v, WIDTH / 2 - GOAL_HALF + PUCK_R, WIDTH / 2 + GOAL_HALF - PUCK_R);
      puck.vv *= -0.4;
    } else if (puck.u < PUCK_R) {
      puck.u = PUCK_R;
      if (puck.vu < 0) { impact = Math.max(impact, -puck.vu); puck.vu *= -WALL_BOUNCE; }
    } else if (puck.u > LENGTH - PUCK_R) {
      puck.u = LENGTH - PUCK_R;
      if (puck.vu > 0) { impact = Math.max(impact, puck.vu); puck.vu *= -WALL_BOUNCE; }
    }
  }
  return impact;
}

function limit(puck: Body) {
  const speed = Math.hypot(puck.vu, puck.vv);
  if (speed > MAX_PUCK_SPEED) {
    puck.vu *= MAX_PUCK_SPEED / speed;
    puck.vv *= MAX_PUCK_SPEED / speed;
  }
}

/**
 * Pushes the puck out of a mallet and hands it the mallet's momentum. A puck pinned against a
 * rail pushes the mallet back instead, so the two can never pass through each other or the wall.
 * Returns the closing speed, or 0 when they did not touch.
 */
export function collideMallet(puck: Body, mallet: Body): number {
  let du = puck.u - mallet.u;
  let dv = puck.v - mallet.v;
  let distance = Math.hypot(du, dv);
  const reach = PUCK_R + MALLET_R;
  if (distance >= reach) return 0;
  if (distance < 0.001) { du = mallet.u < LENGTH / 2 ? 1 : -1; dv = 0; distance = 1; }
  const nu = du / distance;
  const nv = dv / distance;
  puck.u = mallet.u + nu * reach;
  puck.v = mallet.v + nv * reach;
  const closing = (puck.vu - mallet.vu) * nu + (puck.vv - mallet.vv) * nv;
  if (closing < 0) {
    puck.vu -= (1 + MALLET_BOUNCE) * closing * nu;
    puck.vv -= (1 + MALLET_BOUNCE) * closing * nv;
    limit(puck);
  }
  collideWalls(puck);
  const left = Math.hypot(puck.u - mallet.u, puck.v - mallet.v);
  if (left < reach - 0.01) {
    const bu = left > 0.001 ? (mallet.u - puck.u) / left : -nu;
    const bv = left > 0.001 ? (mallet.v - puck.v) / left : -nv;
    mallet.u = puck.u + bu * reach;
    mallet.v = puck.v + bv * reach;
    // Squirt a trapped puck along the rail toward open ice.
    if (puck.v <= PUCK_R + 1 || puck.v >= WIDTH - PUCK_R - 1) puck.vu += puck.u < LENGTH / 2 ? 140 : -140;
    else puck.vv += puck.v < WIDTH / 2 ? 140 : -140;
    limit(puck);
  }
  return Math.max(0, -closing);
}

/** Where the puck will cross a given u, folding its path off the side rails. */
export function predictV(puck: Body, u: number): number {
  if (Math.abs(puck.vu) < 1) return puck.v;
  const time = (u - puck.u) / puck.vu;
  if (time <= 0) return puck.v;
  const span = WIDTH - PUCK_R * 2;
  let v = (puck.v - PUCK_R + puck.vv * time) % (span * 2);
  if (v < 0) v += span * 2;
  return PUCK_R + (v > span ? span * 2 - v : v);
}

function think(game: Game, dt: number, random: () => number) {
  const { brain, puck, ai } = game;
  const level = LEVELS[game.difficulty];
  brain.wait -= dt;
  if (brain.wait > 0 && !brain.striking) return;
  if (brain.wait <= 0) {
    brain.wait = level.react;
    brain.aim = (random() * 2 - 1) * level.error;
  }
  const home = LENGTH - 105;
  const mine = puck.u > LENGTH / 2 - 20;
  const slow = puck.vu < level.strike * 0.45;
  if (game.phase === "play" && mine && slow && puck.vu > -260) {
    // Line up behind the puck, aiming at your goal, then swing through it.
    const gu = -puck.u;
    const gv = WIDTH / 2 + brain.aim * 1.6 - puck.v;
    const length = Math.hypot(gu, gv) || 1;
    const behind = PUCK_R + MALLET_R + 18;
    const setU = puck.u - (gu / length) * behind;
    const setV = puck.v - (gv / length) * behind;
    if (ai.u < puck.u + PUCK_R) {
      // The puck is behind the mallet: go around the side so it is not knocked into our own goal.
      brain.striking = false;
      brain.u = puck.u + behind + 10;
      brain.v = puck.v + (puck.v < WIDTH / 2 ? 1 : -1) * (PUCK_R + MALLET_R + 26);
      return;
    }
    brain.striking = brain.striking || Math.hypot(ai.u - setU, ai.v - setV) < 40 || random() < dt * 2;
    brain.u = brain.striking ? puck.u + (gu / length) * 70 : setU;
    brain.v = brain.striking ? puck.v + (gv / length) * 70 : setV;
    return;
  }
  brain.striking = false;
  brain.u = home;
  const coming = puck.vu > 60;
  const at = coming ? predictV(puck, home - MALLET_R) : puck.v;
  const follow = coming ? 1 : 0.4;
  brain.v = WIDTH / 2 + (at + brain.aim - WIDTH / 2) * follow;
}

function toward(mallet: Body, side: Side, u: number, v: number, speed: number, dt: number) {
  const goal = clampMallet(side, u, v);
  const du = goal.u - mallet.u;
  const dv = goal.v - mallet.v;
  const distance = Math.hypot(du, dv);
  const share = distance > speed * dt ? (speed * dt) / distance : 1;
  return { u: mallet.u + du * share, v: mallet.v + dv * share };
}

export function step(game: Game, input: Input, dt: number, random: () => number = Math.random): GameEvent[] {
  const events: GameEvent[] = [];
  if (game.phase === "ready" || game.phase === "over" || dt <= 0) return events;
  const level = LEVELS[game.difficulty];
  const { puck, player, ai } = game;

  // Where each mallet wants to be at the end of this frame.
  let next: { u: number; v: number };
  if (input.du || input.dv) {
    const scale = KEY_SPEED * dt / Math.hypot(input.du, input.dv);
    next = clampMallet("player", player.u + input.du * scale, player.v + input.dv * scale);
  } else if (input.target) {
    next = toward(player, "player", input.target.u, input.target.v, MAX_MALLET_SPEED * 4, dt);
  } else next = { u: player.u, v: player.v };
  think(game, dt, random);
  const cpu = toward(ai, "ai", game.brain.u, game.brain.v, game.brain.striking ? level.strike : level.speed, dt);

  const moves = [
    { mallet: player, side: "player" as Side, du: next.u - player.u, dv: next.v - player.v },
    { mallet: ai, side: "ai" as Side, du: cpu.u - ai.u, dv: cpu.v - ai.v },
  ];
  for (const move of moves) {
    let vu = move.du / dt;
    let vv = move.dv / dt;
    const speed = Math.hypot(vu, vv);
    if (speed > MAX_MALLET_SPEED) { vu *= MAX_MALLET_SPEED / speed; vv *= MAX_MALLET_SPEED / speed; }
    move.mallet.vu = vu;
    move.mallet.vv = vv;
  }

  if (game.phase === "goal") {
    for (const move of moves) { move.mallet.u += move.du; move.mallet.v += move.dv; }
    game.timer -= dt;
    if (game.timer <= 0) drop(game, game.serve);
    return events;
  }
  if (game.phase === "drop") {
    game.timer -= dt;
    if (game.timer <= 0) { game.phase = "play"; events.push({ type: "drop" }); }
  }

  // Small steps: nothing may travel more than a quarter of the puck's radius between checks.
  const travel = Math.max(Math.hypot(puck.vu, puck.vv) * dt, ...moves.map(move => Math.hypot(move.du, move.dv)));
  const steps = Math.min(160, Math.max(6, Math.ceil(travel / (PUCK_R / 4))));
  const h = dt / steps;
  const slowdown = Math.exp(-DRAG * h);
  const hit: Partial<Record<Side, number>> = {};
  let wall = 0;
  for (let i = 0; i < steps; i += 1) {
    for (const move of moves) {
      const to = clampMallet(move.side, move.mallet.u + move.du / steps, move.mallet.v + move.dv / steps);
      move.mallet.u = to.u;
      move.mallet.v = to.v;
    }
    if (game.phase === "play") {
      puck.u += puck.vu * h;
      puck.v += puck.vv * h;
      puck.vu *= slowdown;
      puck.vv *= slowdown;
      wall = Math.max(wall, collideWalls(puck));
    }
    for (const move of moves) {
      if (game.phase !== "play") {
        // A waiting puck cannot be moved early: hold the mallet off it instead.
        const gap = Math.hypot(move.mallet.u - puck.u, move.mallet.v - puck.v);
        const reach = PUCK_R + MALLET_R;
        if (gap < reach && gap > 0.001) {
          move.mallet.u = puck.u + (move.mallet.u - puck.u) / gap * reach;
          move.mallet.v = puck.v + (move.mallet.v - puck.v) / gap * reach;
        }
        continue;
      }
      const speed = collideMallet(puck, move.mallet);
      if (speed > 60) hit[move.side] = Math.max(hit[move.side] ?? 0, speed);
    }
    if (game.phase === "play" && (puck.u < -PUCK_R || puck.u > LENGTH + PUCK_R)) {
      score(game, puck.u > LENGTH ? "player" : "ai", events);
      break;
    }
  }
  for (const side of ["player", "ai"] as const) if (hit[side]) events.push({ type: "hit", by: side, speed: hit[side]! });
  if (wall > 80) events.push({ type: "wall", speed: wall });
  if (game.phase === "play") unstick(game, dt);
  return events;
}

/** A puck crawling near a rail or corner drifts back toward open ice. */
function unstick(game: Game, dt: number) {
  const { puck } = game;
  const nearSide = puck.v < MALLET_R + 30 || puck.v > WIDTH - MALLET_R - 30;
  const nearEnd = puck.u < MALLET_R + 30 || puck.u > LENGTH - MALLET_R - 30;
  const slow = Math.hypot(puck.vu, puck.vv) < 90;
  // A puck resting on the CPU side away from the rails is the CPU's to fetch.
  game.stuck = slow && (nearSide || nearEnd) ? game.stuck + dt : 0;
  if (game.stuck < 0.7) return;
  game.stuck = 0;
  puck.vu += (puck.u < LENGTH / 2 ? 1 : -1) * (nearEnd ? 170 : 60);
  puck.vv += (puck.v < WIDTH / 2 ? 1 : -1) * (nearSide ? 170 : 60);
}

function score(game: Game, by: Side, events: GameEvent[]) {
  const mine = by === "player";
  const multiplier = LEVELS[game.difficulty].multiplier;
  const points = mine ? Math.round(100 * multiplier) : 0;
  if (mine) { game.goals += 1; game.streak += 1; game.score += points; }
  else { game.aiGoals += 1; game.streak = 0; }
  events.push({ type: "goal", by, u: mine ? LENGTH : 0, v: clamp(game.puck.v, 0, WIDTH), points });
  game.puck.vu = 0;
  game.puck.vv = 0;
  if (game.goals >= WIN_GOALS || game.aiGoals >= WIN_GOALS) {
    const won = game.goals > game.aiGoals;
    const bonus = won ? victoryBonus(game.goals - game.aiGoals, game.difficulty) : 0;
    game.score += bonus;
    game.phase = "over";
    events.push({ type: "over", won, score: game.score, bonus });
    return;
  }
  game.phase = "goal";
  game.timer = GOAL_PAUSE;
  // The side that was scored on gets the next first touch.
  game.serve = mine ? "ai" : "player";
}

export function victoryBonus(margin: number, difficulty: Difficulty): number {
  return Math.round((300 + margin * 50) * LEVELS[difficulty].multiplier);
}

/** Goal Save boost: wipes one CPU goal from a match in progress. */
export function saveGoal(game: Game): boolean {
  if (game.aiGoals <= 0 || game.phase === "over" || game.phase === "ready") return false;
  game.aiGoals -= 1;
  return true;
}
