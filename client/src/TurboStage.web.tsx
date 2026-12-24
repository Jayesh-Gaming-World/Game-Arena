import { Canvas } from "@react-three/fiber";
import { StyleSheet } from "react-native";
import * as THREE from "three";
import type { Game, GameEvent, Input } from "./turbo";
import { TurboWorld } from "./TurboWorld";

export function TurboStage(props: { game: Game; input: Input; paused: boolean; onEvents: (events: GameEvent[]) => void }) {
  return (
    <Canvas
      dpr={[1, 2]}
      camera={{ fov: 50, near: 0.3, far: 900, position: [0, 3.2, 8] }}
      gl={{ antialias: true, alpha: false, toneMapping: THREE.ACESFilmicToneMapping, toneMappingExposure: 1.05 }}
      style={styles.canvas}
    >
      <TurboWorld {...props} />
    </Canvas>
  );
}

const styles = StyleSheet.create({
  canvas: { width: "100%", height: "100%" },
});
