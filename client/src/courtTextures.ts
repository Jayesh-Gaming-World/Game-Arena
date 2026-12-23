import * as THREE from "three";

export function woodTexture(): THREE.DataTexture {
  const size = 256;
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const plank = Math.floor(x / 32);
      const seam = x % 32 === 0 || x % 32 === 31;
      const grain = Math.sin((y + plank * 18) * 0.11) * 6 + ((x * 3 + y * 5) % 9) - 4;
      const base = seam ? 150 : 188 + (plank % 2) * 8;
      const index = (y * size + x) * 4;
      data[index] = clampByte(base + grain);
      data[index + 1] = clampByte(base * 0.64 + grain);
      data[index + 2] = clampByte(base * 0.34 + grain * 0.4);
      data[index + 3] = 255;
    }
  }
  const texture = new THREE.DataTexture(data, size, size);
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.repeat.set(3, 5);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.needsUpdate = true;
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearFilter;
  texture.generateMipmaps = false;
  return texture;
}

export function ballTexture(): THREE.DataTexture {
  const width = 128;
  const height = 64;
  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const u = x / width;
      const v = y / height;
      const seam =
        Math.abs(u - 0.5) < 0.018 ||
        Math.abs(v - 0.5) < 0.03 ||
        Math.abs(Math.hypot(u - 0.25, v - 0.5) - 0.22) < 0.018 ||
        Math.abs(Math.hypot(u - 0.75, v - 0.5) - 0.22) < 0.018;
      const index = (y * width + x) * 4;
      data[index] = seam ? 58 : 232;
      data[index + 1] = seam ? 29 : 119;
      data[index + 2] = seam ? 16 : 46;
      data[index + 3] = 255;
    }
  }
  const texture = new THREE.DataTexture(data, width, height);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.needsUpdate = true;
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearFilter;
  texture.generateMipmaps = false;
  return texture;
}

function clampByte(value: number): number {
  return Math.max(0, Math.min(255, Math.round(value)));
}
