import { Canvas } from "./ArenaCanvas";
import { useGameSessionVisible } from "./gameSessionContext";
import { useCanvasQuality, useGraphicsQuality } from "./graphicsQuality";
import { StyleSheet } from "react-native";
import * as THREE from "three";
import type { Game, GameEvent, Input } from "./turbo";
import { TurboEffects } from "./turboEffects";
import type { RivalTrack } from "./turboRival";
import { TurboWorld } from "./TurboWorld";
import { WarmShaders } from "./warmShaders";

export function TurboStage(props: { game: Game; input: Input; paused: boolean; rival?: RivalTrack; onEvents: (events: GameEvent[]) => void }) {
  const webSessionActive = useGameSessionVisible();
  const quality = useCanvasQuality("percentage");
  const { high } = useGraphicsQuality();
  return (
    <Canvas
      {...quality}
      camera={{ fov: 50, near: 0.3, far: 900, position: [0, 3.2, 8] }}
      gl={{ antialias: true, alpha: false, toneMapping: THREE.ACESFilmicToneMapping, toneMappingExposure: 0.94 }}
      style={styles.canvas}
      onCreated={({ gl }) => { gl.debug.checkShaderErrors = false; gl.setClearColor("#3a1442", 1); }}
    >
      <TurboWorld {...props} webSessionActive={webSessionActive} />
      <WarmShaders />
      {high ? <TurboEffects /> : null}
    </Canvas>
  );
}

const styles = StyleSheet.create({
  canvas: { width: "100%", height: "100%", backgroundColor: "#3a1442", opacity: 0, zIndex: 1 },
});
