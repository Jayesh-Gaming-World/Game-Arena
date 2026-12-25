// Seamless surface maps for the Turbo Rush road, cliffs and water, generated once on the CPU so they
// filter properly (mipmaps and anisotropy) instead of shimmering like per-pixel noise.
import * as THREE from "three";

function lattice(cells: number, seed: number) {
  const out = new Float32Array(cells * cells);
  let value = seed;
  for (let i = 0; i < out.length; i += 1) {
    value = (value * 16807) % 2147483647;
    out[i] = value / 2147483647;
  }
  return out;
}

/** Tiling value noise octaves over a size x size field, 0..1. */
function fbm(size: number, cells: number, seed: number, octaves: number) {
  const field = new Float32Array(size * size);
  let amp = 1;
  let total = 0;
  for (let o = 0; o < octaves; o += 1) {
    const n = cells << o;
    const grid = lattice(n, seed + o * 101 + 7);
    for (let y = 0; y < size; y += 1) {
      const fy = (y * n) / size;
      const y0 = fy | 0;
      const ty = (fy - y0) * (fy - y0) * (3 - 2 * (fy - y0));
      const row0 = y0 * n;
      const row1 = ((y0 + 1) % n) * n;
      for (let x = 0; x < size; x += 1) {
        const fx = (x * n) / size;
        const x0 = fx | 0;
        const tx = (fx - x0) * (fx - x0) * (3 - 2 * (fx - x0));
        const x1 = (x0 + 1) % n;
        const a = grid[row0 + x0] + (grid[row0 + x1] - grid[row0 + x0]) * tx;
        const b = grid[row1 + x0] + (grid[row1 + x1] - grid[row1 + x0]) * tx;
        field[y * size + x] += (a + (b - a) * ty) * amp;
      }
    }
    total += amp;
    amp *= 0.55;
  }
  for (let i = 0; i < field.length; i += 1) field[i] /= total;
  return field;
}

/** RGB holds a tangent space normal from the height field, A keeps a second channel. */
function packed(size: number, height: Float32Array, strength: number, alpha: Float32Array) {
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const i = y * size + x;
      const dx = (height[y * size + ((x + 1) % size)] - height[y * size + ((x + size - 1) % size)]) * strength;
      const dy = (height[((y + 1) % size) * size + x] - height[((y + size - 1) % size) * size + x]) * strength;
      const length = Math.hypot(dx, dy, 1);
      data[i * 4] = (-dx / length) * 127.5 + 127.5;
      data[i * 4 + 1] = (-dy / length) * 127.5 + 127.5;
      data[i * 4 + 2] = (1 / length) * 127.5 + 127.5;
      data[i * 4 + 3] = Math.max(0, Math.min(255, alpha[i] * 255));
    }
  }
  const texture = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.anisotropy = 8;
  texture.needsUpdate = true;
  return texture;
}

export type SurfaceMaps = { asphalt: THREE.DataTexture; rock: THREE.DataTexture };
let maps: SurfaceMaps | null = null;

/** asphalt: chip normals plus albedo grain in A. rock: fractured normals plus tone in A. */
export function surfaceMaps(): SurfaceMaps {
  if (maps) return maps;
  const size = 512;
  const chips = fbm(size, 128, 11, 2);
  const lumps = fbm(size, 24, 23, 3);
  const asphaltHeight = new Float32Array(size * size);
  const asphaltTone = new Float32Array(size * size);
  for (let i = 0; i < asphaltHeight.length; i += 1) {
    asphaltHeight[i] = Math.max(0, chips[i] - 0.42) * 2.2 + lumps[i] * 0.35;
    asphaltTone[i] = 0.5 + (chips[i] - 0.5) * 1.5 + (lumps[i] - 0.5) * 0.45;
  }
  const folds = fbm(size, 6, 41, 5);
  const pits = fbm(size, 40, 53, 3);
  const rockHeight = new Float32Array(size * size);
  const rockTone = new Float32Array(size * size);
  for (let i = 0; i < rockHeight.length; i += 1) {
    const ridge = 1 - Math.abs(folds[i] * 2 - 1);
    rockHeight[i] = ridge * ridge * 2.4 + pits[i] * 0.55;
    rockTone[i] = 0.5 + (pits[i] - 0.5) * 1.1 + (ridge - 0.7) * 0.6;
  }
  maps = {
    asphalt: packed(size, asphaltHeight, 2.4, asphaltTone),
    rock: packed(size, rockHeight, 3.2, rockTone),
  };
  return maps;
}
