// The server owns outcomes. These coordinates are only used to paint the shared
// table and give immediate feedback while the next authoritative frame arrives.
import type { Match } from "./match";

type Table = {
  phase: "ready" | "flight" | "end";
  turn: number;
  score: [number, number];
  seconds: number;
  winner: number | null;
  message: string;
};
type Pool = Table & Pick<Match, "balls" | "angle" | "power" | "spin" | "shots">;
type Spin = Table &
  Pick<
    Match,
    | "depth"
    | "dir"
    | "pace"
    | "from"
    | "targetX"
    | "shotSpin"
    | "rally"
    | "best"
  > & { paddles: [number, number]; x: number };
export type Frame = {
  seat: number;
  epoch: number;
  ack: number;
  phase: "countdown" | "live" | "end";
  paused: boolean;
  reason: string;
  countdown: number;
  table: Pool | Spin;
};
export type Input = {
  action: "aim" | "shoot" | "move" | "serve" | "smash";
  angle: number;
  power: number;
  spin: number;
  paddle: number;
  epoch: number;
  seq: number;
};

export class SharedTable {
  match: Match;
  frame?: Frame;
  received = 0;
  delay = 0;
  seq = 0;
  pending?: Input;
  private dirty = false;
  private deferredMove = false;
  constructor(match: Match) {
    this.match = match;
  }
  get mine() {
    return !!this.frame && this.frame.seat === this.frame.table.turn;
  }
  get canAim() {
    return (
      this.frame?.phase === "live" &&
      !this.frame.paused &&
      (this.match.kind === "spin" ||
        (this.mine &&
          this.match.phase === "ready" &&
          this.pending?.action !== "shoot"))
    );
  }
  get canPlay() {
    if (!this.canAim) return false;
    const m = this.match;
    if (m.phase === "ready")
      return this.mine && this.pending?.action !== "serve";
    return (
      m.kind === "spin" &&
      m.dir < 0 &&
      m.depth <= 0.32 &&
      Math.abs(m.cue.x - m.paddle) <= 45
    );
  }
  input(fire = false) {
    const m = this.match;
    if (!this.frame || !this.canAim || (fire && !this.canPlay)) return;
    if (
      !fire &&
      this.pending &&
      ["shoot", "serve", "smash"].includes(this.pending.action)
    ) {
      // Preserve the shot until acknowledged, then send the most recent
      // paddle position even if the player already lifted their finger.
      this.deferredMove = m.kind === "spin";
      return;
    }
    this.deferredMove = false;
    this.pending = {
      action:
        m.kind === "pool"
          ? fire
            ? "shoot"
            : "aim"
          : !fire
            ? "move"
            : m.phase === "ready"
              ? "serve"
              : "smash",
      angle: Math.atan2(Math.sin(m.angle), Math.cos(m.angle)),
      power: m.power,
      spin: m.spin,
      paddle: m.paddle,
      epoch: this.frame.epoch,
      seq: ++this.seq,
    };
  }
  receive(f: Frame, now: number, latency: number) {
    const old = this.frame,
      t = f.table,
      m = this.match;
    this.received = now;
    this.delay = Math.min(65, latency / 2);
    this.seq = Math.max(this.seq, f.ack);
    if (
      this.pending &&
      (f.ack >= this.pending.seq ||
        (f.epoch !== this.pending.epoch && this.pending.action !== "move"))
    )
      this.pending = undefined;
    this.frame = f;
    this.dirty = true;
    m.phase = t.phase;
    m.you = t.score[f.seat];
    m.them = t.score[1 - f.seat];
    m.message = t.message;
    if (
      old &&
      (old.table.score[0] !== t.score[0] || old.table.score[1] !== t.score[1])
    )
      m.sound = 3;
    else if (old && f.epoch !== old.epoch && t.phase === "flight") m.sound = 1;
    if ("balls" in t) {
      if (!old || !this.mine || old.epoch !== f.epoch) {
        m.angle = t.angle;
        m.power = t.power;
        m.spin = t.spin;
      }
      m.shots = t.shots;
      m.balls = t.balls.map((b) => ({ ...b }));
    } else {
      // Looking across the net from the far baseline reverses both axes.
      const x = (v: number) => (f.seat ? 360 - v : v);
      if (!old) m.paddle = x(t.paddles[f.seat]);
      m.enemy = x(t.paddles[1 - f.seat]);
      m.dir = f.seat ? -t.dir : t.dir;
      m.depth = f.seat ? 1 - t.depth : t.depth;
      m.cue.x = x(t.x);
      m.shotSpin = f.seat ? -t.shotSpin : t.shotSpin;
      m.pace = t.pace;
      m.from = x(t.from);
      m.targetX = x(t.targetX);
      m.rally = t.rally;
      m.best = t.best;
      if (this.deferredMove && !this.pending && this.canAim) this.input();
    }
  }
  paint(now: number) {
    const f = this.frame;
    if (!f) return false;
    const dirty = this.dirty;
    this.dirty = false;
    const m = this.match,
      t = f.table;
    if (t.phase !== "flight" || f.paused) return dirty;
    // Short, bounded prediction only. Never invent a hit, point or pocket.
    const dt = Math.min(
      0.12,
      Math.max(0, now - this.received + this.delay) / 1000,
    );
    if ("balls" in t) {
      const lead = Math.min(dt, 0.035);
      t.balls.forEach((b, i) => {
        m.balls[i].x = Math.min(302, Math.max(58, b.x + b.vx * lead));
        m.balls[i].y = Math.min(468, Math.max(32, b.y + b.vy * lead));
      });
    } else {
      m.depth = Math.max(
        0,
        Math.min(1, (f.seat ? 1 - t.depth : t.depth) + m.dir * m.pace * dt),
      );
      const k = m.dir === 1 ? m.depth : 1 - m.depth;
      m.cue.x =
        m.from +
        (m.targetX - m.from) * k +
        m.shotSpin * 30 * Math.sin(k * Math.PI);
    }
    return true;
  }
}
