import { Canvas } from "@react-three/fiber/native";
import { StyleSheet } from "react-native";
import * as THREE from "three";
import type { Game, GameEvent, Input } from "./turbo";
import type { RivalTrack } from "./turboRival";
import type { TurboTrackId } from "./turboTracks";
import { TurboWorld } from "./TurboWorld";

export function TurboStage(props: { game: Game; input: Input; paused: boolean; rival?: RivalTrack; paint?: string | null; track?: TurboTrackId; onEvents: (events: GameEvent[]) => void }) {
  return (
    <Canvas
      camera={{ fov: 50, near: 0.3, far: 900, position: [0, 3.2, 8] }}
      gl={{ toneMapping: THREE.ACESFilmicToneMapping, toneMappingExposure: 1.05 }}
      style={styles.canvas}
    >
      <TurboWorld {...props} />
    </Canvas>
  );
}

const styles = StyleSheet.create({
  canvas: { ...StyleSheet.absoluteFill },
});
