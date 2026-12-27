import { Canvas } from "@react-three/fiber/native";
import { StyleSheet, View } from "react-native";
import * as THREE from "three";
import { gameStageFrame } from "./GameFrame";
import { BullseyeWorld, type BoardDart } from "./BullseyeWorld";

export function BullseyeStage(props: {
  aim: BoardDart;
  stuck: BoardDart[];
  flight: BoardDart | null;
  flightTime: { current: number };
  done: boolean;
  onAim: (x: number, y: number) => void;
  onThrow: () => void;
  zoom?: boolean;
}) {
  return (
    <View nativeID="bullseye-stage" style={styles.stage} accessibilityLabel="3D first-person dartboard">
      <Canvas
        shadows
        camera={{ fov: 50, near: 0.05, far: 60, position: [0.15, 0.25, 8.9] }}
        gl={{ toneMapping: THREE.ACESFilmicToneMapping, toneMappingExposure: 1.2 }}
        style={styles.canvas}
      >
        <BullseyeWorld {...props} />
      </Canvas>
    </View>
  );
}

const styles = StyleSheet.create({
  stage: {
    ...gameStageFrame,
    width: "100%",
    aspectRatio: 600 / 560,
    maxHeight: 560,
    backgroundColor: "#0b0f1a",
  },
  canvas: { ...StyleSheet.absoluteFill },
});
