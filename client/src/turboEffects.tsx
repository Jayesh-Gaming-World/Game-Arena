// Web post processing for Turbo Rush: an HDR multisampled frame, selective bloom on anything
// brighter than the sunset (lamps, neon, tail lights, flames), then filmic tone mapping and a vignette.
import { useFrame, useThree } from "@react-three/fiber";
import { useEffect, useMemo } from "react";
import * as THREE from "three";
import { EffectComposer } from "three/examples/jsm/postprocessing/EffectComposer.js";
import { OutputPass } from "three/examples/jsm/postprocessing/OutputPass.js";
import { RenderPass } from "three/examples/jsm/postprocessing/RenderPass.js";
import { ShaderPass } from "three/examples/jsm/postprocessing/ShaderPass.js";
import { UnrealBloomPass } from "three/examples/jsm/postprocessing/UnrealBloomPass.js";

const GRADE = {
  uniforms: { tDiffuse: { value: null } },
  vertexShader: `
    varying vec2 vUv;
    void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }
  `,
  fragmentShader: `
    uniform sampler2D tDiffuse; varying vec2 vUv;
    void main() {
      vec3 c = texture2D(tDiffuse, vUv).rgb;
      // a gentle contrast curve with teal shadows against the warm highlights
      c = mix(c, c * c * (3.0 - 2.0 * c), 0.22);
      float luma = dot(c, vec3(0.299, 0.587, 0.114));
      c += vec3(-0.008, 0.004, 0.018) * (1.0 - smoothstep(0.0, 0.5, luma));
      vec2 d = vUv - 0.5;
      c *= 1.0 - 0.32 * smoothstep(0.18, 0.62, dot(d, d) * 1.6);
      gl_FragColor = vec4(c, 1.0);
    }
  `,
};

export function TurboEffects() {
  const gl = useThree((state) => state.gl);
  const scene = useThree((state) => state.scene);
  const camera = useThree((state) => state.camera);
  const size = useThree((state) => state.size);
  const dpr = useThree((state) => state.viewport.dpr);

  const chain = useMemo(() => {
    const target = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: 4 });
    const composer = new EffectComposer(gl, target);
    const bloom = new UnrealBloomPass(new THREE.Vector2(1, 1), 0.34, 0.42, 2.1);
    const output = new OutputPass();
    const grade = new ShaderPass(GRADE);
    composer.addPass(new RenderPass(scene, camera));
    composer.addPass(bloom);
    composer.addPass(output);
    composer.addPass(grade);
    return { composer, bloom, output, grade, target };
  }, [gl, scene, camera]);

  useEffect(() => {
    chain.composer.setPixelRatio(dpr);
    chain.composer.setSize(size.width, size.height);
  }, [chain, size, dpr]);

  useEffect(
    () => () => {
      chain.bloom.dispose();
      chain.output.dispose();
      chain.grade.dispose();
      chain.composer.dispose();
      chain.target.dispose();
    },
    [chain],
  );

  // a positive priority hands rendering over to this component
  useFrame(() => chain.composer.render(), 1);
  return null;
}
