import { Canvas } from "../ArenaCanvas";
import { useFrame, useThree } from "@react-three/fiber";
import { useCanvasQuality, useGraphicsQuality } from "../graphicsQuality";
import { useContext, useEffect, useMemo, useState } from "react";
import { StyleSheet } from "react-native";
import * as THREE from "three";
import { EffectComposer } from "three/examples/jsm/postprocessing/EffectComposer.js";
import { OutputPass } from "three/examples/jsm/postprocessing/OutputPass.js";
import { RenderPass } from "three/examples/jsm/postprocessing/RenderPass.js";
import { ShaderPass } from "three/examples/jsm/postprocessing/ShaderPass.js";
import { UnrealBloomPass } from "three/examples/jsm/postprocessing/UnrealBloomPass.js";
import { WarmShaders } from "../warmShaders";
import { GameGateContext } from "../gameGateContext";
import { HyperPuckWorld, type WorldProps } from "./World";

/** A soft lens vignette, then a little grain so the dark gradients never band. */
const finish = {
  name: "HyperPuckFinish",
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
      vec4 c = texture2D(tDiffuse, vUv);
      vec2 d = vUv - 0.5;
      c.rgb *= 1.0 - 0.34 * smoothstep(0.18, 0.62, dot(d, d) * 1.5);
      float n = fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453);
      c.rgb += (n - 0.5) / 190.0;
      gl_FragColor = c;
    }`,
};

/** Subtle High-quality accents; gameplay pieces remain solid and readable. */
function Bloom() {
  const gl = useThree((s) => s.gl);
  const scene = useThree((s) => s.scene);
  const camera = useThree((s) => s.camera);
  const size = useThree((s) => s.size);
  const dpr = useThree((s) => s.viewport.dpr);
  const composer = useMemo(() => {
    const target = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: 4 });
    const next = new EffectComposer(gl, target);
    next.addPass(new RenderPass(scene, camera));
    next.addPass(new UnrealBloomPass(new THREE.Vector2(256, 256), 0.12, 0.25, 1.3));
    next.addPass(new OutputPass());
    next.addPass(new ShaderPass(finish));
    return next;
  }, [gl, scene, camera]);
  useEffect(() => {
    composer.setPixelRatio(dpr);
    composer.setSize(size.width, size.height);
  }, [composer, size.width, size.height, dpr]);
  useEffect(() => () => composer.dispose(), [composer]);
  useFrame(() => composer.render(), 1);
  return null;
}

export function HyperPuckStage(props: WorldProps) {
  const quality = useCanvasQuality("percentage");
  const { high } = useGraphicsQuality();
  const gate = useContext(GameGateContext);
  const [gateReady, setGateReady] = useState(false);
  const [worldReady, setWorldReady] = useState(false);
  useEffect(() => gate?.whenPlayable(() => setGateReady(true)), [gate]);
  // After both readiness signals, the Medium/Low menu keeps its last drawn rink
  // instead of continuously rendering while the player makes a choice or queues.
  // Never stop the first draws, High-quality attract animation, or the authoritative
  // online driver (including a found, paused or completed online match).
  const idle = !high && gateReady && worldReady && props.game.phase === "ready" && !props.drive;
  useEffect(() => { if (idle) gate?.frame(false); }, [gate, idle]);
  const onReady = () => {
    setWorldReady(true);
    props.onReady?.();
  };
  return (
    <Canvas
      {...quality}
      frameloop={idle ? "demand" : "always"}
      camera={{ fov: 50, near: 0.3, far: 80, position: [0, 4.6, 6.8] }}
      // Reserve multisampling for High; Medium keeps its geometry and resolution.
      gl={{ antialias: high, alpha: false, toneMapping: THREE.ACESFilmicToneMapping, toneMappingExposure: 1 }}
      style={styles.canvas}
    >
      <HyperPuckWorld {...props} onReady={onReady} />
      {high ? <Bloom /> : null}
      <WarmShaders moving={!idle} />
    </Canvas>
  );
}

const styles = StyleSheet.create({
  canvas: { width: "100%", height: "100%" },
});
