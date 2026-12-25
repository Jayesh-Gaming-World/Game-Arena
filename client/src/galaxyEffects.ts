// Galaxy Blitz visual effects: engine plumes, the energy shield, glow textures, explosion pools
// and the bloom pipeline. Nothing here touches the game rules or hitboxes.
import * as THREE from "three";
import { EffectComposer } from "three/examples/jsm/postprocessing/EffectComposer.js";
import { OutputPass } from "three/examples/jsm/postprocessing/OutputPass.js";
import { RenderPass } from "three/examples/jsm/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/examples/jsm/postprocessing/UnrealBloomPass.js";

/** An HDR color. Anything brighter than 1 blooms; the backdrop and hulls stay below that. */
export function hdr(color: string, strength: number): THREE.Color {
  return new THREE.Color(color).multiplyScalar(strength);
}

function canvasTexture(width: number, height: number, draw: (ctx: CanvasRenderingContext2D) => void): THREE.Texture | null {
  if (typeof document === "undefined") return null;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (ctx) draw(ctx);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

function paint(width: number, height: number, alpha: (x: number, y: number) => number) {
  return canvasTexture(width, height, (ctx) => {
    const image = ctx.createImageData(width, height);
    for (let j = 0; j < height; j += 1) {
      for (let i = 0; i < width; i += 1) {
        const value = Math.max(0, Math.min(1, alpha((i + 0.5) / width * 2 - 1, (j + 0.5) / height * 2 - 1)));
        const at = (j * width + i) * 4;
        image.data[at] = image.data[at + 1] = image.data[at + 2] = 255;
        image.data[at + 3] = Math.round(value * 255);
      }
    }
    ctx.putImageData(image, 0, 0);
  });
}

function valueNoise(x: number, y: number) {
  const hash = (i: number, j: number) => {
    const s = Math.sin(i * 127.1 + j * 311.7) * 43758.5453;
    return s - Math.floor(s);
  };
  const i = Math.floor(x);
  const j = Math.floor(y);
  const fx = (x - i) * (x - i) * (3 - 2 * (x - i));
  const fy = (y - j) * (y - j) * (3 - 2 * (y - j));
  return (hash(i, j) * (1 - fx) + hash(i + 1, j) * fx) * (1 - fy) + (hash(i, j + 1) * (1 - fx) + hash(i + 1, j + 1) * fx) * fy;
}

const clouds = (x: number, y: number) => valueNoise(x, y) * 0.55 + valueNoise(x * 2.1, y * 2.1) * 0.3 + valueNoise(x * 4.3, y * 4.3) * 0.15;

/** A laser bolt seen from above: a hot needle inside a soft falloff. */
export const boltTexture = () => paint(32, 128, (x, y) => {
  const tip = Math.max(0, 1 - y * y);
  return (Math.exp(-((x / 0.28) ** 2)) * 0.95 + Math.exp(-((x / 0.7) ** 2)) * 0.3) * tip ** 0.8;
});

/** An enemy plasma orb: bright heart, dark gap, crackling ring. */
export const orbTexture = () => paint(96, 96, (x, y) => {
  const r = Math.hypot(x, y);
  const a = Math.atan2(y, x);
  const ring = Math.exp(-(((r - 0.56 - 0.07 * Math.sin(a * 7)) / 0.09) ** 2));
  return Math.exp(-((r / 0.3) ** 2)) + ring * 0.8 + Math.max(0, 1 - r) ** 2 * 0.45;
});

/** A turbulent puff for fireballs and smoke. */
export const puffTexture = () => paint(128, 128, (x, y) => {
  const r = Math.hypot(x, y);
  const n = clouds(x * 3.2 + 7, y * 3.2 + 3);
  return Math.max(0, 1 - (r + (0.5 - n) * 0.7)) ** 1.3 * (0.35 + n * 1.2) * Math.max(0, Math.min(1, (1 - r) * 4));
});

/** A thin spark streak. */
export const streakTexture = () => paint(16, 64, (x, y) => Math.exp(-((x / 0.3) ** 2)) * Math.max(0, 1 - Math.abs(y)) ** 1.2);

const PLUME_VERTEX = `
  varying float along;
  varying float facing;
  uniform float time;
  void main() {
    along = position.z;
    // Instanced: every nozzle has its own matrix.
    vec4 view = modelViewMatrix * instanceMatrix * vec4(position, 1.0);
    facing = abs(dot(normalize(normalMatrix * mat3(instanceMatrix) * normal), normalize(-view.xyz)));
    gl_Position = projectionMatrix * view;
  }
`;

const PLUME_FRAGMENT = `
  varying float along;
  varying float facing;
  uniform float time;
  uniform vec3 hot;
  uniform vec3 cool;
  void main() {
    float diamonds = 0.72 + 0.28 * sin(along * 34.0 - time * 34.0);
    float flicker = 0.9 + 0.1 * sin(time * 57.0 + along * 11.0);
    float body = pow(max(0.0, 1.0 - along), 1.9) * pow(facing, 2.6) * diamonds * flicker * 0.7;
    vec3 color = mix(hot, cool, smoothstep(0.0, 0.45, along));
    gl_FragColor = vec4(color * body, body);
  }
`;

/** A tapered exhaust cone that starts at its origin and reaches one unit along +z. */
export function plumeGeometry(): THREE.BufferGeometry {
  const geometry = new THREE.CylinderGeometry(0.12, 1, 1, 24, 16, true);
  geometry.translate(0, 0.5, 0);
  geometry.rotateX(Math.PI / 2);
  return geometry;
}

export function plumeMaterial(hot: THREE.Color, cool: THREE.Color): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: { time: { value: 0 }, hot: { value: hot }, cool: { value: cool } },
    vertexShader: PLUME_VERTEX,
    fragmentShader: PLUME_FRAGMENT,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
  });
}

/** The energy shield: a fresnel bubble with a hex lattice and a ripple spreading from each hit. */
export function shieldMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: { time: { value: 0 }, hit: { value: 1 }, fade: { value: 1 }, color: { value: hdr("#35c8ff", 1.5) } },
    vertexShader: `
      varying vec3 local;
      varying vec3 normalView;
      varying vec3 viewDir;
      void main() {
        local = position;
        vec4 view = modelViewMatrix * vec4(position, 1.0);
        normalView = normalize(normalMatrix * normal);
        viewDir = normalize(-view.xyz);
        gl_Position = projectionMatrix * view;
      }
    `,
    fragmentShader: `
      varying vec3 local;
      varying vec3 normalView;
      varying vec3 viewDir;
      uniform float time;
      uniform float hit;
      uniform float fade;
      uniform vec3 color;
      float hex(vec2 p) {
        vec2 s = vec2(1.0, 1.732);
        vec2 a = mod(p, s) - s * 0.5;
        vec2 b = mod(p - s * 0.5, s) - s * 0.5;
        vec2 q = abs(dot(a, a) < dot(b, b) ? a : b);
        return max(q.x, dot(q, normalize(s)));
      }
      void main() {
        vec3 n = normalize(local);
        float rim = pow(1.0 - abs(dot(normalView, viewDir)), 2.2);
        vec2 map = vec2(atan(n.z, n.x) * 3.8197, asin(clamp(n.y, -1.0, 1.0)) * 5.2);
        float cell = smoothstep(0.42, 0.5, hex(map + vec2(time * 0.35, 0.0)));
        float sweep = pow(0.5 + 0.5 * sin(n.z * 7.0 - time * 5.0), 8.0);
        float wave = exp(-pow((acos(clamp(-n.z, -1.0, 1.0)) - hit * 3.4) * 4.0, 2.0)) * (1.0 - hit);
        float glow = rim * 0.85 + cell * (0.09 + rim * 0.5 + sweep * 0.3 + wave * 1.4) + wave * 0.9 + 0.025;
        gl_FragColor = vec4(color * glow * fade, glow * fade);
      }
    `,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
}

export type Composer = { render: () => void; setSize: (width: number, height: number, ratio: number) => void; dispose: () => void };

/** Scene, then bloom on anything brighter than white, then ACES tone mapping. Web only. */
export function createComposer(gl: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera): Composer | null {
  if (typeof document === "undefined" || !gl.capabilities?.isWebGL2) return null;
  try {
    const size = gl.getDrawingBufferSize(new THREE.Vector2());
    const target = new THREE.WebGLRenderTarget(Math.max(1, size.x), Math.max(1, size.y), { type: THREE.HalfFloatType, samples: 4 });
    const composer = new EffectComposer(gl, target);
    const bloom = new UnrealBloomPass(new THREE.Vector2(size.x, size.y), 0.72, 0.5, 1.02);
    const output = new OutputPass();
    composer.addPass(new RenderPass(scene, camera));
    composer.addPass(bloom);
    composer.addPass(output);
    return {
      render: () => composer.render(),
      setSize: (width, height, ratio) => {
        composer.setPixelRatio(ratio);
        composer.setSize(width, height);
      },
      dispose: () => {
        bloom.dispose();
        output.dispose();
        composer.dispose();
      },
    };
  } catch {
    return null;
  }
}

export type Puff = { x: number; y: number; z: number; vx: number; vy: number; vz: number; life: number; total: number; size: number; spin: number; smoke: boolean; color: THREE.Color };
export type Chunk = { x: number; y: number; z: number; vx: number; vy: number; vz: number; life: number; total: number; size: number; spin: number; color: THREE.Color };
