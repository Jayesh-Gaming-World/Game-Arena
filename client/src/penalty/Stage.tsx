import { Canvas } from "@react-three/fiber/native";
import { StyleSheet } from "react-native";
import * as THREE from "three";
import type { Game, GameEvent, Input } from "./game";
import { PenaltyWorld } from "./World";

export function PenaltyStage(props: { game: Game; input: Input; paused: boolean; onEvents: (events: GameEvent[]) => void; onFrame: () => void }) {
  return (
    <Canvas
      camera={{ fov: 30, near: 0.3, far: 200, position: [0, 3.15, 19.6] }}
      gl={{ toneMapping: THREE.ACESFilmicToneMapping, toneMappingExposure: 1.1 }}
      style={styles.canvas}
    >
      <PenaltyWorld {...props} />
    </Canvas>
  );
}

const styles = StyleSheet.create({
  canvas: { ...StyleSheet.absoluteFill },
});
