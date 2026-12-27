import { useFrame, useThree } from "@react-three/fiber";
import { useContext, useEffect } from "react";
import type * as THREE from "three";
import { GameGateContext } from "./gameGateContext";
import { LowDetail } from "./LowDetail";

function meshCount(scene: THREE.Object3D): number {
  let count = 0;
  scene.traverse(object => {
    if ((object as THREE.Mesh).isMesh) count++;
  });
  return count;
}

// Fiber already renders continuously behind the loading screen, including the real
// postprocessing passes. A separate compileAsync loop also compiled off-camera
// materials and could repeat the entire traversal while those frames were drawing.
export function WarmShaders({ moving = true }: { moving?: boolean } = {}) {
  const gl = useThree(state => state.gl);
  const scene = useThree(state => state.scene);
  const gate = useContext(GameGateContext);
  useFrame(() => gate?.frame(moving));

  useEffect(() => {
    const canvas = gl.domElement;
    // Only change Fiber's wrapper, never the gate or a page ancestor.
    const wrapper = canvas.parentElement?.parentElement;
    const layer = wrapper?.style.opacity === "0" ? wrapper : canvas;
    let cancelled = false;
    let raf = 0;
    let lastFrame = -1;
    let lastMeshes = 0;

    const check = () => {
      if (cancelled) return;
      const frame = gl.info.render.frame;
      if (frame !== lastFrame && !gl.getContext().isContextLost()) {
        const meshes = meshCount(scene);
        // Require a real render between two matching nonempty snapshots after
        // asset resolution. Model attachment resets the check automatically.
        if (meshes > 0 && meshes === lastMeshes) {
          layer.style.opacity = "1";
          gate?.sceneReady();
          return;
        }
        lastMeshes = meshes;
        lastFrame = frame;
      }
      raf = requestAnimationFrame(check);
    };
    const start = () => {
      lastFrame = gl.info.render.frame;
      raf = requestAnimationFrame(check);
    };
    const stop = gate ? gate.whenAssetsReady(start) : undefined;
    if (!gate) start();
    return () => {
      cancelled = true;
      stop?.();
      cancelAnimationFrame(raf);
    };
  }, [gate, gl, scene]);

  // Every web stage mounts this component, so Low Quality scene trimming lives here too.
  return <LowDetail />;
}
