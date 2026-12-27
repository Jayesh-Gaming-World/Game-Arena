// The server owns outcomes. These coordinates are only used to paint the shared
// table and give immediate feedback while the next authoritative frame arrives.
import type { Match } from "./match";
import type { SharedPause } from "./duel";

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
  seat: 0 | 1;
  epoch: number;
  ack: number;
  phase: "countdown" | "live" | "end";
  paused: boolean;
  pauseState?: SharedPause | null;
  pauseCycle?: number | null;
  pauseRevision?: number;
  opponentLeft?: boolean;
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

function closesGap(x: number, y: number, vx: number, vy: number) {
  return (
    x * vx + y * vy > 0 &&
    x * x + y * y < (20 + Math.hypot(vx, vy) * 0.035) ** 2
  );
}

export class SharedTable {
  match: Match;
  frame?: Frame;
  received = 0;
  delay = 0;
  seq = 0;
  pending?: Input;
  private dirty = false;
  private deferredMove = false;
  private cadence = 0;
  private lastPaint = 0;
  private blend?: { from: Match["balls"]; at: number };
  private clear: boolean[] = [];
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
    if (old && ((f.pauseRevision ?? 0) < (old.pauseRevision ?? 0) ||
        f.epoch < old.epoch || f.ack < old.ack)) return false;
    if (f.pauseState || (old && f.pauseRevision !== old.pauseRevision)) {
      // A pointer sample or predicted strike from before the pause is stale.
      this.pending = undefined;
      this.deferredMove = false;
    }
    const pending = this.pending;
    this.cadence = Math.min(
      160,
      Math.max(0, old ? now - this.received : latency),
    );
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
      // Interpolate only within one uninterrupted shot. At local socket speeds
      // a short prediction alone covers the gap without adding a frame of lag.
      this.blend =
        old &&
        !old.paused &&
        !f.paused &&
        old.table.phase === "flight" &&
        t.phase === "flight" &&
        t.shots === m.shots &&
        this.cadence > 35 &&
        now - this.lastPaint < this.cadence
          ? { from: m.balls, at: this.lastPaint }
          : undefined;
      // Test once per packet. If another ball can close the gap in the
      // prediction window, render the actual sample until contact is known.
      this.clear = t.balls.map(
        (b) =>
          !b.out &&
          !!(b.vx || b.vy) &&
          !t.balls.some((other) => {
            if (other === b || other.out) return false;
            const x = other.x - b.x,
              y = other.y - b.y;
            // A third ball can hold this neighbor at its sampled position.
            // Check the gap both with and without the neighbor's motion.
            return (
              closesGap(x, y, b.vx, b.vy) ||
              (!!(other.vx || other.vy) &&
                closesGap(x, y, b.vx - other.vx, b.vy - other.vy))
            );
          }),
      );
      m.shots = t.shots;
      m.balls = t.balls.map((b) => ({ ...b }));
    } else {
      // Looking across the net from the far baseline reverses both axes.
      const x = (v: number) => (f.seat ? 360 - v : v);
      const paddle = x(t.paddles[f.seat]);
      // A rally can change while a swipe is queued behind an in-flight poll.
      // Keep the position, never replay the expired smash or serve.
      if (
        pending &&
        !this.pending &&
        pending.action !== "move" &&
        (f.ack < pending.seq || Math.abs(m.paddle - paddle) > 0.001)
      )
        this.deferredMove = true;
      if (!this.pending && !this.deferredMove) m.paddle = paddle;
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
    return true;
  }
  paint(now: number) {
    const f = this.frame;
    if (!f) return false;
    const dirty = this.dirty;
    this.dirty = false;
    const m = this.match,
      t = f.table;
    if (t.phase !== "flight" || f.paused) return dirty;
    const elapsed = Math.max(0, now - this.received);
    if ("balls" in t) {
      this.lastPaint = now;
      const mix = this.blend
        ? Math.min(1, Math.max(0, now - this.blend.at) / this.cadence)
        : 1;
      const lead = this.blend
        ? 0.035
        : Math.min(35, elapsed + Math.min(10, this.delay)) / 1000;
      t.balls.forEach((b, i) => {
        if (b.out) return;
        const prev = this.blend?.from[i];
        const speed = Math.hypot(b.vx, b.vy);
        const dt = this.clear[i] ? lead : 0;
        const x = Math.min(302, Math.max(58, b.x + b.vx * dt));
        const y = Math.min(468, Math.max(32, b.y + b.vy * dt));
        // Skip interpolation across impacts, cushion rebounds and respots.
        const straight =
          this.clear[i] &&
          prev &&
          !prev.out &&
          speed &&
          prev.vx * b.vx + prev.vy * b.vy > 0 &&
          Math.abs((b.x - prev.x) * b.vy - (b.y - prev.y) * b.vx) <= speed &&
          (x - prev.x) * b.vx + (y - prev.y) * b.vy >= 0;
        m.balls[i].x = straight ? prev.x + (x - prev.x) * mix : x;
        m.balls[i].y = straight ? prev.y + (y - prev.y) * mix : y;
      });
    } else {
      // One observed packet interval plus the capped one-way delay. Never
      // predict beyond the baseline, where the server decides contact.
      const dt =
        Math.min(
          Math.max(120, this.cadence + this.delay),
          elapsed + this.delay,
        ) / 1000;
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
