import { useCanvasQuality } from "./graphicsQuality";
import { Canvas } from "@react-three/fiber";
import { StyleSheet } from "react-native";
import * as THREE from "three";
import type { Game, GameEvent, Input } from "./galaxy";
import { GalaxyWorld } from "./GalaxyWorld";
import { WarmShaders } from "./warmShaders";

export function GalaxyStage(props: { game: Game; input: Input; paused: boolean; onEvents: (events: GameEvent[]) => void }) {
  const { dpr } = useCanvasQuality(false);
  return (
    <Canvas
      dpr={dpr}
      camera={{ fov: 42, near: 0.1, far: 80, position: [0, 13, 10] }}
      gl={{ antialias: true, alpha: false, toneMapping: THREE.ACESFilmicToneMapping, toneMappingExposure: 1.15 }}
      style={styles.canvas}
      onCreated={({ gl }) => { gl.debug.checkShaderErrors = false; gl.setClearColor("#05060f", 1); }}
    >
      <GalaxyWorld {...props} />
        <WarmShaders />
    </Canvas>
  );
}

const styles = StyleSheet.create({
  canvas: { width: "100%", height: "100%", backgroundColor: "#05060f", opacity: 0, zIndex: 1 },
});
