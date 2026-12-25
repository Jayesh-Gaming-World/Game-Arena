import { useThree } from "@react-three/fiber";
import { useContext, useEffect, useRef } from "react";
import type * as THREE from "three";
import { GameGateContext } from "./gameGate";
import { LowDetail } from "./LowDetail";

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
  const gate = useContext(GameGateContext);
  const revealed = useRef(false);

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
        revealed.current = true;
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

  // The loading screen lifts only after the assets are in, the models have attached to the scene,
  // their shaders have compiled and the canvas has drawn them.
  useEffect(() => {
    if (!gate) return;
    let cancelled = false;
    let raf = 0;
    let timer = 0;
    let failsafe = 0;
    const afterFrames = (count: number, then: () => void) => {
      raf = requestAnimationFrame(() => (count > 1 ? afterFrames(count - 1, then) : then()));
    };
    const finish = () => {
      if (cancelled) return;
      if (!revealed.current) {
        timer = window.setTimeout(finish, 40);
        return;
      }
      window.clearTimeout(failsafe);
      // Let the canvas fade-in finish behind the loading screen.
      timer = window.setTimeout(() => afterFrames(2, () => gate.sceneReady()), 160);
    };
    let lastMeshes = -1;
    let stable = 0;
    let compiled = false;
    const done = () => {
      if (compiled || cancelled) return;
      compiled = true;
      finish();
    };
    const step = () => {
      if (cancelled || compiled) return;
      const meshes = meshCount(scene);
      gl.compileAsync(scene, camera)
        .then(() => {
          if (cancelled || compiled) return;
          stable = meshes > 0 && meshes === lastMeshes ? stable + 1 : 0;
          lastMeshes = meshes;
          if (stable >= 2) done();
          else timer = window.setTimeout(step, 40);
        })
        .catch(done);
    };
    const stop = gate.whenAssetsReady(() => {
      failsafe = window.setTimeout(done, 8000);
      afterFrames(3, step);
    });
    return () => {
      cancelled = true;
      stop();
      cancelAnimationFrame(raf);
      window.clearTimeout(timer);
      window.clearTimeout(failsafe);
    };
  }, [camera, gate, gl, scene]);

  // Every web stage mounts this component, so Low Quality scene trimming lives here too.
  return <LowDetail />;
}
