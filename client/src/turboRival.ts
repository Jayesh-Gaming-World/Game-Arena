import { ROAD_EDGE } from "./turbo.ts";

// The other player's car in an online Turbo Rush race. Positions arrive a few times a second and
// are already a little old, so the car is moved forward by their age and eased between updates.

export type CarPose = { s: number; x: number; v: number; vx: number; boost: boolean; wrecked: boolean };
export type RivalView = CarPose & { alpha: number };

/** Longest time a car keeps driving on its last known speed. */
const COAST = 3;
/** After this long without news the car fades out. */
const LOST = 4;
const FADE = 0.8;
/** Corrections larger than this jump instead of sliding down the road. */
const SNAP = 60;

const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(high, value));

export class RivalTrack {
  /** Advances only while the race runs, so a pause never makes the rival look lost. */
  private clock = 0;
  private receivedAt: number | null = null;
  private readonly now: () => number;
  private last: (CarPose & { at: number; time: number }) | null = null;
  view: RivalView | null = null;

  constructor(now = () => performance.now() / 1000) {
    this.now = now;
  }

  /** `at` is the race time of the position, `age` how many seconds old it is now. */
  push(pose: CarPose, at: number, age: number): void {
    if (this.last && at <= this.last.at) return;
    this.last = { ...pose, at, time: this.clock - clamp(age, 0, COAST) };
    this.receivedAt = this.now();
  }

  advance(delta: number): RivalView | null {
    this.clock += delta;
    const last = this.last;
    if (!last) return null;
    if (this.receivedAt !== null) {
      // delta covers the previous frame interval. This pose only ages from its receipt,
      // even if the previous frame stalled while networking continued.
      const sinceReceipt = clamp(this.now() - this.receivedAt, 0, delta);
      last.time += delta - sinceReceipt;
      this.receivedAt = null;
    }
    const since = this.clock - last.time;
    const s = last.s + last.v * Math.min(since, COAST);
    const x = clamp(last.x + last.vx * Math.min(since, 0.2), -ROAD_EDGE, ROAD_EDGE);
    const view = (this.view ??= { ...last, s, x, alpha: 0 });
    if (Math.abs(s - view.s) > SNAP) {
      view.s = s;
      view.x = x;
    } else {
      if (since < COAST) view.s += last.v * delta;
      view.s += (s - view.s) * (1 - Math.exp(-6 * delta));
      view.x += (x - view.x) * (1 - Math.exp(-10 * delta));
    }
    view.v = last.v;
    view.vx = last.vx;
    view.boost = last.boost && since < COAST;
    view.wrecked = last.wrecked;
    view.alpha = clamp(view.alpha + (since > LOST ? -delta : delta) / FADE, 0, 1);
    return view;
  }
}

/** How solid to draw a rival `ahead` metres in front and `aside` metres to the side. The cars pass
 * through each other, and a car behind must not block the chase camera. */
export function rivalOpacity(ahead: number, aside: number): number {
  if (ahead < -1) return clamp((ahead + 7) / 6, 0, 1) * 0.35;
  const near = Math.max(clamp((ahead - 4) / 5, 0, 1), clamp((Math.abs(aside) - 1.6) / 1, 0, 1));
  return 0.35 + 0.65 * near;
}

/** Text for the race HUD. Rounded so it does not flicker, and shorter for narrow screens. */
export function rivalGap(ahead: number, short = false): string {
  const metres = Math.abs(ahead) < 100 ? Math.round(Math.abs(ahead) / 5) * 5 : Math.round(Math.abs(ahead) / 10) * 10;
  if (metres < 5) return short ? "Rival level" : "Rival alongside";
  if (short) return `Rival ${ahead > 0 ? "▲" : "▼"} ${metres} m`;
  return `Rival ${metres} m ${ahead > 0 ? "ahead ▲" : "behind ▼"}`;
}
