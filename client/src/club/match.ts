// Logical playfield coordinates, independent of pixel density and refresh rate.
export type Kind = "pool" | "spin" | "arrow" | "golf";
export const clamp = (x: number, a: number, b: number) =>
  Math.max(a, Math.min(b, x));
const dist = Math.hypot;
export const pockets = [48, 312].flatMap((x) =>
  [22, 250, 478].map((y) => ({ x, y })),
);
const ball = (x: number, y: number, n = 0) => ({
  x,
  y,
  n,
  vx: 0,
  vy: 0,
  out: false,
});
export const courses = [
  "Palm Beach",
  "Twin Reefs",
  "The Narrows",
  "Shell Cove",
  "Bamboo Gate",
  "Blue Grotto",
  "Crosswind",
  "Lost Lagoon",
  "Tide Pools",
  "Mango Bend",
  "Shifting Sands",
  "Hidden Falls",
  "Coral Cut",
  "Split Rock",
  "Moon Bay",
  "Sunken Temple",
  "Storm Gate",
  "Paradise Point",
];
export function course(i: number, time: number) {
  const side = i % 2 === 0 ? 1 : -1;
  const cup = {
    x: 180 + side * [0, 87, 65, 95, 45, 78][i % 6],
    y: 67 + (i % 3) * 14,
  };
  const blocks = [] as { x: number; y: number; w: number; h: number }[];
  if (i > 0)
    blocks.push({
      x:
        180 +
        side * (i % 3 === 2 ? 64 : -26) +
        (i % 3 === 1 ? 64 * Math.sin(time * 1.4) : 0),
      y: 248,
      w: 92 + i * 2,
      h: 20,
    });
  if (i >= 3) blocks.push({ x: 180 - side * 82, y: 145, w: 82, h: 24 });
  if (i >= 6) blocks.push({ x: 180 + side * 85, y: 344, w: 85, h: 20 });
  if (i >= 12)
    blocks.push({ x: 180 + 60 * Math.sin(time * 2), y: 193, w: 50, h: 16 });
  return {
    cup,
    blocks,
    par: i === 0 ? 2 : i < 6 ? 3 : i < 12 ? 4 : 5,
    portal:
      i % 3 === 2
        ? [
            { x: 180 - side * 92, y: 310 },
            { x: 180 + side * 24, y: 117 },
          ]
        : [],
    sand: i > 1 ? { x: 180 - side * 65, y: 209 } : null,
  };
}
export const dt = 1 / 120;
export class Match {
  kind: Kind;
  long: boolean;
  hard: boolean;
  t = 0;
  phase: "ready" | "flight" | "end" = "ready";
  score = 0;
  message = "";
  sound = 0;
  balls = [ball(180, 374)];
  angle = -Math.PI / 2;
  power = 75;
  spin = 0;
  shotSpin = 0;
  shots = 0;
  cpu = false;
  delay = 0;
  /** The table just before the player's last shot, for the Retry boost. */
  saved: string | null = null;
  first = -1;

  hole = 0;
  strokes = 0;
  card: number[] = [];
  warp = false;
  ax = 180;
  ay = 206;
  wind = 0;
  flight = 0;
  hitX = 0;
  hitY = 0;
  impacts: { x: number; y: number }[] = [];
  paddle = 180;
  enemy = 180;
  depth = 0;
  dir = 1;
  rally = 0;
  best = 0;
  you = 0;
  them = 0;
  pace = 0;
  targetX = 180;
  from = 180;
  constructor(kind: Kind, long = false, hard = false) {
    this.kind = kind;
    this.long = long;
    this.hard = hard;
    if (kind === "pool") {
      const order = [1, 9, 2, 10, 8, 3, 4, 11, 5, 12, 13, 6, 14, 7, 15];
      for (let row = 0; row < 5; row++)
        for (let j = 0; j <= row; j++)
          this.balls.push(
            ball(180 + (j - row / 2) * 20.3, 163 - row * 17.6, order.shift()!),
          );
      this.power = 100;
    } else if (kind === "golf") this.tee();
    else if (kind === "arrow") this.wind = hard ? 3 : 0;
  }
  get cue() {
    return this.balls[0];
  }
  get green() {
    return course(this.hole, this.t);
  }
  get target() {
    const swing = this.hard ? 74 : this.shots === 0 ? 0 : 45;
    return {
      x: 180 + swing * Math.sin(this.t * (this.hard ? 1.65 : 1)),
      y: 207 + swing * 0.32 * Math.cos(this.t * 1.8),
    };
  }
  get limit() {
    return this.kind === "arrow"
      ? this.long
        ? 12
        : 6
      : this.kind === "golf"
        ? this.long
          ? 18
          : 3
        : this.kind === "spin"
          ? this.long
            ? 11
            : 5
          : this.long
            ? 32
            : 18;
  }
  adjustCue(x: number, y: number) {
    this.angle += x * 0.013;
    this.power = clamp(this.power - y * 5, 5, 100);
  }
  get powerSpeed() {
    return this.power * (this.kind === "pool" ? 8 : 5);
  }
  get group() {
    return this.balls.filter(
      (b) => !b.out && b.n !== 0 && b.n !== 8 && b.n > 8 === this.cpu,
    );
  }
  get status() {
    switch (this.kind) {
      case "pool":
        return (
          (this.cpu ? "CPU" : "You") +
          " · " +
          (!this.group.length ? "8 ball" : this.cpu ? "Stripes" : "Solids") +
          " · " +
          this.group.length +
          " left"
        );
      case "golf":
        return (
          this.hole +
          1 +
          " / " +
          this.limit +
          "   " +
          courses[this.hole] +
          "   ·   Par " +
          this.green.par +
          "   ·   " +
          this.strokes +
          (this.strokes === 1 ? " shot" : " shots")
        );
      case "arrow":
        return (
          Math.min(this.shots + 1, this.limit) +
          " / " +
          this.limit +
          "    " +
          (this.wind === 0
            ? "Calm"
            : (this.wind > 0 ? "→ " : "← ") + Math.abs(this.wind) + " m/s")
        );
      case "spin":
        return (
          "You " +
          this.you +
          " : " +
          this.them +
          " CPU   ·   Rally " +
          this.rally +
          "   ·   Best " +
          this.best
        );
    }
  }
  aim(x: number, y: number) {
    if (this.cpu || this.phase === "end") return;
    if (this.kind === "spin") {
      this.paddle = clamp(x, 30, 330);
      return;
    }
    if (this.phase !== "ready") return;
    if (this.kind === "arrow") {
      this.ax = clamp(x, 10, 350);
      this.ay = clamp(y, 10, 490);
    } else if (dist(x - this.cue.x, y - this.cue.y) > 5)
      this.angle = Math.atan2(y - this.cue.y, x - this.cue.x);
  }
  fire() {
    if (this.cpu || this.phase === "end") return;
    if (this.kind === "spin" && this.phase === "flight") {
      if (
        this.dir < 0 &&
        this.depth < 0.32 &&
        Math.abs(this.cue.x - this.paddle) < 53
      ) {
        this.rally++;
        this.best = Math.max(this.best, this.rally);
        this.returnBall(true);
      }
      return;
    }
    if (this.phase !== "ready") return;
    if (this.kind !== "spin") this.saved = JSON.stringify({ ...this, saved: null });
    this.launch();
  }
  /** Only once the shot (and any CPU reply) has settled, and never after the round ends. */
  get canRetry() {
    return !!this.saved && this.phase === "ready" && !this.cpu;
  }
  retry() {
    if (!this.canRetry) return false;
    Object.assign(this, JSON.parse(this.saved!), { sound: 0 });
    return true;
  }
  savePoint() {
    if (this.kind !== "spin" || this.phase === "end" || this.them === 0) return false;
    this.them--;
    return true;
  }
  launch() {
    this.message = "";
    this.phase = "flight";
    this.sound = 1;
    this.flight = 0;
    if (this.kind === "spin") {
      this.depth = 0;
      this.rally = 0;
      this.cue.x = this.paddle;
      this.returnBall(false);
      return;
    }
    if (this.kind === "arrow") {
      this.hitX = this.ax + this.wind * 7;
      this.hitY = this.ay + 12;
      return;
    }
    this.shotSpin = this.spin;
    this.shots++;
    this.first = -1;

    this.strokes++;
    this.cue.vx = Math.cos(this.angle) * this.powerSpeed;
    this.cue.vy = Math.sin(this.angle) * this.powerSpeed;
  }
  tick() {
    if (this.phase === "end") return;
    this.t += dt;
    if (this.phase === "ready") {
      if (this.cpu && (this.delay -= dt) <= 0) this.bot();
      return;
    }
    this.flight += dt;
    if (this.kind === "spin") this.ping();
    else if (this.kind === "arrow") {
      if (this.flight < 0.62) return;
      const points = Math.max(
        0,
        10 -
          Math.floor(
            dist(this.hitX - this.target.x, this.hitY - this.target.y) / 9,
          ),
      );
      if (points)
        this.impacts = [
          ...this.impacts,
          { x: this.hitX - this.target.x, y: this.hitY - this.target.y },
        ];
      this.score += points;
      this.shots++;
      this.card.push(points);
      this.message =
        points === 10
          ? "Bullseye!  +10"
          : points
            ? "Ring " + points + "   +" + points
            : "Miss · Lead the target";
      this.wind = [0, 2, -3, 4, -2, 1, -5, 3, -1, 5, -4, 2][this.shots % 12];
      this.sound = points ? 3 : 2;
      this.phase = this.shots >= this.limit ? "end" : "ready";
    } else this.roll();
  }
  tee() {
    this.balls = [ball(180, 419)];
    this.warp = false;
    this.strokes = 0;
    this.angle = -Math.PI / 2;
    this.power = 65;
  }
  finishHole(sunk: boolean) {
    const n = sunk ? this.strokes : 8;
    this.card.push(n);
    const gain = sunk
      ? Math.min(200, Math.max(20, 120 + (this.green.par - n) * 30))
      : 0;
    this.score += gain;
    this.sound = sunk ? 3 : 2;
    this.message = !sunk
      ? "Stroke limit"
      : (n === 1
          ? "Ace!"
          : n < this.green.par
            ? "Birdie"
            : n === this.green.par
              ? "Par"
              : "In the cup") +
        "  +" +
        gain;
    if (this.hole + 1 === this.limit) this.phase = "end";
    else {
      this.hole++;
      this.tee();
      this.phase = "ready";
    }
  }
  roll() {
    const pool = this.kind === "pool",
      r = pool ? 10 : 8,
      g = pool ? null : this.green;
    for (const b of this.balls) {
      if (b.out) continue;
      b.x += b.vx * dt;
      b.y += b.vy * dt;
      if (pool && pockets.some((p) => dist(b.x - p.x, b.y - p.y) < 16)) {
        b.out = true;
        b.vx = b.vy = 0;
        this.sound = 3;
        if (!b.n) this.message = "Scratch";
        else if (b.n === 8) {
          const win = !this.group.length && !this.cue.out && this.first === 8;
          this.message = win !== this.cpu ? "You win the rack!" : "Rack lost";
          if (win && !this.cpu) this.score += 400;
          this.phase = "end";
          return;
        } else if (b.n < 8) this.score += 100;
        continue;
      }
      if (g) {
        if (dist(b.x - g.cup.x, b.y - g.cup.y) < 12 && dist(b.vx, b.vy) < 240) {
          this.finishHole(true);
          return;
        }
        if (
          g.portal.length &&
          !this.warp &&
          dist(b.x - g.portal[0].x, b.y - g.portal[0].y) < 17
        ) {
          this.warp = true;
          b.x = g.portal[1].x;
          b.y = g.portal[1].y;
          this.sound = 3;
        }
        for (const a of g.blocks) {
          const dx = b.x - a.x,
            dy = b.y - a.y,
            px = a.w / 2 + r - Math.abs(dx),
            py = a.h / 2 + r - Math.abs(dy);
          if (px > 0 && py > 0) {
            if (px < py) {
              b.x += Math.sign(dx || 1) * px;
              b.vx = Math.sign(dx || 1) * Math.abs(b.vx) * 0.79;
            } else {
              b.y += Math.sign(dy || 1) * py;
              b.vy = Math.sign(dy || 1) * Math.abs(b.vy) * 0.79;
            }
            this.sound = 2;
          }
        }
      }
      const x = pool ? 58 : 45,
        y = pool ? 32 : 38;
      if (b.x < x || b.x > 360 - x) {
        b.x = clamp(b.x, x, 360 - x);
        b.vx *= -0.83;
        if (pool && !b.n) b.vy += this.shotSpin * 40;
        this.sound = 2;
      }
      if (b.y < y || b.y > 500 - y) {
        b.y = clamp(b.y, y, 500 - y);
        b.vy *= -0.83;
        if (pool && !b.n) b.vx += this.shotSpin * 40;
        this.sound = 2;
      }
      const v = dist(b.vx, b.vy),
        drag =
          g?.sand && dist(b.x - g.sand.x, b.y - g.sand.y) < 33
            ? 550
            : pool
              ? 143
              : 151;
      const f = Math.max(0, 1 - (drag * dt) / (v || 1));
      b.vx *= f;
      b.vy *= f;
    }
    if (pool)
      for (let i = 0; i < this.balls.length; i++)
        for (let j = i + 1; j < this.balls.length; j++) {
          const a = this.balls[i],
            b = this.balls[j];
          if (a.out || b.out) continue;
          const d = dist(b.x - a.x, b.y - a.y) || 0.001;
          if (d >= 20) continue;
          const x = (b.x - a.x) / d,
            y = (b.y - a.y) / d,
            impulse = ((a.vx - b.vx) * x + (a.vy - b.vy) * y) * 0.97;
          const push = (20 - d) / 2;
          a.x -= x * push;
          a.y -= y * push;
          b.x += x * push;
          b.y += y * push;
          if (impulse <= 0) continue;
          if (i === 0 && this.first === -1) this.first = b.n;
          if (impulse > 45) this.sound = 2;
          a.vx -= impulse * x;
          a.vy -= impulse * y;
          b.vx += impulse * x;
          b.vy += impulse * y;
        }
    if (
      this.flight < 7 &&
      this.balls.some((b) => !b.out && dist(b.vx, b.vy) > 1)
    )
      return;
    for (const b of this.balls) b.vx = b.vy = 0;
    this.phase = "ready";
    if (pool) {
      if (this.cue.out) {
        for (let y = 380; y > 40; y -= 22)
          if (
            !this.balls.some((b) => !b.out && dist(b.x - 180, b.y - y) < 21)
          ) {
            this.balls[0] = ball(180, y);
            break;
          }
      }
      this.cpu = !this.cpu;
      this.delay = 1;
      this.power = 65;
      this.spin = 0;
    } else if (this.strokes >= 7) this.finishHole(false);
    else {
      this.angle = Math.atan2(
        this.green.cup.y - this.cue.y,
        this.green.cup.x - this.cue.x,
      );
      this.power = clamp(
        Math.round(
          Math.sqrt(
            302 *
              dist(
                this.green.cup.y - this.cue.y,
                this.green.cup.x - this.cue.x,
              ),
          ) / 5,
        ),
        5,
        100,
      );
    }
  }
  bot() {
    const b = this.cue;
    let best = Infinity;
    for (const a of this.group.length
      ? this.group
      : this.balls.filter((o) => o.n === 8))
      for (const p of pockets) {
        const d = dist(a.x - p.x, a.y - p.y) || 1,
          x = a.x + (20 * (a.x - p.x)) / d,
          y = a.y + (20 * (a.y - p.y)) / d;
        const gap = dist(x - b.x, y - b.y) || 1;
        const cost =
          gap +
          d -
          (400 * ((x - b.x) * (p.x - a.x) + (y - b.y) * (p.y - a.y))) /
            (gap * d);
        if (cost < best) {
          best = cost;
          this.angle =
            Math.atan2(y - b.y, x - b.x) +
            Math.sin(this.shots * 7) * (this.hard ? 0.009 : 0.06);
        }
      }
    this.power = this.hard ? 72 : 58;
    this.launch();
  }
  returnBall(smash: boolean) {
    this.shotSpin = this.spin;
    this.dir = 1;
    this.depth = 0;
    this.from = this.cue.x;
    this.targetX = clamp(
      360 - this.paddle + (this.cue.x - this.paddle) * 1.5,
      50,
      310,
    );
    this.pace = smash ? 2.65 : 1.17 + Math.min(0.8, this.rally * 0.08);
    this.sound = smash ? 3 : 1;
    if (this.rally > 0)
      this.score = Math.min(15000, this.score + (smash ? 35 : 15));
  }
  ping() {
    this.depth += this.dir * this.pace * dt;
    const k = clamp(this.dir === 1 ? this.depth : 1 - this.depth, 0, 1);
    this.cue.x =
      this.from +
      (this.targetX - this.from) * k +
      this.shotSpin * 30 * Math.sin(Math.PI * k);
    this.enemy += clamp(
      this.cue.x - this.enemy,
      -dt * (this.hard ? 305 : 185),
      dt * (this.hard ? 305 : 185),
    );
    if (this.depth >= 1) {
      if (Math.abs(this.enemy - this.cue.x) > (this.hard ? 44 : 35)) {
        this.point(true);
        return;
      }
      this.depth = 1;
      this.dir = -1;
      this.from = this.cue.x;
      this.targetX =
        180 + 119 * Math.sin(2.4 * this.rally + 1.1 + this.them + this.you);
      this.pace = (this.hard ? 1.55 : 1.13) + Math.min(0.85, this.rally * 0.08);
      this.sound = 2;
    } else if (this.depth <= 0) {
      if (Math.abs(this.cue.x - this.paddle) > 45) {
        this.point(false);
        return;
      }
      this.rally++;
      this.best = Math.max(this.rally, this.best);
      this.returnBall(false);
    }
  }
  point(won: boolean) {
    if (won) {
      this.you++;
      this.score = Math.min(15000, this.score + 100);
    } else this.them++;
    this.sound = won ? 3 : 2;
    this.message = won ? "Point! +100" : "CPU scores";
    this.phase = Math.max(this.you, this.them) >= this.limit ? "end" : "ready";
    this.depth = 0;
  }
}
