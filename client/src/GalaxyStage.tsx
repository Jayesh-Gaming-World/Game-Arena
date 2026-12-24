import { Canvas } from "@react-three/fiber/native";
import { StyleSheet } from "react-native";
import * as THREE from "three";
import type { Game, GameEvent, Input } from "./galaxy";
import { GalaxyWorld } from "./GalaxyWorld";

export function GalaxyStage(props: { game: Game; input: Input; paused: boolean; onEvents: (events: GameEvent[]) => void }) {
  return (
    <Canvas
      camera={{ fov: 42, near: 0.1, far: 80, position: [0, 13, 10] }}
      gl={{ toneMapping: THREE.ACESFilmicToneMapping, toneMappingExposure: 1.15 }}
      style={styles.canvas}
    >
      <GalaxyWorld {...props} />
    </Canvas>
  );
}

const styles = StyleSheet.create({
  canvas: { ...StyleSheet.absoluteFill },
});
