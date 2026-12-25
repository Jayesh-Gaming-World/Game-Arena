// Turbo Rush scenery painted on the GPU: the sunset sky, the sea, the road and the cliffs.
import * as THREE from "three";

export const SUN_DIR = new THREE.Vector3(0.26, 0.11, -0.96).normalize();
export const HAZE = new THREE.Color("#e2766a");

/** Values every shader reads: how far the car has travelled, the bend of the road and time. */
export function sharedUniforms() {
  return { uTravel: { value: 0 }, uBend: { value: 0 }, uTime: { value: 0 }, uSun: { value: SUN_DIR }, uHaze: { value: HAZE } };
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
      uniform vec3 uSun; uniform float uTime; varying vec3 vDir;
      ${NOISE}
      ${SKY_COLOR}
      void main() {
        vec3 d = normalize(vDir);
        vec3 c = skyColor(d, uSun);
        float disc = smoothstep(0.99925, 0.99955, dot(d, uSun));
        c = mix(c, vec3(3.0, 2.3, 1.3), disc);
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

export function roadMaterial(shared: Shared): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: shared,
    vertexShader: `
      ${BENT}
      varying vec3 vWorld; varying float vX;
      void main() {
        vec4 w = modelMatrix * vec4(position, 1.0);
        vX = w.x;
        w.x += bend(w.z);
        vWorld = w.xyz;
        gl_Position = projectionMatrix * viewMatrix * w;
      }
    `,
    fragmentShader: `
      uniform float uTravel; uniform vec3 uSun; varying vec3 vWorld; varying float vX;
      ${NOISE}
      ${HAZE_FRAG}
      float stripe(float at, float half_, float soft) { return 1.0 - smoothstep(half_ - soft, half_ + soft, abs(vX - at)); }
      void main() {
        float s = uTravel - vWorld.z;
        float depth = length(vWorld - cameraPosition);
        float grain = vnoise(vec2(vX * 9.0, s * 5.0)) * 0.4 + vnoise(vec2(vX * 2.2, s * 0.7)) * 0.3 + vnoise(vec2(vX * 24.0, s * 24.0)) * 0.3;
        float fade = 1.0 - smoothstep(25.0, 90.0, depth);
        vec3 c = vec3(0.038, 0.030, 0.042) * (0.82 + 0.4 * mix(0.5, grain, fade));
        float tracks = 0.0;
        for (int i = 0; i < 4; i++) { float lane = -5.4 + float(i) * 3.6; tracks += stripe(lane - 0.75, 0.2, 0.3) + stripe(lane + 0.75, 0.2, 0.3); }
        c *= 1.0 - 0.2 * tracks;
        float soft = 0.012 + depth * 0.0006;
        float dash = step(fract(s / 9.0), 0.45);
        float white = (stripe(-3.6, 0.08, soft) + stripe(0.0, 0.08, soft) + stripe(3.6, 0.08, soft)) * dash + stripe(7.25, 0.09, soft);
        float yellow = stripe(-7.25, 0.09, soft);
        c = mix(c, vec3(0.78, 0.66, 0.55), clamp(white, 0.0, 1.0));
        c = mix(c, vec3(0.95, 0.48, 0.06), yellow);
        float kerb = smoothstep(7.55, 7.65, abs(vX));
        vec3 kerbColor = mix(vec3(0.55, 0.04, 0.03), vec3(0.72, 0.62, 0.55), step(0.5, fract(s / 4.0)));
        c = mix(c, kerbColor, kerb);
        // the low sun lays a warm sheen down the road
        vec3 view = normalize(vWorld - cameraPosition);
        vec3 r = reflect(view, vec3(0.0, 1.0, 0.0));
        float sheen = pow(max(dot(r, uSun), 0.0), 24.0);
        c += vec3(1.0, 0.45, 0.14) * sheen * (0.42 + 0.4 * grain) + vec3(0.25, 0.08, 0.1) * pow(1.0 - abs(view.y), 6.0) * 0.4;
        // wet-looking specular glints: fine asphalt chips mirror the low sun and the magenta sky
        float chip = vnoise(vec2(vX * 70.0, s * 70.0));
        float glintMask = smoothstep(0.78, 0.97, chip) * fade;
        c += vec3(1.4, 0.7, 0.3) * glintMask * pow(max(dot(r, uSun), 0.0), 60.0) * 1.6;
        c += vec3(0.32, 0.08, 0.26) * glintMask * pow(1.0 - abs(view.y), 3.0) * 0.5;
        // long streaks of reflected sunset stretching toward the camera along the polished lanes
        float streak = vnoise(vec2(vX * 3.0, s * 0.12));
        c += vec3(0.55, 0.2, 0.16) * smoothstep(0.55, 0.85, streak) * sheen * 0.35;
        // coarse aggregate catching the low sun, and faint tar seams across the lanes
        float aggregate = vnoise(vec2(vX * 38.0, s * 38.0));
        c += vec3(0.10, 0.06, 0.05) * smoothstep(0.72, 0.95, aggregate) * fade * (0.5 + sheen);
        float seam = 1.0 - smoothstep(0.0, 0.05, abs(fract(s / 23.0) - 0.5) - 0.47);
        c *= 1.0 - 0.18 * seam * fade;
        // polished patches in the wheel tracks reflect the sunset sky
        c += vec3(0.16, 0.06, 0.09) * clamp(tracks, 0.0, 1.0) * (0.3 + sheen) * 0.5;
        gl_FragColor = vec4(haze(c, depth), 1.0);
        ${OUTPUT}
      }
    `,
  });
}

/**
 * Land beside the road, built from a flat strip whose x runs across (0 at the road side, 1 far out).
 * side -1 rises into cliffs on the left; side 1 drops to the sea on the right.
 */
export function landMaterial(shared: Shared, side: -1 | 1): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    side: THREE.DoubleSide,
    uniforms: { ...shared, uSide: { value: side } },
    vertexShader: `
      ${BENT}
      ${NOISE}
      uniform float uTravel; uniform float uSide;
      varying vec3 vWorld; varying float vHeight; varying float vAcross;
      void main() {
        float a = uv.x;
        float z = position.z;
        float s = uTravel - z;
        float x, y;
        if (uSide < 0.0) {
          x = -(7.9 + a * a * 60.0);
          float wall = smoothstep(0.06, 0.34, a);
          float n = fbm(vec2(s * 0.022, a * 3.0));
          float ridge = fbm(vec2(s * 0.09, a * 11.0));
          y = -0.05 + wall * max(0.0, n * 34.0 - 9.0 + ridge * 7.0);
        } else {
          x = 7.9 + a * 9.0 + fbm(vec2(s * 0.08, a * 5.0)) * 3.0 * smoothstep(0.2, 0.6, a);
          y = -0.05 - smoothstep(0.24, 0.75, a) * (6.5 + 2.0 * fbm(vec2(s * 0.12, a * 7.0)));
        }
        vHeight = y; vAcross = a;
        vec3 p = vec3(x + bend(z), y, z);
        vWorld = p;
        gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
      }
    `,
    fragmentShader: `
      uniform float uTravel; uniform vec3 uSun; uniform float uSide;
      varying vec3 vWorld; varying float vHeight; varying float vAcross;
      ${NOISE}
      ${HAZE_FRAG}
      vec3 view0() { return normalize(cameraPosition - vWorld); }
      void main() {
        vec3 n = normalize(cross(dFdx(vWorld), dFdy(vWorld)));
        if (dot(n, cameraPosition - vWorld) < 0.0) n = -n;
        vec2 p = vec2(vWorld.x, vWorld.z - uTravel);
        float grain = fbm(p * 0.7 + vHeight * 0.3);
        vec3 rock = mix(vec3(0.11, 0.045, 0.045), vec3(0.34, 0.14, 0.09), grain);
        rock *= 0.85 + 0.3 * vnoise(vec2(vHeight * 1.6, p.y * 0.05));
        vec3 green = mix(vec3(0.028, 0.045, 0.02), vec3(0.09, 0.09, 0.03), grain);
        float flat_ = smoothstep(0.55, 0.85, n.y);
        vec3 c = mix(rock, green, flat_ * 0.8);
        if (vAcross < 0.04 || (uSide > 0.0 && vAcross < 0.2)) c = mix(vec3(0.09, 0.055, 0.045), green, grain * 0.7);
        float lit = max(dot(n, uSun), 0.0);
        float sky = 0.55 + 0.45 * n.y;
        c = c * (vec3(0.55, 0.38, 0.62) * sky + vec3(2.6, 1.15, 0.45) * lit);
        float crest = smoothstep(9.0, 26.0, vHeight);
        c += vec3(0.22, 0.06, 0.05) * crest;
        // sedimentary strata across the cliff faces
        float strata = vnoise(vec2(p.x * 0.05 + p.y * 0.02, vHeight * 1.1));
        c *= 0.88 + 0.24 * smoothstep(0.35, 0.65, strata) * (1.0 - flat_);
        // warm rim where the cliff edge meets the sky
        c += vec3(0.35, 0.14, 0.06) * pow(1.0 - max(dot(n, -view0()), 0.0), 3.0) * lit * 0.35;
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
        float a = (1.0 - smoothstep(0.45, 1.0, d.x)) * (1.0 - smoothstep(0.6, 1.0, d.y)) * 0.72;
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
