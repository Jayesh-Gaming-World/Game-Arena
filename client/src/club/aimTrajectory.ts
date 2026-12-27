// Pool Masters aiming geometry. The cue guide stops at the ghost-ball contact
// circle; when that contact is an object ball, the struck ball leaves along the
// line of centers (ghost-ball center through the object-ball center).

export type AimBall = {
  x: number;
  y: number;
  n: number;
  out: boolean;
};

export type Point = { x: number; y: number };

export type CueGuide = {
  length: number;
  ghost: Point;
  /** Object ball the ghost circle is contacting, if the guide stopped on a ball. */
  hit: AimBall | null;
};

export type ObjectTrajectory = {
  /** Contact side of the white ghost circle, where the target line begins. */
  start: Point;
  /** Where the object-ball center first meets a cushion, pocket, or another ball. */
  end: Point;
  dir: Point;
  length: number;
  ball: AimBall;
};

const POOL_LEFT = 58;
const POOL_RIGHT = 302;
const POOL_TOP = 32;
const POOL_BOTTOM = 468;
const CONTACT = 20;
const GHOST_RADIUS = 10;
const POCKET_RADIUS = 16;
const pockets = [48, 312].flatMap((x) =>
  [22, 250, 478].map((y) => ({ x, y })),
);

/** Same stepped ray the Pool Masters cue guide already draws. */
export function poolCueGuide(
  cue: Point,
  angle: number,
  balls: readonly AimBall[],
): CueGuide {
  const dx = Math.cos(angle);
  const dy = Math.sin(angle);
  let length = 480;
  let hit: AimBall | null = null;
  for (let l = 0; l < length; l += 2) {
    const u = cue.x + l * dx;
    const v = cue.y + l * dy;
    const outside =
      u < POOL_LEFT || u > POOL_RIGHT || v < POOL_TOP || v > POOL_BOTTOM;
    let nearest: AimBall | null = null;
    let nearestDist = CONTACT;
    if (!outside) {
      for (const ball of balls) {
        if (!ball.n || ball.out) continue;
        const d = Math.hypot(ball.x - u, ball.y - v);
        if (d < nearestDist) {
          nearest = ball;
          nearestDist = d;
        }
      }
    }
    if (outside || nearest) {
      length = l;
      hit = nearest;
      break;
    }
  }
  return {
    length,
    ghost: { x: cue.x + length * dx, y: cue.y + length * dy },
    hit,
  };
}

function rayCircle(
  origin: Point,
  dir: Point,
  center: Point,
  radius: number,
): number | null {
  const ox = origin.x - center.x;
  const oy = origin.y - center.y;
  const b = ox * dir.x + oy * dir.y;
  const c = ox * ox + oy * oy - radius * radius;
  const disc = b * b - c;
  if (disc < 0) return null;
  const root = Math.sqrt(disc);
  const near = -b - root;
  const far = -b + root;
  if (near > 0.4) return near;
  // Origin is inside the circle: leave through the far side only if moving out.
  if (far > 0.4 && c < 0) return far;
  return null;
}

function rayCushion(origin: Point, dir: Point): number {
  let t = Infinity;
  if (dir.x > 1e-6) t = Math.min(t, (POOL_RIGHT - origin.x) / dir.x);
  else if (dir.x < -1e-6) t = Math.min(t, (POOL_LEFT - origin.x) / dir.x);
  if (dir.y > 1e-6) t = Math.min(t, (POOL_BOTTOM - origin.y) / dir.y);
  else if (dir.y < -1e-6) t = Math.min(t, (POOL_TOP - origin.y) / dir.y);
  return t;
}

/**
 * Target-ball path while the cue is aimed at an object ball.
 * Returns null when the cue is not pointing at a ball, or the path is too short
 * to draw cleanly.
 */
export function objectBallTrajectory(
  cue: Point,
  angle: number,
  balls: readonly AimBall[],
): ObjectTrajectory | null {
  const guide = poolCueGuide(cue, angle, balls);
  const ball = guide.hit;
  if (!ball) return null;
  const vx = ball.x - guide.ghost.x;
  const vy = ball.y - guide.ghost.y;
  const span = Math.hypot(vx, vy);
  if (span < 1e-3) return null;
  const dir = { x: vx / span, y: vy / span };

  let travel = rayCushion(ball, dir);
  for (const pocket of pockets) {
    const hit = rayCircle(ball, dir, pocket, POCKET_RADIUS);
    if (hit != null && hit < travel) travel = hit;
  }
  for (const other of balls) {
    if (other === ball || other.out) continue;
    // Cue ball is behind the contact and should not clip a forward path.
    const hit = rayCircle(ball, dir, other, CONTACT);
    if (hit != null && hit < travel) travel = hit;
  }
  if (!Number.isFinite(travel) || travel < 0) travel = 0;

  const end = {
    x: ball.x + dir.x * travel,
    y: ball.y + dir.y * travel,
  };
  const start = {
    x: guide.ghost.x + dir.x * GHOST_RADIUS,
    y: guide.ghost.y + dir.y * GHOST_RADIUS,
  };
  const length = (end.x - start.x) * dir.x + (end.y - start.y) * dir.y;
  if (length < 8) return null;
  return { start, end, dir, length, ball };
}
