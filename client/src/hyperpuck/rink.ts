// The rink's painted lines and the textures for Hyper Puck.
import * as THREE from "three";
import { CORNER_CHAMFER, GOAL_HALF_X, TABLE_HALF_X, TABLE_HALF_Z } from "./game";

export const BLUE = "#1fb6ff";
export const RED = "#ff2250";

export type Line = { points: [number, number][]; color: string; width: number };

function arc(cx: number, cz: number, r: number, from: number, to: number, steps = 64): [number, number][] {
  return Array.from({ length: steps + 1 }, (_, i) => {
    const a = from + ((to - from) * i) / steps;
    return [cx + Math.cos(a) * r, cz + Math.sin(a) * r] as [number, number];
  });
}

export function rinkLines(): Line[] {
  const x = TABLE_HALF_X - 0.17;
  const z = TABLE_HALF_Z - 0.17;
  const c = CORNER_CHAMFER;
  const edge = (s: number): [number, number][] => [
    [-x, 0], [-x, s * (z - c)], [-x + c, s * z], [x - c, s * z], [x, s * (z - c)], [x, 0],
  ];
  return [
    { points: edge(1), color: BLUE, width: 0.042 },
    { points: edge(-1), color: RED, width: 0.042 },
    { points: [[-x, 0], [x, 0]], color: BLUE, width: 0.042 },
    { points: arc(0, 0, 0.72, 0, Math.PI * 2), color: BLUE, width: 0.042 },
    // Angular crease in front of the player's goal, round crease in front of the computer's.
    { points: [[-1.22, z], [-1.22, 2.86], [-0.74, 2.3], [0.74, 2.3], [1.22, 2.86], [1.22, z]], color: BLUE, width: 0.05 },
    { points: arc(0, -z, 1.12, 0, Math.PI), color: RED, width: 0.05 },
    { points: [[-GOAL_HALF_X, TABLE_HALF_Z - 0.03], [GOAL_HALF_X, TABLE_HALF_Z - 0.03]], color: BLUE, width: 0.06 },
    { points: [[-GOAL_HALF_X, -TABLE_HALF_Z + 0.03], [GOAL_HALF_X, -TABLE_HALF_Z + 0.03]], color: RED, width: 0.06 },
  ];
}

/** Flat neon strips for every rink line, one geometry per colour. */
export function lineGeometry(color: string): THREE.BufferGeometry {
  const positions: number[] = [];
  for (const line of rinkLines()) {
    if (line.color !== color) continue;
    const half = line.width / 2;
    for (let i = 0; i + 1 < line.points.length; i += 1) {
      const [ax, az] = line.points[i];
      const [bx, bz] = line.points[i + 1];
      const len = Math.hypot(bx - ax, bz - az) || 1;
      const ux = (bx - ax) / len;
      const uz = (bz - az) / len;
      // Extend each end a little so joints close up.
      const sx = ax - ux * half * 0.6;
      const sz = az - uz * half * 0.6;
      const ex = bx + ux * half * 0.6;
      const ez = bz + uz * half * 0.6;
      const px = -uz * half;
      const pz = ux * half;
      const quad = [
        [sx + px, sz + pz], [ex + px, ez + pz], [ex - px, ez - pz],
        [sx + px, sz + pz], [ex - px, ez - pz], [sx - px, sz - pz],
      ];
      for (const [qx, qz] of quad) positions.push(qx, 0, qz);
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  return geometry;
}

/** The ice outline with cut corners, lying flat at y = 0 with the painted texture mapped across it. */
export function iceGeometry(): THREE.BufferGeometry {
  const x = TABLE_HALF_X;
  const z = TABLE_HALF_Z;
  const c = CORNER_CHAMFER;
  const shape = new THREE.Shape(
    [[-x + c, -z], [x - c, -z], [x, -z + c], [x, z - c], [x - c, z], [-x + c, z], [-x, z - c], [-x, -z + c]].map(
      ([px, pz]) => new THREE.Vector2(px, pz),
    ),
  );
  const geometry = new THREE.ShapeGeometry(shape);
  const pos = geometry.getAttribute("position");
  const uv = geometry.getAttribute("uv");
  for (let i = 0; i < pos.count; i += 1) {
    const px = pos.getX(i);
    const pz = pos.getY(i);
    pos.setXYZ(i, px, 0, pz);
    uv.setXY(i, px / (2 * x) + 0.5, 0.5 - pz / (2 * z));
  }
  // Mapping the shape's y to z mirrors the faces, so wind them back to face up.
  const index = geometry.getIndex();
  if (index) {
    const a = pos;
    const i0 = index.getX(0);
    const i1 = index.getX(1);
    const i2 = index.getX(2);
    const cross = (a.getZ(i1) - a.getZ(i0)) * (a.getX(i2) - a.getX(i0)) - (a.getX(i1) - a.getX(i0)) * (a.getZ(i2) - a.getZ(i0));
    if (cross < 0) {
      for (let i = 0; i < index.count; i += 3) {
        const t = index.getX(i + 1);
        index.setX(i + 1, index.getX(i + 2));
        index.setX(i + 2, t);
      }
    }
  }
  geometry.computeVertexNormals();
  return geometry;
}

function seeded(seed: number): () => number {
  let s = seed;
  return () => {
    s = (s * 1664525 + 1013904223) % 4294967296;
    return s / 4294967296;
  };
}

/** Frosted midnight ice with scuffs, scratches and the soft glow around each line (web only). */
export function iceTexture(): THREE.Texture | null {
  if (typeof document === "undefined") return null;
  const W = 1024;
  const H = Math.round((W * TABLE_HALF_Z) / TABLE_HALF_X);
  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H;
  const g = canvas.getContext("2d");
  if (!g) return null;
  const random = seeded(7);
  const toX = (x: number) => (x / (2 * TABLE_HALF_X) + 0.5) * W;
  const toY = (z: number) => (z / (2 * TABLE_HALF_Z) + 0.5) * H;

  const base = g.createLinearGradient(0, 0, 0, H);
  base.addColorStop(0, "#2a1230");
  base.addColorStop(0.3, "#111a3a");
  base.addColorStop(0.65, "#0d2144");
  base.addColorStop(1, "#0a1c3c");
  g.fillStyle = base;
  g.fillRect(0, 0, W, H);

  // Cloudy frost.
  for (let i = 0; i < 700; i += 1) {
    const x = random() * W;
    const y = random() * H;
    const r = 20 + random() * 110;
    const blot = g.createRadialGradient(x, y, 0, x, y, r);
    const light = random() < 0.55;
    blot.addColorStop(0, light ? "rgba(120,160,220,0.055)" : "rgba(1,4,14,0.11)");
    blot.addColorStop(1, "rgba(0,0,0,0)");
    g.fillStyle = blot;
    g.fillRect(x - r, y - r, r * 2, r * 2);
  }
  // Long fine scratches and short puck scuffs.
  g.lineCap = "round";
  for (let i = 0; i < 1500; i += 1) {
    const x = random() * W;
    const y = random() * H;
    const long = i < 260;
    const len = long ? 70 + random() * 260 : 6 + random() * 40;
    const a = random() * Math.PI * 2;
    const bend = (random() - 0.5) * len * 0.45;
    g.strokeStyle = "rgba(175,208,255," + (long ? 0.05 + random() * 0.13 : 0.04 + random() * 0.12) + ")";
    g.lineWidth = random() < 0.07 ? 1.8 : 0.7;
    g.beginPath();
    g.moveTo(x, y);
    g.quadraticCurveTo(
      x + Math.cos(a) * len * 0.5 - Math.sin(a) * bend,
      y + Math.sin(a) * len * 0.5 + Math.cos(a) * bend,
      x + Math.cos(a) * len,
      y + Math.sin(a) * len,
    );
    g.stroke();
  }
  // Crazed cracks, like the worn surface in an arcade table.
  for (let i = 0; i < 70; i += 1) {
    let x = random() * W;
    let y = random() * H;
    let a = random() * Math.PI * 2;
    g.strokeStyle = "rgba(140,185,255," + (0.05 + random() * 0.08) + ")";
    g.lineWidth = 0.8;
    g.beginPath();
    g.moveTo(x, y);
    for (let k = 0; k < 14; k += 1) {
      a += (random() - 0.5) * 1.3;
      x += Math.cos(a) * 14;
      y += Math.sin(a) * 14;
      g.lineTo(x, y);
    }
    g.stroke();
  }
  // Air holes.
  g.fillStyle = "rgba(2,6,18,0.5)";
  for (let y = 26; y < H; y += 46) for (let x = 26; x < W; x += 46) {
    g.beginPath();
    g.arc(x, y, 2.1, 0, Math.PI * 2);
    g.fill();
  }
  // Glow spilling from the lines.
  g.lineJoin = "round";
  for (const line of rinkLines()) {
    for (const [width, alpha] of [[44, 0.07], [22, 0.13], [10, 0.28]]) {
      g.strokeStyle = line.color;
      g.globalAlpha = alpha;
      g.lineWidth = width;
      g.beginPath();
      line.points.forEach(([x, z], i) => (i ? g.lineTo(toX(x), toY(z)) : g.moveTo(toX(x), toY(z))));
      g.stroke();
    }
  }
  g.globalAlpha = 1;
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 8;
  return texture;
}

/** A soft round glow. A data texture, so it also works without a DOM. */
export function glowTexture(falloff = 2, cloudy = false): THREE.DataTexture {
  const size = 128;
  const data = new Uint8Array(size * size * 4);
  const random = seeded(cloudy ? 19 : 3);
  const grid = Array.from({ length: 81 }, () => random());
  const noise = (u: number, v: number) => {
    const x = u * 8;
    const y = v * 8;
    const ix = Math.min(7, Math.floor(x));
    const iy = Math.min(7, Math.floor(y));
    const fx = x - ix;
    const fy = y - iy;
    const at = (a: number, b: number) => grid[b * 9 + a];
    return (at(ix, iy) * (1 - fx) + at(ix + 1, iy) * fx) * (1 - fy) + (at(ix, iy + 1) * (1 - fx) + at(ix + 1, iy + 1) * fx) * fy;
  };
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const d = Math.hypot(x - 63.5, y - 63.5) / 63.5;
      let a = Math.pow(Math.max(0, 1 - d), falloff);
      if (cloudy) a *= 0.25 + noise(x / size, y / size) * 1.1;
      data.set([255, 255, 255, Math.round(Math.min(1, a) * 255)], (y * size + x) * 4);
    }
  }
  const texture = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearFilter;
  texture.needsUpdate = true;
  return texture;
}
