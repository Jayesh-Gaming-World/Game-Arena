import { useCanvasQuality } from "../graphicsQuality";
import { Canvas } from "@react-three/fiber";
import { StyleSheet } from "react-native";
import * as THREE from "three";
import type { Game, GameEvent, Input } from "./game";
import { PenaltyWorld } from "./World";
import { WarmShaders } from "../warmShaders";

export function PenaltyStage(props: { game: Game; input: Input; paused: boolean; onEvents: (events: GameEvent[]) => void; onFrame: () => void }) {
  const quality = useCanvasQuality("percentage");
  return (
    <Canvas
      {...quality}
      camera={{ fov: 30, near: 0.3, far: 200, position: [0, 3.15, 19.6] }}
      gl={{ antialias: true, alpha: false, toneMapping: THREE.ACESFilmicToneMapping, toneMappingExposure: 1.08 }}
      style={styles.canvas}
      onCreated={({ gl }) => { gl.debug.checkShaderErrors = false; gl.setClearColor("#020912", 1); }}
    >
      <PenaltyWorld {...props} />
        <WarmShaders />
    </Canvas>
  );
}

const styles = StyleSheet.create({
  canvas: { width: "100%", height: "100%", backgroundColor: "#020912", opacity: 0, zIndex: 1 },
});
