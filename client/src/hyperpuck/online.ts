// Hyper Puck online 1v1: matchmaking transport (WebSocket with HTTP fallback), mirrored
// Player 2 view, local mallet prediction and snapshot interpolation. Pure TypeScript
// apart from browser globals, so node --test can exercise the helpers.

export type Seat = 1 | 2;
export type OnlinePauseState = { id: number; by: 0 | 1; ready: [boolean, boolean] };
export type OnlinePauseAction = "pause" | "ready";
export type OnlinePauseUpdate = { pause_state: OnlinePauseState | null; pause_version: number };
export type BodySnap = { x: number; z: number; vx: number; vz: number };
export type OnlineEvent = { id: number; type: "hit" | "wall" | "count" | "faceoff" | "goal" | "end"; by?: Seat; speed?: number; smash?: boolean; bank?: boolean; n?: number; winner?: Seat | null; reason?: string };
export type MatchState = {
  type: "state";
  match_id: string;
  seat: Seat;
  tick: number;
  phase: "countdown" | "faceoff" | "play" | "goal" | "over";
  timer: number;
  pause_state?: OnlinePauseState | null;
  pause_version?: number;
  puck: BodySnap;
  mallets: [BodySnap, BodySnap];
  goals: [number, number];
  you: string;
  opponent: string;
  opponent_connected: boolean;
  winner: Seat | null;
  reason: "score" | "forfeit" | "disconnect" | "canceled_restart" | null;
  match_status?: "active" | "reconnecting" | "finished" | "canceled_restart" | "forfeited";
  events: OnlineEvent[];
  event_seq: number;
};
export type QueueStatus =
  | { status: "queued"; player_id: string; token: string; position: number; waiting: number; elapsed: number }
  | { status: "matched" | "ended"; player_id: string; token: string; match_id: string; seat: Seat; state: MatchState }
  | { status: "idle"; player_id: string };

export const TABLE_HALF_X = 2.0;
export const TABLE_HALF_Z = 3.6;
export const MALLET_RADIUS = 0.34;
const PLAYER_SPEED = 22;
const KEY_SPEED = 5.5;
const WS_TIMEOUT_MS = 2500;
const INTERP_DELAY_MS = 90;

/** Seat 2 sees the table rotated 180°, so its own mallet is at the bottom of its screen. */
export function mirrorPoint(seat: Seat, x: number, z: number): { x: number; z: number } {
  return seat === 2 ? { x: -x, z: -z } : { x, z };
}

export function mirrorKeys(seat: Seat, keys: { x: number; z: number }): { x: number; z: number } {
  return seat === 2 ? { x: -keys.x || 0, z: -keys.z || 0 } : { x: keys.x, z: keys.z };
}

export function clampToHalf(x: number, z: number, seat: Seat): { x: number; z: number } {
  const cx = Math.min(TABLE_HALF_X - MALLET_RADIUS, Math.max(-TABLE_HALF_X + MALLET_RADIUS, x));
  const cz = seat === 1
    ? Math.min(TABLE_HALF_Z - MALLET_RADIUS, Math.max(MALLET_RADIUS, z))
    : Math.min(-MALLET_RADIUS, Math.max(-TABLE_HALF_Z + MALLET_RADIUS, z));
  return { x: cx, z: cz };
}

/** Same mallet motion as the server, run locally so your own mallet never waits for the network. */
export function predictMallet(
  from: { x: number; z: number },
  target: { x: number; z: number } | null,
  keys: { x: number; z: number },
  seat: Seat,
  dt: number,
): { x: number; z: number } {
  let gx = from.x;
  let gz = from.z;
  if (keys.x || keys.z) {
    const n = Math.hypot(keys.x, keys.z) || 1;
    gx += (keys.x / n) * KEY_SPEED * dt;
    gz += (keys.z / n) * KEY_SPEED * dt;
  } else if (target) {
    gx = target.x;
    gz = target.z;
  }
  const want = clampToHalf(gx, gz, seat);
  const dx = want.x - from.x;
  const dz = want.z - from.z;
  const d = Math.hypot(dx, dz);
  const maxStep = PLAYER_SPEED * dt;
  if (d <= maxStep || d === 0) return want;
  return { x: from.x + (dx / d) * maxStep, z: from.z + (dz / d) * maxStep };
}

type Sample = { at: number; server: number; state: MatchState };

export const TICK_MS = 1000 / 60;
const MIN_INTERP_DELAY_MS = 34;
const MAX_INTERP_DELAY_MS = 120;

/**
 * Keeps recent snapshots and returns the remote mallet and puck interpolated slightly in the past.
 *
 * Snapshots are placed on a timeline built from the server tick, not from when each packet
 * happened to arrive, so network jitter does not turn into stutter. The render delay adapts to
 * the measured arrival jitter instead of always sitting at a fixed 90 ms.
 */
export class Interpolator {
  private samples: Sample[] = [];
  /** Local clock minus server clock, estimated from the least-delayed recent snapshot. */
  private offset: number | null = null;
  private offsetSamples: { at: number; value: number }[] = [];
  private jitter = 0;
  private delay = INTERP_DELAY_MS;
  private lastViewAt: number | null = null;

  reset(): void {
    this.samples = [];
    this.offset = null;
    this.offsetSamples = [];
    this.jitter = 0;
    this.delay = INTERP_DELAY_MS;
    this.lastViewAt = null;
  }

  /** Current adaptive render delay in ms (for tests and debugging). */
  delayMs(): number {
    return this.delay;
  }

  push(state: MatchState, at = performance.now()): void {
    const last = this.samples[this.samples.length - 1];
    if (last && state.match_id === last.state.match_id &&
      (state.tick < last.state.tick || (state.pause_version ?? 0) < (last.state.pause_version ?? 0))) return;
    if (last && (state.match_id !== last.state.match_id ||
      Boolean(state.pause_state) !== Boolean(last.state.pause_state))) this.reset();
    const server = state.tick * TICK_MS;
    const current = this.samples[this.samples.length - 1];
    if (current && state.tick === current.state.tick) {
      this.samples[this.samples.length - 1] = { at: current.at, server, state };
      return;
    }
    this.samples.push({ at, server, state });
    if (this.samples.length > 40) this.samples.shift();

    const raw = at - server;
    this.offsetSamples.push({ at, value: raw });
    while (this.offsetSamples.length && at - this.offsetSamples[0].at > 3000) this.offsetSamples.shift();
    let min = Infinity;
    for (const o of this.offsetSamples) if (o.value < min) min = o.value;
    // Follow a faster path immediately; drift upward slowly so one late packet does not shift time.
    if (this.offset === null || min < this.offset) this.offset = min;
    else this.offset += (min - this.offset) * 0.02;
    const late = Math.max(0, raw - this.offset);
    this.jitter = late > this.jitter ? late : this.jitter * 0.95 + late * 0.05;
  }

  private adaptDelay(now: number): void {
    const dt = this.lastViewAt === null ? 16 : Math.max(0, Math.min(100, now - this.lastViewAt));
    this.lastViewAt = now;
    const target = Math.max(MIN_INTERP_DELAY_MS, Math.min(MAX_INTERP_DELAY_MS, 2 * TICK_MS + this.jitter * 1.5));
    // Move smoothly: grow quickly when jitter rises, shrink slowly when the link is steady.
    const rate = target > this.delay ? 0.08 : 0.01;
    this.delay += (target - this.delay) * Math.min(1, rate * (dt / 16));
  }

  latest(): MatchState | null {
    return this.samples.length ? this.samples[this.samples.length - 1].state : null;
  }

  view(now = performance.now()): { puck: BodySnap; mallets: [BodySnap, BodySnap]; state: MatchState } | null {
    if (!this.samples.length) return null;
    const newest = this.samples[this.samples.length - 1];
    if (newest.state.pause_state) return { puck: newest.state.puck, mallets: newest.state.mallets, state: newest.state };
    this.adaptDelay(now);
    const offset = this.offset ?? (newest.at - newest.server);
    const target = now - offset - this.delay;
    let a = this.samples[0];
    let b = newest;
    let bracketed = false;
    for (let i = 0; i < this.samples.length - 1; i += 1) {
      if (this.samples[i].server <= target && this.samples[i + 1].server >= target) {
        a = this.samples[i];
        b = this.samples[i + 1];
        bracketed = true;
        break;
      }
    }
    if (!bracketed && target < a.server) {
      return { puck: a.state.puck, mallets: a.state.mallets, state: a.state };
    }
    if (!bracketed || target >= b.server || a === b) {
      // Extrapolate the puck a little past the newest snapshot, capped to avoid overshoot.
      const ahead = Math.min(0.08, Math.max(0, (target - b.server) / 1000));
      const s = b.state;
      const moving = s.phase === "play";
      return {
        puck: { ...s.puck, x: s.puck.x + (moving ? s.puck.vx * ahead : 0), z: s.puck.z + (moving ? s.puck.vz * ahead : 0) },
        mallets: s.mallets,
        state: s,
      };
    }
    const t = (target - a.server) / Math.max(1, b.server - a.server);
    const mix = (p: BodySnap, q: BodySnap): BodySnap => ({ x: p.x + (q.x - p.x) * t, z: p.z + (q.z - p.z) * t, vx: q.vx, vz: q.vz });
    // A goal or faceoff teleports the puck; don't slide it across the table.
    const jump = Math.hypot(a.state.puck.x - b.state.puck.x, a.state.puck.z - b.state.puck.z) > 1.5;
    return {
      puck: jump ? b.state.puck : mix(a.state.puck, b.state.puck),
      mallets: [mix(a.state.mallets[0], b.state.mallets[0]), mix(a.state.mallets[1], b.state.mallets[1])],
      state: b.state,
    };
  }
}

const PUCK_RADIUS = 0.21;
const GOAL_HALF_X = 0.74;
const MAX_PUCK_SPEED = 12.5;
const MAX_TRANSFER = 5.0;
const WALL_BOUNCE = 0.9;
const MALLET_BOUNCE = 0.9;
const DRAG = 0.2;
const PREDICT_MAX_MS = 450; // give up predicting if the server has not confirmed by then

const SEPARATION_EPS = 0.002;

/**
 * Push the drawn puck out of a mallet circle if they overlap, without changing puck velocity.
 * Keeps the local handle from ever being drawn inside the puck.
 */
export function separatePuckFromMallet(
  puck: { x: number; z: number },
  mallet: { x: number; z: number },
  seat: Seat,
): { x: number; z: number } {
  let dx = puck.x - mallet.x;
  let dz = puck.z - mallet.z;
  let d = Math.hypot(dx, dz);
  const minimum = MALLET_RADIUS + PUCK_RADIUS;
  if (d >= minimum) return { x: puck.x, z: puck.z };
  if (d < 1e-6) {
    dx = 0;
    dz = seat === 1 ? -1 : 1;
    d = 1;
  }
  const r = minimum + SEPARATION_EPS;
  return { x: mallet.x + (dx / d) * r, z: mallet.z + (dz / d) * r };
}

/**
 * Local puck prediction for the local player's own hits.
 *
 * The authoritative puck is drawn in the past (render delay plus half the round trip), so
 * without prediction your hit only moves the puck on screen after the server answers. When the
 * locally predicted mallet strikes the puck as drawn, this runs the same collision and puck
 * motion locally right away, then blends back to the server view once the server snapshot
 * catches up or if the prediction disagrees.
 */
export class PuckPredictor {
  private active = false;
  private puck: BodySnap = { x: 0, z: 0, vx: 0, vz: 0 };
  private startedAt = 0;
  private startTick = 0;
  private prevMallet: { x: number; z: number } | null = null;
  private drawn: { x: number; z: number } | null = null;
  hits = 0;

  reset(): void {
    this.active = false;
    this.prevMallet = null;
    this.drawn = null;
  }

  predicting(): boolean {
    return this.active;
  }

  private collideWalls(): void {
    const p = this.puck;
    const bounce = (nx: number, nz: number, depth: number) => {
      p.x += nx * depth;
      p.z += nz * depth;
      const into = p.vx * nx + p.vz * nz;
      if (into >= 0) return;
      p.vx -= (1 + WALL_BOUNCE) * into * nx;
      p.vz -= (1 + WALL_BOUNCE) * into * nz;
    };
    const maxX = TABLE_HALF_X - PUCK_RADIUS;
    const maxZ = TABLE_HALF_Z - PUCK_RADIUS;
    if (p.x > maxX) bounce(-1, 0, p.x - maxX);
    if (p.x < -maxX) bounce(1, 0, -maxX - p.x);
    if (Math.abs(p.x) >= GOAL_HALF_X) {
      if (p.z > maxZ) bounce(0, -1, p.z - maxZ);
      if (p.z < -maxZ) bounce(0, 1, -maxZ - p.z);
    }
  }

  /** Same impulse as the server mallet collision. Returns true when the puck was struck. */
  private collideMallet(mallet: { x: number; z: number }, mvx: number, mvz: number, seat: Seat): boolean {
    const p = this.puck;
    let dx = p.x - mallet.x;
    let dz = p.z - mallet.z;
    let d = Math.hypot(dx, dz);
    const minimum = MALLET_RADIUS + PUCK_RADIUS;
    if (d >= minimum) return false;
    if (d < 1e-6) {
      dx = 0;
      dz = seat === 1 ? -1 : 1;
      d = 1;
    }
    const nx = dx / d;
    const nz = dz / d;
    p.x = mallet.x + nx * minimum;
    p.z = mallet.z + nz * minimum;
    const speed = Math.hypot(mvx, mvz);
    const scale = speed > MAX_TRANSFER ? MAX_TRANSFER / speed : 1;
    const rel = (p.vx - mvx * scale) * nx + (p.vz - mvz * scale) * nz;
    if (rel >= 0) return false;
    p.vx -= (1 + MALLET_BOUNCE) * rel * nx;
    p.vz -= (1 + MALLET_BOUNCE) * rel * nz;
    const out = Math.hypot(p.vx, p.vz);
    if (out > MAX_PUCK_SPEED) {
      p.vx *= MAX_PUCK_SPEED / out;
      p.vz *= MAX_PUCK_SPEED / out;
    }
    return true;
  }

  /**
   * Advance prediction by one frame. "view" is the interpolated authoritative puck and
   * "mallet" the locally predicted mallet. Returns the puck position to draw.
   */
  update(
    view: BodySnap,
    state: MatchState,
    mallet: { x: number; z: number },
    seat: Seat,
    dt: number,
    now = performance.now(),
  ): BodySnap {
    const prev = this.prevMallet;
    this.prevMallet = { x: mallet.x, z: mallet.z };
    if (state.phase !== "play" || dt <= 0) {
      this.active = false;
      this.drawn = null;
      return this.separate(view, mallet, seat);
    }
    const mvx = prev ? (mallet.x - prev.x) / dt : 0;
    const mvz = prev ? (mallet.z - prev.z) / dt : 0;

    if (!this.active) {
      // Strike detection against the puck as the player sees it, swept along the mallet path
      // so a fast flick between frames cannot pass through the puck unnoticed.
      this.puck = { ...view };
      if (prev && this.sweep(prev, mallet, mvx, mvz, seat)) {
        this.active = true;
        this.startedAt = now;
        this.startTick = state.tick;
        this.drawn = { x: this.puck.x, z: this.puck.z };
        this.hits += 1;
        return this.separate(this.puck, mallet, seat);
      }
      this.drawn = null;
      return this.separate(view, mallet, seat);
    }

    // Integrate the predicted puck with the server's drag, walls and local mallet.
    const steps = Math.max(1, Math.ceil(dt / (1 / 240)));
    const h = dt / steps;
    for (let i = 0; i < steps; i += 1) {
      const drag = Math.exp(-DRAG * h);
      this.puck.vx *= drag;
      this.puck.vz *= drag;
      this.puck.x += this.puck.vx * h;
      this.puck.z += this.puck.vz * h;
      this.collideMallet(mallet, mvx, mvz, seat);
      this.collideWalls();
    }
    if (prev) this.sweep(prev, mallet, mvx, mvz, seat);

    const age = now - this.startedAt;
    const serverCaughtUp = state.tick > this.startTick && age > 60;
    const gap = Math.hypot(view.x - this.puck.x, view.z - this.puck.z);
    if (age > PREDICT_MAX_MS || Math.abs(view.z) > TABLE_HALF_Z) {
      this.active = false;
    } else if (serverCaughtUp && gap < 0.12) {
      // Server agrees: hand back smoothly.
      this.puck.x += (view.x - this.puck.x) * 0.35;
      this.puck.z += (view.z - this.puck.z) * 0.35;
      this.puck.vx = view.vx;
      this.puck.vz = view.vz;
      if (gap < 0.03) this.active = false;
    } else if (serverCaughtUp && gap > 1.6 && age > 200) {
      // Server disagrees strongly (for example the opponent hit it first): reconcile toward it.
      this.puck.x += (view.x - this.puck.x) * 0.25;
      this.puck.z += (view.z - this.puck.z) * 0.25;
    }
    if (!this.active) {
      // Ease the drawn puck back to the authoritative view instead of snapping.
      const drawn = this.drawn ?? { x: this.puck.x, z: this.puck.z };
      drawn.x += (view.x - drawn.x) * 0.3;
      drawn.z += (view.z - drawn.z) * 0.3;
      if (Math.hypot(view.x - drawn.x, view.z - drawn.z) < 0.02) {
        this.drawn = null;
        return this.separate(view, mallet, seat);
      }
      this.drawn = drawn;
      return this.separate({ x: drawn.x, z: drawn.z, vx: view.vx, vz: view.vz }, mallet, seat);
    }
    // Smooth the drawn position so corrections never pop.
    const drawn = this.drawn ?? { x: this.puck.x, z: this.puck.z };
    drawn.x += (this.puck.x - drawn.x) * 0.9;
    drawn.z += (this.puck.z - drawn.z) * 0.9;
    this.drawn = drawn;
    return this.separate({ x: drawn.x, z: drawn.z, vx: this.puck.vx, vz: this.puck.vz }, mallet, seat);
  }

  private separate(puck: BodySnap, mallet: { x: number; z: number }, seat: Seat): BodySnap {
    const fixed = separatePuckFromMallet(puck, mallet, seat);
    return { ...puck, x: fixed.x, z: fixed.z };
  }

  /** Move the mallet along its path in small steps and resolve contact at each step. */
  private sweep(
    from: { x: number; z: number },
    to: { x: number; z: number },
    mvx: number,
    mvz: number,
    seat: Seat,
  ): boolean {
    const dist = Math.hypot(to.x - from.x, to.z - from.z);
    const steps = Math.max(1, Math.ceil(dist / 0.08));
    let hit = false;
    for (let i = 1; i <= steps; i += 1) {
      const t = i / steps;
      const m = { x: from.x + (to.x - from.x) * t, z: from.z + (to.z - from.z) * t };
      if (this.collideMallet(m, mvx, mvz, seat)) hit = true;
    }
    return hit;
  }
}

export function newPlayerId(): string {
  const random = Math.random().toString(36).slice(2, 10) + Math.random().toString(36).slice(2, 10);
  return "hp-" + Date.now().toString(36) + "-" + random;
}

export function wsUrl(apiBase: string): string {
  const base = apiBase || (typeof window !== "undefined" ? window.location.origin : "http://127.0.0.1:8000");
  return base.replace(/^http/, "ws").replace(/\/$/, "") + "/ws/hyper-puck";
}

type Listener = (message: QueueStatus | MatchState | { type: "error"; detail: string; status?: number }) => void;

const WS_ROTATE_MS = 240_000; // reconnect before Vercel's 300 s function timeout cuts the socket
const WS_RETRY_MIN_MS = 300;
const WS_RETRY_MAX_MS = 4000;
const INPUT_KEEPALIVE_MS = 500;
const INPUT_EPSILON = 0.004;

class HttpStatusError extends Error {
  status: number;
  constructor(status: number) {
    super("HTTP " + status);
    this.status = status;
  }
}

/** True when the server says this player or match no longer exists (never retry these). */
export function isGoneStatus(status: number | undefined): boolean {
  return status === 403 || status === 404 || status === 410;
}

type InputState = { target: { x: number; z: number } | null; keys: { x: number; z: number } };

/** Whether a mallet input changed enough to be worth sending again. */
export function inputChanged(a: InputState | null, b: InputState): boolean {
  if (!a) return true;
  if (a.keys.x !== b.keys.x || a.keys.z !== b.keys.z) return true;
  if ((a.target === null) !== (b.target === null)) return true;
  if (a.target && b.target) {
    return Math.abs(a.target.x - b.target.x) > INPUT_EPSILON || Math.abs(a.target.z - b.target.z) > INPUT_EPSILON;
  }
  return false;
}

/**
 * One connection to the online service. Uses the WebSocket when it opens quickly, otherwise HTTP polling.
 * A WebSocket that drops mid-session is reconnected (and rotated before the host's 300 s limit)
 * instead of falling back to HTTP polling for good. Polling stops for good on 403/404 or when the
 * match ends.
 */
export class OnlineLink {
  transport: "websocket" | "http" | "connecting" = "connecting";
  private ws: WebSocket | null = null;
  private playerId: string;
  private name: string;
  private token = "";
  private matchId = "";
  private listener: Listener;
  private apiBase: string;
  private pollTimer: ReturnType<typeof setTimeout> | undefined;
  private inputTimer: ReturnType<typeof setInterval> | undefined;
  private rotateTimer: ReturnType<typeof setTimeout> | undefined;
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  private retryDelay = WS_RETRY_MIN_MS;
  private reconnecting = false;
  private closed = false;
  private stopped = false; // session is gone or finished: no more polling or reconnects
  private matchOver = false;
  private pendingInput: InputState = { target: null, keys: { x: 0, z: 0 } };
  private lastSentInput: InputState | null = null;
  private lastSentAt = 0;
  private queued = false;
  private inputInFlight = false;
  private inputSeq = 0;
  private pauseVersion = 0;
  private pauseId: number | undefined;
  private paused = false;
  onTransport?: (transport: "websocket" | "http") => void;
  onGone?: (reason: string) => void;

  constructor(apiBase: string, playerId: string, name: string, listener: Listener) {
    this.apiBase = apiBase.replace(/\/$/, "");
    this.playerId = playerId;
    this.name = name;
    this.listener = listener;
  }

  private async post(path: string, body: unknown): Promise<any> {
    const response = await fetch(this.apiBase + path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!response.ok) throw new HttpStatusError(response.status);
    return response.json();
  }

  private handle(message: any): void {
    if (!message || typeof message !== "object") return;
    if (message.type === "error") {
      if (isGoneStatus(message.status)) {
        this.listener(message);
        this.stopForever("gone");
        return;
      }
      this.listener(message);
      return;
    }
    if (message.token) this.token = message.token;
    if (message.match_id && this.matchId !== message.match_id) {
      this.matchId = message.match_id;
      this.pauseVersion = 0;
      this.pauseId = undefined;
      this.paused = false;
    }
    if (message.type === "pong") return;
    if (message.status === "queued") this.queued = true;
    if (message.status === "matched" || message.type === "state") this.queued = false;
    const state: MatchState | undefined = message.type === "state" ? message : message.state;
    if (state && (state.pause_version ?? 0) < this.pauseVersion && state.phase !== "over") return;
    if (state) this.applyPause(state.pause_state ?? null, state.pause_version ?? 0);
    if (state && state.phase === "over") {
      this.matchOver = true;
      // The result is delivered once; nothing more needs polling.
      this.stopPolling();
    }
    this.listener(message);
  }

  private applyPause(state: OnlinePauseState | null, version: number): void {
    if (version < this.pauseVersion) return;
    if (Boolean(state) !== this.paused) {
      this.pendingInput = { target: null, keys: { x: 0, z: 0 } };
      this.lastSentInput = null;
    }
    this.paused = Boolean(state);
    this.pauseId = state?.id;
    this.pauseVersion = version;
  }

  async setPause(action: OnlinePauseAction): Promise<OnlinePauseUpdate> {
    if (this.closed || this.stopped || this.matchOver || !this.matchId || !this.token) {
      throw new Error("This online match is no longer active");
    }
    const state: OnlinePauseUpdate = await this.post("/api/hyper-puck/match/" + this.matchId + "/pause", {
      player_id: this.playerId,
      token: this.token,
      action,
      pause_version: this.pauseVersion,
      pause_id: this.pauseId,
    });
    this.applyPause(state.pause_state, state.pause_version);
    return state;
  }

  private stopPolling(): void {
    clearTimeout(this.pollTimer);
    this.pollTimer = undefined;
    clearInterval(this.inputTimer);
    this.inputTimer = undefined;
  }

  /** Stop all network activity for this session (403/404, or the caller closing). */
  private stopForever(reason: string): void {
    if (this.stopped) return;
    this.stopped = true;
    this.stopPolling();
    clearTimeout(this.rotateTimer);
    clearTimeout(this.retryTimer);
    const socket = this.ws;
    this.ws = null;
    try { socket?.close(); } catch { /* ignore */ }
    if (reason === "gone") this.onGone?.(reason);
  }

  private openSocket(): Promise<WebSocket | null> {
    return new Promise((resolve) => {
      if (typeof WebSocket === "undefined") {
        resolve(null);
        return;
      }
      let socket: WebSocket;
      try {
        socket = new WebSocket(wsUrl(this.apiBase));
      } catch {
        resolve(null);
        return;
      }
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        try { socket.close(); } catch { /* ignore */ }
        resolve(null);
      }, WS_TIMEOUT_MS);
      socket.onopen = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(socket);
      };
      socket.onerror = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(null);
      };
      socket.onclose = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(null);
      };
    });
  }

  private attach(socket: WebSocket): void {
    this.ws = socket;
    socket.onmessage = (event) => {
      if (this.ws !== socket) return;
      try { this.handle(JSON.parse(String(event.data))); } catch { /* ignore bad frames */ }
    };
    socket.onerror = () => { /* onclose follows */ };
    socket.onclose = () => {
      if (this.ws !== socket || this.closed || this.stopped) return;
      this.ws = null;
      this.onSocketLost();
    };
    clearTimeout(this.rotateTimer);
    if (!this.matchOver) {
      this.rotateTimer = setTimeout(() => this.rotate(), WS_ROTATE_MS);
    }
  }

  private identify(socket: WebSocket): void {
    socket.send(JSON.stringify({ type: "queue", player_id: this.playerId, name: this.name }));
    this.lastSentInput = null; // resend the current mallet position on the new socket
  }

  /** Join the queue. Resolves with the transport that ended up being used. */
  async join(): Promise<"websocket" | "http"> {
    const socket = await this.openSocket();
    if (this.closed) {
      try { socket?.close(); } catch { /* ignore */ }
      return "http";
    }
    if (!socket) {
      this.transport = "http";
      this.onTransport?.("http");
      void this.httpJoin();
      return "http";
    }
    this.transport = "websocket";
    this.onTransport?.("websocket");
    this.attach(socket);
    this.identify(socket);
    return "websocket";
  }

  /** Planned rotation before the platform timeout: open the new socket first, then drop the old one. */
  private async rotate(): Promise<void> {
    const old = this.ws;
    if (!old || this.closed || this.stopped || this.matchOver) return;
    const next = await this.openSocket();
    if (this.closed || this.stopped) {
      try { next?.close(); } catch { /* ignore */ }
      return;
    }
    if (!next) {
      // Try again shortly; the old socket keeps working until the platform cuts it.
      this.rotateTimer = setTimeout(() => this.rotate(), 10_000);
      return;
    }
    this.attach(next);
    this.identify(next);
    try { old.close(); } catch { /* ignore */ }
  }

  private onSocketLost(): void {
    if (this.matchOver) return;
    // Keep showing live state over HTTP while the WebSocket reconnects.
    if (this.transport !== "http") {
      this.transport = "http";
      this.onTransport?.("http");
      this.startHttpPolling();
    }
    this.scheduleReconnect();
  }

  private scheduleReconnect(): void {
    if (this.closed || this.stopped || this.matchOver || this.reconnecting) return;
    clearTimeout(this.retryTimer);
    this.retryTimer = setTimeout(() => void this.reconnect(), this.retryDelay);
    this.retryDelay = Math.min(WS_RETRY_MAX_MS, this.retryDelay * 2);
  }

  private async reconnect(): Promise<void> {
    if (this.closed || this.stopped || this.matchOver || this.transport === "websocket") return;
    this.reconnecting = true;
    const socket = await this.openSocket();
    this.reconnecting = false;
    if (this.closed || this.stopped || this.matchOver) {
      try { socket?.close(); } catch { /* ignore */ }
      return;
    }
    if (!socket) {
      this.scheduleReconnect();
      return;
    }
    this.retryDelay = WS_RETRY_MIN_MS;
    this.stopPolling();
    this.transport = "websocket";
    this.onTransport?.("websocket");
    this.attach(socket);
    this.identify(socket);
  }

  private async httpJoin(): Promise<void> {
    try {
      this.handle(await this.post("/api/hyper-puck/queue", { player_id: this.playerId, name: this.name }));
    } catch (err) {
      if (err instanceof HttpStatusError && isGoneStatus(err.status)) {
        this.stopForever("gone");
        return;
      }
      this.listener({ type: "error", detail: "Could not reach the online server" });
    }
    this.startHttpPolling();
    // HTTP was only the fallback because the socket did not open: keep trying to upgrade.
    if (typeof WebSocket !== "undefined") this.scheduleReconnect();
  }

  private startHttpPolling(): void {
    clearTimeout(this.pollTimer);
    if (this.closed || this.stopped || this.matchOver) return;
    const poll = async () => {
      if (this.closed || this.stopped || this.matchOver || this.transport !== "http") return;
      try {
        if (this.matchId && this.token) {
          this.handle(await this.post("/api/hyper-puck/match/" + this.matchId + "/state", { player_id: this.playerId, token: this.token }));
        } else if (this.token) {
          this.handle(await this.post("/api/hyper-puck/queue/status", { player_id: this.playerId, token: this.token }));
        }
      } catch (err) {
        if (err instanceof HttpStatusError && isGoneStatus(err.status)) {
          // Dead match or bad token: stop hammering the server.
          this.listener({ type: "error", detail: "This online match is no longer available", status: err.status });
          this.stopForever("gone");
          return;
        }
        // Keep polling; a dropped request is retried on the next tick.
      }
      if (this.closed || this.stopped || this.matchOver || this.transport !== "http") return;
      const live = Boolean(this.matchId);
      this.pollTimer = setTimeout(poll, live ? 50 : 400);
    };
    this.pollTimer = setTimeout(poll, 50);
    if (!this.inputTimer) {
      this.inputTimer = setInterval(() => this.flushInput(), 40);
    }
  }

  private flushInput(): void {
    if (this.closed || this.stopped || this.matchOver || this.paused || !this.matchId || !this.token || this.transport !== "http") return;
    const now = Date.now();
    if (!inputChanged(this.lastSentInput, this.pendingInput) && now - this.lastSentAt < INPUT_KEEPALIVE_MS) return;
    // One input request at a time: concurrent POSTs can finish out of order, and an older
    // input landing last would drag the server mallet back to where it was a moment ago.
    if (this.inputInFlight) return;
    this.inputInFlight = true;
    this.inputSeq += 1;
    this.lastSentInput = { target: this.pendingInput.target, keys: { ...this.pendingInput.keys } };
    this.lastSentAt = now;
    void this.post("/api/hyper-puck/match/" + this.matchId + "/input", {
      player_id: this.playerId,
      token: this.token,
      target: this.pendingInput.target,
      keys: this.pendingInput.keys,
      seq: this.inputSeq,
      pause_version: this.pauseVersion,
    }).then((state) => this.handle(state)).catch((err) => {
      if (err instanceof HttpStatusError && isGoneStatus(err.status)) this.stopForever("gone");
    }).finally(() => { this.inputInFlight = false; });
  }

  sendInput(target: { x: number; z: number } | null, keys: { x: number; z: number }): void {
    if (this.closed || this.stopped || this.matchOver || this.paused) return;
    this.pendingInput = { target, keys };
    if (this.transport === "websocket" && this.ws && this.ws.readyState === 1 && this.matchId) {
      const now = Date.now();
      // Only send when the mallet target or keys meaningfully changed, plus a light keepalive.
      if (!inputChanged(this.lastSentInput, this.pendingInput) && now - this.lastSentAt < INPUT_KEEPALIVE_MS) return;
      this.lastSentInput = { target, keys: { ...keys } };
      this.lastSentAt = now;
      this.ws.send(JSON.stringify({ type: "input", match_id: this.matchId, target, keys, pause_version: this.pauseVersion }));
    }
  }

  cancel(): void {
    this.queued = false;
    if (this.transport === "websocket" && this.ws && this.ws.readyState === 1) {
      this.ws.send(JSON.stringify({ type: "cancel" }));
    } else if (this.token) {
      void this.post("/api/hyper-puck/queue/cancel", { player_id: this.playerId, token: this.token }).catch(() => {});
    }
    this.matchId = "";
  }

  leave(): void {
    if (!this.matchId || !this.token) return;
    if (this.transport === "websocket" && this.ws && this.ws.readyState === 1) {
      this.ws.send(JSON.stringify({ type: "leave", match_id: this.matchId }));
    } else {
      void this.post("/api/hyper-puck/match/" + this.matchId + "/leave", { player_id: this.playerId, token: this.token }).catch(() => {});
    }
  }

  close(): void {
    if (!this.closed && this.queued) this.cancel();
    this.closed = true;
    this.stopForever("closed");
  }
}
