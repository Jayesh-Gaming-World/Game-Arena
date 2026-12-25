import { useEffect, useMemo } from "react";
import { useFrame, useThree } from "@react-three/fiber";
import * as THREE from "three";
import { EffectComposer } from "three/examples/jsm/postprocessing/EffectComposer.js";
import { RenderPass } from "three/examples/jsm/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/examples/jsm/postprocessing/UnrealBloomPass.js";
import { OutputPass } from "three/examples/jsm/postprocessing/OutputPass.js";

// Selective bloom (web): only light brighter than the threshold blooms, which in this scene means
// the lamp filament, bulb and the hottest glints on the brass and steel.
export function BullseyeBloom() {
  const { gl, scene, camera, size } = useThree();
  const composer = useMemo(() => {
    try {
      const target = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: 4 });
      const next = new EffectComposer(gl, target);
      next.addPass(new RenderPass(scene, camera));
      next.addPass(new UnrealBloomPass(new THREE.Vector2(256, 256), 0.26, 0.35, 2.6));
      next.addPass(new OutputPass());
      return next;
    } catch {
      return null;
    }
  }, [gl, scene, camera]);

  useEffect(() => {
    composer?.setPixelRatio(gl.getPixelRatio());
    composer?.setSize(size.width, size.height);
  }, [composer, gl, size]);

  useEffect(
    () => () => {
      composer?.passes.forEach((pass) => pass.dispose());
      composer?.dispose();
    },
    [composer],
  );

  // A positive priority hands rendering over from React Three Fiber to this callback.
  useFrame(() => {
    if (composer) composer.render();
    else gl.render(scene, camera);
  }, 1);
  return null;
}
