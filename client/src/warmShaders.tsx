import { useThree } from "@react-three/fiber";
import { useEffect } from "react";
import type * as THREE from "three";

function meshCount(scene: THREE.Object3D): number {
  let count = 0;
  scene.traverse((object) => {
    if ((object as THREE.Mesh).isMesh) {
      count += 1;
    }
  });
  return count;
}

/**
 * Keeps the WebGL canvas invisible until its shaders have finished compiling, so the stage's
 * backdrop (the game's own art) stays on screen instead of a black canvas while the GPU links
 * programs. compileAsync uses KHR_parallel_shader_compile, so the wait does not freeze the page.
 */
export function WarmShaders() {
  const gl = useThree((state) => state.gl);
  const scene = useThree((state) => state.scene);
  const camera = useThree((state) => state.camera);

  useEffect(() => {
    const canvas = gl.domElement;
    // React Three Fiber puts the style prop on the wrapper around the canvas, so hide that wrapper.
    let layer: HTMLElement = canvas.parentElement ?? canvas;
    while (layer.parentElement && layer.style.opacity !== "0" && getComputedStyle(layer).opacity !== "0") {
      layer = layer.parentElement;
    }
    layer.style.opacity = "0";
    layer.style.transition = "opacity 140ms ease";
    let cancelled = false;
    let timer = 0;
    let lastMeshes = -1;
    let stable = 0;
    const started = performance.now();

    const reveal = () => {
      if (!cancelled) {
        layer.style.opacity = "1";
      }
    };

    const step = () => {
      if (cancelled) {
        return;
      }
      const meshes = meshCount(scene);
      gl.compileAsync(scene, camera)
        .then(() => {
          if (cancelled) {
            return;
          }
          if (meshes > 0 && meshes === lastMeshes) {
            stable += 1;
          } else {
            stable = 0;
          }
          lastMeshes = meshes;
          if ((stable >= 2 && meshes > 0) || performance.now() - started > 2800) {
            reveal();
          } else {
            timer = window.setTimeout(step, 40);
          }
        })
        .catch(reveal);
    };

    // Two frames so the styled stage paints before any shader work begins.
    const raf = requestAnimationFrame(() => {
      requestAnimationFrame(step);
    });
    const failsafe = window.setTimeout(reveal, 4500);
    return () => {
      cancelled = true;
      cancelAnimationFrame(raf);
      window.clearTimeout(timer);
      window.clearTimeout(failsafe);
      layer.style.opacity = "1";
    };
  }, [camera, gl, scene]);

  return null;
}
