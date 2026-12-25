// Hyper Puck rules, physics and AI. Pure TypeScript (no imports) so node --test can run it.
// Table space matches the glTF scene: x across, z along the table (+z is the player's end), metres.

export const TABLE_HALF_X = 2.0;
export const TABLE_HALF_Z = 3.6;
export const GOAL_HALF_X = 0.74;
export const MALLET_RADIUS = 0.34;
export const PUCK_RADIUS = 0.21;
export const CORNER_CHAMFER = 0.38;
export const MAX_PUCK_SPEED = 12.5;
export const SMASH_SPEED = 8.6;
export const WIN_GOALS = 7;
const PLAYER_SPEED = 22;
/** Mallet speed passed on to the puck is capped so a wild mouse flick stays playable. */
const MAX_TRANSFER = 5;
const WALL_BOUNCE = 0.9;
const MALLET_BOUNCE = 0.9;
const DRAG = 0.2;
const SUBSTEP = 1 / 600;
const POST_RADIUS = 0.03;

export type Side = "player" | "ai";
export type Difficulty = "rookie" | "pro" | "legend";

export const DIFFICULTIES: Record<Difficulty, { label: string; speed: number; strike: number; reaction: number; error: number; bonus: number; bank: number }> = {
  rookie: { label: "Rookie", speed: 1.8, strike: 2.2, reaction: 0.46, error: 0.84, bonus: 1, bank: 0 },
  pro: { label: "Pro", speed: 3.6, strike: 3.6, reaction: 0.27, error: 0.48, bonus: 1.5, bank: 0.09 },
  legend: { label: "Legend", speed: 5.4, strike: 4.9, reaction: 0.16, error: 0.28, bonus: 2.2, bank: 0.2 },
};

export type Body = { x: number; z: number; vx: number; vz: number };
export type Phase = "ready" | "faceoff" | "play" | "goal" | "over";

export type GameEvent =
  | { type: "hit"; by: Side; speed: number; x: number; z: number; smash: boolean }
  | { type: "wall"; speed: number; x: number; z: number; nx: number; nz: number }
  | { type: "count"; n: number }
  | { type: "faceoff" }
  | { type: "goal"; by: Side; points: number; bank: boolean; smash: boolean; streak: number }
  | { type: "over"; won: boolean; score: number; bonus: number };

export type Game = {
  phase: Phase;
  difficulty: Difficulty;
  timer: number;
  time: number;
  puck: Body;
  player: Body;
  ai: Body;
  goals: number;
  aiGoals: number;
  score: number;
  streak: number;
  bestStreak: number;
  bankShots: number;
  smashes: number;
  lastHitter: Side | null;
  banked: boolean;
  smashed: boolean;
  lastGoal: Side | null;
  slow: number;
  brain: { wait: number; see: Body; err: number; striking: number; bankSide: number; corner: number };
};

/** Where the player wants the mallet (pointer on the ice) and the keyboard direction. */
export type Input = { target: { x: number; z: number } | null; keys: { x: number; z: number } };

export function newInput(): Input {
  return { target: null, keys: { x: 0, z: 0 } };
}

const body = (x = 0, z = 0): Body => ({ x, z, vx: 0, vz: 0 });
const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);

export function newGame(difficulty: Difficulty = "pro"): Game {
  return {
    phase: "ready",
    difficulty,
    timer: 0,
    time: 0,
    puck: body(0, 0.7),
    player: body(0, TABLE_HALF_Z - 0.8),
    ai: body(0, -TABLE_HALF_Z + 0.7),
    goals: 0,
    aiGoals: 0,
    score: 0,
    streak: 0,
    bestStreak: 0,
    bankShots: 0,
    smashes: 0,
    lastHitter: null,
    banked: false,
    smashed: false,
    lastGoal: null,
    slow: 0,
    brain: { wait: 0, see: body(), err: 0, striking: 0, bankSide: 0, corner: 1 },
  };
}

export function start(game: Game, difficulty: Difficulty = game.difficulty): void {
  Object.assign(game, newGame(difficulty));
  faceoff(game, 0.7, 2.4);
}

function faceoff(game: Game, puckZ: number, seconds: number): void {
  game.phase = "faceoff";
  game.timer = seconds;
  game.puck = body(0, puckZ);
  game.ai = body(0, -TABLE_HALF_Z + 0.7);
  game.player.vx = game.player.vz = 0;
  game.lastHitter = null;
  game.banked = game.smashed = false;
  game.slow = 0;
  game.brain = { wait: 0, see: body(0, puckZ), err: 0, striking: 0, bankSide: 0, corner: 1 };
}

export function clampToHalf(x: number, z: number, side: Side): { x: number; z: number } {
  const cx = clamp(x, -TABLE_HALF_X + MALLET_RADIUS, TABLE_HALF_X - MALLET_RADIUS);
  const cz =
    side === "player"
      ? clamp(z, MALLET_RADIUS, TABLE_HALF_Z - MALLET_RADIUS)
      : clamp(z, -TABLE_HALF_Z + MALLET_RADIUS, -MALLET_RADIUS);
  return { x: cx, z: cz };
}

/** Points for one goal by the player. The streak multiplier grows by 25% per goal in a row, up to double. */
export function goalPoints(bank: boolean, smash: boolean, streak: number): number {
  const multiplier = Math.min(2, 1 + 0.25 * Math.max(0, streak - 1));
  return Math.round((250 + (bank ? 100 : 0) + (smash ? 120 : 0)) * multiplier);
}

export function victoryBonus(goals: number, aiGoals: number, difficulty: Difficulty): number {
  if (goals <= aiGoals) return 0;
  return Math.round((500 + 100 * (goals - aiGoals)) * DIFFICULTIES[difficulty].bonus);
}

/** Bounce the puck off rails, chamfered corners and goal posts. */
export function collideWalls(game: Game, events: GameEvent[]): void {
  const p = game.puck;
  const bounce = (nx: number, nz: number, depth: number) => {
    p.x += nx * depth;
    p.z += nz * depth;
    const into = p.vx * nx + p.vz * nz;
    if (into >= 0) return;
    p.vx -= (1 + WALL_BOUNCE) * into * nx;
    p.vz -= (1 + WALL_BOUNCE) * into * nz;
    game.banked = true;
    if (-into > 0.6) events.push({ type: "wall", speed: -into, x: p.x - nx * PUCK_RADIUS, z: p.z - nz * PUCK_RADIUS, nx, nz });
  };
  const maxX = TABLE_HALF_X - PUCK_RADIUS;
  const maxZ = TABLE_HALF_Z - PUCK_RADIUS;
  if (p.x > maxX) bounce(-1, 0, p.x - maxX);
  if (p.x < -maxX) bounce(1, 0, -maxX - p.x);

  const inMouth = Math.abs(p.x) < GOAL_HALF_X;
  if (!inMouth) {
    if (p.z > maxZ) bounce(0, -1, p.z - maxZ);
    if (p.z < -maxZ) bounce(0, 1, -maxZ - p.z);
  } else if (Math.abs(p.z) > maxZ) {
    // Inside the mouth: the two posts are small round bumpers.
    for (const px of [-GOAL_HALF_X, GOAL_HALF_X]) {
      const dx = p.x - px;
      const dz = p.z - Math.sign(p.z) * TABLE_HALF_Z;
      const d = Math.hypot(dx, dz);
      const min = PUCK_RADIUS + POST_RADIUS;
      if (d > 1e-6 && d < min) bounce(dx / d, dz / d, min - d);
    }
  }

  // Chamfered corners: |x| + |z| stays inside the cut.
  const limit = TABLE_HALF_X + TABLE_HALF_Z - CORNER_CHAMFER - PUCK_RADIUS * Math.SQRT2;
  const over = Math.abs(p.x) + Math.abs(p.z) - limit;
  if (over > 0) bounce(-Math.sign(p.x) * Math.SQRT1_2, -Math.sign(p.z) * Math.SQRT1_2, over * Math.SQRT1_2);
}

/** Elastic hit between a mallet (infinitely heavy) and the puck. */
export function collideMallet(game: Game, mallet: Body, by: Side, events: GameEvent[]): void {
  const p = game.puck;
  let dx = p.x - mallet.x;
  let dz = p.z - mallet.z;
  let d = Math.hypot(dx, dz);
  const min = MALLET_RADIUS + PUCK_RADIUS;
  if (d >= min) return;
  if (d < 1e-6) {
    dx = 0;
    dz = by === "player" ? -1 : 1;
    d = 1;
  }
  const nx = dx / d;
  const nz = dz / d;
  p.x = mallet.x + nx * min;
  p.z = mallet.z + nz * min;
  const speed = Math.hypot(mallet.vx, mallet.vz);
  const scale = speed > MAX_TRANSFER ? MAX_TRANSFER / speed : 1;
  const rel = (p.vx - mallet.vx * scale) * nx + (p.vz - mallet.vz * scale) * nz;
  if (rel >= 0) return;
  p.vx -= (1 + MALLET_BOUNCE) * rel * nx;
  p.vz -= (1 + MALLET_BOUNCE) * rel * nz;
  limitSpeed(p);
  const out = Math.hypot(p.vx, p.vz);
  const smash = out >= SMASH_SPEED;
  game.lastHitter = by;
  game.banked = false;
  game.smashed = smash;
  if (-rel > 0.5) events.push({ type: "hit", by, speed: out, x: p.x - nx * PUCK_RADIUS, z: p.z - nz * PUCK_RADIUS, smash });
}

function limitSpeed(p: Body): void {
  const speed = Math.hypot(p.vx, p.vz);
  if (speed > MAX_PUCK_SPEED) {
    p.vx *= MAX_PUCK_SPEED / speed;
    p.vz *= MAX_PUCK_SPEED / speed;
  }
}

/** A mallet squeezing the puck against a rail: the puck stays on the table and the mallet gives way. */
function unpin(game: Game, mallet: Body): boolean {
  const p = game.puck;
  const dx = mallet.x - p.x;
  const dz = mallet.z - p.z;
  const d = Math.hypot(dx, dz);
  const min = MALLET_RADIUS + PUCK_RADIUS;
  if (d >= min - 1e-4 || d < 1e-6) return false;
  mallet.x = p.x + (dx / d) * min;
  mallet.z = p.z + (dz / d) * min;
  return true;
}

/** Where an incoming puck will cross the line z, folding the path off the side rails. */
export function predictX(puck: Body, z: number): number {
  if (Math.abs(puck.vz) < 1e-3) return puck.x;
  const t = (z - puck.z) / puck.vz;
  if (t < 0) return puck.x;
  const span = TABLE_HALF_X - PUCK_RADIUS;
  const width = 4 * span;
  let u = (((puck.x + puck.vx * t + span) % width) + width) % width;
  if (u > 2 * span) u = width - u;
  return u - span;
}

function aiTarget(game: Game, dt: number, random: () => number): { x: number; z: number; speed: number } {
  const level = DIFFICULTIES[game.difficulty];
  const brain = game.brain;
  brain.wait -= dt;
  if (brain.wait <= 0) {
    brain.wait = level.reaction;
    brain.see = { ...game.puck };
    if (brain.striking <= 0) {
      brain.err = (random() - 0.5) * 2 * level.error;
      brain.bankSide = random() < level.bank ? (random() < 0.5 ? -1 : 1) : 0;
    }
    // Pick a corner of the goal to shoot for, and stick with it for a while.
    if (random() < level.reaction * 0.6) {
      brain.corner = random() < 0.5 ? -1 : 1;
    }
  }
  brain.striking = Math.max(0, brain.striking - dt);
  const see = brain.see;
  const ai = game.ai;
  const homeZ = -TABLE_HALF_Z + 0.75;
  const incoming = see.vz < -1;
  const reachable = see.z < 0.12 && !(see.vz < -3.5);

  if (reachable) {
    if (see.z < ai.z + 0.12) {
      // The puck has got behind the mallet: go round its side first so it is not knocked into our goal.
      const side = see.x > 0 ? -1 : 1;
      return { x: see.x + side * 0.72, z: see.z - 0.55, speed: level.speed };
    }
    const bankX = brain.bankSide * (2 * (TABLE_HALF_X - PUCK_RADIUS));
    const aimX = bankX + brain.err + brain.corner * 0.45;
    const dx = aimX - see.x;
    const dz = TABLE_HALF_Z - see.z;
    const d = Math.hypot(dx, dz) || 1;
    const behindX = see.x - (dx / d) * 0.62;
    const behindZ = see.z - (dz / d) * 0.62;
    // Strike only once lined up: behind the puck and close to the line of the shot.
    const along = ((see.x - ai.x) * dx + (see.z - ai.z) * dz) / d;
    const off = Math.abs((see.x - ai.x) * dz - (see.z - ai.z) * dx) / d;
    if (brain.striking > 0 || (along > 0.45 && along < 0.85 && off < 0.1 + level.error * 0.25)) {
      if (brain.striking <= 0) brain.striking = 0.18;
      return { x: see.x + (dx / d) * 0.45, z: see.z + (dz / d) * 0.45, speed: level.strike };
    }
    return { x: behindX, z: behindZ, speed: level.speed };
  }
  if (incoming) {
    return { x: clamp(predictX(see, homeZ) + brain.err * 0.55, -1.1, 1.1), z: homeZ, speed: level.speed * 1.2 };
  }
  return { x: clamp(see.x * 0.45 + brain.err * 0.3, -0.8, 0.8), z: homeZ, speed: level.speed * 0.6 };
}

function approach(from: Body, x: number, z: number, maxStep: number): { x: number; z: number } {
  const dx = x - from.x;
  const dz = z - from.z;
  const d = Math.hypot(dx, dz);
  if (d <= maxStep || d === 0) return { x, z };
  return { x: from.x + (dx / d) * maxStep, z: from.z + (dz / d) * maxStep };
}

function scoreGoal(game: Game, by: Side, events: GameEvent[]): void {
  let points = 0;
  let bank = false;
  let smash = false;
  if (by === "player") {
    // Bonuses only for the player's own shot, not an opponent's own goal.
    bank = game.lastHitter === "player" && game.banked;
    smash = game.lastHitter === "player" && game.smashed;
    game.goals += 1;
    game.streak += 1;
    game.bestStreak = Math.max(game.bestStreak, game.streak);
    if (bank) game.bankShots += 1;
    if (smash) game.smashes += 1;
    points = goalPoints(bank, smash, game.streak);
    game.score += points;
  } else {
    game.aiGoals += 1;
    game.streak = 0;
  }
  game.lastGoal = by;
  game.phase = "goal";
  game.timer = 1.7;
  game.puck.vx = game.puck.vz = 0;
  events.push({ type: "goal", by, points, bank, smash, streak: game.streak });
}

export function step(game: Game, input: Input, dt: number, random: () => number = Math.random): GameEvent[] {
  const events: GameEvent[] = [];
  dt = clamp(dt, 0, 1 / 30);
  if (game.phase === "ready" || game.phase === "over" || dt === 0) return events;
  game.time += dt;

  // Player mallet: follow the pointer, or move by keyboard.
  const player = game.player;
  const keys = input.keys;
  let goalX = player.x;
  let goalZ = player.z;
  if (keys.x || keys.z) {
    const n = Math.hypot(keys.x, keys.z) || 1;
    goalX += (keys.x / n) * 5.5 * dt;
    goalZ += (keys.z / n) * 5.5 * dt;
    input.target = null;
  } else if (input.target) {
    goalX = input.target.x;
    goalZ = input.target.z;
  }
  const wanted = clampToHalf(goalX, goalZ, "player");
  const playerEnd = approach(player, wanted.x, wanted.z, PLAYER_SPEED * dt);
  const playerFrom = { x: player.x, z: player.z };
  player.vx = (playerEnd.x - playerFrom.x) / dt;
  player.vz = (playerEnd.z - playerFrom.z) / dt;

  if (game.phase !== "play") {
    player.x = playerEnd.x;
    player.z = playerEnd.z;
    const before = Math.ceil(game.timer / 0.8);
    game.timer -= dt;
    if (game.phase === "faceoff") {
      const after = Math.ceil(game.timer / 0.8);
      if (after !== before && after > 0) events.push({ type: "count", n: after });
      // The mallet may not sit on the faceoff spot.
      const dx = player.x - game.puck.x;
      const dz = player.z - game.puck.z;
      const d = Math.hypot(dx, dz);
      const min = MALLET_RADIUS + PUCK_RADIUS;
      if (d < min) {
        player.x = game.puck.x + (d > 1e-6 ? dx / d : 0) * min;
        player.z = game.puck.z + (d > 1e-6 ? dz / d : 1) * min;
      }
      if (game.timer <= 0) {
        game.phase = "play";
        events.push({ type: "faceoff" });
      }
    } else if (game.timer <= 0) {
      if (game.goals >= WIN_GOALS || game.aiGoals >= WIN_GOALS) {
        const bonus = victoryBonus(game.goals, game.aiGoals, game.difficulty);
        game.score += bonus;
        game.phase = "over";
        events.push({ type: "over", won: game.goals > game.aiGoals, score: game.score, bonus });
      } else {
        // The side that was scored on takes the next puck.
        faceoff(game, game.lastGoal === "player" ? -0.7 : 0.7, 1.6);
      }
    }
    return events;
  }

  const ai = game.ai;
  const want = aiTarget(game, dt, random);
  const aiWanted = clampToHalf(want.x, want.z, "ai");
  const aiEnd = approach(ai, aiWanted.x, aiWanted.z, want.speed * dt);
  const aiFrom = { x: ai.x, z: ai.z };
  ai.vx = (aiEnd.x - aiFrom.x) / dt;
  ai.vz = (aiEnd.z - aiFrom.z) / dt;

  const puck = game.puck;
  const steps = Math.max(1, Math.ceil(dt / SUBSTEP));
  const h = dt / steps;
  for (let i = 1; i <= steps; i += 1) {
    const t = i / steps;
    player.x = playerFrom.x + (playerEnd.x - playerFrom.x) * t;
    player.z = playerFrom.z + (playerEnd.z - playerFrom.z) * t;
    ai.x = aiFrom.x + (aiEnd.x - aiFrom.x) * t;
    ai.z = aiFrom.z + (aiEnd.z - aiFrom.z) * t;
    const drag = Math.exp(-DRAG * h);
    puck.vx *= drag;
    puck.vz *= drag;
    puck.x += puck.vx * h;
    puck.z += puck.vz * h;
    collideMallet(game, player, "player", events);
    collideMallet(game, ai, "ai", events);
    collideWalls(game, events);
    if (unpin(game, player)) {
      Object.assign(playerFrom, { x: player.x, z: player.z });
      Object.assign(playerEnd, { x: player.x, z: player.z });
      player.vx = player.vz = 0;
    }
    if (unpin(game, ai)) {
      Object.assign(aiFrom, { x: ai.x, z: ai.z });
      Object.assign(aiEnd, { x: ai.x, z: ai.z });
      ai.vx = ai.vz = 0;
    }
    if (Math.abs(puck.z) > TABLE_HALF_Z + PUCK_RADIUS * 0.4) {
      scoreGoal(game, puck.z < 0 ? "player" : "ai", events);
      break;
    }
  }

  // One clack per mallet per frame, however many sub-steps touched.
  const heard = new Set<string>();
  for (let i = 0; i < events.length; i += 1) {
    const event = events[i];
    if (event.type !== "hit" && event.type !== "wall") continue;
    const key = event.type === "hit" ? event.by : "wall" + event.nx + "," + event.nz;
    if (heard.has(key)) events.splice(i--, 1);
    else heard.add(key);
  }

  // Anti-stuck: a dead puck in a corner, or parked on the computer's side, is kicked back into play.
  if (game.phase === "play") {
    const speed = Math.hypot(puck.vx, puck.vz);
    const corner = Math.abs(puck.x) > TABLE_HALF_X - 0.55 && Math.abs(puck.z) > TABLE_HALF_Z - 0.55;
    const parked = puck.z < -MALLET_RADIUS;
    game.slow = speed < 0.7 && (corner || parked) ? game.slow + dt : 0;
    if (game.slow > (corner ? 0.9 : 3)) {
      const d = Math.hypot(puck.x, puck.z) || 1;
      puck.vx = (-puck.x / d) * 2.6;
      puck.vz = (-puck.z / d) * 2.6;
      game.slow = 0;
    }
  }
  return events;
}
