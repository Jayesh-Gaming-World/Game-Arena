// Hyper Puck online 1v1: matchmaking transport (WebSocket with HTTP fallback), mirrored
// Player 2 view, local mallet prediction and snapshot interpolation. Pure TypeScript
// apart from browser globals, so node --test can exercise the helpers.

export type Seat = 1 | 2;
export type BodySnap = { x: number; z: number; vx: number; vz: number };
export type OnlineEvent = { id: number; type: "hit" | "wall" | "count" | "faceoff" | "goal" | "end"; by?: Seat; speed?: number; smash?: boolean; bank?: boolean; n?: number; winner?: Seat | null; reason?: string };
export type MatchState = {
  type: "state";
  match_id: string;
  seat: Seat;
  tick: number;
  phase: "countdown" | "faceoff" | "play" | "goal" | "over";
  timer: number;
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

type Sample = { at: number; state: MatchState };

/** Keeps recent snapshots and returns the remote mallet and puck interpolated slightly in the past. */
export class Interpolator {
  private samples: Sample[] = [];
  reset(): void {
    this.samples = [];
  }
  push(state: MatchState, at = performance.now()): void {
    const last = this.samples[this.samples.length - 1];
    if (last && state.match_id === last.state.match_id && state.tick < last.state.tick) return;
    if (last && state.match_id !== last.state.match_id) this.samples = [];
    if (last && state.tick === last.state.tick) this.samples[this.samples.length - 1] = { at: last.at, state };
    else this.samples.push({ at, state });
    if (this.samples.length > 30) this.samples.shift();
  }
  latest(): MatchState | null {
    return this.samples.length ? this.samples[this.samples.length - 1].state : null;
  }
  view(now = performance.now()): { puck: BodySnap; mallets: [BodySnap, BodySnap]; state: MatchState } | null {
    if (!this.samples.length) return null;
    const target = now - INTERP_DELAY_MS;
    let a = this.samples[0];
    let b = this.samples[this.samples.length - 1];
    for (let i = 0; i < this.samples.length - 1; i += 1) {
      if (this.samples[i].at <= target && this.samples[i + 1].at >= target) {
        a = this.samples[i];
        b = this.samples[i + 1];
        break;
      }
    }
    if (target >= b.at || a === b) {
      // Extrapolate the puck a little past the newest snapshot, capped to avoid overshoot.
      const ahead = Math.min(0.08, Math.max(0, (target - b.at) / 1000));
      const s = b.state;
      const moving = s.phase === "play";
      return {
        puck: { ...s.puck, x: s.puck.x + (moving ? s.puck.vx * ahead : 0), z: s.puck.z + (moving ? s.puck.vz * ahead : 0) },
        mallets: s.mallets,
        state: s,
      };
    }
    const t = (target - a.at) / Math.max(1, b.at - a.at);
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

export function newPlayerId(): string {
  const random = Math.random().toString(36).slice(2, 10) + Math.random().toString(36).slice(2, 10);
  return "hp-" + Date.now().toString(36) + "-" + random;
}

export function wsUrl(apiBase: string): string {
  const base = apiBase || (typeof window !== "undefined" ? window.location.origin : "http://127.0.0.1:8000");
  return base.replace(/^http/, "ws").replace(/\/$/, "") + "/ws/hyper-puck";
}

type Listener = (message: QueueStatus | MatchState | { type: "error"; detail: string }) => void;

/** One connection to the online service. Uses the WebSocket when it opens quickly, otherwise HTTP polling. */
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
  private closed = false;
  private pendingInput: { target: { x: number; z: number } | null; keys: { x: number; z: number } } = { target: null, keys: { x: 0, z: 0 } };
  private queued = false;
  private inputInFlight = false;
  private inputSeq = 0;
  onTransport?: (transport: "websocket" | "http") => void;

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
    if (!response.ok) throw new Error("HTTP " + response.status);
    return response.json();
  }

  private handle(message: any): void {
    if (!message || typeof message !== "object") return;
    if (message.token) this.token = message.token;
    if (message.match_id) this.matchId = message.match_id;
    if (message.type === "pong") return;
    if (message.status === "queued") this.queued = true;
    if (message.status === "matched" || message.type === "state") this.queued = false;
    this.listener(message);
  }

  /** Join the queue. Resolves with the transport that ended up being used. */
  join(): Promise<"websocket" | "http"> {
    return new Promise((resolve) => {
      let settled = false;
      const fallback = () => {
        if (settled || this.closed) return;
        settled = true;
        try { this.ws?.close(); } catch { /* ignore */ }
        this.ws = null;
        this.transport = "http";
        this.onTransport?.("http");
        void this.httpJoin();
        resolve("http");
      };
      if (typeof WebSocket === "undefined") {
        fallback();
        return;
      }
      let socket: WebSocket;
      try {
        socket = new WebSocket(wsUrl(this.apiBase));
      } catch {
        fallback();
        return;
      }
      this.ws = socket;
      const timer = setTimeout(fallback, WS_TIMEOUT_MS);
      socket.onopen = () => {
        if (settled) {
          socket.close();
          return;
        }
        settled = true;
        clearTimeout(timer);
        this.transport = "websocket";
        this.onTransport?.("websocket");
        socket.send(JSON.stringify({ type: "queue", player_id: this.playerId, name: this.name }));
        resolve("websocket");
      };
      socket.onmessage = (event) => {
        try { this.handle(JSON.parse(String(event.data))); } catch { /* ignore bad frames */ }
      };
      socket.onerror = () => {
        clearTimeout(timer);
        if (!settled) fallback();
      };
      socket.onclose = () => {
        clearTimeout(timer);
        if (!settled) {
          fallback();
        } else if (!this.closed && this.transport === "websocket") {
          // Dropped mid-session: carry on over HTTP polling with the same identity.
          this.transport = "http";
          this.ws = null;
          this.onTransport?.("http");
          this.startHttpPolling();
        }
      };
    });
  }

  private async httpJoin(): Promise<void> {
    try {
      this.handle(await this.post("/api/hyper-puck/queue", { player_id: this.playerId, name: this.name }));
    } catch {
      this.listener({ type: "error", detail: "Could not reach the online server" });
    }
    this.startHttpPolling();
  }

  private startHttpPolling(): void {
    clearTimeout(this.pollTimer);
    const poll = async () => {
      if (this.closed || this.transport !== "http") return;
      try {
        if (this.matchId && this.token) {
          this.handle(await this.post("/api/hyper-puck/match/" + this.matchId + "/state", { player_id: this.playerId, token: this.token }));
        } else if (this.token) {
          this.handle(await this.post("/api/hyper-puck/queue/status", { player_id: this.playerId, token: this.token }));
        }
      } catch {
        // Keep polling; a dropped request is retried on the next tick.
      }
      const live = Boolean(this.matchId);
      this.pollTimer = setTimeout(poll, live ? 50 : 400);
    };
    this.pollTimer = setTimeout(poll, 50);
    if (!this.inputTimer) {
      this.inputTimer = setInterval(() => this.flushInput(), 40);
    }
  }

  private flushInput(): void {
    if (this.closed || !this.matchId || !this.token || this.transport !== "http") return;
    // One input request at a time: concurrent POSTs can finish out of order, and an older
    // input landing last would drag the server mallet back to where it was a moment ago.
    if (this.inputInFlight) return;
    this.inputInFlight = true;
    this.inputSeq += 1;
    void this.post("/api/hyper-puck/match/" + this.matchId + "/input", {
      player_id: this.playerId,
      token: this.token,
      target: this.pendingInput.target,
      keys: this.pendingInput.keys,
      seq: this.inputSeq,
    }).then((state) => this.handle(state)).catch(() => {}).finally(() => { this.inputInFlight = false; });
  }

  sendInput(target: { x: number; z: number } | null, keys: { x: number; z: number }): void {
    this.pendingInput = { target, keys };
    if (this.transport === "websocket" && this.ws && this.ws.readyState === 1 && this.matchId) {
      this.ws.send(JSON.stringify({ type: "input", match_id: this.matchId, target, keys }));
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
    clearTimeout(this.pollTimer);
    clearInterval(this.inputTimer);
    try { this.ws?.close(); } catch { /* ignore */ }
    this.ws = null;
  }
}

