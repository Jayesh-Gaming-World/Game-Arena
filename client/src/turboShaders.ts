// Turbo Rush scenery painted on the GPU: the sunset sky, the sea, the road and the cliffs.
import * as THREE from "three";
import type { TurboTrackId } from "./turboTracks";
import { surfaceMaps } from "./turboTextures";

export const SUN_DIR = new THREE.Vector3(0.26, 0.11, -0.96).normalize();
export const HAZE = new THREE.Color("#e2766a");

/** Values every shader reads: how far the car has travelled, the bend of the road and time. */
export const TRACK_ATMOSPHERE = {
  coast: { index: 0, haze: "#e2766a", ground: "#60364b", sky: "#3a1442", light: "#ffac55", fill: "#ffc9a8", rim: "#c58cff", ambient: "#ffb0a8" },
  alpine: { index: 1, haze: "#b2c8d8", ground: "#b6d0dc", sky: "#567c9b", light: "#f4faff", fill: "#d6eeff", rim: "#9dcafa", ambient: "#e7f4ff" },
  desert: { index: 2, haze: "#d9a066", ground: "#c08a55", sky: "#8bc4df", light: "#ffe0a1", fill: "#ffe4bd", rim: "#ff9756", ambient: "#ffdbaf" },
  neon: { index: 3, haze: "#25224d", ground: "#17172b", sky: "#100a2f", light: "#619fff", fill: "#a9c6ff", rim: "#f45aff", ambient: "#8599ea" },
} satisfies Record<TurboTrackId, { index: number; haze: string; ground: string; sky: string; light: string; fill: string; rim: string; ambient: string }>;

export function sharedUniforms() {
  return { uTravel: { value: 0 }, uBend: { value: 0 }, uTime: { value: 0 }, uSun: { value: SUN_DIR }, uHaze: { value: HAZE.clone() }, uTrack: { value: 0 } };
}
export type Shared = ReturnType<typeof sharedUniforms>;

const NOISE = `
float hash(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float vnoise(vec2 p) {
  vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x), mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x), f.y);
}
float fbm(vec2 p) { float v = 0.0, a = 0.5; for (int i = 0; i < 5; i++) { v += a * vnoise(p); p *= 2.03; a *= 0.5; } return v; }
`;

const OUTPUT = `
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
`;

const SKY_COLOR = `
vec3 skyColor(vec3 d, vec3 sun) {
  float h = max(d.y, 0.0);
  vec3 c = mix(vec3(1.0, 0.43, 0.16), vec3(0.86, 0.17, 0.22), smoothstep(0.0, 0.11, h));
  c = mix(c, vec3(0.33, 0.07, 0.30), smoothstep(0.08, 0.27, h));
  c = mix(c, vec3(0.05, 0.03, 0.16), smoothstep(0.24, 0.62, h));
  float s = max(dot(d, sun), 0.0);
  c += vec3(1.0, 0.55, 0.16) * pow(s, 14.0) * 0.55 + vec3(1.0, 0.72, 0.36) * pow(s, 180.0) * 1.1;
  // a soft rose band above the horizon and a violet wash higher up
  c = mix(c, c * vec3(1.08, 0.86, 1.02) + vec3(0.10, 0.02, 0.08), smoothstep(0.02, 0.08, h) * (1.0 - smoothstep(0.1, 0.2, h)) * 0.6);
  c += vec3(0.05, 0.02, 0.10) * smoothstep(0.3, 0.8, h);
  return c;
}
`;

const HAZE_FRAG = `
uniform vec3 uHaze;
vec3 haze(vec3 color, float depth) { return mix(color, uHaze, smoothstep(70.0, 380.0, depth)); }
`;

export function skyMaterial(shared: Shared): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    uniforms: shared,
    vertexShader: `
      varying vec3 vDir;
      void main() { vDir = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }
    `,
    fragmentShader: `
      uniform vec3 uSun; uniform float uTime; uniform float uTrack; varying vec3 vDir;
      ${NOISE}
      ${SKY_COLOR}
      void main() {
        vec3 d = normalize(vDir);
        // The coast retains its original sky; other climates have distinct skies.
        if (uTrack > 0.5) {
          float h = max(d.y, 0.0);
          vec3 c;
          float cloud = smoothstep(0.46, 0.76, fbm(d.xz / (h + 0.22) * vec2(1.8, 3.6))) * smoothstep(0.015, 0.12, h);
          if (uTrack < 1.5) {
            c = mix(vec3(0.66, 0.81, 0.93), vec3(0.12, 0.35, 0.70), smoothstep(0.0, 0.65, h));
            c = mix(c, vec3(1.05, 1.10, 1.20), cloud * 0.82);
          } else if (uTrack < 2.5) {
            c = mix(vec3(0.98, 0.72, 0.42), vec3(0.21, 0.56, 0.87), smoothstep(0.0, 0.52, h));
            c = mix(c, vec3(1.05, 0.92, 0.72), cloud * 0.23);
            c += vec3(1.8, 1.2, 0.55) * pow(max(dot(d, normalize(vec3(0.36, 0.32, -0.88))), 0.0), 150.0);
          } else {
            c = mix(vec3(0.14, 0.025, 0.23), vec3(0.006, 0.009, 0.055), smoothstep(0.0, 0.45, h));
            c += vec3(0.14, 0.015, 0.23) * pow(max(dot(d, normalize(vec3(-0.65, 0.02, -0.75))), 0.0), 12.0);
            float stars = step(0.997, hash(floor(d.xz / (h + 0.12) * 420.0))) * smoothstep(0.07, 0.2, h);
            c += stars * vec3(0.67, 0.86, 1.0);
          }
          gl_FragColor = vec4(c, 1.0);
          ${OUTPUT}
          return;
        }
        vec3 c = skyColor(d, uSun);
        float disc = smoothstep(0.99925, 0.99955, dot(d, uSun));
        c = mix(c, vec3(2.3, 1.7, 0.95), disc);
        if (d.y > 0.015) {
          vec2 uv = d.xz / (d.y + 0.12);
          float n = fbm(uv * vec2(0.55, 1.5) + vec2(uTime * 0.006, 0.0));
          float body = smoothstep(0.50, 0.74, n) * smoothstep(0.015, 0.09, d.y) * (1.0 - smoothstep(0.42, 0.7, d.y));
          float under = fbm(uv * vec2(0.55, 1.5) + vec2(uTime * 0.006, 0.09));
          float lit = clamp((n - under) * 5.0 + 0.35, 0.0, 1.0);
          float near = pow(max(dot(d, uSun), 0.0), 4.0);
          vec3 cloud = mix(vec3(0.16, 0.035, 0.17), mix(vec3(1.0, 0.24, 0.26), vec3(1.5, 0.72, 0.24), near), lit);
          c = mix(c, cloud, body * 0.92 * (1.0 - disc * 0.7));
          // a second, higher layer of thin cirrus catching the last light
          float n2 = fbm(uv * vec2(0.9, 3.2) + vec2(uTime * 0.004 + 3.0, 1.7));
          float cirrus = smoothstep(0.56, 0.78, n2) * smoothstep(0.12, 0.25, d.y) * (1.0 - smoothstep(0.45, 0.75, d.y));
          vec3 cirrusColor = mix(vec3(0.55, 0.18, 0.36), vec3(1.25, 0.62, 0.42), pow(max(dot(d, uSun), 0.0), 2.0));
          c = mix(c, cirrusColor, cirrus * 0.38 * (1.0 - body));
          // sun rays fanning through the cloud deck
          float ang = atan(d.y - uSun.y, length(d.xz) - length(uSun.xz));
          float rays = pow(0.5 + 0.5 * sin(ang * 38.0 + fbm(vec2(ang * 3.0, 0.0)) * 4.0), 6.0);
          c += vec3(1.0, 0.6, 0.3) * rays * pow(max(dot(d, uSun), 0.0), 6.0) * 0.16 * (1.0 - disc);
          float stars = step(0.9975, hash(floor(uv * 90.0))) * smoothstep(0.35, 0.6, d.y);
          c += stars * 0.6;
        }
        gl_FragColor = vec4(c, 1.0);
        ${OUTPUT}
      }
    `,
  });
}

/** The sea far below on the right, with a glittering path to the sun. */
export function seaMaterial(shared: Shared): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: shared,
    vertexShader: `
      varying vec3 vWorld;
      void main() { vec4 w = modelMatrix * vec4(position, 1.0); vWorld = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }
    `,
    fragmentShader: `
      uniform float uTravel; uniform float uTime; uniform vec3 uSun; varying vec3 vWorld;
      ${NOISE}
      ${SKY_COLOR}
      ${HAZE_FRAG}
      void main() {
        vec3 view = normalize(vWorld - cameraPosition);
        vec2 p = vec2(vWorld.x, vWorld.z - uTravel);
        vec2 q = p * vec2(0.16, 0.42) + vec2(uTime * 0.25, uTime * 0.6);
        float e = 0.35;
        float h = vnoise(q) + 0.5 * vnoise(q * 2.7 - uTime * 0.4);
        float hx = vnoise(q + vec2(e, 0.0)) + 0.5 * vnoise((q + vec2(e, 0.0)) * 2.7 - uTime * 0.4);
        float hz = vnoise(q + vec2(0.0, e)) + 0.5 * vnoise((q + vec2(0.0, e)) * 2.7 - uTime * 0.4);
        vec3 n = normalize(vec3((h - hx) * 0.35, 1.0, (h - hz) * 0.35));
        vec3 r = reflect(view, n); r.y = abs(r.y);
        float fresnel = 0.12 + 0.88 * pow(1.0 - max(dot(-view, n), 0.0), 4.0);
        vec3 c = mix(vec3(0.02, 0.035, 0.09), skyColor(r, uSun), fresnel);
        float glint = pow(max(dot(r, uSun), 0.0), 90.0);
        c += vec3(1.6, 0.85, 0.3) * glint * (0.6 + 1.4 * step(0.62, vnoise(p * 0.9 + uTime * 2.0)));
        // fine ripples and a broad shimmering sun path stretching toward the shore
        float ripple = vnoise(p * vec2(1.6, 3.4) + vec2(uTime * 0.7, -uTime * 1.1));
        float ripple2 = vnoise(p * vec2(4.0, 7.0) - vec2(uTime * 0.9, uTime * 1.6));
        c += vec3(0.10, 0.05, 0.08) * smoothstep(0.55, 0.85, ripple) * (0.4 + 0.6 * fresnel);
        float path = pow(max(dot(r, uSun), 0.0), 18.0);
        c += vec3(1.3, 0.62, 0.26) * path * smoothstep(0.45, 0.8, ripple2) * 0.55;
        c += vec3(0.9, 0.4, 0.3) * pow(max(dot(r, uSun), 0.0), 6.0) * 0.12;
        // sky tint in the troughs keeps the water from going flat
        c = mix(c, c * vec3(1.05, 0.9, 1.1), 0.25);
        gl_FragColor = vec4(haze(c, length(vWorld - cameraPosition) * 0.8), 1.0);
        ${OUTPUT}
      }
    `,
  });
}

/** Shared vertex code: bend the strip with the road. */
const BENT = `
uniform float uBend;
float bend(float z) { float d = max(-z, 0.0); return uBend * d * d; }
`;

/**
 * Weathered coastal asphalt: a lit, shadow receiving PBR surface with mapped aggregate, polished
 * tyre tracks, worn paint, tar seams and painted kerbs.
 */
export function roadMaterial(shared: Shared): THREE.MeshStandardMaterial {
  const material = new THREE.MeshStandardMaterial({ roughness: 0.7, metalness: 0, envMapIntensity: 0.4 });
  const maps = surfaceMaps();
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, { uTravel: shared.uTravel, uBend: shared.uBend, uAsphalt: { value: maps.asphalt } });
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", `#include <common>\n${BENT}\nvarying vec3 vRoad;`)
      .replace("#include <begin_vertex>", `#include <begin_vertex>\nvRoad = transformed;\ntransformed.x += bend(transformed.z);`);
    shader.fragmentShader = shader.fragmentShader
      .replace(
        "#include <common>",
        `#include <common>
        uniform float uTravel; uniform sampler2D uAsphalt; varying vec3 vRoad;
        ${NOISE}
        float stripe(float at, float half_) { float soft = max(fwidth(vRoad.x), 0.006); return 1.0 - smoothstep(half_ - soft, half_ + soft, abs(vRoad.x - at)); }
        float gTracks; float gPaint; vec4 gChip;`,
      )
      .replace(
        "#include <map_fragment>",
        `{
          float x = vRoad.x;
          float s = uTravel - vRoad.z;
          gChip = texture2D(uAsphalt, vec2(x, s) / 2.6);
          vec4 broad = texture2D(uAsphalt, vec2(x, s * 0.35) / 17.0);
          float patchy = fbm(vec2(x * 0.45, s * 0.11));
          vec3 c = vec3(0.052, 0.046, 0.054) * (0.35 + 1.3 * gChip.a) * (0.72 + 0.56 * broad.a) * (0.8 + 0.4 * patchy);
          gTracks = 0.0;
          for (int i = 0; i < 4; i++) { float lane = -5.4 + float(i) * 3.6; gTracks += exp(-pow((x - lane - 0.78) * 3.2, 2.0)) + exp(-pow((x - lane + 0.78) * 3.2, 2.0)); }
          gTracks = clamp(gTracks, 0.0, 1.0);
          c *= 1.0 - 0.34 * gTracks * (0.7 + 0.3 * patchy);
          float dash = step(fract(s / 9.0), 0.45);
          float wear = smoothstep(0.16, 0.5, gChip.a + 0.5 * fbm(vec2(x * 3.0, s * 0.9)) - 0.18);
          float white = clamp((stripe(-3.6, 0.075) + stripe(0.0, 0.075) + stripe(3.6, 0.075)) * dash + stripe(7.22, 0.085), 0.0, 1.0);
          float yellow = clamp(stripe(-7.3, 0.07) + stripe(-7.04, 0.05), 0.0, 1.0);
          c = mix(c, vec3(0.72, 0.68, 0.6) * (0.8 + 0.3 * gChip.a), white * (0.35 + 0.65 * wear));
          c = mix(c, vec3(0.85, 0.42, 0.025), yellow * (0.35 + 0.65 * wear));
          gPaint = clamp(white + yellow, 0.0, 1.0) * wear;
          // cat's eyes between the lanes
          float eye = (stripe(-3.6, 0.07) + stripe(0.0, 0.07) + stripe(3.6, 0.07)) * step(abs(fract(s / 9.0) - 0.72), 0.012);
          c = mix(c, vec3(1.0, 0.62, 0.12), eye);
          // tar seams and sealed cracks
          float seam = 1.0 - smoothstep(0.0, 0.004, abs(fract(s / 23.0 + 0.004 * sin(x * 2.3)) - 0.5) - 0.0015);
          float crack = (1.0 - smoothstep(0.004, 0.018, abs(fbm(vec2(x * 0.8, s * 0.22)) - 0.5))) * step(0.62, fbm(vec2(x * 0.2 + 7.0, s * 0.05)));
          c *= 1.0 - 0.45 * max(seam, crack);
          // gritty shoulder, concrete gutter and banded kerb
          float shoulder = smoothstep(7.34, 7.42, abs(x));
          c = mix(c, vec3(0.085, 0.06, 0.052) * (0.35 + 1.3 * gChip.a), shoulder * (1.0 - smoothstep(7.56, 7.6, abs(x))));
          float kerb = smoothstep(7.58, 7.62, abs(x));
          vec3 kerbColor = mix(vec3(0.42, 0.03, 0.025), vec3(0.6, 0.55, 0.5), step(0.5, fract(s / 3.0))) * (0.6 + 0.8 * gChip.a) * (1.0 - 0.35 * smoothstep(7.8, 7.95, abs(x)));
          c = mix(c, kerbColor, kerb);
          c = mix(c, vec3(0.2, 0.15, 0.13) * (0.4 + 1.2 * gChip.a), smoothstep(7.98, 8.02, abs(x)));
          diffuseColor.rgb = c;
        }`,
      )
      .replace(
        "#include <roughnessmap_fragment>",
        `float roughnessFactor = clamp(roughness + (0.5 - gChip.a) * 0.45 - gTracks * 0.2 - gPaint * 0.18, 0.28, 1.0);`,
      )
      .replace(
        "#include <normal_fragment_maps>",
        `{
          vec3 chip = gChip.xyz * 2.0 - 1.0;
          float strength = (1.0 - 0.45 * gTracks) * (1.0 - 0.6 * gPaint);
          // tangent x runs across the road, tangent y runs forward (world -Z)
          normal = normalize(normal + (viewMatrix * vec4(chip.x, 0.0, -chip.y, 0.0)).xyz * strength * 0.6);
        }`,
      );
  };
  return material;
}

/**
 * Land beside the road, built from a flat strip whose x runs across (0 at the road side, 1 far out).
 * side -1 rises into cliffs on the left; side 1 drops to the sea on the right.
 */
export function landMaterial(shared: Shared, side: -1 | 1): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    side: THREE.DoubleSide,
    uniforms: { ...shared, uSide: { value: side }, uRock: { value: surfaceMaps().rock } },
    vertexShader: `
      ${BENT}
      ${NOISE}
      uniform float uTravel; uniform float uSide; uniform float uTrack;
      varying vec3 vWorld; varying vec3 vNormalW; varying float vHeight; varying float vAcross;
      vec3 land(float a, float z) {
        float s = uTravel - z;
        float x, y;
        if (uTrack > 0.5) {
          x = uSide * (8.05 + a * a * 100.0);
          float rise = smoothstep(0.16, 0.90, a);
          float rolling = fbm(vec2(s * 0.025, a * 3.5));
          y = -0.06;
          if (uTrack < 1.5) y += rise * (rolling * 15.0 - 2.0);
          else if (uTrack < 2.5) y += rise * rolling * 8.0;
          return vec3(x, y, z);
        }
        if (uSide < 0.0) {
          float wall = smoothstep(0.06, 0.34, a);
          float n = fbm(vec2(s * 0.022, a * 3.0));
          float ridge = fbm(vec2(s * 0.09, a * 11.0));
          // vertical gullies and ledges break the face into buttresses
          float gully = 1.0 - abs(vnoise(vec2(s * 0.14, a * 2.0)) * 2.0 - 1.0);
          y = -0.05 + wall * max(0.0, n * 34.0 - 9.0 + ridge * 7.0);
          y = mix(y, floor(y / 2.6) * 2.6 + smoothstep(0.25, 0.75, fract(y / 2.6)) * 2.6, 0.55 * wall);
          x = -(8.05 + a * a * 60.0) + wall * (gully * gully * 2.6 - 1.2 + (ridge - 0.5) * 2.2);
        } else {
          x = 8.05 + a * 9.0 + fbm(vec2(s * 0.08, a * 5.0)) * 3.0 * smoothstep(0.2, 0.6, a);
          y = -0.05 - smoothstep(0.24, 0.75, a) * (6.5 + 2.0 * fbm(vec2(s * 0.12, a * 7.0)));
        }
        return vec3(x, y, z);
      }
      void main() {
        float a = uv.x;
        float z = position.z;
        vec3 p = land(a, z);
        vec3 da = land(a + 0.012, z) - land(a - 0.012, z);
        vec3 dz = land(a, z + 1.2) - land(a, z - 1.2);
        vec3 n = normalize(cross(dz, da));
        if (n.y < 0.0) n = -n;
        vNormalW = n;
        vHeight = p.y; vAcross = a;
        p.x += bend(z);
        vWorld = p;
        gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
      }
    `,
    fragmentShader: `
      uniform float uTravel; uniform vec3 uSun; uniform float uSide; uniform float uTrack; uniform sampler2D uRock;
      varying vec3 vWorld; varying vec3 vNormalW; varying float vHeight; varying float vAcross;
      ${NOISE}
      ${HAZE_FRAG}
      void main() {
        vec3 n = normalize(vNormalW);
        vec3 p = vec3(vWorld.x, vWorld.y, vWorld.z - uTravel);
        vec3 w = pow(abs(n), vec3(4.0)); w /= (w.x + w.y + w.z);
        vec4 tx = texture2D(uRock, p.zy / 9.0), ty = texture2D(uRock, p.xz / 7.0), tz = texture2D(uRock, p.xy / 9.0);
        vec4 fine = texture2D(uRock, (p.zy + p.xz) / 2.3);
        float tone = dot(vec3(tx.a, ty.a, tz.a), w);
        if (uTrack > 0.5) {
          float patch = fbm(p.xz * 0.35);
          vec3 c;
          if (uTrack < 1.5) {
            c = mix(vec3(0.27, 0.39, 0.43), vec3(0.78, 0.90, 0.97), smoothstep(0.27, 0.59, patch));
            c *= 0.87 + 0.22 * tone;
          } else if (uTrack < 2.5) {
            c = mix(vec3(0.42, 0.17, 0.058), vec3(0.81, 0.50, 0.22), patch);
            c *= 0.80 + 0.35 * tone;
          } else {
            c = mix(vec3(0.018, 0.025, 0.046), vec3(0.043, 0.06, 0.10), smoothstep(0.025, 0.045, vAcross));
            float tile = step(0.97, fract(p.x / 3.0)) + step(0.985, fract(p.z / 4.0));
            c *= 1.0 - min(1.0, tile) * 0.25;
            c += vec3(0.04, 0.44, 0.72) * (1.0 - smoothstep(0.08, 0.30, abs(vAcross - 0.087) * 17.4));
            c += vec3(0.66, 0.035, 0.36) * (1.0 - smoothstep(0.06, 0.23, abs(vAcross - 0.140) * 28.0));
          }
          gl_FragColor = vec4(haze(c, length(vWorld - cameraPosition)), 1.0);
          ${OUTPUT}
          return;
        }
        vec3 bump = vec3(0.0, tx.y * 2.0 - 1.0, tx.x * 2.0 - 1.0) * w.x
                  + vec3(ty.x * 2.0 - 1.0, 0.0, ty.y * 2.0 - 1.0) * w.y
                  + vec3(tz.x * 2.0 - 1.0, tz.y * 2.0 - 1.0, 0.0) * w.z;
        bump += vec3(0.0, fine.y - 0.5, fine.x - 0.5) * 0.9;
        vec3 nn = normalize(n + bump * 1.15);
        float band = vnoise(vec2(vHeight * 0.85 + vnoise(p.xz * 0.07) * 2.0, p.z * 0.02));
        vec3 rock = mix(vec3(0.16, 0.062, 0.045), vec3(0.44, 0.2, 0.105), band);
        rock = mix(rock, vec3(0.5, 0.31, 0.19), smoothstep(0.7, 0.9, vnoise(vec2(vHeight * 2.3, p.z * 0.035))) * 0.7);
        rock *= (0.35 + 1.3 * tone) * (0.7 + 0.6 * fine.a);
        vec3 green = mix(vec3(0.018, 0.038, 0.012), vec3(0.105, 0.11, 0.028), fine.a) * (0.5 + tone);
        float scrub = smoothstep(0.55, 0.8, n.y + (fbm(p.xz * 0.55) - 0.5) * 0.9);
        vec3 c = mix(rock, green, scrub * 0.85);
        if (vAcross < 0.045 || (uSide > 0.0 && vAcross < 0.2)) c = mix(vec3(0.16, 0.1, 0.07) * (0.4 + 1.2 * tone), green, smoothstep(0.45, 0.7, fbm(p.xz * 0.9)));
        float lit = max(dot(nn, uSun), 0.0);
        float wrap = max(dot(nn, normalize(vec3(0.75, 0.45, 0.25))), 0.0);
        float sky = 0.55 + 0.45 * nn.y;
        float occlusion = 0.45 + 0.55 * smoothstep(-0.2, 5.0, vHeight) * (0.6 + 0.4 * tone * 1.6);
        if (uSide > 0.0) occlusion = 0.8;
        c *= (vec3(0.5, 0.34, 0.6) * sky + vec3(2.5, 1.1, 0.42) * lit + vec3(1.1, 0.5, 0.36) * wrap) * occlusion;
        // golden rim along the crest against the sunset
        c += vec3(0.5, 0.18, 0.07) * smoothstep(9.0, 24.0, vHeight) * pow(1.0 - abs(dot(n, normalize(cameraPosition - vWorld))), 3.0);
        gl_FragColor = vec4(haze(c, length(vWorld - cameraPosition)), 1.0);
        ${OUTPUT}
      }
    `,
  });
}

/** A soft round glow that always faces the camera (use on a unit plane). */
export function glowMaterial(color: string, strength = 1): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    uniforms: { uColor: { value: new THREE.Color(color) }, uStrength: { value: strength } },
    vertexShader: `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        vec4 center = modelMatrix * vec4(0.0, 0.0, 0.0, 1.0);
        #ifdef USE_INSTANCING
          center = modelMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0);
          float sx = length(instanceMatrix[0].xyz), sy = length(instanceMatrix[1].xyz);
        #else
          float sx = length(modelMatrix[0].xyz), sy = length(modelMatrix[1].xyz);
        #endif
        vec4 mv = viewMatrix * center;
        mv.xy += position.xy * vec2(sx, sy);
        gl_Position = projectionMatrix * mv;
      }
    `,
    fragmentShader: `
      uniform vec3 uColor; uniform float uStrength; varying vec2 vUv;
      void main() {
        float d = length(vUv - 0.5) * 2.0;
        float a = pow(max(1.0 - d, 0.0), 2.2) * uStrength;
        gl_FragColor = vec4(uColor * a, a);
        ${OUTPUT}
      }
    `,
  });
}

/** A dark soft patch under a car. */
export function shadowMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    vertexShader: `
      varying vec2 vUv;
      void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }
    `,
    fragmentShader: `
      varying vec2 vUv;
      void main() {
        vec2 d = abs(vUv - 0.5) * 2.0;
        float a = (1.0 - smoothstep(0.45, 1.0, d.x)) * (1.0 - smoothstep(0.6, 1.0, d.y)) * 0.6;
        gl_FragColor = vec4(0.01, 0.0, 0.015, a);
      }
    `,
  });
}

/** Soft round puffs of smoke for instanced planes. */
export function smokeMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    vertexShader: `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        vec4 center = viewMatrix * modelMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0);
        center.xy += position.xy * vec2(length(instanceMatrix[0].xyz), length(instanceMatrix[1].xyz));
        gl_Position = projectionMatrix * center;
      }
    `,
    fragmentShader: `
      varying vec2 vUv;
      void main() {
        float d = length(vUv - 0.5) * 2.0;
        float a = (1.0 - smoothstep(0.2, 1.0, d)) * 0.36;
        gl_FragColor = vec4(mix(vec3(0.11, 0.075, 0.09), vec3(0.24, 0.17, 0.17), vUv.y), a);
        #include <colorspace_fragment>
      }
    `,
  });
}

/** A flickering boost exhaust flame: a hot yellow root, a rich orange body and a deep orange tail. */
export function flameMaterial(shared: Shared): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
    uniforms: shared,
    vertexShader: `
      uniform float uTime; varying vec2 vUv; varying float vFacing;
      ${NOISE}
      void main() {
        vUv = uv;
        vec3 p = position;
        float along = 1.0 - uv.y;
        p.xz *= 1.0 + (vnoise(vec2(uv.x * 9.0, uTime * 30.0 - p.y * 7.0)) - 0.45) * 0.9 * (1.0 - along);
        vec4 mv = modelViewMatrix * vec4(p, 1.0);
        vFacing = abs(dot(normalize(normalMatrix * normal), normalize(-mv.xyz)));
        gl_Position = projectionMatrix * mv;
      }
    `,
    fragmentShader: `
      uniform float uTime; varying vec2 vUv; varying float vFacing;
      ${NOISE}
      void main() {
        float t = 1.0 - vUv.y;
        float flicker = 0.7 + 0.6 * vnoise(vec2(vUv.x * 14.0, t * 8.0 - uTime * 26.0));
        vec3 c = mix(vec3(2.6, 1.9, 0.7), vec3(2.7, 0.78, 0.06), smoothstep(0.02, 0.26, t));
        c = mix(c, vec3(1.8, 0.24, 0.02), smoothstep(0.5, 0.92, t));
        float a = (1.0 - smoothstep(0.62, 1.0, t)) * flicker * (0.35 + 0.65 * vFacing);
        gl_FragColor = vec4(c * a, a);
        ${OUTPUT}
      }
    `,
  });
}
