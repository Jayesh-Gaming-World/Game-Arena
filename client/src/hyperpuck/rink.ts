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

const FACE_OFF_SPOTS: [number, number][] = [[-1.18, 1.32], [1.18, 1.32], [-1.18, -1.32], [1.18, -1.32]];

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
    // Face-off rings either side of each half, and the spot in the middle.
    ...FACE_OFF_SPOTS.map(([sx, sz]) => ({ points: arc(sx, sz, 0.3, 0, Math.PI * 2, 48), color: sz > 0 ? BLUE : RED, width: 0.022 })),
    { points: arc(0, 0, 0.13, 0, Math.PI * 2, 40), color: BLUE, width: 0.026 },
    { points: [[-GOAL_HALF_X, TABLE_HALF_Z - 0.03], [GOAL_HALF_X, TABLE_HALF_Z - 0.03]], color: BLUE, width: 0.06 },
    { points: [[-GOAL_HALF_X, -TABLE_HALF_Z + 0.03], [GOAL_HALF_X, -TABLE_HALF_Z + 0.03]], color: RED, width: 0.06 },
  ];
}

/** Flat neon strips for every rink line, one geometry per colour; `scale` narrows them into tube cores. */
export function lineGeometry(color: string, scale = 1): THREE.BufferGeometry {
  const positions: number[] = [];
  for (const line of rinkLines()) {
    if (line.color !== color) continue;
    const half = (line.width * scale) / 2;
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

const ICE_W = 2048;
const ICE_H = Math.round((ICE_W * TABLE_HALF_Z) / TABLE_HALF_X);
const AIR_PITCH = 0.175; // world units between air jets

function canvas2d(w: number, h: number) {
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const g = canvas.getContext("2d", { willReadFrequently: true });
  return g ? { canvas, g } : null;
}

/** Centres of the micro air jets, in pixels of a canvas `w` wide: an offset grid like a drilled playfield. */
function airJets(w: number, h: number): [number, number][] {
  const pitch = (AIR_PITCH / (2 * TABLE_HALF_X)) * w;
  const jets: [number, number][] = [];
  for (let row = 0, y = pitch / 2; y < h; row += 1, y += pitch) {
    for (let x = pitch / 2 + (row % 2) * (pitch / 2); x < w; x += pitch) jets.push([x, y]);
  }
  return jets;
}

type Scuff = { x: number; y: number; cx: number; cy: number; ex: number; ey: number; width: number; alpha: number };

/** Puck scuffs in unit space, shared by the painted colour and the surface maps so they line up. */
function scuffs(): Scuff[] {
  const random = seeded(7);
  const list: Scuff[] = [];
  const add = (x: number, y: number, len: number, a: number, bend: number, width: number, alpha: number) => {
    list.push({
      x, y,
      cx: x + Math.cos(a) * len * 0.5 - Math.sin(a) * bend,
      cy: y + Math.sin(a) * len * 0.5 + Math.cos(a) * bend,
      ex: x + Math.cos(a) * len, ey: y + Math.sin(a) * len,
      width, alpha,
    });
  };
  const w = 1024;
  const h = (w * TABLE_HALF_Z) / TABLE_HALF_X;
  for (let i = 0; i < 1300; i += 1) {
    const long = i < 220;
    const len = long ? 70 + random() * 250 : 5 + random() * 34;
    add(random() * w, random() * h, len, random() * Math.PI * 2, (random() - 0.5) * len * 0.3, random() < 0.06 ? 1.4 : 0.55, long ? 0.07 + random() * 0.16 : 0.06 + random() * 0.17);
  }
  // Arcs radiating from both goal mouths, where the puck is struck hardest.
  for (let i = 0; i < 520; i += 1) {
    const top = i % 2 === 0;
    const a = (top ? 1 : -1) * (0.25 + random() * (Math.PI - 0.5));
    const r = 60 + random() * 430;
    add(w / 2 + Math.cos(a) * r, (top ? 0 : h) + Math.sin(a) * r, 12 + random() * 70, a + (random() - 0.5) * 0.35, (random() - 0.5) * 12, 0.5 + random() * 0.6, 0.05 + random() * 0.15);
  }
  return list;
}

function strokeScuffs(g: CanvasRenderingContext2D, scale: number, style: (s: Scuff) => string, widthScale = 1) {
  g.lineCap = "round";
  for (const s of scuffs()) {
    g.strokeStyle = style(s);
    g.lineWidth = s.width * scale * widthScale;
    g.beginPath();
    g.moveTo(s.x * scale, s.y * scale);
    g.quadraticCurveTo(s.cx * scale, s.cy * scale, s.ex * scale, s.ey * scale);
    g.stroke();
  }
}

/** Frosted midnight polycarbonate with drilled air jets, scuffs and the soft glow around each line (web only). */
export function iceTexture(): THREE.Texture | null {
  if (typeof document === "undefined") return null;
  const W = ICE_W;
  const H = ICE_H;
  const made = canvas2d(W, H);
  if (!made) return null;
  const { canvas, g } = made;
  const random = seeded(11);
  const k = W / 1024;
  const toX = (x: number) => (x / (2 * TABLE_HALF_X) + 0.5) * W;
  const toY = (z: number) => (z / (2 * TABLE_HALF_Z) + 0.5) * H;
  const unit = W / (2 * TABLE_HALF_X);

  const base = g.createLinearGradient(0, 0, 0, H);
  base.addColorStop(0, "#27102c");
  base.addColorStop(0.3, "#101936");
  base.addColorStop(0.65, "#0c2042");
  base.addColorStop(1, "#091a3a");
  g.fillStyle = base;
  g.fillRect(0, 0, W, H);

  // Cloudy frost.
  for (let i = 0; i < 900; i += 1) {
    const x = random() * W;
    const y = random() * H;
    const r = (16 + random() * 105) * k;
    const blot = g.createRadialGradient(x, y, 0, x, y, r);
    const light = random() < 0.55;
    blot.addColorStop(0, light ? "rgba(120,170,235,0.075)" : "rgba(1,4,14,0.12)");
    blot.addColorStop(1, "rgba(0,0,0,0)");
    g.fillStyle = blot;
    g.fillRect(x - r, y - r, r * 2, r * 2);
  }
  // Fine sparkle frozen into the surface.
  for (let i = 0; i < 26000; i += 1) {
    g.fillStyle = "rgba(190,220,255," + (0.03 + random() * 0.13) + ")";
    g.fillRect(random() * W, random() * H, 1.4, 1.4);
  }
  strokeScuffs(g, k, (s) => "rgba(175,208,255," + s.alpha + ")");

  // A printed hex weave inside the centre circle, the same from either seat.
  g.lineWidth = 3;
  for (const [r, alpha] of [[0.6, 0.2], [0.46, 0.12], [0.31, 0.18]] as const) {
    g.strokeStyle = "rgba(90,190,255," + alpha + ")";
    g.beginPath();
    for (let i = 0; i <= 6; i += 1) {
      const a = (i / 6) * Math.PI * 2;
      const x = toX(0) + Math.cos(a) * r * unit;
      const y = toY(0) + Math.sin(a) * r * unit;
      if (i) g.lineTo(x, y);
      else g.moveTo(x, y);
    }
    g.stroke();
  }
  for (let i = 0; i < 48; i += 1) {
    const a = (i / 48) * Math.PI * 2;
    g.strokeStyle = "rgba(120,200,255," + (i % 4 ? 0.16 : 0.34) + ")";
    g.beginPath();
    g.moveTo(toX(Math.cos(a) * 0.79), toY(Math.sin(a) * 0.79));
    g.lineTo(toX(Math.cos(a) * (i % 4 ? 0.83 : 0.88)), toY(Math.sin(a) * (i % 4 ? 0.83 : 0.88)));
    g.stroke();
  }

  // Glow spilling from the lines.
  g.lineJoin = "round";
  g.lineCap = "round";
  for (const line of rinkLines()) {
    for (const [width, alpha] of [[60, 0.012], [34, 0.025], [18, 0.045], [8, 0.1]]) {
      g.strokeStyle = line.color;
      g.globalAlpha = alpha;
      g.lineWidth = width * k * Math.min(1, line.width / 0.04);
      g.beginPath();
      line.points.forEach(([x, z], i) => (i ? g.lineTo(toX(x), toY(z)) : g.moveTo(toX(x), toY(z))));
      g.stroke();
    }
  }
  g.globalAlpha = 1;

  // Air jets: a dark bore with a lit lower lip.
  for (const [x, y] of airJets(W, H)) {
    g.fillStyle = "rgba(0,1,6,0.92)";
    g.beginPath();
    g.arc(x, y, 4.6, 0, Math.PI * 2);
    g.fill();
    g.strokeStyle = "rgba(160,212,255,0.68)";
    g.lineWidth = 2;
    g.beginPath();
    g.arc(x, y, 5.4, 0.08 * Math.PI, 0.92 * Math.PI);
    g.stroke();
  }

  // Shade where the rails meet the playfield.
  for (const [width, alpha] of [[90, 0.16], [44, 0.2], [18, 0.34]]) {
    g.strokeStyle = "rgba(0,0,6," + alpha + ")";
    g.lineWidth = width;
    const c = CORNER_CHAMFER;
    const x = TABLE_HALF_X;
    const z = TABLE_HALF_Z;
    g.beginPath();
    [[-x + c, -z], [x - c, -z], [x, -z + c], [x, z - c], [x - c, z], [-x + c, z], [-x, z - c], [-x, -z + c]].forEach(([px, pz], i) =>
      i ? g.lineTo(toX(px), toY(pz)) : g.moveTo(toX(px), toY(pz)),
    );
    g.closePath();
    g.stroke();
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 16;
  return texture;
}

/** The playfield's relief and gloss: drilled jets and scuffs as a normal map, wear as a roughness map. */
export function iceSurfaceMaps(): { normal: THREE.Texture; rough: THREE.Texture } | null {
  if (typeof document === "undefined") return null;
  const W = ICE_W / 2;
  const H = Math.round(ICE_H / 2);
  const k = W / 1024;
  const height = canvas2d(W, H);
  const gloss = canvas2d(W, H);
  if (!height || !gloss) return null;

  height.g.fillStyle = "#808080";
  height.g.fillRect(0, 0, W, H);
  strokeScuffs(height.g, k, (s) => "rgba(30,30,30," + Math.min(0.5, s.alpha * 1.8) + ")", 1.6);
  for (const [x, y] of airJets(W, H)) {
    const dimple = height.g.createRadialGradient(x, y, 0, x, y, 4.8);
    dimple.addColorStop(0, "rgba(0,0,0,1)");
    dimple.addColorStop(0.55, "rgba(20,20,20,0.9)");
    dimple.addColorStop(0.8, "rgba(235,235,235,0.55)");
    dimple.addColorStop(1, "rgba(128,128,128,0)");
    height.g.fillStyle = dimple;
    height.g.fillRect(x - 5.5, y - 5.5, 11, 11);
  }
  const source = height.g.getImageData(0, 0, W, H).data;
  const out = height.g.createImageData(W, H);
  const at = (x: number, y: number) => source[(Math.min(H - 1, Math.max(0, y)) * W + Math.min(W - 1, Math.max(0, x))) * 4] / 255;
  for (let y = 0; y < H; y += 1) {
    for (let x = 0; x < W; x += 1) {
      const dx = (at(x + 1, y) - at(x - 1, y)) * 1.7;
      const dy = (at(x, y + 1) - at(x, y - 1)) * 1.7;
      const len = Math.hypot(dx, dy, 1);
      const i = (y * W + x) * 4;
      out.data[i] = (-dx / len) * 127.5 + 127.5;
      out.data[i + 1] = (dy / len) * 127.5 + 127.5;
      out.data[i + 2] = (1 / len) * 127.5 + 127.5;
      out.data[i + 3] = 255;
    }
  }
  height.g.putImageData(out, 0, 0);

  // Green is roughness: polished base, matte patches and matte scratches.
  const random = seeded(23);
  gloss.g.fillStyle = "rgb(0,62,0)";
  gloss.g.fillRect(0, 0, W, H);
  for (let i = 0; i < 420; i += 1) {
    const x = random() * W;
    const y = random() * H;
    const r = 18 + random() * 90;
    const blot = gloss.g.createRadialGradient(x, y, 0, x, y, r);
    const matte = random() < 0.6;
    blot.addColorStop(0, matte ? "rgba(0,135,0,0.32)" : "rgba(0,25,0,0.34)");
    blot.addColorStop(1, "rgba(0,62,0,0)");
    gloss.g.fillStyle = blot;
    gloss.g.fillRect(x - r, y - r, r * 2, r * 2);
  }
  strokeScuffs(gloss.g, k, (s) => "rgba(0,205,0," + Math.min(0.8, s.alpha * 3) + ")", 1.3);

  const normal = new THREE.CanvasTexture(height.canvas);
  const rough = new THREE.CanvasTexture(gloss.canvas);
  normal.anisotropy = rough.anisotropy = 16;
  return { normal, rough };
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
