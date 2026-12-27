import * as THREE from "three";
import { BALL_RADIUS } from "./freeThrow.ts";

// First-person hands for Fast Hoops. Everything is built in ball-local space: the hands wrap the
// ball and end in a short sleeve, so they stay compact and never reach across the aiming line.
//
// The shapes are laid out on the ball itself. (along, across) are angles in radians from the middle
// of the palm: `along` runs toward the fingertips and `across` toward the thumb.

type HandGeometry = { skin: THREE.BufferGeometry; band: THREE.BufferGeometry; trim: THREE.BufferGeometry; sleeve: THREE.BufferGeometry };
type Ring = { center: THREE.Vector3; radius: number };

const SEGMENTS = 12;
// Middle of the palm for the hand on the +X side: low on the ball and a little toward the camera.
const PALM = new THREE.Vector3(0.86, -0.38, -0.34).normalize();
const FINGERS_UP = new THREE.Vector3(-0.1, 1, 0.12);
const ALONG = FINGERS_UP.addScaledVector(PALM, -FINGERS_UP.dot(PALM)).normalize();
const ACROSS = new THREE.Vector3().crossVectors(ALONG, PALM).normalize();
if (ACROSS.z > 0) ACROSS.negate();
// The forearm leaves down and outward, away from the aiming line under the ball.
const WRIST = new THREE.Vector3(0.6, -0.76, -0.26).normalize();

function onBall(along: number, across: number, height: number): THREE.Vector3 {
  const angle = Math.hypot(along, across);
  const point = PALM.clone().multiplyScalar(Math.cos(angle));
  if (angle > 1e-6) {
    const reach = Math.sin(angle) / angle;
    point.addScaledVector(ALONG, along * reach).addScaledVector(ACROSS, across * reach);
  }
  return point.multiplyScalar(BALL_RADIUS + height);
}

// A closed, smooth tube through the rings.
function sweep(rings: Ring[]): THREE.BufferGeometry {
  const positions: number[] = [];
  const index: number[] = [];
  const normal = new THREE.Vector3();
  const binormal = new THREE.Vector3();
  const tangent = new THREE.Vector3();
  const reference = new THREE.Vector3(0.31, 0.17, 0.94).normalize();
  rings.forEach(({ center, radius }, ring) => {
    tangent.subVectors(rings[Math.min(ring + 1, rings.length - 1)].center, rings[Math.max(ring - 1, 0)].center).normalize();
    normal.crossVectors(tangent, reference).normalize();
    binormal.crossVectors(tangent, normal);
    for (let side = 0; side < SEGMENTS; side += 1) {
      const angle = (side / SEGMENTS) * Math.PI * 2;
      const point = center.clone()
        .addScaledVector(normal, Math.cos(angle) * radius)
        .addScaledVector(binormal, Math.sin(angle) * radius);
      positions.push(point.x, point.y, point.z);
      if (ring > 0) {
        const next = (side + 1) % SEGMENTS;
        const a = (ring - 1) * SEGMENTS + side;
        const b = (ring - 1) * SEGMENTS + next;
        index.push(a, b, a + SEGMENTS, b, b + SEGMENTS, a + SEGMENTS);
      }
    }
  });
  const first = positions.length / 3;
  const last = rings[rings.length - 1].center;
  positions.push(...rings[0].center.toArray(), ...last.toArray());
  const end = (rings.length - 1) * SEGMENTS;
  for (let side = 0; side < SEGMENTS; side += 1) {
    const next = (side + 1) % SEGMENTS;
    index.push(first, next, side, first + 1, end + side, end + next);
  }
  return finish(positions, index);
}

function finish(positions: number[], index: number[]): THREE.BufferGeometry {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geometry.setIndex(index);
  geometry.computeVertexNormals();
  return geometry;
}

// Rounded at both ends, slightly thicker at the knuckles.
function finger(from: [number, number], to: [number, number], radius: number): THREE.BufferGeometry {
  const rings: Ring[] = [];
  const steps = 14;
  for (let step = 0; step <= steps; step += 1) {
    const t = step / steps;
    const tip = Math.min(1, (1 - t) / 0.13);
    const knuckle = 1 + 0.07 * Math.exp(-(((t - 0.45) / 0.09) ** 2));
    const width = radius * (1 - t * 0.2) * knuckle * Math.sqrt(Math.max(0.02, 1 - (1 - tip) ** 2));
    rings.push({
      center: onBall(from[0] + (to[0] - from[0]) * t, from[1] + (to[1] - from[1]) * t, radius * 0.85),
      radius: width,
    });
  }
  return sweep(rings);
}

// A soft pad moulded to the ball.
function palm(): THREE.BufferGeometry {
  const geometry = new THREE.SphereGeometry(1, 24, 16);
  const position = geometry.getAttribute("position");
  for (let vertex = 0; vertex < position.count; vertex += 1) {
    const x = position.getX(vertex);
    const y = position.getY(vertex);
    const z = position.getZ(vertex);
    // Narrow toward the wrist.
    const width = 0.35 + x * 0.05;
    const point = onBall(x * 0.44 - 0.04, y * width, 0.011 + z * 0.014);
    position.setXYZ(vertex, point.x, point.y, point.z);
  }
  geometry.deleteAttribute("uv");
  geometry.computeVertexNormals();
  return geometry;
}

function forearm(from: number, to: number, profile: number[]): THREE.BufferGeometry {
  const heel = onBall(-0.3, 0, 0.014);
  return sweep(profile.map((radius, index) => ({
    center: heel.clone().addScaledVector(WRIST, from + ((to - from) * index) / (profile.length - 1)),
    radius,
  })));
}

function merge(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const positions: number[] = [];
  const normals: number[] = [];
  const index: number[] = [];
  for (const part of parts) {
    const offset = positions.length / 3;
    positions.push(...part.getAttribute("position").array);
    normals.push(...part.getAttribute("normal").array);
    for (const vertex of part.getIndex()!.array) index.push(vertex + offset);
    part.dispose();
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute("normal", new THREE.Float32BufferAttribute(normals, 3));
  geometry.setIndex(index);
  return geometry;
}

/** The +X hand around a ball at the origin. Mirror it with scale.x = -1 for the other side. */
export function buildHand(): HandGeometry {
  return {
    skin: merge([
      palm(),
      finger([0.24, 0.24], [0.88, 0.38], 0.0112),
      finger([0.28, 0.08], [1, 0.12], 0.0116),
      finger([0.26, -0.08], [0.94, -0.14], 0.0112),
      finger([0.2, -0.23], [0.76, -0.38], 0.0098),
      finger([-0.2, 0.22], [0.24, 0.72], 0.0128),
      forearm(-0.012, 0.06, [0.024, 0.0255, 0.0245, 0.024, 0.025]),
    ]),
    band: forearm(0.032, 0.054, [0.0255, 0.0285, 0.0285, 0.0255]),
    trim: forearm(0.058, 0.074, [0.0285, 0.0315, 0.0315, 0.0285]),
    sleeve: forearm(0.068, 0.15, [0.0285, 0.0302, 0.0306, 0.031, 0.0314, 0.0318, 0.0322, 0.0326, 0.033, 0.0322, 0.027]),
  };
}
