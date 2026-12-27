import * as THREE from "three";
import { AIM_REACH, BALL_RADIUS, HOOP_Y } from "./freeThrow.ts";

// The Fast Hoops aiming arrow. It leaves the held ball, bends toward the aim and rises with the
// hands. The tip sits on the sight line to the spot the shot is aimed at, just under the net, so
// "arrow under the hoop" means the direction is right, from any camera.

export type AimCurve = { eye: THREE.Vector3; from: THREE.Vector3; bend: THREE.Vector3; tip: THREE.Vector3 };

const STEPS = 18;
const RINGS = STEPS + 3;
const SHAFT_WIDTH = 0.0095;
const HEAD_WIDTH = 0.034;
const HEAD_LENGTH = 0.058;
// Below the bottom of the net, so the arrow never covers the rim.
const TARGET_Y = HOOP_Y - 0.7;

export function createAimCurve(): AimCurve {
  return { eye: new THREE.Vector3(), from: new THREE.Vector3(), bend: new THREE.Vector3(), tip: new THREE.Vector3() };
}

export function aimCurve(eye: THREE.Vector3, ball: THREE.Vector3, direction: number, hoopZ: number, out: AimCurve): AimCurve {
  const { from, bend, tip } = out;
  out.eye.copy(eye);
  // Start on the face of the ball the player sees, and keep the tip at the same distance so the
  // arrow stays one size and is never seen end-on.
  from.subVectors(eye, ball).normalize().multiplyScalar(BALL_RADIUS + 0.01).add(ball);
  tip.set(direction * AIM_REACH, TARGET_Y, hoopZ).sub(eye).normalize().multiplyScalar(from.distanceTo(eye)).add(eye);
  // Climb out of the ball first, then lean toward the aim.
  bend.set(from.x, from.y + (tip.y - from.y) * 0.85, (from.z + tip.z) / 2);
  return out;
}

// A flat ribbon with an arrowhead, two vertices per ring.
export function createAimArrow(): THREE.BufferGeometry {
  const geometry = new THREE.BufferGeometry();
  const position = new THREE.BufferAttribute(new Float32Array(RINGS * 2 * 3), 3);
  position.setUsage(THREE.DynamicDrawUsage);
  geometry.setAttribute("position", position);
  const index: number[] = [];
  for (let a = 0; a < (RINGS - 1) * 2; a += 2) index.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
  geometry.setIndex(index);
  return geometry;
}

const point = new THREE.Vector3();
const tangent = new THREE.Vector3();
const across = new THREE.Vector3();

/** How much thicker to draw the arrow on a small court, so phones do not get a one-pixel line. */
export function aimArrowScale(courtHeight: number): number {
  return Math.min(2, Math.max(1, 480 / Math.max(1, courtHeight)));
}

/** Lay the arrow along the curve, facing the eye. `edge` widens it on every side for the outline. */
export function shapeAimArrow(geometry: THREE.BufferGeometry, { eye, from, bend, tip }: AimCurve, edge = 0, scale = 1): void {
  const position = geometry.getAttribute("position") as THREE.BufferAttribute;
  // The head is already wide, so it grows less than the shaft.
  const headScale = Math.sqrt(scale);
  const headStart = 1 - Math.min(0.6, (HEAD_LENGTH * headScale) / Math.max(0.001, 2 * bend.distanceTo(tip)));
  for (let ring = 0; ring < RINGS; ring += 1) {
    const t = ring <= STEPS ? (ring / STEPS) * headStart : ring === STEPS + 1 ? headStart : 1;
    const s = 1 - t;
    const width = ring <= STEPS ? SHAFT_WIDTH * scale * (0.55 + 0.45 * t) + edge : ring === STEPS + 1 ? HEAD_WIDTH * headScale + edge * 2 : 0;
    point.set(0, 0, 0).addScaledVector(from, s * s).addScaledVector(bend, 2 * s * t).addScaledVector(tip, t * t);
    tangent.set(0, 0, 0).addScaledVector(from, -s).addScaledVector(bend, s - t).addScaledVector(tip, t).normalize();
    across.subVectors(point, eye).cross(tangent).normalize();
    // The outline also reaches past the tip and behind the head and tail.
    if (ring === RINGS - 1) point.addScaledVector(tangent, edge * 1.7);
    else if (ring === 0 || ring === STEPS + 1) point.addScaledVector(tangent, -edge);
    position.setXYZ(ring * 2, point.x + across.x * width, point.y + across.y * width, point.z + across.z * width);
    position.setXYZ(ring * 2 + 1, point.x - across.x * width, point.y - across.y * width, point.z - across.z * width);
  }
  position.needsUpdate = true;
}
