/* eslint-disable react/no-unknown-property */
import { useFrame, useThree } from "@react-three/fiber";
import { useEffect, useMemo, useRef } from "react";
import { Platform } from "react-native";
import * as THREE from "three";
import { Reflector } from "three/examples/jsm/objects/Reflector.js";
import { EffectComposer } from "three/examples/jsm/postprocessing/EffectComposer.js";
import { OutputPass } from "three/examples/jsm/postprocessing/OutputPass.js";
import { RenderPass } from "three/examples/jsm/postprocessing/RenderPass.js";
import { ShaderPass } from "three/examples/jsm/postprocessing/ShaderPass.js";
import { UnrealBloomPass } from "three/examples/jsm/postprocessing/UnrealBloomPass.js";

// A blurred mirror image laid over the lacquered maple: the hoop, the lamps and the LED boards
// show up in the varnish, strongest at grazing angles.
const VARNISH_SHADER = {
  name: "CourtVarnish",
  uniforms: {
    color: { value: null },
    tDiffuse: { value: null },
    textureMatrix: { value: null },
  },
  vertexShader: `
    uniform mat4 textureMatrix;
    varying vec4 vProj;
    varying vec3 vWorld;
    void main() {
      vProj = textureMatrix * vec4(position, 1.0);
      vWorld = (modelMatrix * vec4(position, 1.0)).xyz;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }`,
  fragmentShader: `
    uniform sampler2D tDiffuse;
    varying vec4 vProj;
    varying vec3 vWorld;
    float hash(vec2 p) { return fract(sin(dot(p, vec2(41.3, 289.1))) * 43758.5453); }
    void main() {
      vec2 uv = vProj.xy / vProj.w;
      // Board-to-board ripple so the reflection sits in wood rather than on a mirror.
      float plank = floor(vWorld.x / 0.17);
      uv.x += (hash(vec2(plank, 1.0)) - 0.5) * 0.0025;
      vec3 sum = vec3(0.0);
      float total = 0.0;
      for (int i = 0; i < 24; i++) {
        float f = (float(i) + 0.5) / 24.0;
        float a = float(i) * 2.39996;
        // Lacquer smears reflections vertically more than sideways.
        vec2 offset = vec2(cos(a) * 0.0045, sin(a) * 0.016) * sqrt(f);
        vec3 texel = texture2D(tDiffuse, uv + offset).rgb;
        sum += min(texel, vec3(1.8));
        total += 1.0;
      }
      vec3 view = normalize(cameraPosition - vWorld);
      float fresnel = 0.035 + 0.3 * pow(1.0 - clamp(view.y, 0.0, 1.0), 4.0);
      gl_FragColor = vec4(sum / total, fresnel);
    }`,
};

export function CourtReflection() {
  const mirror = useMemo(() => {
    if (Platform.OS !== "web") return null;
    const geometry = new THREE.PlaneGeometry(14.4, 18.2);
    const reflector = new Reflector(geometry, {
      textureWidth: 768,
      textureHeight: 432,
      clipBias: 0.003,
      multisample: 0,
      shader: VARNISH_SHADER,
    });
    reflector.rotation.x = -Math.PI / 2;
    reflector.position.set(0, 0.033, 7.4);
    const material = reflector.material as THREE.ShaderMaterial;
    material.transparent = true;
    material.depthWrite = false;
    reflector.renderOrder = 1;
    return reflector;
  }, []);
  useEffect(
    () => () => {
      mirror?.geometry.dispose();
      mirror?.dispose();
    },
    [mirror],
  );
  return mirror ? <primitive object={mirror} /> : null;
}

const GRADE_SHADER = {
  uniforms: { tDiffuse: { value: null } },
  vertexShader: `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }`,
  fragmentShader: `
    uniform sampler2D tDiffuse;
    varying vec2 vUv;
    void main() {
      vec3 c = texture2D(tDiffuse, vUv).rgb;
      // Broadcast grade: a little contrast and saturation, then a soft lens vignette.
      float luma = dot(c, vec3(0.2126, 0.7152, 0.0722));
      c = mix(vec3(luma), c, 1.08);
      c = mix(c, c * c * (3.0 - 2.0 * c), 0.18);
      vec2 d = (vUv - 0.5) * vec2(1.0, 0.85);
      c *= 1.0 - 0.42 * smoothstep(0.28, 0.72, length(d));
      gl_FragColor = vec4(c, 1.0);
    }`,
};

/** Selective bloom (only HDR highlights: lamps, LEDs) with filmic output and a light grade. */
export function ArenaPostFx() {
  return Platform.OS === "web" ? <Composer /> : null;
}

function Composer() {
  const gl = useThree((state) => state.gl);
  const scene = useThree((state) => state.scene);
  const camera = useThree((state) => state.camera);
  const size = useThree((state) => state.size);
  const dpr = useThree((state) => state.viewport.dpr);
  const composer = useRef<EffectComposer | null>(null);

  useEffect(() => {
    const target = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: 4 });
    const next = new EffectComposer(gl, target);
    next.addPass(new RenderPass(scene, camera));
    const bloom = new UnrealBloomPass(new THREE.Vector2(256, 256), 0.3, 0.4, 1.6);
    next.addPass(bloom);
    next.addPass(new OutputPass());
    next.addPass(new ShaderPass(GRADE_SHADER));
    composer.current = next;
    return () => {
      composer.current = null;
      next.passes.forEach((pass) => pass.dispose());
      next.dispose();
    };
  }, [gl, scene, camera]);

  useEffect(() => {
    composer.current?.setPixelRatio(dpr);
    composer.current?.setSize(size.width, size.height);
  }, [size, dpr, gl, scene, camera]);

  useFrame(() => {
    if (composer.current) composer.current.render();
    else gl.render(scene, camera);
  }, 1);
  return null;
}
